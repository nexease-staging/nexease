"""Banking automation: smart statement import, automatic reconciliation, review queue, rules and
categorised entries that post to the books.

Reconciliation order for every unmatched statement line:
1. an entry already in NexEase (same direction and amount, reference or nearby date)  -> match it
2. an open sales invoice / supplier bill the narration clearly points to                -> record the
   receipt or payment against it and match (only when the narration names the document or party
   and the amount equals the balance due; anything weaker becomes a suggestion to review)
3. a bank rule (yours first, then built-in: bank charges, interest)                     -> book it
4. everything else waits in "To review" with suggestions.
"""
import json
import re
from datetime import datetime, timedelta
from decimal import Decimal

from django.views.decorators.http import require_http_methods

from apps.core.api.decorators import api_login_required
from apps.core.services.api_response_service import APIResponseService as R
from apps.finance.importers.smart_bank_parser import parse as parse_statement
from apps.finance.models import BankAccount, BankStatement, BankTransaction
from apps.finance.services.bank_statement_service import BankStatementService
from apps.finance.services.bank_transaction_service import BankTransactionService
from .books import account, ensure_accounts, post
from .models import BusinessRecord as Record
from .views import permitted

CENT = Decimal("0.01")
MAX_FILE = 5 * 1024 * 1024

# key: (label, direction, transaction type, debit account key, credit account key); BANK means the bank account itself.
CATEGORIES = {
    "bank_charges": ("Bank charges", "OUT", "BANK_CHARGE", "BANK_CHARGES", "BANK"),
    "interest_income": ("Interest received", "IN", "INTEREST", "BANK", "OTHER_INCOME"),
    "other_income": ("Other income", "IN", "OTHER_IN", "BANK", "OTHER_INCOME"),
    "cash_withdrawal": ("Cash withdrawal (to cash in hand)", "OUT", "TRANSFER_OUT", "CASH", "BANK"),
    "cash_deposit": ("Cash deposit (from cash in hand)", "IN", "TRANSFER_IN", "BANK", "CASH"),
    "capital_introduced": ("Owner's capital introduced", "IN", "OTHER_IN", "BANK", "OWNERS_EQUITY"),
    "owner_drawings": ("Owner's drawings", "OUT", "OTHER_OUT", "OWNERS_EQUITY", "BANK"),
    "gst_payment": ("GST / tax payment", "OUT", "OTHER_OUT", "TAX_PAYABLE", "BANK"),
    "salary_payment": ("Salary payment (from payroll)", "OUT", "OTHER_OUT", "SALARY_PAYABLE", "BANK"),
    "exp_fuel": ("Petrol / fuel", "OUT", "OTHER_OUT", "EXP_FUEL", "BANK"),
    "exp_rent": ("Rent", "OUT", "OTHER_OUT", "EXP_RENT", "BANK"),
    "exp_utilities": ("Utilities (power, phone, internet)", "OUT", "OTHER_OUT", "EXP_UTILITIES", "BANK"),
    "exp_travel": ("Travel", "OUT", "OTHER_OUT", "EXP_TRAVEL", "BANK"),
    "exp_office": ("Office supplies", "OUT", "OTHER_OUT", "EXP_OFFICE", "BANK"),
    "exp_repairs": ("Repairs and maintenance", "OUT", "OTHER_OUT", "EXP_REPAIRS", "BANK"),
    "exp_meals": ("Meals and refreshments", "OUT", "OTHER_OUT", "EXP_MEALS", "BANK"),
    "exp_other": ("Other expense", "OUT", "OTHER_OUT", "EXP_OTHER", "BANK"),
}
BUILTIN_RULES = [
    ("Bank charges", "OUT", "bank_charges", r"\b(CHG|CHGS|CHRG|CHARGES?|COMMISSION|SMS ALERT|MIN(IMUM)? BAL|NON MAINT|AMC|DEBIT CARD FEE|ANNUAL FEE|GST ON CHG|SERVICE CHARGE|CHQ BOOK|STAMP DUTY)\b"),
    ("Interest received", "IN", "interest_income", r"\b(INT(EREST)?\.? ?(PD|PAID|CREDIT|CAPITALI[SZ]ED|CR)|CREDIT INTEREST|SB INT|INTEREST)\b"),
]
STOP = {"PVT", "LTD", "LIMITED", "PRIVATE", "THE", "AND", "CO", "COMPANY", "M/S", "MS", "LLP", "INDIA", "ENTERPRISES", "TRADERS", "TRADING", "INDUSTRIES", "SERVICES"}
PREFIXES = re.compile(r"\b(NEFT|RTGS|IMPS|UPI|CR|DR|TO|BY|TRANSFER|TRF|INB|MMT|ACH|NACH|ECS|CLG|CHQ|POS|ATW|ATM|DEP|WDL)\b")


