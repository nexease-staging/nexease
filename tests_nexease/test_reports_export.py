import bootstrap
import io
import json
import os
import unittest
import zipfile
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from django.conf import settings
from django.core.management import call_command
from django.test import Client
from mongoengine.connection import get_db
from openpyxl import load_workbook

from apps.accounts.models import User
from apps.authorization.models import Role
from apps.business import master_export as me
from apps.business.report_registers import REGISTERS
from apps.core.background_job_models import BackgroundJob
from apps.sales.models import Customer

PERIOD = "from=2025-12-22&to=2026-12-21"


def body(r):
    return json.loads(r.content)


class ReportsAndExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.env = patch.dict(os.environ, {"SAAS_ENFORCEMENT": "true", "NEXEASE_DEMO_ENABLED": "true"})
        cls.env.start()
        cls.hosts = settings.ALLOWED_HOSTS
        settings.ALLOWED_HOSTS = ["*"]
        db = get_db()
        for c in db.list_collection_names():
            db[c].delete_many({})  # keep the indexes other tests rely on
        call_command("seed_permissions", stdout=io.StringIO())
        call_command("seed_demo", stdout=io.StringIO())
        from apps.accounts.organization_signup_service import OrganizationSignupService
        OrganizationSignupService.create_organization_account(
            organization_name="Kulkarni Traders", organization_email="owner@kulkarni.example", first_name="Asha", last_name="Kulkarni",
            user_email="owner@kulkarni.example", password="Kulkarni-pass-2026")
        cls.admin = User.objects.get(email="owner@kulkarni.example")
        cls.org = cls.admin.organization
        Customer(organization=cls.org, code="K-1", name="Joshi Stores", gstin="27AAAPJ1234A1Z5", city="Pune").save()
        db.nexease_einvoice_settings.insert_one({"_id": f"{cls.org.id}:live", "gstin": "27AAAPK0000A1Z5", "credentials": "gAAAA-secret-blob"})
        staff_role = Role(organization=cls.org, name="Staff", description="Sales staff", is_system=False, is_active=True, permissions=[]).save()
        staff = User(organization=cls.org, role=staff_role, email="staff@kulkarni.example", first_name="Ravi", last_name="P")
        staff.set_password("Staff-pass-2026")
        staff.save()

    @classmethod
    def tearDownClass(cls):
        db = get_db()
        for c in db.list_collection_names():
            db[c].delete_many({})
        # Later tests drop the database; let MongoEngine create the indexes again on first use, as it would in a fresh run.
        BackgroundJob._collection = None
        settings.ALLOWED_HOSTS = cls.hosts
        cls.env.stop()

    def login(self, email, password):
        c = Client()
        r = c.post("/api/v1/auth/login/", data=json.dumps({"email": email, "password": password}), content_type="application/json", secure=True)
        self.assertEqual(r.status_code, 200, r.content)
        return c

    def demo(self):
        c = Client()
        self.assertEqual(c.post("/api/v1/auth/demo/", data="{}", content_type="application/json", secure=True).status_code, 200)
        return c

    # ------------------------------------------------------------ reports

    def test_every_register_runs_with_data(self):
        c = self.demo()
        expect = {"payments/received": 5, "payments/paid": 3, "accounts/daybook": 20, "accounts/chart": 10, "banking/transactions": 5,
                  "inventory/summary": 10, "inventory/movements": 5, "masters/customers": 8, "masters/suppliers": 5, "masters/items": 11,
                  "documents/quotations": 3, "documents/einvoices": 5, "workforce/employees": 5, "workforce/payroll": 5,
                  "workforce/advances": 1, "workforce/attendance": 5}
        for report_id in REGISTERS:
            r = c.get(f"/api/v1/business/reports/run/?report={report_id}&{PERIOD}", secure=True)
            self.assertEqual(r.status_code, 200, (report_id, r.content[:300]))
            data = body(r)["data"]
            self.assertGreaterEqual(len(data["rows"]), expect.get(report_id, 0), report_id)
            self.assertTrue(data["columns"])

    def test_bank_money_in_and_out_balance(self):
        data = body(self.demo().get(f"/api/v1/business/reports/run/?report=banking/transactions&{PERIOD}", secure=True))["data"]
        self.assertGreater(float(data["totals"]["in"]), 0)
        self.assertGreater(float(data["totals"]["out"]), 0)

    def test_excel_download_keeps_numbers_as_numbers(self):
        r = self.demo().get(f"/api/v1/business/reports/run/?report=sales/document&{PERIOD}&format=xlsx", secure=True)
        self.assertEqual(r.status_code, 200)
        self.assertIn("spreadsheetml", r["Content-Type"])
        self.assertIn(".xlsx", r["Content-Disposition"])
        ws = load_workbook(io.BytesIO(r.content)).active
        self.assertIn("Sales transactions", ws["A1"].value)
        header = [c.value for c in ws[3]]
        total_col = header.index("Total") + 1
        self.assertIsInstance(ws.cell(row=4, column=total_col).value, (int, float))
        self.assertEqual(ws.cell(row=ws.max_row, column=1).value, "Total")

    def test_registers_check_permissions(self):
        from apps.business import report_engine
        from datetime import date
        request = SimpleNamespace(api_organization=self.org, api_user=self.admin)
        with patch.object(report_engine, "permitted", return_value=False):
            with self.assertRaises(PermissionError):
                report_engine.run(request, "payments/received", date(2026, 1, 1), date(2026, 12, 1))

    # ------------------------------------------------------------ master export

    def run_queued_export(self):
        job = BackgroundJob.objects(organization=self.org, job_type="MASTER_EXPORT").order_by("-created_at").first()
        self.assertIsNotNone(job)
        return me.execute(job=job)

    def test_master_export_end_to_end(self):
        c = self.login("owner@kulkarni.example", "Kulkarni-pass-2026")
        r = c.post("/api/v1/business/master-export/", data="{}", content_type="application/json", secure=True)
        self.assertEqual(r.status_code, 201, r.content)
        export_id = body(r)["data"]["id"]
        again = c.post("/api/v1/business/master-export/", data="{}", content_type="application/json", secure=True)
        self.assertEqual(again.status_code, 400)
        self.assertIn("already being prepared", body(again)["error"]["message"])
        self.run_queued_export()
        listing = body(c.get("/api/v1/business/master-export/", secure=True))["data"]["exports"]
        ready = next(e for e in listing if e["id"] == export_id)
        self.assertEqual(ready["status"], "ready")
        self.assertGreater(ready["records"], 3)
        r = c.get(f"/api/v1/business/master-export/{export_id}/", secure=True)
        self.assertEqual(r.status_code, 200)
        self.assertIn("kulkarni-traders-full-export", r["Content-Disposition"])
        z = zipfile.ZipFile(io.BytesIO(b"".join(r.streaming_content)))
        names = z.namelist()
        for required in ("READ_ME.txt", "manifest.json", "NexEase-reports.xlsx", "reports/masters-customers.csv", "data/customers.jsonl", "data/users.jsonl"):
            self.assertIn(required, names)
        self.assertIn("Joshi Stores", z.read("reports/masters-customers.csv").decode("utf-8-sig"))
        everything = b"".join(z.read(n) for n in names if n.endswith((".jsonl", ".csv", ".json", ".txt")))
        self.assertNotIn(b"Ramesh Steel", everything)  # another business
        self.assertNotIn(b"gAAAA-secret-blob", everything)
        self.assertNotIn(b"pbkdf2", everything)
        users = [json.loads(line) for line in z.read("data/users.jsonl").splitlines()]
        self.assertTrue(all(u["password"] == "[removed]" for u in users))
        manifest = json.loads(z.read("manifest.json"))
        self.assertEqual(manifest["data"]["data/customers.jsonl"], 1)
        deleted = c.delete(f"/api/v1/business/master-export/{export_id}/", secure=True)
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(get_db()[me.CHUNKS].count_documents({"export_id": export_id}), 0)
        self.assertEqual(c.get(f"/api/v1/business/master-export/{export_id}/", secure=True).status_code, 404)

    def test_only_admins_can_export(self):
        c = self.login("staff@kulkarni.example", "Staff-pass-2026")
        self.assertEqual(c.get("/api/v1/business/master-export/", secure=True).status_code, 403)
        self.assertEqual(c.post("/api/v1/business/master-export/", data="{}", content_type="application/json", secure=True).status_code, 403)

    def test_demo_visitors_cannot_start_an_export(self):
        r = self.demo().post("/api/v1/business/master-export/", data="{}", content_type="application/json", secure=True)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(body(r)["error"]["code"], "DEMO_READ_ONLY")

    def test_not_ready_and_other_business_exports_are_not_downloadable(self):
        db = get_db()
        db[me.EXPORTS].insert_one({"_id": "elsewhere", "organization_id": "000000000000000000000000", "status": "ready", "created_at": datetime.utcnow(),
                                   "expires_at": datetime.utcnow() + timedelta(days=1), "filename": "x.zip"})
        db[me.EXPORTS].insert_one({"_id": "waiting", "organization_id": str(self.org.id), "status": "running", "created_at": datetime.utcnow(),
                                   "expires_at": datetime.utcnow() + timedelta(days=1)})
        c = self.login("owner@kulkarni.example", "Kulkarni-pass-2026")
        self.assertEqual(c.get("/api/v1/business/master-export/elsewhere/", secure=True).status_code, 404)
        self.assertEqual(c.get("/api/v1/business/master-export/waiting/", secure=True).status_code, 400)
        db[me.EXPORTS].delete_many({"_id": {"$in": ["elsewhere", "waiting"]}})

    def test_expired_exports_are_removed(self):
        db = get_db()
        db[me.EXPORTS].insert_one({"_id": "old", "organization_id": str(self.org.id), "status": "ready", "created_at": datetime.utcnow() - timedelta(days=9),
                                   "expires_at": datetime.utcnow() - timedelta(days=2)})
        db[me.CHUNKS].insert_one({"export_id": "old", "n": 0, "data": b"x"})
        me.purge_expired(self.org.id)
        self.assertIsNone(db[me.EXPORTS].find_one({"_id": "old"}))
        self.assertEqual(db[me.CHUNKS].count_documents({"export_id": "old"}), 0)

    def test_secrets_are_removed_at_any_depth(self):
        cleaned = me.clean({"name": "A", "api_key": "k", "nested": {"refresh_token": "t", "ok": 1}, "files": [{"content": b"\x00" * 10}]})
        self.assertEqual(cleaned["api_key"], "[removed]")
        self.assertEqual(cleaned["nested"], {"refresh_token": "[removed]", "ok": 1})
        self.assertIn("omitted", cleaned["files"][0]["content"])


if __name__ == "__main__":
    unittest.main()
