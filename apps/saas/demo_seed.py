"""Builds the public demo business: Ramesh Steel Furniture, a steel-furniture maker in Pune.

Everything after the masters is entered through the real API, so ledgers, stock,
outstanding and reports come out exactly as they would for a customer. Dates are
relative to the day the command runs, so dashboards always look current.
"""
import json
import secrets
from datetime import date, datetime, timedelta
from decimal import Decimal

from bson import ObjectId
from django.conf import settings
from mongoengine.connection import get_db

from apps.saas.demo import demo_email, seeding

STATE = "nexease_demo_state"
NAME = "Ramesh Steel Furniture (Demo)"


class DemoSeedError(Exception):
    pass


# ---------------------------------------------------------------- reset

def current_demo_org_id():
    row = get_db()[STATE].find_one({"_id": "demo"})
    return row.get("organization_id") if row else None


def purge(stdout=None):
    """Delete the previous demo business. Only the organization recorded as the demo is touched."""
    from apps.accounts.models import User
    db = get_db()
    sid = current_demo_org_id()
    holder = User.objects(email=demo_email()).first()
    if holder and str(holder.organization.id) != sid:
        raise DemoSeedError(f"{demo_email()} belongs to a business that is not the demo. Nothing was deleted.")
    if not sid:
        return 0
    oid = ObjectId(sid)
    removed = 0
    for name in db.list_collection_names():
        if name.startswith("system.") or name == STATE:
            continue
        query = {"$or": [{"organization": oid}, {"organization": sid}, {"organization_id": sid}, {"organization_id": oid}]}
        removed += db[name].delete_many(query).deleted_count
    removed += db.saas_memberships.delete_many({"_id": sid}).deleted_count
    removed += db.organizations.delete_many({"_id": oid}).deleted_count
    db[STATE].delete_one({"_id": "demo"})
    if stdout:
        stdout.write(f"Removed the previous demo business ({removed} records).")
    return removed


# ---------------------------------------------------------------- build

def _host():
    for h in getattr(settings, "ALLOWED_HOSTS", []) or []:
        h = h.lstrip(".")
        if h and h != "*":
            return h
    return "testserver"


class _Api:
    def __init__(self, log):
        from django.test import Client
        self.c = Client(SERVER_NAME=_host())
        self.log = log
        self.failed = []

    def call(self, method, url, body=None, required=False):
        fn = getattr(self.c, method)
        kw = {"secure": True}
        if body is not None:
            kw.update(data=json.dumps(body), content_type="application/json")
        r = fn("/api/v1" + url, **kw)
        try:
            d = r.json()
        except ValueError:
            d = {}
        if r.status_code >= 300:
            msg = f"{method.upper()} {url} -> {r.status_code} {json.dumps(d)[:300]}"
            if required:
                raise DemoSeedError(msg)
            self.failed.append(msg)
            self.log(msg)
            return None
        return d.get("data", d)

    def post(self, url, body, required=False):
        return self.call("post", url, body, required)

    def get(self, url):
        return self.call("get", url)