def compact(text):
    return re.sub(r"[^A-Z0-9]", "", str(text or "").upper())


def words(text):
    return set(re.findall(r"[A-Z0-9]{3,}", str(text or "").upper())) - STOP


def money(v):
    return str(Decimal(str(v or 0)).quantize(CENT))


def inr(v):
    """₹1,18,000 style (whole rupees unless there are paise)."""
    d = Decimal(str(v or 0)).quantize(CENT)
    whole, paise = divmod(abs(d), 1)
    s = str(int(whole))
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        head = ",".join([head[max(i - 2, 0):i] for i in range(len(head), 0, -2)][::-1])
        s = head + "," + tail
    return ("-" if d < 0 else "") + "₹" + s + (f".{int(paise * 100):02d}" if paise else "")


def body_of(request):
    try:
        data = json.loads(request.body or b"{}")
    except ValueError:
        raise ValueError("Send a JSON body.")
    if not isinstance(data, dict):
        raise ValueError("Send a JSON object.")
    return data


def direction(line):
    return ("IN", line.credit_amount) if line.credit_amount > 0 else ("OUT", line.debit_amount)


def line_text(line):
    return f"{line.description} {line.external_reference}".upper()


def method_for(text):
    t = text.upper()
    if "UPI" in t:
        return "UPI"
    if re.search(r"\b(CHQ|CHEQUE|CLG)\b", t):
        return "CHEQUE"
    if re.search(r"\b(POS|CARD)\b", t):
        return "CARD"
    return "BANK_TRANSFER"


# ----------------------------------------------------------------------------- documents
def open_documents(org, side):
    if side == "IN":
        from apps.sales.models import Invoice
        for d in Invoice.objects(organization=org, status__in=["ISSUED", "PARTIALLY_PAID"]).only("id", "invoice_number", "customer", "balance_due", "invoice_date", "total_amount"):
            yield {"kind": "invoice", "id": str(d.id), "number": d.invoice_number, "party": d.customer.name if d.customer else "", "balance": Decimal(str(d.balance_due or 0)),
                   "date": d.invoice_date, "total": Decimal(str(d.total_amount or 0))}
    else:
        from apps.purchasing.models import VendorBill
        for d in VendorBill.objects(organization=org, status__in=["POSTED", "PARTIALLY_PAID"]).only("id", "bill_number", "supplier", "supplier_name", "balance_due", "bill_date", "total_amount"):
            yield {"kind": "bill", "id": str(d.id), "number": d.bill_number, "party": d.supplier_name or (d.supplier.name if d.supplier else ""), "balance": Decimal(str(d.balance_due or 0)),
                   "date": d.bill_date, "total": Decimal(str(d.total_amount or 0))}


def document_candidates(org, line, docs=None):
    """Score open invoices (money in) or bills (money out) against a statement line."""
    side, amt = direction(line)
    text = line_text(line)
    flat = compact(text)
    tokens = words(PREFIXES.sub(" ", text))
    out = []
    for d in (docs if docs is not None else open_documents(org, side)):
        if d["balance"] <= 0 or amt > d["balance"]:
            continue
        if d["date"] and line.transaction_date and line.transaction_date < d["date"] - timedelta(days=3):
            continue
        score, why = 0, []
        number = compact(d["number"])
        digits = re.sub(r"^\D*0*", "", number)
        if len(number) >= 4 and number in flat:
            score += 60; why.append(f"{d['number']} is in the narration")
        party = words(d["party"])
        hit = party & tokens
        named = bool(party) and len(hit) >= max(1, round(len(party) * 0.6))
        if named:
            score += 30; why.append(f"{d['party']} is named")
            if not number in flat and digits and len(digits) >= 2 and re.search(rf"(?<!\d){digits}(?!\d)", text):
                score += 25; why.append(f"number {digits} appears")
        if amt == d["balance"]:
            score += 40; why.append("amount equals the balance due")
        elif score:
            score += 10; why.append(f"less than the {inr(d['balance'])} due, so a part payment")
        if score >= 40:
            out.append({**d, "score": score, "reasons": why, "exact": amt == d["balance"], "named": named or len(number) >= 4 and number in flat})
    out.sort(key=lambda x: (-x["score"], x["date"] or datetime.min))
    return out


def sure_document(cands):
    """A document we are confident enough to settle without asking."""
    if not cands:
        return None
    top = cands[0]
    if not (top["exact"] and top["named"]):
        return None
    if len(cands) > 1 and cands[1]["score"] >= top["score"] - 10:
        return None
    return top


