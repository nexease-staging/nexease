"""Register-style reports for the report engine: one row per record, so every part of the business
can be listed, totalled and exported from Reports.

Each register is (title, permission, dated, builder). A builder takes (org, start, end, ctx) and
returns (columns, rows, chart, notes); undated registers ignore the period. ctx carries can_cost.
"""
from collections import defaultdict
from datetime import datetime, time
from decimal import Decimal, InvalidOperation

from mongoengine.connection import get_db

from .models import BusinessRecord

ZERO = Decimal(0)
LIMIT = 20000


def col(key, label, kind="text"):
    return {"key": key, "label": label, "type": kind}


def dec(value):
    try:
        return Decimal(str(value if value not in (None, "") else 0))
    except (InvalidOperation, ValueError):
        return ZERO


def day(value):
    if isinstance(value, datetime):
        return value.date().isoformat()
    return str(value or "")[:10]


def span(start, end):
    return datetime.combine(start, time.min), datetime.combine(end, time.max)


def name_of(ref):
    return getattr(ref, "name", "") or getattr(ref, "account_name", "") or ""


def capped(rows, notes):
    if len(rows) > LIMIT:
        notes.append(f"Showing the first {LIMIT:,} rows. Choose a shorter period, or use Export all data for everything.")
        del rows[LIMIT:]
    return rows


# ---------------------------------------------------------------- payments and notes

def payments(kind):
    def build(org, start, end, ctx):
        from apps.purchasing.models import SupplierPayment
        from apps.sales.models import CustomerPayment
        model, party = (CustomerPayment, "customer") if kind == "received" else (SupplierPayment, "supplier")
        lo, hi = span(start, end)
        rows, notes = [], []
        for p in model.objects(organization=org, payment_date__gte=lo, payment_date__lte=hi).order_by("payment_date", "payment_number"):
            rows.append({"date": day(p.payment_date), "number": p.payment_number, "party": name_of(getattr(p, party)),
                         "method": (p.payment_method or "").replace("_", " ").title(), "account": name_of(p.bank_account),
                         "reference": p.reference_number or "", "amount": dec(p.amount)})
        columns = [col("date", "Date", "date"), col("number", "Payment"), col("party", "Customer" if kind == "received" else "Supplier"),
                   col("method", "Method"), col("account", "Account"), col("reference", "Reference"), col("amount", "Amount", "money")]
        return columns, capped(rows, notes), {"type": "bar", "x": "date", "y": ["amount"], "limit": 31}, notes
    return build


def notes_register(kind):
    def build(org, start, end, ctx):
        from apps.purchasing.models import VendorDebitNote
        from apps.sales.models import CreditNote
        if kind == "credit":
            model, number, when, party = CreditNote, "credit_note_number", "credit_note_date", "customer"
        else:
            model, number, when, party = VendorDebitNote, "debit_note_number", "debit_note_date", "supplier"
        lo, hi = span(start, end)
        rows, notes = [], []
        for n in model.objects(organization=org, **{when + "__gte": lo, when + "__lte": hi}).order_by(when, number):
            rows.append({"date": day(getattr(n, when)), "number": getattr(n, number), "party": name_of(getattr(n, party)),
                         "reason": (n.reason or "").replace("_", " ").capitalize(), "status": (n.status or "").title(),
                         "taxable": dec(n.subtotal) - dec(n.discount_amount), "tax": dec(n.tax_amount), "total": dec(n.total_amount),
                         "remaining": dec(n.remaining_credit)})
        columns = [col("date", "Date", "date"), col("number", "Note"), col("party", "Customer" if kind == "credit" else "Supplier"),
                   col("reason", "Reason"), col("status", "Status"), col("taxable", "Taxable", "money"), col("tax", "GST", "money"),
                   col("total", "Total", "money"), col("remaining", "Not yet adjusted", "money")]
        return columns, capped(rows, notes), None, notes
    return build