def build(stdout=None):
    log = (lambda m: stdout.write(m)) if stdout else (lambda m: None)
    from apps.accounts.models import User
    from apps.authorization.models import Permission, Role
    from apps.authorization.roles import ROLE_CATALOG
    from apps.organizations.models import Organization
    from apps.saas.entitlements import seed as seed_plans
    from apps.saas.models import Membership, Plan

    if User.objects(email=demo_email()).first():
        raise DemoSeedError("Run purge first: the demo user already exists.")
    seed_plans()
    admin = ROLE_CATALOG["admin"]
    perms = {p.code: p for p in Permission.objects(code__in=admin["permissions"], is_active=True)}
    missing = set(admin["permissions"]) - set(perms)
    if missing:
        raise DemoSeedError("Permissions are not seeded yet. Run seed_permissions and seed_roles first.")

    org = Organization(name=NAME, business_scope="mixed", email=demo_email(), phone="9209753378",
                       address="Plot 14, MIDC Bhosari, Pune 411026", country="India", currency="INR",
                       timezone="Asia/Kolkata", is_active=True).save(force_insert=True)
    get_db()[STATE].replace_one({"_id": "demo"}, {"_id": "demo", "organization_id": str(org.id),
                                                  "built_at": datetime.utcnow()}, upsert=True)
    role = Role(organization=org, name=admin["name"], description=admin["description"], is_system=bool(admin["is_system"]),
                permissions=[perms[c] for c in admin["permissions"]], is_active=True).save(force_insert=True)
    user = User(organization=org, role=role, email=demo_email(), first_name="Ramesh", last_name="Sharma", is_active=True)
    user.set_password(secrets.token_urlsafe(32))  # nobody signs in with a password; the demo button opens it
    user.save(force_insert=True)
    pro = Plan.objects.get(code="pro")
    now = datetime.utcnow()
    Membership(organization_id=str(org.id), plan="pro", status="active", start=now - timedelta(days=1),
               end=datetime(2099, 12, 31), limits=dict(pro.limits), features=list(pro.features)).save()

    with seeding():
        api = _Api(log)
        api.post("/auth/demo/", {}, required=True)
        _fill(org, user, api)
    log(f"Demo business ready: {NAME}. {len(api.failed)} optional steps skipped.")
    return {"organization": org, "user": user, "skipped": api.failed}