# ----------------------------------------------------------------------------- rules
def rules_for(org):
    user_rules = []
    for r in Record.objects(organization=org, kind="bank_rules"):
        d = r.data
        if not d.get("active", True):
            continue
        keys = [k.strip().upper() for k in str(d.get("keywords", "")).split(",") if k.strip()]
        if keys and d.get("category") in CATEGORIES:
            user_rules.append({"id": str(r.id), "name": d.get("name") or ", ".join(keys), "direction": {"in": "IN", "out": "OUT"}.get(d.get("direction"), "ANY"),
                               "category": d["category"], "keywords": keys})
    return user_rules


def match_rule(line, user_rules):
    side, _ = direction(line)
    text = line_text(line)
    for r in user_rules:
        if r["direction"] in ("ANY", side) and CATEGORIES[r["category"]][1] == side and any(k in text for k in r["keywords"]):
            return r
    for name, d, cat, pattern in BUILTIN_RULES:
        if d == side and re.search(pattern, text):
            return {"id": "", "name": name, "direction": d, "category": cat, "keywords": []}
    return None


GUESSES = [("exp_fuel", r"PETROL|DIESEL|FUEL|INDIAN OIL|IOCL|HPCL|BPCL|BHARAT PETROLEUM|HP PAY|SHELL"), ("cash_withdrawal", r"\bATW\b|\bATM\b|CASH WDL|CASH WITHDRAWAL|\bNWD\b"),
           ("exp_utilities", r"MSEDCL|ELECTRICITY|MAHAVITARAN|BSNL|AIRTEL|JIO|VODAFONE|BROADBAND|WATER BILL"), ("gst_payment", r"\bGST\b|CBIC|\bTDS\b|INCOME TAX|\bCBDT\b"),
           ("exp_rent", r"\bRENT\b"), ("exp_travel", r"IRCTC|UBER|\bOLA\b|MAKEMYTRIP|AIRLINE|FASTAG"), ("cash_deposit", r"CASH DEP|BY CASH|CASH DEPOSIT")]


def guess(line):
    t = line_text(line)
    side, _ = direction(line)
    for key, pattern in GUESSES:
        m = re.search(pattern, t)
        if CATEGORIES[key][1] == side and m:
            return key, m.group(0)
    return ("other_income" if side == "IN" else "exp_other"), ""


def guess_category(line):
    return guess(line)[0]


def keyword_for(line):
    """A short, stable keyword for "remember this" rules: the merchant or party name, not ids or card numbers."""
    hit = guess(line)[1]
    if hit:
        return hit.strip()
    text = re.sub(r"\b[A-Z]{4}0[A-Z0-9]{6}\b", " ", line.description.upper())  # IFSC codes
    text = PREFIXES.sub(" ", text)
    clean = [w for w in re.findall(r"[A-Z][A-Z&.]+", text) if len(w) >= 3 and w not in STOP and "XX" not in w and not re.search(r"\d", w)
             and w not in {"PART", "PAYMENT", "REFUND", "DEPOSIT", "INV", "BILL", "PUNE", "MUMBAI", "INCL", "FOR"}]
    return " ".join(clean[:2]) if clean else line.description[:20].upper()


# ----------------------------------------------------------------------------- posting
def cash_account(org):
    return BankAccount.objects(organization=org, account_type="CASH", is_active=True).first()


def book_line(user, org, statement, line, category, note="", rule=None):
    """Create the bank entry for a statement line, post its journal and match it."""
    label, side, ttype, dr, cr = CATEGORIES[category]
    line_side, amt = direction(line)
    if side != line_side:
        raise ValueError(f"{label} is for money {'received' if side == 'IN' else 'paid'}; this line is money {'received' if line_side == 'IN' else 'paid'}.")
    ensure_accounts(org, user)
    reference = f"{statement.statement_number}:{line.line_number}"
    description = (note or line.description)[:900]
    txn = BankTransaction.objects(organization=org, bank_account=statement.bank_account, reference_type="BANK_STATEMENT_LINE", reference_id=reference).first()
    if not txn:
        txn = BankTransactionService.create_transaction(user=user, organization=org, bank_account=statement.bank_account, transaction_type=ttype, amount=amt,
                                                        transaction_date=line.transaction_date, reference_type="BANK_STATEMENT_LINE", reference_id=reference,
                                                        external_reference=line.external_reference, description=f"{label}: {description}",
                                                        permission_code="bank_transfers.post" if ttype.startswith("TRANSFER") else "bank_transactions.create")
    if category in ("cash_withdrawal", "cash_deposit"):
        cash = cash_account(org)
        if cash and not BankTransaction.objects(organization=org, bank_account=cash, reference_type="BANK_STATEMENT_LINE", reference_id=reference).first():
            BankTransactionService.create_transaction(user=user, organization=org, bank_account=cash, transaction_type="TRANSFER_IN" if category == "cash_withdrawal" else "TRANSFER_OUT",
                                                      amount=amt, transaction_date=line.transaction_date, reference_type="BANK_STATEMENT_LINE", reference_id=reference,
                                                      description=f"{label}: {description}", permission_code="bank_transfers.post")
    post(org, user, "BANK_TRANSACTION", "line:" + reference, line.transaction_date, f"{label}: {description}"[:500],
         [(account(org, dr), amt, 0), (account(org, cr), 0, amt)])
    BankStatementService.apply_match(user=user, organization=org, statement=statement, line=line, transaction=txn)
    if rule and rule.get("id"):
        r = Record.objects(id=rule["id"], organization=org).first()
        if r:
            try:
                count = int(Decimal(str(r.data.get("times_applied") or 0)))
            except ArithmeticError:
                count = 0
            Record.objects(id=r.id).update_one(set__data__times_applied=str(count + 1))
    return txn


