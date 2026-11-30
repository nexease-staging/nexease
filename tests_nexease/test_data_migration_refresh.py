"""Data migration with real-world files: Tally exports with title blocks and totals, Excel price lists, Windows CSVs,
generated party codes, partial import with an error file, and payments that name the bank account."""
import bootstrap  # noqa: F401
import json
import unittest
from decimal import Decimal
from io import BytesIO
from unittest.mock import patch
from uuid import uuid4

import openpyxl
from django.conf import settings
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client
from mongoengine.connection import get_db

from apps.accounts.models import User
from apps.finance.models import BankAccount
from apps.migration.services.migration_file_parser import MigrationFileParser, MigrationFileParserError
from apps.migration.services.migration_mapping_service import MigrationMappingService
from apps.organizations.models import Organization
from apps.products.models import Product
from apps.purchasing.models import Supplier
from apps.sales.models import Customer, Invoice


def xlsx(rows, title="Sheet1", extra=None):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = title
    for r in rows:
        ws.append(r)
    for name, more in (extra or {}).items():
        sheet = wb.create_sheet(name)
        for r in more:
            sheet.append(r)
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


TALLY_DEBTORS = xlsx([["Ramesh Steel Furniture"], ["Sundry Debtors"], ["1-Apr-2026 to 30-Nov-2026"], [],
                      ["Party Name", "GSTIN/UIN", "Mobile No.", "E-Mail", "Address", "City", "State", "Pincode", None, None],
                      ["Patil Builders Pvt Ltd", "27AABCP1234F1Z5", "98220 12345", "Accounts@PatilBuilders.in", "Baner Road", "Pune", "MH", 411045],
                      ["Desai Family Trust", "24AAATD9012Q1Z8", "+91 99090 12345", "", "CG Road", "Ahmedabad", "", 380009],
                      ["Sharma Office Solutions", "", "9822055667", "sharma.office@outlook", "Kothrud", "Pune", "Maharashtra", 411038],
                      ["Patil Builders Pvt Ltd", "27AABCP1234F1Z5", "9822012345", "", "", "Pune", "Maharashtra", None],
                      [None] * 8,
                      ["Grand Total", None, None, None, None, None, None, None]])


class ParserTests(unittest.TestCase):
    def test_tally_export_with_title_block_and_total(self):
        r = MigrationFileParser.parse(filename="debtors.xlsx", content=TALLY_DEBTORS)
        self.assertEqual(r["header_row"], 5)
        self.assertEqual(r["columns"], ["Party Name", "GSTIN/UIN", "Mobile No.", "E-Mail", "Address", "City", "State", "Pincode"])
        self.assertEqual(r["total_rows"], 4)
        self.assertEqual(r["skipped_rows"], 1)

    def test_template_data_sheet_is_used_and_customer_named_total_is_kept(self):
        content = xlsx([["name", "description"], ["Total Tools", "Hand tools"]], title="Data",
                       extra={"Example only": [["name", "description"], ["Example", "x"]]})
        rows = MigrationFileParser.read_rows(filename="t.xlsx", content=content)["rows"]
        self.assertEqual(rows, [{"name": "Total Tools", "description": "Hand tools"}])

    def test_windows_csv_and_old_excel(self):
        content = "Party Name;City\nJoão Traders;Pune\n".encode("cp1252")
        self.assertEqual(MigrationFileParser.read_rows(filename="p.csv", content=content)["rows"][0]["Party Name"], "João Traders")
        with self.assertRaisesRegex(MigrationFileParserError, "save it as .xlsx"):
            MigrationFileParser.parse(filename="old.xls", content=b"x")

    def test_headings_match_with_punctuation_and_a_column_is_used_once(self):
        self.assertEqual(MigrationMappingService.normalize("Mobile No."), "mobile no")
        mapping = MigrationMappingService.suggest_mapping(migration_type="PRODUCTS",
                                                          source_columns=["Item Code", "Item Name", "HSN", "Sale Rate", "MRP", "Purchase Rate", "UOM"])
        self.assertEqual((mapping["sku"], mapping["selling_price"], mapping["cost_price"], mapping["hsn_code"], mapping["unit"]),
                         ("Item Code", "Sale Rate", "Purchase Rate", "HSN", "UOM"))
        self.assertEqual(len(set(mapping.values())), len(mapping))


