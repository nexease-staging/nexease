"""Master export: the whole business in one ZIP, for backup or for moving to other software.

POST /api/v1/business/master-export/            start a new export (system Admin only)
GET  /api/v1/business/master-export/            the latest exports and their status
GET  /api/v1/business/master-export/<id>/       download a finished export
DELETE /api/v1/business/master-export/<id>/     delete it now

The ZIP holds:
  READ_ME.txt          what is inside and how to use it
  reports/*.csv        every report as a table, over the full history (opens in Excel, imports anywhere)
  NexEase-reports.xlsx the same tables as one workbook, when the business is small enough
  data/*.jsonl         every record of every kind, one JSON object per line, nothing summarised
  manifest.json        counts per file, dates and the NexEase version

Passwords, sign-in sessions, IRP/e-way bill logins, API keys and other secrets are never exported.
The export runs in the background worker, is kept in MongoDB in 8 MB chunks and expires after 7 days.
"""
import csv
import io
import json
import os
import tempfile
from datetime import date, datetime, timedelta
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from bson import ObjectId, json_util
from bson.binary import Binary
from django.http import StreamingHttpResponse
from django.views.decorators.http import require_http_methods
from mongoengine.connection import get_db

from apps.core.api.decorators import api_login_required
from apps.core.services.api_response_service import APIResponseService as R

JOB_TYPE = "MASTER_EXPORT"
CHUNK = 8 * 1024 * 1024
KEEP_DAYS = 7
EXCEL_ROW_LIMIT = 60000
EXPORTS = "nexease_exports"
CHUNKS = "nexease_export_chunks"

# Collections that are not business data, or are global, or hold secrets as a whole.
SKIP_COLLECTIONS = {
    EXPORTS, CHUNKS, "ims_sessions", "django_session", "api_rate_limit_buckets", "permissions", "saas_plans",
    "saas_catalog_revisions", "nexease_demo_state", "nexease_login_slots", "auth_login_attempts", "login_rate_limits",
    "nexease_active_login_slots", "password_reset_tokens", "notification_devices", "user_mailboxes", "verified_senders",
    "saas_owners", "saas_owner_audit", "saas_partners", "saas_partner_payouts", "saas_commissions", "saas_referrals", "partner_mail",
    "saas_write_locks", "quick_invoice_stock_locks", "nexease_workforce_locks", "nexease_worker_health",
    "provider_claims", "provider_results", "provider_usage", "tally_devices",
}
# Field names whose values are never written, at any depth.
SECRET_WORDS = ("password", "secret", "token", "credential", "api_key", "apikey", "private_key", "otp", "session_key", "pairing_code", "key_hash", "pin_hash")


# ---------------------------------------------------------------- helpers

def _db():
    return get_db()


def is_secret(key):
    k = str(key).lower()
    return any(word in k for word in SECRET_WORDS)


def clean(value):
    """Removes secrets and large binary data, recursively."""
    if isinstance(value, dict):
        return {k: ("[removed]" if is_secret(k) else clean(v)) for k, v in value.items()}
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, (bytes, Binary)):
        return f"[file data omitted, {len(value)} bytes]"
    return value


def org_query(org_id):
    oid, sid = ObjectId(org_id), str(org_id)
    return {"$or": [{"organization": oid}, {"organization": sid}, {"organization_id": sid}, {"organization_id": oid},
                    {"_id": sid}, {"_id": {"$regex": f"^{sid}:"}}]}


def summary(row):
    return {"id": row["_id"], "status": row.get("status"), "created_at": row.get("created_at"), "finished_at": row.get("finished_at"),
            "expires_at": row.get("expires_at"), "size": row.get("size", 0), "filename": row.get("filename", ""),
            "files": row.get("files", 0), "records": row.get("records", 0), "error": row.get("error", ""),
            "requested_by": row.get("requested_by", "")}


def purge_expired(org_id=None):
    db = _db()
    query = {"expires_at": {"$lt": datetime.utcnow()}}
    if org_id:
        query["organization_id"] = str(org_id)
    for row in db[EXPORTS].find(query, {"_id": 1}):
        db[CHUNKS].delete_many({"export_id": row["_id"]})
        db[EXPORTS].delete_one({"_id": row["_id"]})


def is_admin_user(user):
    from .enhancements import is_admin
    return bool(user) and is_admin(user)


# ---------------------------------------------------------------- API