def settle_document(user, org, statement, line, doc_kind, doc_id):
    """Record a customer receipt or supplier payment for a line and match the bank entry it creates."""
    side, amt = direction(line)
    payload = {"amount": money(amt), "payment_method": method_for(line_text(line)), "bank_account_id": str(statement.bank_account.id),
               "payment_date": line.transaction_date.date().isoformat(), "reference_number": (line.external_reference or line.description)[:90],
               "notes": "Recorded from bank statement " + statement.statement_number}
    if doc_kind == "invoice":
        if side != "IN":
            raise ValueError("Only money received can settle an invoice.")
        from apps.sales.services.invoice_api_service import InvoiceAPIService
        result = InvoiceAPIService.record_payment(user=user, organization=org, invoice_id=doc_id, payload=payload)
        ref_type = "CUSTOMER_PAYMENT"
    elif doc_kind == "bill":
        if side != "OUT":
            raise ValueError("Only money paid can settle a supplier bill.")
        from apps.purchasing.services.vendor_bill_api_service import VendorBillAPIService
        result = VendorBillAPIService.record_payment(user=user, organization=org, bill_id=doc_id, payload=payload)
        ref_type = "SUPPLIER_PAYMENT"
    else:
        raise ValueError("Choose an invoice or a bill.")
    payment = result["payment"]
    txn = BankTransaction.objects(organization=org, bank_account=statement.bank_account, reference_type=ref_type, reference_id=payment.payment_number).first()
    if not txn:
        raise ValueError("The payment was recorded but its bank entry was not found. Match it from the review list.")
    statement.reload()
    fresh = next(l for l in statement.lines if l.line_number == line.line_number)
    BankStatementService.apply_match(user=user, organization=org, statement=statement, line=fresh, transaction=txn)
    return payment


def find_line(statement, number):
    line = next((l for l in statement.lines if l.line_number == str(number)), None)
    if not line:
        raise ValueError("Statement line not found.")
    return line


# ----------------------------------------------------------------------------- engine
def reconcile(user, org, statement):
    """Run every unmatched line of a statement through the automation. Returns a summary."""
    summary = {"matched": 0, "receipts": 0, "payments": 0, "rules": 0, "review": 0, "errors": [], "lines": []}
    user_rules = rules_for(org)
    docs = {"IN": list(open_documents(org, "IN")), "OUT": list(open_documents(org, "OUT"))}
    for number in [l.line_number for l in statement.lines if l.match_status == "UNMATCHED"]:
        statement.reload()
        line = find_line(statement, number)
        if line.match_status != "UNMATCHED":
            continue
        outcome, detail = "review", ""
        try:
            found = BankStatementService.find_match_candidate(user=user, organization=org, statement=statement, line=line)
            if found.get("transaction") is not None:
                BankStatementService.apply_match(user=user, organization=org, statement=statement, line=line, transaction=found["transaction"])
                outcome, detail = "matched", found["transaction"].description or found["transaction"].transaction_number
            else:
                side, _ = direction(line)
                doc = sure_document(document_candidates(org, line, docs[side]))
                rule = None if doc else match_rule(line, user_rules)
                if doc:
                    payment = settle_document(user, org, statement, line, doc["kind"], doc["id"])
                    outcome = "receipts" if doc["kind"] == "invoice" else "payments"
                    detail = f"{payment.payment_number} against {doc['number']} ({doc['party']})"
                    doc["balance"] -= direction(line)[1]
                elif rule:
                    book_line(user, org, statement, line, rule["category"], rule=rule)
                    outcome, detail = "rules", f"{CATEGORIES[rule['category']][0]} (rule: {rule['name']})"
        except (ValueError, PermissionError, LookupError) as exc:
            summary["errors"].append({"line_number": number, "message": str(exc)})
            outcome, detail = "review", str(exc)
        summary[outcome] += 1
        summary["lines"].append({"line_number": number, "outcome": outcome, "detail": detail})
    statement.reload()
    BankStatementService.update_statement_reconciliation_status(statement=statement)
    return summary