# ---------------------------------------------------------------- accounts and banking

def daybook(org, start, end, ctx):
    from apps.finance.models import JournalEntry
    lo, hi = span(start, end)
    rows, notes = [], []
    for j in JournalEntry.objects(organization=org, status__in=["POSTED", "REVERSED"], journal_date__gte=lo, journal_date__lte=hi).order_by("journal_date", "journal_number"):
        for line in j.lines:
            rows.append({"date": day(j.journal_date), "journal": j.journal_number, "source": (j.source_type or "Manual").replace("_", " ").title(),
                         "code": getattr(line.account, "account_code", ""), "account": name_of(line.account),
                         "description": line.description or j.description or "", "debit": dec(line.debit), "credit": dec(line.credit)})
    columns = [col("date", "Date", "date"), col("journal", "Journal"), col("source", "Source"), col("code", "Code"), col("account", "Account"),
               col("description", "Narration"), col("debit", "Debit", "money"), col("credit", "Credit", "money")]
    return columns, capped(rows, notes), None, notes


def bank_transactions(org, start, end, ctx):
    from apps.finance.models import BankTransaction
    lo, hi = span(start, end)
    rows, notes = [], []
    for t in BankTransaction.objects(organization=org, transaction_date__gte=lo, transaction_date__lte=hi).order_by("transaction_date", "transaction_number"):
        amount = dec(t.amount)
        incoming = (t.transaction_type or "").upper() in ("MONEY_IN", "TRANSFER_IN", "OPENING_BALANCE")
        rows.append({"date": day(t.transaction_date), "account": name_of(t.bank_account), "number": t.transaction_number or "",
                     "type": (t.transaction_type or "").replace("_", " ").title(), "description": t.description or "",
                     "reference": t.external_reference or "", "in": amount if incoming else ZERO, "out": ZERO if incoming else amount,
                     "balance": dec(t.balance_after), "reconciled": "Yes" if (t.reconciliation_status or "").upper() == "RECONCILED" else "No"})
    columns = [col("date", "Date", "date"), col("account", "Account"), col("number", "Number"), col("type", "Type"), col("description", "Description"),
               col("reference", "Reference"), col("in", "Money in", "money"), col("out", "Money out", "money"),
               col("balance", "Balance after", "money"), col("reconciled", "Reconciled")]
    return columns, capped(rows, notes), None, notes


def chart_of_accounts(org, start, end, ctx):
    from apps.finance.models import ChartOfAccount
    rows = [{"code": a.account_code, "account": a.account_name, "type": (a.account_type or "").title(), "subtype": (a.account_subtype or "").replace("_", " ").title(),
             "normal": (a.normal_balance or "").title(), "active": "Yes" if a.is_active else "No"}
            for a in ChartOfAccount.objects(organization=org).order_by("account_code")]
    return [col("code", "Code"), col("account", "Account"), col("type", "Type"), col("subtype", "Group"), col("normal", "Normal balance"), col("active", "Active")], rows, None, []


# ---------------------------------------------------------------- stock

def stock_summary(org, start, end, ctx):
    from apps.inventory.models import Inventory
    rows = []
    for entry in Inventory.objects(organization=org):
        p = entry.product
        if not p:
            continue
        qty = dec(entry.quantity)
        row = {"sku": p.sku, "item": p.name, "category": name_of(p.category) or "Uncategorised", "warehouse": name_of(entry.warehouse),
               "unit": p.unit, "qty": qty, "reserved": dec(entry.reserved_quantity)}
        if ctx["can_cost"]:
            row["value"] = qty * dec(p.cost_price)
        rows.append(row)
    rows.sort(key=lambda r: (r["item"], r["warehouse"]))
    columns = [col("sku", "SKU"), col("item", "Item"), col("category", "Category"), col("warehouse", "Warehouse"), col("unit", "Unit"),
               col("qty", "In stock", "qty"), col("reserved", "Reserved", "qty")]
    if ctx["can_cost"]:
        columns.append(col("value", "Value at cost", "money"))
    return columns, rows, None, ["Stock as it is today; the period does not apply."]