@api_login_required
@require_http_methods(["GET", "POST"])
def exports(request):
    org, user = request.api_organization, request.api_user
    if not is_admin_user(user):
        return R.forbidden(message="Only a system Admin can export all business data.", request=request)
    db = _db()
    purge_expired(org.id)
    if request.method == "POST":
        running = db[EXPORTS].find_one({"organization_id": str(org.id), "status": {"$in": ["queued", "running"]}})
        if running:
            return R.validation_error(message="An export is already being prepared. It will appear here when it is ready.", request=request)
        today = datetime.utcnow() - timedelta(days=1)
        if db[EXPORTS].count_documents({"organization_id": str(org.id), "created_at": {"$gte": today}}) >= 5:
            return R.validation_error(message="You can make up to 5 exports a day. Download one of the recent exports instead.", request=request)
        from apps.core.services.background_job_service import BackgroundJobService
        export_id = uuid4().hex
        now = datetime.utcnow()
        db[EXPORTS].insert_one({"_id": export_id, "organization_id": str(org.id), "status": "queued", "created_at": now,
                                "expires_at": now + timedelta(days=KEEP_DAYS), "requested_by": user.email, "user_id": str(user.id)})
        try:
            BackgroundJobService.create_job(organization=org, created_by=user, job_type=JOB_TYPE, payload={"export_id": export_id},
                                            idempotency_key=f"master-export:{export_id}", max_attempts=2)
        except Exception:
            db[EXPORTS].delete_one({"_id": export_id})
            raise
        return R.success(data=summary(db[EXPORTS].find_one({"_id": export_id})), message="Preparing your export. You can leave this page; you will get a notification when it is ready.", status=201, request=request)
    rows = list(db[EXPORTS].find({"organization_id": str(org.id)}).sort("created_at", -1).limit(10))
    return R.success(data={"exports": [summary(r) for r in rows], "keep_days": KEEP_DAYS}, request=request)


@api_login_required
@require_http_methods(["GET", "DELETE"])
def export_file(request, export_id):
    org, user = request.api_organization, request.api_user
    if not is_admin_user(user):
        return R.forbidden(message="Only a system Admin can export all business data.", request=request)
    db = _db()
    row = db[EXPORTS].find_one({"_id": str(export_id), "organization_id": str(org.id)})
    if not row:
        return R.not_found(message="This export was not found. It may have expired.", request=request)
    if request.method == "DELETE":
        db[CHUNKS].delete_many({"export_id": row["_id"]})
        db[EXPORTS].delete_one({"_id": row["_id"]})
        return R.success(data={"id": row["_id"]}, message="Export deleted.", request=request)
    if row.get("status") != "ready":
        return R.validation_error(message="This export is not ready yet.", request=request)

    def stream():
        for part in db[CHUNKS].find({"export_id": row["_id"]}, sort=[("n", 1)]):
            yield bytes(part["data"])

    response = StreamingHttpResponse(stream(), content_type="application/zip")
    response["Content-Disposition"] = f'attachment; filename="{row["filename"]}"'
    response["Content-Length"] = str(row.get("size", 0))
    db[EXPORTS].update_one({"_id": row["_id"]}, {"$set": {"downloaded_at": datetime.utcnow()}, "$inc": {"downloads": 1}})
    return response


# ---------------------------------------------------------------- building

def report_tables(org, first_day, keep_alive):
    """(file name, title, columns, rows) for every report, over the whole history. The requester is a system Admin."""
    from .report_engine import document_report, expense_report, profit_report
    from .report_registers import REGISTERS
    today = date.today()
    ctx = {"can_cost": True}
    tables = []
    for source, label in (("sales", "Sales"), ("purchases", "Purchases"), ("sales-orders", "Sales orders"), ("purchase-orders", "Purchase orders")):
        for group, what in (("document", "documents"), ("party-item", "by party and item")):
            columns, rows, _, _ = document_report(org, source, group, first_day, today)
            tables.append((f"{source}-{group}", f"{label} {what}", columns, rows))
    for group, what in (("hsn", "by HSN"), ("rate", "by GST rate")):
        for source, label in (("sales", "Sales"), ("purchases", "Purchases")):
            columns, rows, _, _ = document_report(org, source, group, first_day, today)
            tables.append((f"gst-{source}-{group}", f"{label} {what}", columns, rows))
    columns, rows, _, _ = profit_report(org, "item", first_day, today)
    tables.append(("profit-by-item", "Gross profit by item", columns, rows))
    columns, rows, _, _ = expense_report(org, "document", first_day, today)
    tables.append(("expenses", "Expenses", columns, rows))
    keep_alive()
    for report_id, (title, _, _, build) in REGISTERS.items():
        columns, rows, _, _ = build(org, first_day, today, ctx)
        tables.append((report_id.replace("/", "-"), title, columns, rows))
        keep_alive()
    columns, rows = trial_balance(org)
    tables.append(("trial-balance", "Trial balance (today)", columns, rows))
    return tables