def serialise_line(statement, line, docs=None, user_rules=None, txn_candidates=True):
    side, amt = direction(line)
    row = {"statement_id": str(statement.id), "statement_number": statement.statement_number, "bank_account_id": str(statement.bank_account.id),
           "line_number": line.line_number, "date": line.transaction_date.date().isoformat(), "description": line.description, "reference": line.external_reference,
           "direction": side, "amount": money(amt), "status": line.match_status}
    if line.match_status != "UNMATCHED":
        if line.matched_transaction:
            row["matched"] = {"id": str(line.matched_transaction.id), "description": line.matched_transaction.description, "number": line.matched_transaction.transaction_number}
        return row
    cands = document_candidates(statement.organization, line, docs)
    row["documents"] = [{"kind": c["kind"], "id": c["id"], "number": c["number"], "party": c["party"], "balance": money(c["balance"]), "score": c["score"],
                         "reasons": c["reasons"], "part": not c["exact"]} for c in cands[:3]]
    if txn_candidates:
        types = {"IN": ["MONEY_IN", "TRANSFER_IN", "INTEREST", "OTHER_IN"], "OUT": ["MONEY_OUT", "TRANSFER_OUT", "BANK_CHARGE", "OTHER_OUT"]}[side]
        near = BankTransaction.objects(organization=statement.organization, bank_account=statement.bank_account, reconciliation_status="UNRECONCILED", amount=amt,
                                       transaction_type__in=types, transaction_date__gte=line.transaction_date - timedelta(days=10),
                                       transaction_date__lte=line.transaction_date + timedelta(days=10)).limit(3)
        row["entries"] = [{"id": str(t.id), "number": t.transaction_number, "date": t.transaction_date.date().isoformat(), "description": t.description} for t in near]
    rule = match_rule(line, user_rules or [])
    row["category"] = rule["category"] if rule else guess_category(line)
    row["keyword"] = keyword_for(line)
    return row


def account_summary(org, acct):
    last = BankStatement.objects(organization=org, bank_account=acct, status__ne="CANCELLED").order_by("-statement_end_date").first()
    review = sum(1 for s in BankStatement.objects(organization=org, bank_account=acct, status__ne="CANCELLED").only("lines") for l in s.lines if l.match_status == "UNMATCHED")
    unreconciled = BankTransaction.objects(organization=org, bank_account=acct, reconciliation_status="UNRECONCILED", transaction_type__ne="OPENING_BALANCE").count()
    book = Decimal(str(acct.current_balance or 0))
    data = {"id": str(acct.id), "name": acct.account_name, "type": acct.account_type, "bank": acct.bank_name, "number_last4": (acct.account_number or "")[-4:],
            "book_balance": money(book), "to_review": review, "unreconciled_entries": unreconciled, "statement": None}
    if last:
        upto = last.statement_end_date
        # Book balance on the statement end date, to compare like with like.
        later = BankTransaction.objects(organization=org, bank_account=acct, transaction_date__gte=upto.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1))
        net_later = sum((t.amount if t.transaction_type in ("MONEY_IN", "TRANSFER_IN", "INTEREST", "OTHER_IN", "OPENING_BALANCE") else -t.amount for t in later), Decimal(0))
        book_then = book - net_later
        statements = list(BankStatement.objects(organization=org, bank_account=acct, status__ne="CANCELLED", statement_end_date__lte=upto))
        first_day = min(x.statement_start_date for x in statements)
        net = lambda l: l.credit_amount - l.debit_amount
        waiting = sum((net(l) for x in statements for l in x.lines if l.match_status == "UNMATCHED"), Decimal(0))
        ignored = sum((net(l) for x in statements for l in x.lines if l.match_status == "IGNORED"), Decimal(0))
        sign = lambda t: t.amount if t.transaction_type in ("MONEY_IN", "TRANSFER_IN", "INTEREST", "OTHER_IN") else -t.amount
        pending = BankTransaction.objects(organization=org, bank_account=acct, reconciliation_status="UNRECONCILED", transaction_type__ne="OPENING_BALANCE",
                                          transaction_date__gte=first_day, transaction_date__lt=upto.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1))
        not_in_bank = sum((sign(t) for t in pending), Decimal(0))
        difference = Decimal(str(last.closing_balance)) - book_then
        data["statement"] = {"id": str(last.id), "number": last.statement_number, "end_date": upto.date().isoformat(), "closing_balance": money(last.closing_balance),
                             "book_balance_then": money(book_then), "difference": money(difference), "status": last.status,
                             # Bank reconciliation statement: why bank and books differ on the statement date.
                             "waiting_net": money(waiting), "ignored_net": money(ignored), "not_in_bank_net": money(not_in_bank), "not_in_bank_count": pending.count(),
                             "unexplained": money(difference - waiting - ignored + not_in_bank)}
    return data