def stock_movements(org, start, end, ctx):
    from apps.inventory.models import StockMovement
    lo, hi = span(start, end)
    rows, notes = [], []
    for m in StockMovement.objects(organization=org, created_at__gte=lo, created_at__lte=hi, movement_type__nin=["RESERVATION", "RESERVATION_RELEASE"]).order_by("created_at"):
        qty = dec(m.quantity)
        out = (m.movement_type or "").upper() in ("STOCK_OUT", "TRANSFER_OUT", "ADJUSTMENT_OUT") or dec(m.quantity_after) < dec(m.quantity_before)
        rows.append({"date": day(m.created_at), "item": name_of(m.product), "sku": getattr(m.product, "sku", ""), "warehouse": name_of(m.warehouse),
                     "type": (m.movement_type or "").replace("_", " ").title(), "reference": (m.reference_type or "").replace("_", " ").title(),
                     "in": ZERO if out else abs(qty), "out": abs(qty) if out else ZERO, "after": dec(m.quantity_after), "notes": m.notes or ""})
    columns = [col("date", "Date", "date"), col("sku", "SKU"), col("item", "Item"), col("warehouse", "Warehouse"), col("type", "Movement"),
               col("reference", "Source"), col("in", "In", "qty"), col("out", "Out", "qty"), col("after", "Stock after", "qty"), col("notes", "Notes")]
    return columns, capped(rows, notes), None, notes


# ---------------------------------------------------------------- masters

def customers(org, start, end, ctx):
    from apps.sales.models import Customer, Invoice
    due = defaultdict(Decimal)
    for inv in Invoice.objects(organization=org, status__in=["ISSUED", "PARTIALLY_PAID"]).no_dereference().only("customer", "balance_due"):
        ref = inv._data.get("customer")
        due[getattr(ref, "id", ref)] += dec(inv.balance_due)
    rows = [{"code": c.code, "name": c.name, "gstin": c.gstin or "", "phone": c.phone or "", "email": c.email or "", "city": c.city or "",
             "state": c.state or "", "pincode": c.pincode or "", "address": c.billing_address or "", "active": "Yes" if c.is_active else "No",
             "due": due[c.id]} for c in Customer.objects(organization=org).order_by("name")]
    return [col("code", "Code"), col("name", "Customer"), col("gstin", "GSTIN"), col("phone", "Phone"), col("email", "Email"), col("city", "City"),
            col("state", "State"), col("pincode", "PIN"), col("address", "Billing address"), col("active", "Active"), col("due", "Outstanding", "money")], rows, None, []


def suppliers(org, start, end, ctx):
    from apps.purchasing.models import Supplier, VendorBill
    due = defaultdict(Decimal)
    for bill in VendorBill.objects(organization=org, status__in=["POSTED", "PARTIALLY_PAID"]).no_dereference().only("supplier", "balance_due"):
        ref = bill._data.get("supplier")
        due[getattr(ref, "id", ref)] += dec(bill.balance_due)
    rows = [{"code": s.code, "name": s.name, "gstin": s.gstin or "", "phone": s.phone or "", "email": s.email or "", "city": s.city or "",
             "state": s.state or "", "address": s.address or "", "active": "Yes" if s.is_active else "No", "due": due[s.id]}
            for s in Supplier.objects(organization=org).order_by("name")]
    return [col("code", "Code"), col("name", "Supplier"), col("gstin", "GSTIN"), col("phone", "Phone"), col("email", "Email"), col("city", "City"),
            col("state", "State"), col("address", "Address"), col("active", "Active"), col("due", "Payable", "money")], rows, None, []