def _fill(org, user, api):
    from apps.business.books import ensure_accounts
    from apps.finance.models import BankAccount
    from apps.inventory.models import Inventory, Warehouse
    from apps.products.models import Category, Product
    from apps.purchasing.models import Supplier
    from apps.sales.models import Customer

    today = date.today()
    day = lambda n: (today - timedelta(days=n)).isoformat()
    ensure_accounts(org, user)
    api.post("/business/records/gst_settings/", {"data": {
        "gstin": "27AAKCR4321M1Z9", "state_code": "27", "registration": "regular", "frequency": "monthly",
        "legal_name": "Ramesh Steel Furniture"}})

    hdfc = BankAccount(organization=org, account_name="HDFC current account", account_type="BANK", bank_name="HDFC Bank",
                       account_number="50200012345678", opening_balance=Decimal("350000"), current_balance=Decimal("350000"),
                       created_by=user).save()
    BankAccount(organization=org, account_name="Cash in hand", account_type="CASH", opening_balance=Decimal("42000"),
                current_balance=Decimal("42000"), created_by=user).save()
    bank = str(hdfc.id)

    # Masters
    furn = Category(organization=org, name="Steel furniture").save()
    office = Category(organization=org, name="Office furniture").save()
    raw = Category(organization=org, name="Raw material").save()
    main = Warehouse(organization=org, code="MAIN", name="Main godown, Bhosari").save()
    show = Warehouse(organization=org, code="SHOW", name="Showroom, Kothrud").save()
    items = [
        ("ALM-6FT", "Steel almirah 6 ft", "PCS", 15800, 24500, furn, "9403", 18, 6),
        ("ALM-4FT", "Steel almirah 4 ft", "PCS", 11200, 17500, furn, "9403", 14, 4),
        ("RACK-63", "Slotted rack 6x3", "PCS", 1900, 3000, furn, "9403", 130, 12),
        ("LOCK-4D", "Locker cabinet 4 door", "PCS", 9800, 15200, office, "9403", 7, 2),
        ("FILE-4", "Filing cabinet 4 drawer", "PCS", 7400, 11800, office, "9403", 9, 3),
        ("TBL-OFF", "Office table 5x2.5", "PCS", 5600, 8900, office, "9403", 11, 5),
        ("COT-S", "Steel cot single", "PCS", 5400, 8500, furn, "9403", 20, 3),
        ("CRCA-08", "CRCA sheet 0.8 mm", "SHEET", 1150, 0, raw, "7209", 120, 0),
        ("ANGLE-25", "MS angle 25 mm", "KG", 64, 0, raw, "7216", 900, 0),
        ("HINGE-H", "Heavy hinge", "PCS", 5, 0, raw, "8302", 600, 0),
        ("PAINT-PC", "Powder coat paint", "KG", 310, 0, raw, "3208", 85, 0),
    ]
    for sku, name, unit, cost, price, cat, hsn, q_main, q_show in items:
        p = Product(organization=org, category=cat, sku=sku, name=name, unit=unit, cost_price=cost,
                    selling_price=price, hsn_code=hsn).save()
        Inventory(organization=org, product=p, warehouse=main, quantity=Decimal(q_main)).save()
        if q_show:
            Inventory(organization=org, product=p, warehouse=show, quantity=Decimal(q_show)).save()

    customers = [
        ("C-001", "Patil Builders", "9876543210", "Shivaji Nagar, Pune", "27AABCP1234F1Z5"),
        ("C-002", "Gupta Medical Stores", "9822001122", "Camp, Pune", ""),
        ("C-003", "Sai Kripa Hostel", "9890456712", "Hinjewadi, Pune", ""),
        ("C-004", "Deccan Auto Components", "9890045678", "MIDC Chakan, Pune", "27AADCD5512H1Z3"),
        ("C-005", "Shree Ganesh Traders", "9823312244", "Market Yard, Pune", "27AAHFS7781K1ZQ"),
        ("C-006", "Vidya Vikas School", "9765012345", "Nigdi, Pimpri-Chinchwad", ""),
        ("C-007", "Mehta Hardware", "9876501234", "Laxmi Road, Pune", "27AAGPM3345C1Z8"),
        ("C-008", "Om Sai Clinic", "9850098765", "Wakad, Pune", ""),
    ]
    for code, name, phone, addr, gstin in customers:
        Customer(organization=org, code=code, name=name, phone=phone, state="Maharashtra", billing_address=addr, gstin=gstin).save()
    suppliers = [
        ("S-001", "Om Steel Traders", "9890011223", "27AAFCO5678K1Z2"),
        ("S-002", "Bharat Paints and Chemicals", "9822334455", "27AABCB9087L1ZP"),
        ("S-003", "Pune Hardware Mart", "9881122334", "27AAEPH6612Q1ZK"),
        ("S-004", "Laxmi Transport Co.", "9763344556", ""),
        ("S-005", "Kalyani Steels Pvt Ltd", "9890778899", "27AABCK1209M1Z4"),
    ]
    for code, name, phone, gstin in suppliers:
        Supplier(organization=org, code=code, name=name, phone=phone, state="Maharashtra", gstin=gstin).save()

    # Quotations
    for n, (cust, lines) in enumerate([
        ("Vidya Vikas School", [("Steel almirah 4 ft", 6, 17500), ("Filing cabinet 4 drawer", 4, 11800)]),
        ("Om Sai Clinic", [("Locker cabinet 4 door", 2, 15200), ("Office table 5x2.5", 3, 8900)]),
        ("Sai Kripa Hostel", [("Steel cot single", 20, 8500)]),
    ]):
        api.post("/business/quotations/", {"customer": {"name": cust}, "invoice_date": day(12 - n * 4), "due_date": day(-18 + n * 4),
                                          "items": [{"name": i, "quantity": str(q), "unit_price": str(r), "tax_rate": "18"} for i, q, r in lines]})

    # Sales invoices, issued, most of them paid
    sales = [
        (78, "C-001", [("ALM-6FT", "Steel almirah 6 ft", 4, 24500)], "full", "BANK_TRANSFER"),
        (71, "C-004", [("RACK-63", "Slotted rack 6x3", 30, 3000)], "full", "BANK_TRANSFER"),
        (64, "C-002", [("ALM-4FT", "Steel almirah 4 ft", 2, 17500)], "full", "UPI"),
        (58, "C-005", [("RACK-63", "Slotted rack 6x3", 18, 3000), ("ALM-4FT", "Steel almirah 4 ft", 2, 17500)], "full", "BANK_TRANSFER"),
        (51, "C-003", [("COT-S", "Steel cot single", 12, 8500)], "part", "BANK_TRANSFER"),
        (44, "C-007", [("LOCK-4D", "Locker cabinet 4 door", 3, 15200)], "full", "UPI"),
        (37, "C-001", [("ALM-6FT", "Steel almirah 6 ft", 6, 24500), ("RACK-63", "Slotted rack 6x3", 10, 3000)], "part", "BANK_TRANSFER"),
        (30, "C-006", [("FILE-4", "Filing cabinet 4 drawer", 4, 11800), ("TBL-OFF", "Office table 5x2.5", 6, 8900)], "full", "CHEQUE"),
        (23, "C-004", [("RACK-63", "Slotted rack 6x3", 25, 3000)], "none", ""),
        (16, "C-008", [("LOCK-4D", "Locker cabinet 4 door", 1, 15200), ("TBL-OFF", "Office table 5x2.5", 2, 8900)], "full", "UPI"),
        (10, "C-002", [("ALM-6FT", "Steel almirah 6 ft", 1, 24500)], "none", ""),
        (6, "C-005", [("ALM-4FT", "Steel almirah 4 ft", 3, 17500)], "part", "UPI"),
        (2, "C-007", [("RACK-63", "Slotted rack 6x3", 15, 3000)], "none", ""),
    ]
    for n, (ago, code, lines, paid, mode) in enumerate(sales, start=101):
        name = next(c[1] for c in customers if c[0] == code)
        inv = api.post("/business/direct-invoices/", {
            "invoice_number": f"RSF/{n}", "invoice_date": day(ago), "due_date": day(ago - 30),
            "customer": {"code": code, "name": name},
            "items": [{"sku": s, "name": i, "unit": "PCS", "quantity": str(q), "unit_price": str(r), "tax_rate": "18"} for s, i, q, r in lines]})
        if not inv:
            continue
        inv = inv.get("invoice", inv)
        if not api.post(f"/invoices/{inv['id']}/issue/", {}) or paid == "none":
            continue
        total = sum(Decimal(q) * Decimal(r) for _, _, q, r in lines) * Decimal("1.18")
        amount = total if paid == "full" else (total * Decimal("0.4")).quantize(Decimal("1"))
        api.post(f"/invoices/{inv['id']}/record-payment/", {
            "amount": f"{amount:.2f}", "payment_method": mode, "bank_account_id": bank,
            "payment_date": day(max(ago - 9, 0)), "reference_number": f"{mode.replace('_', ' ')} {700000 + n * 37}"})

    # Purchases: two open purchase orders and seven posted bills
    for n, (ago, code, lines) in enumerate([
        (8, "S-005", [("CRCA-08", "CRCA sheet 0.8 mm", "SHEET", 80, 1150)]),
        (3, "S-002", [("PAINT-PC", "Powder coat paint", "KG", 60, 310)]),
    ], start=1):
        name = next(s[1] for s in suppliers if s[0] == code)
        api.post("/business/quick-purchases/", {"kind": "purchase_order", "number": f"PO/{n:03d}", "date": day(ago),
                                                "supplier": {"code": code, "name": name},
                                                "items": [{"sku": s, "name": i, "unit": u, "quantity": str(q), "unit_price": str(r), "tax_rate": "18"} for s, i, u, q, r in lines]})
    bills = [
        (80, "S-001", "OST/2610/0311", [("CRCA-08", "CRCA sheet 0.8 mm", "SHEET", 100, 1150)], True),
        (66, "S-005", "KSPL/8841", [("ANGLE-25", "MS angle 25 mm", "KG", 1200, 64)], True),
        (55, "S-002", "BPC/1290", [("PAINT-PC", "Powder coat paint", "KG", 80, 310)], True),
        (41, "S-003", "PHM/552", [("HINGE-H", "Heavy hinge", "PCS", 800, 5)], True),
        (27, "S-001", "OST/2611/0402", [("CRCA-08", "CRCA sheet 0.8 mm", "SHEET", 90, 1150)], True),
        (13, "S-005", "KSPL/9107", [("ANGLE-25", "MS angle 25 mm", "KG", 800, 64)], False),
        (4, "S-001", "OST/2612/0457", [("CRCA-08", "CRCA sheet 0.8 mm", "SHEET", 12, 1150), ("HINGE-H", "Heavy hinge", "PCS", 40, 5)], False),
    ]
    for ago, code, number, lines, paid in bills:
        name = next(s[1] for s in suppliers if s[0] == code)
        bill = api.post("/business/quick-purchases/", {"kind": "bill", "number": number, "date": day(ago),
                                                       "supplier": {"code": code, "name": name},
                                                       "items": [{"sku": s, "name": i, "unit": u, "quantity": str(q), "unit_price": str(r), "tax_rate": "18"} for s, i, u, q, r in lines]})
        if not bill or not api.post(f"/vendor-bills/{bill['id']}/post/", {}) or not paid:
            continue
        total = sum(Decimal(q) * Decimal(r) for _, _, _, q, r in lines) * Decimal("1.18")
        api.post(f"/vendor-bills/{bill['id']}/payments/", {
            "amount": f"{total:.2f}", "payment_method": "BANK_TRANSFER", "bank_account_id": bank,
            "payment_date": day(max(ago - 12, 0)), "reference_number": f"NEFT {number}"})

    # Daily expenses
    expenses = [
        (75, "Rent", "Workshop rent, Bhosari", "Kulkarni Estates", 45000, "Bank transfer"),
        (45, "Rent", "Workshop rent, Bhosari", "Kulkarni Estates", 45000, "Bank transfer"),
        (15, "Rent", "Workshop rent, Bhosari", "Kulkarni Estates", 45000, "Bank transfer"),
        (70, "Utilities", "MSEDCL electricity bill", "MSEDCL", 18640, "UPI"),
        (40, "Utilities", "MSEDCL electricity bill", "MSEDCL", 21310, "UPI"),
        (9, "Utilities", "MSEDCL electricity bill", "MSEDCL", 19870, "UPI"),
        (62, "Petrol / fuel", "Diesel for delivery tempo", "HP Petrol Pump, Bhosari", 4200, "UPI"),
        (33, "Petrol / fuel", "Diesel for delivery tempo", "HP Petrol Pump, Bhosari", 3900, "UPI"),
        (5, "Petrol / fuel", "Diesel for delivery tempo", "HP Petrol Pump, Bhosari", 4450, "UPI"),
        (48, "Repairs / maintenance", "Welding machine repair", "Shinde Electricals", 6500, "Cash"),
        (26, "Office supplies", "Printer cartridges and paper", "Pune Stationers", 2380, "UPI"),
        (19, "Travel", "Site visit to Chakan", "Ola", 860, "UPI"),
        (11, "Meals", "Tea and snacks for staff", "Shree Tea Stall", 450, "Cash"),
        (1, "Meals", "Tea and snacks for staff", "Shree Tea Stall", 520, "Cash"),
    ]
    for n, (ago, cat, desc, payee, amt, mode) in enumerate(expenses, start=1):
        api.post("/business/records/expenses/", {"data": {"date": day(ago), "category": cat, "description": desc, "payee": payee,
                                                          "amount": str(amt), "payment_mode": mode, "reference": f"EXP-{n:03d}"}})

    # Team and last month's payroll
    api.post("/business/records/workforce_preferences/", {"data": {"daily_hours": "8", "weekly_off": "sunday", "advance_recovery_percent": "25"}})
    staff = {}
    for name, desig, basis, rate in [("Sunil Pawar", "Workshop supervisor", "monthly", "32000"), ("Anil Kamble", "Welder", "daily", "900"),
                                     ("Imran Shaikh", "Fabricator", "daily", "850"), ("Priya Kulkarni", "Accounts executive", "monthly", "26000"),
                                     ("Ganesh More", "Helper", "daily", "650")]:
        r = api.post("/business/records/employees/", {"data": {
            "employment_type": "inhouse", "active": True, "name": name, "designation": desig, "joining_date": day(400), "basis": basis, "rate": rate,
            "overtime_rate": "110" if basis == "daily" else "0", "pf_member": False, "esi_member": False,
            "phone": "98" + str(abs(hash(name)) % 10 ** 8).zfill(8)}})
        if r:
            staff[name] = (r.get("record") or r)["id"]
    first = today.replace(day=1)
    last_month = (first - timedelta(days=1)).replace(day=1)
    d = last_month
    while d < today:
        if d.weekday() != 6:
            rows = (api.get(f"/business/daily-work/?date={d.isoformat()}") or {}).get("rows", [])
            rows = [r for r in rows if not r.get("recorded")]
            if rows:
                api.post("/business/daily-work/", {"date": d.isoformat(), "rows": rows})
        d += timedelta(days=1)
    month = last_month.strftime("%Y-%m")
    api.post("/business/workforce/populate-inputs/", {"month": month})
    run = api.post("/business/payroll/", {"month": month, "action": "calculate", "mode": "automatic"})
    if run:
        run = api.post("/business/payroll/", {"month": month, "action": "approve", "revision": run["record"]["revision"]})
    if run:
        api.post("/business/payroll/", {"month": month, "action": "paid", "revision": run["record"]["revision"],
                                        "payment_reference": "HDFC BULK " + first.strftime("%d%m"), "payment_mode": "Bank transfer",
                                        "payment_date": (first + timedelta(days=6)).isoformat()})
    if staff.get("Anil Kamble"):
        api.post("/business/records/advances/", {"data": {"employee_id": staff["Anil Kamble"], "date": day(7), "amount": "5000",
                                                          "reference": "Cash voucher 41", "payment_mode": "Cash", "notes": "Festival advance"}})