# ----------------------------------------------------------------------------- views
def guard(request, code):
    if not permitted(request, code):
        return R.forbidden(message="Permission denied.", request=request)
    return None


@api_login_required
@require_http_methods(["GET"])
def summary(request):
    if (denied := guard(request, "bank_accounts.read")):
        return denied
    org = request.api_organization
    accounts = [account_summary(org, a) for a in BankAccount.objects(organization=org, is_active=True).order_by("account_name")]
    today = datetime.utcnow()
    month_start = today.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    month = BankTransaction.objects(organization=org, transaction_date__gte=month_start, transaction_type__nin=["OPENING_BALANCE", "TRANSFER_IN", "TRANSFER_OUT"])
    money_in = sum((t.amount for t in month if t.transaction_type in ("MONEY_IN", "INTEREST", "OTHER_IN")), Decimal(0))
    money_out = sum((t.amount for t in month if t.transaction_type in ("MONEY_OUT", "BANK_CHARGE", "OTHER_OUT")), Decimal(0))
    statements = [{"id": str(s.id), "number": s.statement_number, "account": s.bank_account.account_name, "account_id": str(s.bank_account.id),
                   "start": s.statement_start_date.date().isoformat(), "end": s.statement_end_date.date().isoformat(), "status": s.status,
                   "lines": len(s.lines), "matched": sum(1 for l in s.lines if l.match_status != "UNMATCHED"), "file": s.source_filename,
                   "closing_balance": money(s.closing_balance)}
                  for s in BankStatement.objects(organization=org, status__ne="CANCELLED").order_by("-created_at").limit(12)]
    return R.success(data={"accounts": accounts, "total_balance": money(sum((Decimal(a["book_balance"]) for a in accounts), Decimal(0))),
                           "to_review": sum(a["to_review"] for a in accounts), "month": {"in": money(money_in), "out": money(money_out)},
                           "statements": statements, "categories": [{"key": k, "label": v[0], "direction": v[1]} for k, v in CATEGORIES.items()]},
                     request=request)


@api_login_required
@require_http_methods(["POST"])
def import_statement(request):
    if (denied := guard(request, "bank_statements.create")):
        return denied
    org, user = request.api_organization, request.api_user
    try:
        upload = request.FILES.get("file")
        if not upload:
            raise ValueError("Choose the statement file.")
        if upload.size > MAX_FILE:
            raise ValueError("The file is larger than 5 MB. Download a shorter period.")
        acct = BankAccount.objects(organization=org, id=request.POST.get("bank_account_id"), is_active=True).first() if request.POST.get("bank_account_id") else None
        if not acct:
            raise ValueError("Choose the bank account this statement belongs to.")
        parsed = parse_statement(upload.name, upload.read())
        lines = parsed["lines"]
        # Skip lines already imported in an earlier statement of this account (overlapping downloads).
        seen = set()
        for s in BankStatement.objects(organization=org, bank_account=acct, status__ne="CANCELLED").only("lines"):
            for l in s.lines:
                seen.add((l.transaction_date.date(), l.debit_amount, l.credit_amount, compact(l.external_reference) or compact(l.description)[:40]))
        fresh = [l for l in lines if (l["transaction_date"].date(), l["debit_amount"], l["credit_amount"], compact(l["external_reference"]) or compact(l["description"])[:40]) not in seen]
        skipped = len(lines) - len(fresh)
        if not fresh:
            raise ValueError(f"All {len(lines)} lines in this file were imported before. Nothing new to add.")
        kept_idx = [i for i, l in enumerate(lines) if l in fresh]
        if kept_idx != list(range(kept_idx[0], kept_idx[-1] + 1)):
            raise ValueError("Some lines in the middle of this file were imported before. Download the statement starting after your last import.")
        for n, l in enumerate(fresh, 1):
            l["line_number"] = str(n)
        if parsed["has_balance"]:
            first = fresh[0]
            opening = first["running_balance"] - first["credit_amount"] + first["debit_amount"]
            closing = fresh[-1]["running_balance"]
        else:
            raw = request.POST.get("opening_balance")
            prev = BankStatement.objects(organization=org, bank_account=acct, status__ne="CANCELLED").order_by("-statement_end_date").first()
            if raw not in (None, ""):
                opening = Decimal(str(raw))
            elif prev:
                opening = Decimal(str(prev.closing_balance))
            else:
                raise ValueError("This file has no balance column. Enter the opening balance shown on the statement.")
            closing = opening + sum((l["credit_amount"] for l in fresh), Decimal(0)) - sum((l["debit_amount"] for l in fresh), Decimal(0))
        statement = BankStatementService.create_statement(
            user=user, organization=org, bank_account=acct, statement_start_date=min(l["transaction_date"] for l in fresh),
            statement_end_date=max(l["transaction_date"] for l in fresh), opening_balance=opening, closing_balance=closing,
            raw_lines=fresh, source_type="XLSX" if upload.name.lower().endswith(".xlsx") else "CSV", source_filename=upload.name[:255])
        result = {"statement_id": str(statement.id), "statement_number": statement.statement_number, "lines": len(fresh), "duplicates_skipped": skipped,
                  "opening_balance": money(opening), "closing_balance": money(closing), "start": statement.statement_start_date.date().isoformat(),
                  "end": statement.statement_end_date.date().isoformat()}
        if request.POST.get("auto_reconcile", "true") != "false" and permitted(request, "bank_statements.reconcile"):
            result["reconcile"] = reconcile(user, org, statement)
    except PermissionError as exc:
        return R.forbidden(message=str(exc), request=request)
    except (ValueError, TypeError, ArithmeticError) as exc:
        return R.validation_error(message=str(exc), request=request)
    return R.success(data=result, message="Statement imported.", request=request)