class MigrationFlowTests(unittest.TestCase):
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
        self.c = Client()

    def migrate(self, kind, name, content, skip_invalid=False, run_import=True):
        r = self.c.post("/api/v1/migrations/", data=json.dumps({"source_system": "GENERIC", "migration_type": kind, "options": {"skip_duplicates": True}}), content_type="application/json")
        bid = r.json()["data"]["migration"]["id"]
        up = self.c.post(f"/api/v1/migrations/{bid}/upload/", {"file": SimpleUploadedFile(name, content)})
        if up.status_code >= 300:
            return bid, up
        self.c.post(f"/api/v1/migrations/{bid}/validate/")
        m = self.c.get(f"/api/v1/migrations/{bid}/").json()["data"]["migration"]
        if run_import and m["valid_rows"]:
            body = json.dumps({"skip_invalid_rows": True}) if skip_invalid else "{}"
            imp = self.c.post(f"/api/v1/migrations/{bid}/import/", data=body, content_type="application/json")
            self.assertLess(imp.status_code, 300, imp.content[:300])
            m = self.c.get(f"/api/v1/migrations/{bid}/").json()["data"]["migration"]
        return bid, m

    def test_tally_customers_import_with_generated_codes_and_error_file(self):
        bid, m = self.migrate("CUSTOMERS", "debtors.xlsx", TALLY_DEBTORS, run_import=False)
        self.assertEqual((m["valid_rows"], m["invalid_rows"]), (2, 2))
        issues = {i["row_number"]: i["errors"][0]["message"] for i in m["validation_issues"]}
        self.assertIn("sharma.office@outlook is not a valid e-mail", issues[8])
        self.assertEqual(issues[9], "Patil Builders Pvt Ltd appears more than once in this file. Only the first row is imported.")
        self.assertEqual(m["file_summary"]["mapping"]["name"], "Party Name")
        # Without the choice, a file with problems is not imported.
        refused = self.c.post(f"/api/v1/migrations/{bid}/import/", data="{}", content_type="application/json")
        self.assertEqual(refused.status_code, 400)
        imp = self.c.post(f"/api/v1/migrations/{bid}/import/", data=json.dumps({"skip_invalid_rows": True}), content_type="application/json")
        self.assertEqual(imp.status_code, 200, imp.content[:300])
        m = self.c.get(f"/api/v1/migrations/{bid}/").json()["data"]["migration"]
        self.assertEqual((m["status"], m["imported_rows"], m["skipped_rows"]), ("COMPLETED", 2, 2))
        patil = Customer.objects(organization=self.org, name="Patil Builders Pvt Ltd").first()
        desai = Customer.objects(organization=self.org, name="Desai Family Trust").first()
        self.assertEqual((patil.code, patil.state, patil.phone, patil.email, patil.pincode), ("C-0001", "Maharashtra", "9822012345", "accounts@patilbuilders.in", "411045"))
        self.assertEqual((desai.code, desai.state), ("C-0002", "Gujarat"))
        # The error file holds the rows to fix, with what to fix first.
        report = self.c.get(f"/api/v1/migrations/{bid}/errors/")
        self.assertEqual(report.status_code, 200)
        ws = openpyxl.load_workbook(BytesIO(report.content))["Rows to fix"]
        rows = list(ws.iter_rows(values_only=True))
        self.assertEqual(rows[0][:3], ("What to fix", "Row in your file", "Party Name"))
        self.assertEqual([r[2] for r in rows[1:]], ["Sharma Office Solutions", "Patil Builders Pvt Ltd"])
        # Fix the e-mail in the error file and upload it again: the extra columns are ignored, Patil is already in NexEase.
        ws.cell(2, 6).value = "sharma.office@outlook.com"
        out = BytesIO(); ws.parent.save(out)
        _, m2 = self.migrate("CUSTOMERS", "fixed.xlsx", out.getvalue())
        self.assertEqual((m2["status"], m2["imported_rows"], m2["skipped_rows"]), ("COMPLETED", 1, 1), m2.get("validation_issues"))
        self.assertEqual(Customer.objects(organization=self.org, name="Sharma Office Solutions").first().code, "C-0003")

    def test_empty_template_and_crash_cases_return_clear_errors(self):
        empty = xlsx([["code", "name"]], title="Data", extra={"Example only": [["code", "name"], ["EX-1", "Example"]]})
        _, r = self.migrate("CUSTOMERS", "template.xlsx", empty)
        self.assertEqual(r.status_code, 400)
        self.assertIn("column headings but no rows", r.json()["error"]["message"])
        _, r = self.migrate("CUSTOMERS", "broken.xlsx", xlsx([["Name", None, "City"], ["A", "data under no heading", "Pune"]]))
        self.assertEqual(r.status_code, 400)
        self.assertIn("Add a heading for column 2", r.json()["error"]["message"])

    def test_price_list_products_keep_hsn_and_sale_rate(self):
        content = xlsx([["Item Code", "Item Name", "Group", "UOM", "HSN", "GST %", "Purchase Rate", "Sale Rate"],
                        ["ALM-6FT", "Steel almirah 6 ft", "Almirah", "Nos", "9403", "18%", "7,200", "9,800"],
                        ["SVC-INST", "Installation", None, None, "998719", "18%", "0", "500"]])
        _, m = self.migrate("PRODUCTS", "items.xlsx", content)
        self.assertEqual((m["status"], m["imported_rows"]), ("COMPLETED", 2), m.get("validation_issues"))
        alm = Product.objects(organization=self.org, sku="ALM-6FT").first()
        svc = Product.objects(organization=self.org, sku="SVC-INST").first()
        self.assertEqual((alm.hsn_code, alm.selling_price, alm.cost_price), ("9403", Decimal("9800.00"), Decimal("7200.00")))
        self.assertEqual((svc.unit, svc.category.name), ("PCS", "General"))

    def test_suppliers_get_codes_after_existing_ones(self):
        Supplier(organization=self.org, code="S-0007", name="Old Supplier").save()
        content = "Supplier Name,GSTIN,State\nJindal Sheets Depot,27AACFJ5678N1ZK,\nOld Supplier,,MH\n".encode()
        _, m = self.migrate("SUPPLIERS", "suppliers.csv", content)
        self.assertEqual((m["imported_rows"], m["existing_rows"]), (1, 1))
        jindal = Supplier.objects(organization=self.org, name="Jindal Sheets Depot").first()
        self.assertEqual((jindal.code, jindal.state), ("S-0008", "Maharashtra"))

    def test_customer_payments_name_the_bank_account(self):
        BankAccount(organization=self.org, account_name="HDFC current account", account_type="BANK", bank_name="HDFC", account_number="50200012345678",
                    opening_balance=Decimal("0"), current_balance=Decimal("0"), created_by=self.user).save()
        Customer(organization=self.org, name="Patil Builders", code="C-1", state="Maharashtra").save()
        r = self.c.post("/api/v1/business/direct-invoices/", data=json.dumps({"invoice_number": "INV-101", "invoice_date": "2026-10-28", "customer": {"code": "C-1", "name": "Patil Builders"},
                        "items": [{"sku": "ALM", "name": "Almirah", "unit": "PCS", "quantity": "1", "unit_price": "10000", "tax_rate": "18"}]}), content_type="application/json")
        data = r.json()["data"]
        iid = data.get("invoice", data).get("id") or data.get("id")
        self.c.post(f"/api/v1/invoices/{iid}/issue/", data="{}", content_type="application/json")
        content = ("Invoice No,Amount,Mode,Bank,Date,UTR\nINV-101,\"5,000\",NEFT,5678,2026-11-03,N307260012345\n"
                   "INV-101,1000,GPay,HDFC current account,2026-11-04,UPI431298\n").encode()
        _, m = self.migrate("CUSTOMER_PAYMENTS", "receipts.csv", content)
        self.assertEqual((m["status"], m["imported_rows"]), ("COMPLETED", 2), __import__("apps.migration.models", fromlist=["x"]).MigrationBatch.objects(organization=self.org, migration_type="CUSTOMER_PAYMENTS").first().import_result)
        self.assertEqual(Invoice.objects(id=iid).first().amount_paid, Decimal("6000.00"))


if __name__ == "__main__":
    unittest.main()