def trial_balance(org):
    from decimal import Decimal

    from apps.finance.models import JournalEntry
    totals = {}
    for j in JournalEntry.objects(organization=org, status__in=["POSTED", "REVERSED"]):
        for line in j.lines:
            a = line.account
            if not a:
                continue
            t = totals.setdefault(a.id, [a.account_code, a.account_name, (a.account_type or "").title(), Decimal(0), Decimal(0)])
            t[3] += Decimal(line.debit or 0)
            t[4] += Decimal(line.credit or 0)
    rows = []
    for code, name, kind, dr, cr in sorted(totals.values(), key=lambda t: t[0]):
        net = dr - cr
        rows.append({"code": code, "account": name, "type": kind, "debit": max(net, Decimal(0)), "credit": max(-net, Decimal(0))})
    columns = [{"key": "code", "label": "Code", "type": "text"}, {"key": "account", "label": "Account", "type": "text"},
               {"key": "type", "label": "Type", "type": "text"}, {"key": "debit", "label": "Debit balance", "type": "money"},
               {"key": "credit", "label": "Credit balance", "type": "money"}]
    return columns, rows


def csv_bytes(columns, rows):
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow([c["label"] for c in columns])
    for r in rows:
        w.writerow(["" if r.get(c["key"]) is None else str(r.get(c["key"])) for c in columns])
    return ("\ufeff" + out.getvalue()).encode("utf-8")


def first_activity(org):
    from apps.sales.models import Invoice
    org_created = getattr(org, "created_at", None)
    first = Invoice.objects(organization=org).order_by("invoice_date").only("invoice_date").first()
    days = [d.date() for d in (org_created, getattr(first, "invoice_date", None)) if d]
    return min(days + [date.today() - timedelta(days=365)])


README = """NexEase master export
=====================

Business: {name}
Prepared: {when} (IST)
Requested by: {who}

This ZIP holds everything recorded in NexEase for this business.

reports/            Every report as a CSV table, from {first} to {today}:
                    sales and purchases (documents and lines), orders, quotations,
                    delivery challans, e-way bills, e-invoices, credit and debit notes,
                    payments, expenses, day book, bank and cash, trial balance,
                    chart of accounts, stock, customers, suppliers, items,
                    employees, attendance, payroll and advances.
                    CSV opens in Excel and can be mapped into the import tools of
                    most accounting software.
NexEase-reports.xlsx  The same tables in one Excel workbook (left out when the business
                    has more than {limit:,} rows in total; use the CSVs then).
data/               The complete records, one file per kind and one JSON object per line.
                    Nothing is summarised: every invoice, line, payment, journal, setting,
                    audit entry and history is here. Use these to move to other software
                    with an import tool, or to keep a full backup.
manifest.json       The number of records in every file.

Left out on purpose: passwords, sign-in sessions, IRP and e-way bill logins, API keys
and other secrets, and the contents of uploaded files (their names and dates are kept).
Invoice PDFs can be downloaded together from Sales > Invoices.

Keep this file safe: it contains your customers', suppliers' and employees' details.
"""