@api_login_required
@require_http_methods(["POST"])
def reconcile_statement(request, statement_id):
    if (denied := guard(request, "bank_statements.reconcile")):
        return denied
    statement = BankStatement.objects(organization=request.api_organization, id=statement_id, status__ne="CANCELLED").first()
    if not statement:
        return R.not_found(message="Statement not found.", request=request)
    try:
        return R.success(data=reconcile(request.api_user, request.api_organization, statement), request=request)
    except (ValueError, PermissionError) as exc:
        return R.validation_error(message=str(exc), request=request)


@api_login_required
@require_http_methods(["GET"])
def review(request):
    if (denied := guard(request, "bank_statements.read")):
        return denied
    org = request.api_organization
    q = BankStatement.objects(organization=org, status__in=["IMPORTED", "PARTIALLY_RECONCILED"])
    if request.GET.get("bank_account_id"):
        q = q.filter(bank_account=request.GET["bank_account_id"])
    docs = {"IN": list(open_documents(org, "IN")), "OUT": list(open_documents(org, "OUT"))}
    user_rules = rules_for(org)
    rows = []
    for s in q.order_by("statement_start_date"):
        for l in s.lines:
            if l.match_status == "UNMATCHED":
                rows.append(serialise_line(s, l, docs[direction(l)[0]], user_rules))
    rows.sort(key=lambda r: r["date"])
    return R.success(data={"lines": rows[:300], "total": len(rows)}, request=request)


@api_login_required
@require_http_methods(["GET"])
def statement_lines(request, statement_id):
    if (denied := guard(request, "bank_statements.read")):
        return denied
    s = BankStatement.objects(organization=request.api_organization, id=statement_id).first()
    if not s:
        return R.not_found(message="Statement not found.", request=request)
    org = request.api_organization
    docs = {"IN": list(open_documents(org, "IN")), "OUT": list(open_documents(org, "OUT"))}
    rules = rules_for(org)
    return R.success(data={"statement": {"id": str(s.id), "number": s.statement_number, "account": s.bank_account.account_name, "start": s.statement_start_date.date().isoformat(),
                                         "end": s.statement_end_date.date().isoformat(), "opening_balance": money(s.opening_balance), "closing_balance": money(s.closing_balance),
                                         "status": s.status, "file": s.source_filename},
                           "lines": [serialise_line(s, l, docs[direction(l)[0]], rules, txn_candidates=False) for l in s.lines]}, request=request)


