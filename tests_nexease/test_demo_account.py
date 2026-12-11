import bootstrap
import io
import json
import os
import unittest
from unittest.mock import patch

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import Client
from mongoengine.connection import get_db

from apps.accounts.models import User
from apps.organizations.models import Organization
from apps.sales.models import Customer, Invoice
from apps.saas import owner_stats
from apps.saas.demo_seed import current_demo_org_id

DEMO = "demo@nexease.app"


def body(r):
    return json.loads(r.content)


class DemoAccountTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.env = patch.dict(os.environ, {"SAAS_ENFORCEMENT": "true", "NEXEASE_DEMO_ENABLED": "true"})
        cls.env.start()
        cls.hosts = settings.ALLOWED_HOSTS
        settings.ALLOWED_HOSTS = ["*"]
        for c in get_db().list_collection_names():
            get_db().drop_collection(c)
        call_command("seed_permissions", stdout=io.StringIO())
        cls.other = Organization(name="Real Customer", email="owner@real.example").save()
        Customer(organization=cls.other, code="R-1", name="Kept customer").save()
        call_command("seed_demo", stdout=io.StringIO())

    @classmethod
    def tearDownClass(cls):
        settings.ALLOWED_HOSTS = cls.hosts
        cls.env.stop()

    def visitor(self):
        c = Client()
        r = c.post("/api/v1/auth/demo/", data="{}", content_type="application/json", secure=True)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(body(r)["data"]["authentication"]["demo"])
        return c

    def test_demo_business_has_example_data(self):
        org = Organization.objects(id=current_demo_org_id()).first()
        self.assertEqual(org.name, "Ramesh Steel Furniture (Demo)")
        self.assertGreaterEqual(Invoice.objects(organization=org).count(), 12)
        self.assertGreaterEqual(Customer.objects(organization=org).count(), 8)
        db = get_db().nexease_business_records
        for kind, least in [("expenses", 10), ("employees", 5), ("quotation", 3), ("payruns", 1)]:
            self.assertGreaterEqual(db.count_documents({"organization": org.id, "kind": kind}), least, kind)

    def test_visitors_can_read_everything(self):
        c = self.visitor()
        me = c.get("/api/v1/auth/me/", secure=True)
        self.assertEqual(me.status_code, 200)
        self.assertEqual(body(me)["data"]["user"]["email"], DEMO)
        self.assertEqual(c.get("/api/v1/invoices/", secure=True).status_code, 200)

    def test_changes_are_refused_with_a_clear_message(self):
        c = self.visitor()
        before = Customer.objects.count()
        r = c.post("/api/v1/business/quotations/", data=json.dumps({"customer": {"name": "X"}}),
                   content_type="application/json", secure=True)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(body(r)["error"]["code"], "DEMO_READ_ONLY")
        self.assertIn("free workspace", body(r)["error"]["message"])
        for method in ("put", "patch", "delete"):
            self.assertEqual(getattr(c, method)("/api/v1/customers/x/", secure=True).status_code, 403)
        self.assertEqual(Customer.objects.count(), before)

    def test_paid_lookups_are_refused(self):
        c = self.visitor()
        r = c.get("/api/v1/business/gst-lookup/?gstin=27AABCP1234F1Z5", secure=True)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(body(r)["error"]["code"], "DEMO_READ_ONLY")

    def test_many_visitors_at_once_and_sign_out(self):
        first, second = self.visitor(), self.visitor()
        self.assertEqual(first.get("/api/v1/auth/me/", secure=True).status_code, 200)
        self.assertEqual(second.get("/api/v1/auth/me/", secure=True).status_code, 200)
        r = first.post("/api/v1/auth/logout/", data="{}", content_type="application/json", secure=True)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(first.get("/api/v1/auth/me/", secure=True).status_code, 401)
        self.assertEqual(second.get("/api/v1/auth/me/", secure=True).status_code, 200)

    def test_turned_off(self):
        with patch.dict(os.environ, {"NEXEASE_DEMO_ENABLED": "false"}):
            r = Client().post("/api/v1/auth/demo/", data="{}", content_type="application/json", secure=True)
        self.assertEqual(r.status_code, 404)

    def test_get_is_not_allowed(self):
        self.assertEqual(Client().get("/api/v1/auth/demo/", secure=True).status_code, 405)

    def test_rebuild_touches_only_the_demo_business(self):
        old = current_demo_org_id()
        call_command("seed_demo", stdout=io.StringIO())
        self.assertNotEqual(current_demo_org_id(), old)
        self.assertIsNone(Organization.objects(id=old).first())
        self.assertEqual(Invoice.objects(organization=old).count(), 0)
        self.assertEqual(Customer.objects(organization=self.other, name="Kept customer").count(), 1)
        self.assertEqual(User.objects(email=DEMO).count(), 1)

    def test_refuses_when_the_demo_email_belongs_to_a_real_business(self):
        with patch.dict(os.environ, {"NEXEASE_DEMO_EMAIL": "owner@real.example"}):
            User(organization=self.other, email="owner@real.example", first_name="R", last_name="K", password="x").save()
            try:
                with self.assertRaises(CommandError):
                    call_command("seed_demo", stdout=io.StringIO())
            finally:
                User.objects(email="owner@real.example").delete()
        self.assertEqual(Customer.objects(organization=self.other).count(), 1)

    def test_owner_figures_leave_out_the_demo(self):
        names = json.dumps(owner_stats.overview(), default=str)
        self.assertNotIn("(Demo)", names)

    def test_normal_users_are_not_affected(self):
        from apps.saas.demo import refusal
        from apps.saas.demo import DemoReadOnlyMiddleware
        from types import SimpleNamespace
        req = SimpleNamespace(user=SimpleNamespace(is_authenticated=True, email="owner@real.example"), path="/api/v1/x/", method="POST")
        self.assertIsNone(DemoReadOnlyMiddleware(lambda r: None).process_view(req, None, (), {}))
        self.assertIsNotNone(refusal(None, "/api/v1/x/", "POST"))

    def test_worker_keeps_the_demo_fresh(self):
        from datetime import datetime, timedelta
        from apps.saas.demo_seed import STATE, purge, refresh_if_due
        state = get_db()[STATE]
        self.assertFalse(refresh_if_due())  # just built
        noon_ist = datetime(2026, 12, 11, 6, 30)
        night_ist = datetime(2026, 12, 10, 21, 30)  # 3 a.m. IST
        state.update_one({"_id": "demo"}, {"$set": {"built_at": night_ist - timedelta(days=40)}})
        self.assertFalse(refresh_if_due(now=noon_ist))
        with patch.dict(os.environ, {"NEXEASE_DEMO_ENABLED": "false"}):
            self.assertFalse(refresh_if_due(now=night_ist))
        old = current_demo_org_id()
        self.assertTrue(refresh_if_due(now=night_ist))
        self.assertNotEqual(current_demo_org_id(), old)
        self.assertIsNone(state.find_one({"_id": "lock"}))
        state.insert_one({"_id": "lock", "until": datetime.utcnow() + timedelta(minutes=5)})
        purge()
        self.assertFalse(refresh_if_due())  # another worker holds the lock
        state.delete_one({"_id": "lock"})
        self.assertTrue(refresh_if_due())  # missing demo is built at any hour
        self.assertEqual(Customer.objects(organization=self.other).count(), 1)


if __name__ == "__main__":
    unittest.main()