def items(org, start, end, ctx):
    from apps.inventory.models import Inventory
    from apps.products.models import Product
    stock = defaultdict(Decimal)
    for entry in Inventory.objects(organization=org).no_dereference().only("product", "quantity"):
        ref = entry._data.get("product")
        stock[getattr(ref, "id", ref)] += dec(entry.quantity)
    rows = []
    for p in Product.objects(organization=org).order_by("name"):
        row = {"sku": p.sku, "name": p.name, "type": (p.item_type or "goods").title(), "category": name_of(p.category), "unit": p.unit,
               "hsn": p.hsn_code or "", "price": dec(p.selling_price), "stock": stock[p.id], "active": "Yes" if p.is_active else "No"}
        if ctx["can_cost"]:
            row["cost"] = dec(p.cost_price)
        rows.append(row)
    columns = [col("sku", "SKU"), col("name", "Item"), col("type", "Type"), col("category", "Category"), col("unit", "Unit"), col("hsn", "HSN / SAC"),
               col("price", "Selling price", "money")]
    if ctx["can_cost"]:
        columns.append(col("cost", "Cost price", "money"))
    columns += [col("stock", "In stock", "qty"), col("active", "Active")]
    for r in rows:
        r.setdefault("cost", ZERO)
    return columns, rows, None, []


# ---------------------------------------------------------------- documents kept as records

def quotations(org, start, end, ctx):
    rows = []
    for q in BusinessRecord.objects(organization=org, kind="quotation"):
        d = q.data
        if not (start.isoformat() <= str(d.get("date", "")) <= end.isoformat()):
            continue
        rows.append({"date": d.get("date"), "number": q.key, "customer": d.get("customer") or "", "valid": d.get("valid_until") or "",
                     "items": len(d.get("items") or []), "status": "Converted" if d.get("invoice_number") or d.get("converted") else "Open",
                     "total": dec(d.get("total"))})
    rows.sort(key=lambda r: (r["date"], r["number"]))
    return [col("date", "Date", "date"), col("number", "Quotation"), col("customer", "Customer"), col("valid", "Valid until", "date"),
            col("items", "Lines", "int"), col("status", "Status"), col("total", "Total", "money")], rows, None, []


def challans(org, start, end, ctx):
    rows = []
    for doc in get_db().nexease_delivery_challans.find({"organization_id": str(org.id), "date": {"$gte": start.isoformat(), "$lte": end.isoformat()}}).sort("number", 1):
        lines = doc.get("items") or []
        value = sum((dec(i.get("value")) for i in lines), ZERO)
        tax = sum((dec(i.get("cgst")) + dec(i.get("sgst")) + dec(i.get("igst")) for i in lines), ZERO)
        rows.append({"date": doc.get("date"), "number": doc.get("number"), "customer": doc.get("customer_name") or "",
                     "reason": (doc.get("reason") or "").replace("_", " ").capitalize(), "vehicle": doc.get("vehicle_number") or "",
                     "invoice": doc.get("invoice_number") or "", "status": (doc.get("status") or "").title(), "value": value, "tax": tax})
    return [col("date", "Date", "date"), col("number", "Challan"), col("customer", "Consignee"), col("reason", "Reason"), col("vehicle", "Vehicle"),
            col("invoice", "Invoice"), col("status", "Status"), col("value", "Taxable value", "money"), col("tax", "GST", "money")], rows, None, []


def eway_bills(org, start, end, ctx):
    lo, hi = span(start, end)
    rows = []
    for b in get_db().nexease_eway_bills.find({"organization_id": str(org.id), "created_at": {"$gte": lo, "$lte": hi}}).sort("created_at", 1):
        rows.append({"date": day(b.get("created_at")), "number": b.get("number") or "", "document": b.get("document") or "",
                     "kind": "Challan" if b.get("kind") == "challan" else "Invoice", "vehicle": b.get("vehicle") or "",
                     "distance": int(b.get("distance") or 0), "valid": b.get("valid_until") or "", "status": (b.get("status") or "").replace("_", " ").capitalize()})
    return [col("date", "Date", "date"), col("number", "E-way bill"), col("document", "Document"), col("kind", "For"), col("vehicle", "Vehicle"),
            col("distance", "Distance (km)", "int"), col("valid", "Valid until"), col("status", "Status")], rows, None, []