def build_export(export_id, keep_alive=lambda: None):
    from apps.accounts.models import User
    from apps.organizations.models import Organization
    from .report_engine import workbook_sheet
    db = _db()
    row = db[EXPORTS].find_one({"_id": export_id})
    if not row:
        return {"skipped": "export removed"}
    org = Organization.objects(id=row["organization_id"]).first()
    user = User.objects(id=row.get("user_id")).first()
    db[EXPORTS].update_one({"_id": export_id}, {"$set": {"status": "running", "started_at": datetime.utcnow()}})
    first, today = first_activity(org), date.today()
    manifest = {"business": org.name, "organization_id": str(org.id), "prepared_at": datetime.utcnow().isoformat() + "Z",
                "period": {"from": first.isoformat(), "to": today.isoformat()}, "reports": {}, "data": {}}
    records = 0
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "export.zip")
        with ZipFile(path, "w", ZIP_DEFLATED) as z:
            # 1. Reports
            tables = report_tables(org, first, keep_alive)
            total_rows = sum(len(t[3]) for t in tables)
            for slug, title, columns, rows in tables:
                z.writestr(f"reports/{slug}.csv", csv_bytes(columns, rows))
                manifest["reports"][f"reports/{slug}.csv"] = len(rows)
            if total_rows <= EXCEL_ROW_LIMIT:
                from openpyxl import Workbook
                wb = Workbook()
                wb.remove(wb.active)
                for _, title, columns, rows in tables:
                    workbook_sheet(wb, title, columns, rows)
                xlsx = io.BytesIO()
                wb.save(xlsx)
                z.writestr("NexEase-reports.xlsx", xlsx.getvalue())
            keep_alive()
            # 2. Every record
            query = org_query(org.id)
            org_doc = db.organizations.find_one({"_id": org.id})
            z.writestr("data/organization.jsonl", json_util.dumps(clean(org_doc), json_options=json_util.RELAXED_JSON_OPTIONS) + "\n")
            manifest["data"]["data/organization.jsonl"] = 1
            for name in sorted(db.list_collection_names()):
                if name in SKIP_COLLECTIONS or name.startswith("system.") or name == "organizations":
                    continue
                if not db[name].count_documents(query, limit=1):
                    continue
                count = 0
                with z.open(f"data/{name}.jsonl", "w") as handle:
                    for doc in db[name].find(query):
                        handle.write((json_util.dumps(clean(doc), json_options=json_util.RELAXED_JSON_OPTIONS) + "\n").encode("utf-8"))
                        count += 1
                if count:
                    manifest["data"][f"data/{name}.jsonl"] = count
                    records += count
                keep_alive()
            ist = datetime.utcnow() + timedelta(hours=5, minutes=30)
            z.writestr("READ_ME.txt", README.format(name=org.name, when=ist.strftime("%d-%m-%Y %H:%M"), who=row.get("requested_by", ""),
                                                    first=first.strftime("%d-%m-%Y"), today=today.strftime("%d-%m-%Y"), limit=EXCEL_ROW_LIMIT))
            z.writestr("manifest.json", json.dumps(manifest, indent=1))
        size = os.path.getsize(path)
        db[CHUNKS].delete_many({"export_id": export_id})
        with open(path, "rb") as fh:
            n = 0
            while True:
                part = fh.read(CHUNK)
                if not part:
                    break
                db[CHUNKS].insert_one({"export_id": export_id, "organization_id": str(org.id), "n": n, "data": Binary(part)})
                n += 1
                keep_alive()
    slug = "".join(ch if ch.isalnum() else "-" for ch in org.name.lower()).strip("-")[:40] or "business"
    filename = f"NexEase-{slug}-full-export-{today.isoformat()}.zip"
    db[EXPORTS].update_one({"_id": export_id}, {"$set": {"status": "ready", "finished_at": datetime.utcnow(), "size": size, "filename": filename,
                                                          "files": len(manifest["reports"]) + len(manifest["data"]), "records": records}})
    if user:
        try:
            from apps.core.services.notification_service import NotificationService
            NotificationService.create_notification(organization=org, recipient=user, notification_type="JOB_SUCCEEDED",
                                                    title="Your full data export is ready",
                                                    message="Download it from Administration > Export all data within 7 days.",
                                                    severity="SUCCESS", action_url="/settings/export")
        except Exception:
            pass
    return {"export_id": export_id, "size": size, "records": records}


def execute(*, job):
    from apps.core.background_job_models import BackgroundJob
    export_id = (job.payload or {}).get("export_id")

    def keep_alive():
        BackgroundJob.objects(id=job.id).update(set__lock_expires_at=datetime.utcnow() + timedelta(minutes=10))

    try:
        return build_export(export_id, keep_alive)
    except Exception as exc:
        _db()[EXPORTS].update_one({"_id": export_id}, {"$set": {"status": "failed", "error": "The export could not be prepared. Please try again.",
                                                                 "detail": str(exc)[:500], "finished_at": datetime.utcnow()}})
        raise