# ---------------------------------------------------------------- automatic refresh

REFRESH_DAYS = 30


def refresh_if_due(now=None, stdout=None):
    """Called by the background worker. Builds the demo when it is missing, and rebuilds it
    every REFRESH_DAYS days between 2 and 5 a.m. IST so the example dates stay recent.
    Returns True when it built the demo."""
    from pymongo import ReturnDocument

    from apps.saas.demo import demo_enabled
    if not demo_enabled():
        return False
    now = now or datetime.utcnow()
    db = get_db()
    state = db[STATE].find_one({"_id": "demo"})
    ist_hour = (now + timedelta(hours=5, minutes=30)).hour
    stale = state and state.get("built_at") and now - state["built_at"] >= timedelta(days=REFRESH_DAYS)
    if state and not (stale and 2 <= ist_hour < 5):
        return False
    # One worker at a time; a crashed build frees the lock after 20 minutes.
    lock = db[STATE].find_one_and_update(
        {"_id": "lock", "$or": [{"until": {"$lt": now}}, {"until": {"$exists": False}}]},
        {"$set": {"until": now + timedelta(minutes=20)}}, upsert=False, return_document=ReturnDocument.AFTER)
    if lock is None:
        try:
            db[STATE].insert_one({"_id": "lock", "until": now + timedelta(minutes=20)})
        except Exception:
            return False
    try:
        purge(stdout)
        build(stdout)
        return True
    finally:
        db[STATE].delete_one({"_id": "lock"})