def einvoices(org, start, end, ctx):
    from apps.sales.models import Invoice
    lo, hi = span(start, end)
    rows = []
    for inv in Invoice.objects(organization=org, invoice_date__gte=lo, invoice_date__lte=hi, status__in=["ISSUED", "PARTIALLY_PAID", "PAID", "CANCELLED"]).order_by("invoice_date", "invoice_number"):
        if not inv.customer_gstin:
            continue
        e = inv.einvoice or {}
        rows.append({"date": day(inv.invoice_date), "number": inv.invoice_number, "customer": inv.billing_name or name_of(inv.customer),
                     "gstin": inv.customer_gstin, "irn": e.get("irn") or "", "ack": str(e.get("ack_no") or ""), "ack_date": str(e.get("ack_date") or "")[:19],
                     "status": (e.get("status") or "not registered").replace("_", " ").capitalize(), "total": dec(inv.total_amount)})
    return [col("date", "Date", "date"), col("number", "Invoice"), col("customer", "Customer"), col("gstin", "GSTIN"), col("irn", "IRN"),
            col("ack", "Ack no."), col("ack_date", "Ack date"), col("status", "IRN status"), col("total", "Invoice total", "money")], rows, None, []


# ---------------------------------------------------------------- workforce

def _employees(org):
    return {str(e.id): e for e in BusinessRecord.objects(organization=org, kind="employees")}


def employees(org, start, end, ctx):
    rows = []
    for e in sorted(_employees(org).values(), key=lambda e: e.data.get("name", "")):
        d = e.data
        rows.append({"code": d.get("code") or e.key, "name": d.get("name") or "", "type": (d.get("employment_type") or "").replace("_", " ").capitalize(),
                     "designation": d.get("designation") or "", "department": d.get("department") or "", "phone": d.get("phone") or "",
                     "joined": d.get("joining_date") or "", "left": d.get("end_date") or "", "basis": (d.get("basis") or "").capitalize(),
                     "rate": dec(d.get("rate")), "pf": "Yes" if d.get("pf_member") else "No", "esi": "Yes" if d.get("esi_member") else "No",
                     "active": "Yes" if d.get("active") else "No"})
    return [col("code", "Code"), col("name", "Employee"), col("type", "Type"), col("designation", "Designation"), col("department", "Department"),
            col("phone", "Phone"), col("joined", "Joined", "date"), col("left", "Left", "date"), col("basis", "Pay basis"), col("rate", "Rate", "money"),
            col("pf", "PF"), col("esi", "ESI"), col("active", "Active")], rows, None, []


def payroll(org, start, end, ctx):
    rows = []
    months = (start.strftime("%Y-%m"), end.strftime("%Y-%m"))
    for run in BusinessRecord.objects(organization=org, kind="payruns"):
        d = run.data
        if not (months[0] <= str(d.get("month", "")) <= months[1]):
            continue
        for line in d.get("rows") or []:
            res = line.get("result") or {}
            emp = line.get("employee") or {}
            rows.append({"month": d.get("month"), "status": (d.get("status") or "").capitalize(), "employee": emp.get("name") or "",
                         "code": emp.get("code") or "", "gross": dec(res.get("gross")), "pf": dec(res.get("pf")), "esi": dec(res.get("esi")),
                         "deductions": dec(res.get("deductions")), "net": dec(res.get("net")), "cost": dec(res.get("employer_cost"))})
    rows.sort(key=lambda r: (r["month"], r["employee"]))
    return [col("month", "Month"), col("status", "Run status"), col("code", "Code"), col("employee", "Employee"), col("gross", "Gross", "money"),
            col("pf", "PF", "money"), col("esi", "ESI", "money"), col("deductions", "Other deductions", "money"), col("net", "Net pay", "money"),
            col("cost", "Employer cost", "money")], rows, {"type": "bar", "x": "employee", "y": ["net"], "limit": 12}, ["Pay runs whose month falls in the period."]