@api_login_required
@require_http_methods(["POST"])
def line_action(request):
    """One click on a review line: receipt/payment against a document, match an entry, categorise, or ignore."""
    if (denied := guard(request, "bank_statements.reconcile")):
        return denied
    org, user = request.api_organization, request.api_user
    try:
        b = body_of(request)
        statement = BankStatement.objects(organization=org, id=b.get("statement_id"), status__ne="CANCELLED").first()
        if not statement:
            raise LookupError("Statement not found.")
        line = find_line(statement, b.get("line_number"))
        if line.match_status != "UNMATCHED":
            raise ValueError("This line is already handled. Refresh the list.")
        action = b.get("action")
        message = ""
        if action == "document":
            payment = settle_document(user, org, statement, line, b.get("document_kind"), str(b.get("document_id") or ""))
            message = f"{'Receipt' if b.get('document_kind') == 'invoice' else 'Payment'} {payment.payment_number} recorded and matched."
        elif action == "match":
            txn = BankTransaction.objects(organization=org, id=b.get("transaction_id")).first()
            if not txn:
                raise LookupError("Entry not found.")
            BankStatementService.apply_match(user=user, organization=org, statement=statement, line=line, transaction=txn)
            message = f"Matched to {txn.transaction_number}."
        elif action == "categorise":
            category = b.get("category")
            if category not in CATEGORIES:
                raise ValueError("Choose a category.")
            book_line(user, org, statement, line, category, note=str(b.get("note") or "")[:300])
            message = f"Booked as {CATEGORIES[category][0]}."
            keyword = str(b.get("keyword") or "").strip().upper()[:80]
            if b.get("remember") and keyword:
                from .views import key_for, validate
                data = validate("bank_rules", {"name": f"{CATEGORIES[category][0]}: {keyword}", "keywords": keyword, "direction": CATEGORIES[category][1].lower(),
                                               "category": category, "active": True}, org)
                Record(organization=org, kind="bank_rules", key=key_for("bank_rules", data), data=data, created_by=user).save()
                message += f" Future lines containing “{keyword}” will be booked the same way."
                # Apply the new rule to other waiting lines straight away.
                applied = 0
                rule = rules_for(org)
                for s in BankStatement.objects(organization=org, bank_account=statement.bank_account, status__in=["IMPORTED", "PARTIALLY_RECONCILED"]):
                    for other in list(s.lines):
                        if other.match_status == "UNMATCHED" and keyword in line_text(other):
                            r = match_rule(other, rule)
                            if r and r["category"] == category:
                                s.reload()
                                book_line(user, org, s, find_line(s, other.line_number), category, rule=r)
                                applied += 1
                if applied:
                    message += f" {applied} more waiting {'line was' if applied == 1 else 'lines were'} booked."
        elif action == "ignore":
            BankStatementService.ignore_statement_line(user=user, organization=org, statement=statement, line=line)
            message = "Line ignored. It will not affect your books."
        else:
            raise ValueError("Unknown action.")
        statement.reload()
        BankStatementService.update_statement_reconciliation_status(statement=statement)
    except LookupError as exc:
        return R.not_found(message=str(exc), request=request)
    except PermissionError as exc:
        return R.forbidden(message=str(exc), request=request)
    except (ValueError, TypeError) as exc:
        return R.validation_error(message=getattr(exc, "message", None) or str(exc), request=request)
    except Exception as exc:  # validation errors from payment services carry details
        details = getattr(exc, "details", None) or {}
        text = next((m[0] for m in details.values() if isinstance(m, list) and m), None) or getattr(exc, "message", None) or str(exc)
        return R.validation_error(message=str(text), request=request)
    return R.success(data={"message": message}, message=message, request=request)


@api_login_required
@require_http_methods(["POST"])
def entry(request):
    """Record money in/out with a category, so it reaches the books (not just the bank register)."""
    if (denied := guard(request, "bank_transactions.create")):
        return denied
    org, user = request.api_organization, request.api_user
    try:
        b = body_of(request)
        acct = BankAccount.objects(organization=org, id=b.get("bank_account_id"), is_active=True).first()
        if not acct:
            raise ValueError("Choose an account.")
        category = b.get("category")
        if category not in CATEGORIES or category in ("cash_withdrawal", "cash_deposit"):
            raise ValueError("Choose a category. Use Transfer for moving money between your own accounts.")
        label, side, ttype, dr, cr = CATEGORIES[category]
        amt = Decimal(str(b.get("amount") or "0"))
        if amt <= 0 or amt != amt.quantize(CENT):
            raise ValueError("Enter an amount greater than zero, with at most two decimals.")
        when = datetime.fromisoformat(str(b.get("date") or ""))
        description = str(b.get("description") or "").strip()[:500] or label
        ensure_accounts(org, user)
        if acct.account_type == "CASH":
            dr, cr = ("CASH" if dr == "BANK" else dr), ("CASH" if cr == "BANK" else cr)
        txn = BankTransactionService.create_transaction(user=user, organization=org, bank_account=acct, transaction_type=ttype, amount=amt, transaction_date=when,
                                                        external_reference=str(b.get("reference") or "")[:150], description=f"{label}: {description}")
        post(org, user, "BANK_TRANSACTION", "entry:" + str(txn.id), when, f"{label}: {description}"[:500], [(account(org, dr), amt, 0), (account(org, cr), 0, amt)])
    except PermissionError as exc:
        return R.forbidden(message=str(exc), request=request)
    except (ValueError, TypeError, ArithmeticError) as exc:
        return R.validation_error(message=str(exc), request=request)
    return R.success(data={"id": str(txn.id), "number": txn.transaction_number}, message=f"{label} of ₹{money(amt)} recorded.", request=request)
