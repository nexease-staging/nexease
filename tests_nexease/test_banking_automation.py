"""Banking automation: Indian bank statement parsing, automatic reconciliation, review actions, rules,
duplicate protection and categorised entries that reach the books."""
import bootstrap  # noqa: F401
import json
import unittest
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client
from mongoengine.connection import get_db

from apps.accounts.models import User
from apps.business.books import ensure_accounts
from apps.finance.importers.smart_bank_parser import parse
from apps.finance.models import BankAccount, BankStatement, BankTransaction, JournalEntry
from apps.organizations.models import Organization
from apps.sales.models import Customer, Invoice

HDFC = """HDFC BANK Ltd.,,,,,,
Account No :50200012345678,,,,,,
Statement From : 01/11/26 To : 28/11/26,,,,,,
,,,,,,
Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
********,********,********,********,********,********,********
03/11/26,NEFT CR-HDFC0000123-PATIL BUILDERS PVT LTD-INV-00101,N307260012345,03/11/26,,"57,820.00","1,57,820.00"
05/11/26,RTGS DR-SBIN0004567-LOHAR CHAWL STEEL TRADERS-BILL LCS-0388,SBINR52026110500987,05/11/26,"1,18,000.00",,"39,820.00"
07/11/26,IMPS CHG INCL GST 071126,MIR2311,07/11/26,5.90,,"39,814.10"
12/11/26,UPI-KRISHNA HARDWARE-431298776512,431298776512,12/11/26,,"24,780.00","64,594.10"
15/11/26,NEFT CR-ICIC0000456-MEHTA INTERIORS-PART PAYMENT,N319260045678,15/11/26,,"50,000.00","1,14,594.10"
20/11/26,POS 432145XXXXXX1234 INDIAN OIL PETROL KOTHRUD,000000004411,20/11/26,"3,200.00",,"1,11,394.10"
28/11/26,CREDIT INTEREST CAPITALISED,INTPD,28/11/26,,412.00,"1,11,806.10"
,,,,,,
STATEMENT SUMMARY :-,,,,,,
Opening Balance,Dr Count,Cr Count,Debits,Credits,Closing Bal,
"1,00,000.00",3,4,"1,21,205.90","1,33,012.00","1,11,806.10",
"""

SBI_NEWEST_FIRST = """Txn Date\tValue Date\tDescription\tRef No./Cheque No.\tDebit\tCredit\tBalance
28 Nov 2026\t28 Nov 2026\tBY TRANSFER-NEFT*ACME\tUTR99\t\t1,000.00\t6,000.00 CR
27 Nov 2026\t27 Nov 2026\tATM WDL\t\t500.00\t\t5,000.00 CR
"""


class ParserTests(unittest.TestCase):
    def test_hdfc_download_with_header_block_and_summary(self):
        r = parse("Acct.csv", HDFC.encode())
        self.assertEqual(len(r["lines"]), 7)
        self.assertEqual((r["opening"], r["closing"]), (Decimal("100000.00"), Decimal("111806.10")))
        first = r["lines"][0]
        self.assertEqual((first["external_reference"], first["credit_amount"]), ("N307260012345", Decimal("57820.00")))
        self.assertEqual(r["lines"][2]["debit_amount"], Decimal("5.90"))

    def test_sbi_tab_separated_newest_first_with_cr_suffix(self):
        r = parse("sbi.txt", SBI_NEWEST_FIRST.encode())
        self.assertEqual([l["description"] for l in r["lines"]], ["ATM WDL", "BY TRANSFER-NEFT*ACME"])
        self.assertEqual((r["opening"], r["closing"]), (Decimal("5500.00"), Decimal("6000.00")))

    def test_signed_amount_column(self):
        r = parse("x.csv", b"Date,Particulars,Amount,Balance\n2026-11-01,Rent,-500,9500\n2026-11-02,Receipt,1500,11000\n")
        self.assertEqual([(l["debit_amount"], l["credit_amount"]) for l in r["lines"]], [(Decimal("500.00"), Decimal("0.00")), (Decimal("0.00"), Decimal("1500.00"))])

    def test_rejects_files_without_a_table(self):
        with self.assertRaisesRegex(ValueError, "transaction table"):
            parse("x.csv", b"hello,world\n1,2\n")
        with self.assertRaisesRegex(ValueError, "xlsx"):
            parse("x.xls", b"")