def advances(org, start, end, ctx):
    staff = _employees(org)
    rows = []
    for a in BusinessRecord.objects(organization=org, kind="advances"):
        d = a.data
        if not (start.isoformat() <= str(d.get("date", "")) <= end.isoformat()):
            continue
        emp = staff.get(d.get("employee_id"))
        amount, recovered = dec(d.get("amount")), dec(d.get("recovered"))
        rows.append({"date": d.get("date"), "employee": emp.data.get("name") if emp else "", "reference": d.get("reference") or "",
                     "mode": d.get("payment_mode") or "", "amount": amount, "recovered": recovered, "balance": amount - recovered, "notes": d.get("notes") or ""})
    rows.sort(key=lambda r: r["date"])
    return [col("date", "Date", "date"), col("employee", "Employee"), col("reference", "Reference"), col("mode", "Mode"), col("amount", "Given", "money"),
            col("recovered", "Recovered", "money"), col("balance", "Still to recover", "money"), col("notes", "Notes")], rows, None, []


def attendance(org, start, end, ctx):
    staff = _employees(org)
    totals = defaultdict(lambda: {"days": 0, "hours": ZERO, "overtime": ZERO})
    for t in BusinessRecord.objects(organization=org, kind="timesheets"):
        d = t.data
        if not (start.isoformat() <= str(d.get("date", "")) <= end.isoformat()):
            continue
        g = totals[d.get("employee_id")]
        g["days"] += 1
        g["hours"] += dec(d.get("hours"))
        g["overtime"] += dec(d.get("overtime_hours"))
    rows = [{"employee": staff[k].data.get("name") if k in staff else "Removed employee", **v} for k, v in totals.items()]
    rows.sort(key=lambda r: r["employee"])
    return [col("employee", "Employee"), col("days", "Days worked", "int"), col("hours", "Hours", "qty"), col("overtime", "Overtime hours", "qty")], rows, None, []


REGISTERS = {
    # id: (title, permission, dated, builder)
    "payments/received": ("Payments received", "customer_payments.read", True, payments("received")),
    "payments/paid": ("Payments made to suppliers", "supplier_payments.read", True, payments("paid")),
    "notes/credit": ("Credit notes", "credit_notes.read", True, notes_register("credit")),
    "notes/debit": ("Debit notes", "vendor_debit_notes.read", True, notes_register("debit")),
    "accounts/daybook": ("Day book", "journal_entries.read", True, daybook),
    "accounts/chart": ("Chart of accounts", "chart_of_accounts.read", False, chart_of_accounts),
    "banking/transactions": ("Bank and cash transactions", "bank_transactions.read", True, bank_transactions),
    "inventory/summary": ("Stock summary", "inventory.read", False, stock_summary),
    "inventory/movements": ("Stock movements", "inventory.read", True, stock_movements),
    "masters/customers": ("Customer list", "customers.read", False, customers),
    "masters/suppliers": ("Supplier list", "suppliers.read", False, suppliers),
    "masters/items": ("Item list", "products.read", False, items),
    "documents/quotations": ("Quotations", "invoices.read", True, quotations),
    "documents/challans": ("Delivery challans", "invoices.read", True, challans),
    "documents/eway-bills": ("E-way bills", "invoices.read", True, eway_bills),
    "documents/einvoices": ("E-invoice (IRN) status", "invoices.read", True, einvoices),
    "workforce/employees": ("Employee list", "payroll.read", False, employees),
    "workforce/payroll": ("Payroll register", "payroll.read", True, payroll),
    "workforce/advances": ("Employee advances", "payroll.read", True, advances),
    "workforce/attendance": ("Attendance summary", "labour.read", True, attendance),
}