class BankingAutomationTests(unittest.TestCase):
    def setUp(self):
        for name in get_db().list_collection_names():
            get_db().drop_collection(name)
        saved = (settings.MIDDLEWARE, settings.ALLOWED_HOSTS)
        self.addCleanup(lambda: (setattr(settings, "MIDDLEWARE", saved[0]), setattr(settings, "ALLOWED_HOSTS", saved[1])))
        settings.MIDDLEWARE = [m for m in settings.MIDDLEWARE if "Csrf" not in m]
        settings.ALLOWED_HOSTS = ["*"]
        self.org = Organization(name="Ramesh Steel", email="r@example.com").save()
        self.user = User(organization=self.org, email=uuid4().hex + "@example.com", password="x", first_name="R", last_name="K").save()
        for p in (patch("apps.authorization.services.AuthorizationService.has_permission", return_value=True),
                  patch("apps.organizations.api_context_service.APIOrganizationContextService.resolve",
                        side_effect=lambda req: {"user": self.user, "organization": self.org, "organization_id": str(self.org.id)}),
                  patch("apps.business.views.configuration_permission", return_value=True)):
            p.start(); self.addCleanup(p.stop)
        try:
            e = patch("apps.saas.entitlements.require", return_value=None); e.start(); self.addCleanup(e.stop)
        except Exception:
            pass
        ensure_accounts(self.org, self.user)
        self.bank = BankAccount(organization=self.org, account_name="HDFC current", account_type="BANK", bank_name="HDFC", account_number="50200012345678",
                                opening_balance=Decimal("100000"), current_balance=Decimal("100000"), created_by=self.user).save()
        self.cash = BankAccount(organization=self.org, account_name="Cash", account_type="CASH", opening_balance=Decimal("0"), current_balance=Decimal("0"), created_by=self.user).save()
        for name, code in [("Patil Builders Pvt Ltd", "C-1"), ("Mehta Interiors", "C-2"), ("Krishna Hardware", "C-3")]:
            Customer(organization=self.org, name=name, code=code, state="Maharashtra").save()
        self.c = Client()
        self.inv = {n: self.invoice(n, code, amt) for n, code, amt in [("INV-00101", "C-1", "49000"), ("INV-00102", "C-2", "100000"), ("INV-00103", "C-3", "21000")]}
        bill = self.post("/business/quick-purchases/", {"kind": "bill", "number": "LCS-0388", "date": "2026-10-31", "supplier": {"code": "S-1", "name": "Lohar Chawl Steel Traders"},
                                                      "items": [{"sku": "RM-1", "name": "Sheet", "unit": "PCS", "quantity": "1", "unit_price": "100000", "tax_rate": "18"}]})
        self.post(f"/vendor-bills/{bill['id']}/post/", {})
        # Krishna's receipt is already in the books.
        self.post(f"/invoices/{self.inv['INV-00103']}/record-payment/", {"amount": "24780.00", "payment_method": "UPI", "bank_account_id": str(self.bank.id),
                                                                      "payment_date": "2026-11-12", "reference_number": "431298776512"})

    def post(self, url, body, status=200):
        r = self.c.post("/api/v1" + url, data=json.dumps(body), content_type="application/json")
        self.assertLess(r.status_code, 300, r.content[:400])
        data = r.json()
        return data.get("data", data)

    def invoice(self, number, code, amount):
        d = self.post("/business/direct-invoices/", {"invoice_number": number, "invoice_date": "2026-10-28", "customer": {"code": code, "name": code},
                                                     "items": [{"sku": "ALM", "name": "Almirah", "unit": "PCS", "quantity": "1", "unit_price": amount, "tax_rate": "18"}]})
        iid = d.get("invoice", d).get("id") or d.get("id")
        self.post(f"/invoices/{iid}/issue/", {})
        return iid

    def upload(self, text=HDFC, name="hdfc.csv", **extra):
        return self.c.post("/api/v1/business/banking/import/", {"file": SimpleUploadedFile(name, text.encode()), "bank_account_id": str(self.bank.id), **extra})

    def test_import_reconciles_automatically(self):
        r = self.upload()
        self.assertEqual(r.status_code, 200, r.content[:300])
        data = r.json()["data"]
        rec = data["reconcile"]
        self.assertEqual((data["lines"], data["opening_balance"], data["closing_balance"]), (7, "100000.00", "111806.10"))
        self.assertEqual({k: rec[k] for k in ("matched", "receipts", "payments", "rules", "review")}, {"matched": 1, "receipts": 1, "payments": 1, "rules": 2, "review": 2})
        self.assertEqual(Invoice.objects(id=self.inv["INV-00101"]).first().status, "PAID")
        # Interest and charges reached the books.
        charge = BankTransaction.objects(organization=self.org, transaction_type="BANK_CHARGE").first()
        self.assertEqual(charge.amount, Decimal("5.90"))
        self.assertTrue(JournalEntry.objects(organization=self.org, source_type="BANK_TRANSACTION").count() >= 2)
        # Same file again: nothing new.
        again = self.upload()
        self.assertEqual(again.status_code, 400)
        self.assertIn("imported before", again.json()["error"]["message"])

    def test_review_actions_and_remembered_rule(self):
        self.upload()
        review = self.c.get("/api/v1/business/banking/review/").json()["data"]["lines"]
        mehta = next(l for l in review if "MEHTA" in l["description"])
        petrol = next(l for l in review if "PETROL" in l["description"])
        self.assertEqual((mehta["documents"][0]["number"], mehta["documents"][0]["part"]), ("INV-00102", True))
        self.assertEqual((petrol["category"], petrol["keyword"]), ("exp_fuel", "INDIAN OIL"))
        self.post("/business/banking/line-action/", {"statement_id": mehta["statement_id"], "line_number": mehta["line_number"], "action": "document",
                                                     "document_kind": "invoice", "document_id": mehta["documents"][0]["id"]})
        self.assertEqual(Invoice.objects(id=self.inv["INV-00102"]).first().status, "PARTIALLY_PAID")
        out = self.post("/business/banking/line-action/", {"statement_id": petrol["statement_id"], "line_number": petrol["line_number"], "action": "categorise",
                                                           "category": "exp_fuel", "remember": True, "keyword": "INDIAN OIL"})
        self.assertIn("INDIAN OIL", out["message"])
        summary = self.c.get("/api/v1/business/banking/summary/").json()["data"]
        hdfc = next(a for a in summary["accounts"] if a["id"] == str(self.bank.id))
        self.assertEqual((hdfc["to_review"], hdfc["statement"]["difference"], hdfc["statement"]["unexplained"], hdfc["statement"]["status"]), (0, "0.00", "0.00", "RECONCILED"))
        # The rule books the next statement's fuel line on import.
        nxt = ("Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance\n02/12/26,POS 4321 INDIAN OIL PETROL BANER,1500.00,,\"1,10,306.10\"\n")
        r = self.upload(nxt, "dec.csv").json()["data"]
        self.assertEqual(r["reconcile"]["rules"], 1)

    def test_cash_withdrawal_moves_money_to_cash_account(self):
        text = "Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance\n26/11/26,ATW-432145XXXXXX1234-KOTHRUD,10000.00,,90000.00\n"
        data = self.upload(text, "atm.csv").json()["data"]
        line = self.c.get("/api/v1/business/banking/review/").json()["data"]["lines"][0]
        self.assertEqual(line["category"], "cash_withdrawal")
        self.post("/business/banking/line-action/", {"statement_id": data["statement_id"], "line_number": "1", "action": "categorise", "category": "cash_withdrawal"})
        self.cash.reload()
        self.assertEqual(self.cash.current_balance, Decimal("10000.00"))

    def test_statement_without_balance_column_needs_opening_balance(self):
        text = "Date,Narration,Debit,Credit\n01/11/2026,SMS CHARGES,17.70,\n"
        r = self.upload(text, "nobal.csv")
        self.assertEqual(r.status_code, 400)
        self.assertIn("opening balance", r.json()["error"]["message"])
        r = self.upload(text, "nobal.csv", opening_balance="1000")
        self.assertEqual(r.json()["data"]["closing_balance"], "982.30")
        self.assertEqual(r.json()["data"]["reconcile"]["rules"], 1)

    def test_money_entry_posts_to_books(self):
        out = self.post("/business/banking/entries/", {"bank_account_id": str(self.bank.id), "category": "exp_utilities", "amount": "2450", "date": "2026-11-20",
                                                       "description": "MSEDCL October"})
        txn = BankTransaction.objects(id=out["id"]).first()
        self.assertEqual((txn.transaction_type, txn.amount), ("OTHER_OUT", Decimal("2450.00")))
        journal = JournalEntry.objects(organization=self.org, source_id="entry:" + out["id"]).first()
        self.assertEqual(journal.total_debit, Decimal("2450.00"))
        r = self.c.post("/api/v1/business/banking/entries/", data=json.dumps({"bank_account_id": str(self.bank.id), "category": "cash_withdrawal", "amount": "1", "date": "2026-11-20"}),
                        content_type="application/json")
        self.assertEqual(r.status_code, 400)


if __name__ == "__main__":
    unittest.main()
