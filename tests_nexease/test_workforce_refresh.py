"""Workforce process fixes: PF/ESI wage amounts, weekly off for monthly staff, bulk salary payment,
money summary for the dashboard, and client invoice notes."""
import bootstrap  # noqa: F401
import json
import unittest
from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.test import RequestFactory
from mongoengine.connection import get_db

from apps.accounts.models import User
from apps.business import enhancements, flow_api, payroll_api, workforce
from apps.business.models import BusinessRecord as Record
from apps.business.payroll import calculate
from apps.business.views import key_for, validate
from apps.organizations.models import Organization
from apps.sales.models import Customer, Invoice


def unwrap(view):
    while hasattr(view, "__wrapped__"):
        view = view.__wrapped__
    return view


class WorkforceRefreshTests(unittest.TestCase):
    MONTH = "2026-10"

    def setUp(self):
        for name in get_db().list_collection_names():
            get_db().drop_collection(name)
        self.org = Organization(name="Sai Facility", email="s@example.com").save()
        self.user = User(organization=self.org, email=uuid4().hex + "@example.com", password="x", first_name="S", last_name="P").save()
        p = patch("apps.authorization.services.AuthorizationService.has_permission", return_value=True)
        p.start(); self.addCleanup(p.stop)
        try:
            e = patch("apps.saas.entitlements.require", return_value=None)
            e.start(); self.addCleanup(e.stop)
        except Exception:
            pass
        self.record("policy", {"effective_from": "2026-04-01", "effective_to": "2027-03-31", "pf_cap": "15000", "pf_employee_rate": "12", "pf_employer_rate": "12",
                               "esi_employee_rate": "0.75", "esi_employer_rate": "3.25", "notes": "FY 2026-27", "confirmed": True})
        self.record("workforce_preferences", {"daily_hours": "8", "weekly_off": "sunday", "advance_recovery_percent": "100"})

    # ---- helpers
    def record(self, kind, data):
        clean = validate(kind, data, self.org)
        return Record(organization=self.org, kind=kind, key=key_for(kind, clean), data=clean, created_by=self.user).save()

    def employee(self, name, basis="daily", rate="750", pf=False, esi=False, kind="inhouse"):
        return self.record("employees", {"name": name, "joining_date": "2026-01-01", "basis": basis, "rate": rate, "overtime_rate": "100",
                                         "pf_member": pf, "esi_member": esi, "active": True, "employment_type": kind})

    def worked(self, emp, days, site=None):
        for d in days:
            self.record("timesheets", {"employee_id": str(emp.id), "site_id": str(site.id) if site else "", "date": d, "shift": "DAY", "hours": "8",
                                       "billable_units": "1" if site else "0", "billing_rate": "950" if site else "0", "status": "approved"})

    def call(self, view, method="post", body=None, query=""):
        f = RequestFactory()
        request = f.get("/?" + query) if method == "get" else f.post("/", data=json.dumps(body or {}), content_type="application/json")
        request.api_user, request.api_organization = self.user, self.org
        response = unwrap(view)(request)
        return response.status_code, json.loads(response.content)

    def payroll(self, action, **extra):
        run = Record.objects(organization=self.org, kind="payruns", key=self.MONTH).first()
        return self.call(payroll_api.payroll, body={"month": self.MONTH, "action": action, "mode": "automatic", "revision": run.revision if run else None, **extra})

    def october_weekdays(self, count=None):
        days = [date(2026, 10, d).isoformat() for d in range(1, 32) if date(2026, 10, d).weekday() != 6]
        return days[:count] if count else days

    # ---- tests
    def test_fill_from_attendance_sets_pf_and_esi_wages(self):
        ravi = self.employee("Ravi", pf=True, esi=True)
        self.worked(ravi, self.october_weekdays(3))
        status, body = self.call(enhancements.populate_inputs, body={"month": self.MONTH})
        self.assertEqual(status, 200, body)
        inputs = Record.objects(organization=self.org, kind="attendance", key=f"{ravi.id}:{self.MONTH}").first().data
        self.assertEqual((inputs["paid_days"], inputs["pf_wages"], inputs["esi_wages"]), ("3.00", "2250.00", "2250.00"))
        # The user's own amounts survive a refill when they say so.
        Record.objects(id=Record.objects(organization=self.org, kind="attendance").first().id).update_one(set__data__pf_wages="2000.00", set__data__own_wage_bases=True)
        self.call(enhancements.populate_inputs, body={"month": self.MONTH})
        self.assertEqual(Record.objects(organization=self.org, kind="attendance").first().data["pf_wages"], "2000.00")
        status, body = self.payroll("calculate")
        self.assertEqual(status, 200, body)

    def test_monthly_staff_are_paid_for_weekly_off(self):
        asha = self.employee("Asha", basis="monthly", rate="31000", kind="inhouse")
        self.worked(asha, self.october_weekdays())
        status, body = self.payroll("calculate")
        self.assertEqual(status, 200, body)
        row = body["data"]["record"]["data"]["rows"][0]
        self.assertEqual(Decimal(row["inputs"]["paid_days"]), Decimal(31))
        self.assertEqual(row["result"]["gross"], "31000.00")

    def test_daily_workers_are_not_paid_for_weekly_off(self):
        ravi = self.employee("Ravi")
        self.worked(ravi, self.october_weekdays())
        _, body = self.payroll("calculate")
        self.assertEqual(Decimal(body["data"]["record"]["data"]["rows"][0]["inputs"]["paid_days"]), Decimal(27))

    def test_contribution_wages_equal_to_rounded_gross_are_accepted(self):
        result = calculate({"rate": "24000", "basis": "monthly", "pf_member": False, "esi_member": False},
                           {"paid_days": "27", "period_days": "31", "pf_wages": "20903.23", "esi_wages": "20903.23"}, {})
        self.assertEqual(result["gross"], "20903.23")

    def test_pay_all_due_after_a_part_payment(self):
        a, b = self.employee("A"), self.employee("B")
        self.worked(a, self.october_weekdays(10)); self.worked(b, self.october_weekdays(8))
        self.payroll("calculate")
        status, body = self.payroll("approve")
        self.assertEqual(status, 200, body)
        status, body = self.payroll("payment", employee_id=str(a.id), amount="1000", payment_reference="CASH 1", payment_mode="Cash", payment_date="2026-11-02")
        self.assertEqual(status, 200, body)
        status, body = self.payroll("paid", payment_reference="BULK 1", payment_mode="Bank transfer", payment_date="2026-11-03")
        self.assertEqual(status, 200, body)
        data = body["data"]["record"]["data"]
        self.assertEqual((data["status"], data["outstanding_total"]), ("paid", "0.00"))
        self.assertEqual(sum(Decimal(p["amount"]) for p in data["payments"] if p["employee_id"] == str(a.id)), Decimal("7500.00"))
        status, body = self.payroll("paid", payment_reference="BULK 2", payment_mode="Bank transfer", payment_date="2026-11-03")
        self.assertEqual(status, 400)

    def test_summary_shows_who_owes_whom(self):
        a = self.employee("A")
        b = self.employee("B")
        self.worked(a, self.october_weekdays(10)); self.worked(b, self.october_weekdays(4))
        self.record("advances", {"employee_id": str(b.id), "date": "2026-11-10", "amount": "5000", "reference": "V1"})
        self.payroll("calculate"); self.payroll("approve")
        status, body = self.call(workforce.summary, method="get", query="month=2026-10")
        self.assertEqual(status, 200, body)
        team = body["data"]["team"]
        self.assertEqual((team["salary_due"], team["advance_due"]), ("10500.00", "5000.00"))
        people = {p["name"]: p for p in team["people"]}
        self.assertEqual(people["A"]["net"], "7500.00")
        self.assertEqual(people["B"]["net"], "-2000.00")
        self.assertEqual(people["A"]["months"], ["2026-10"])
        self.assertEqual(body["data"]["month_work"]["days"], 14)

    def test_client_invoice_note_is_customer_facing_and_place_of_supply_defaults(self):
        Customer(organization=self.org, name="Pacific Heights", code="C-1", state="Maharashtra").save()
        self.record("gst_settings", {"gstin": "27AAKFS4321M1Z9", "state_code": "27", "registration": "regular", "frequency": "monthly", "legal_name": "Sai Facility"})
        site = self.record("sites", {"name": "Pacific Heights, Baner", "customer_code": "C-1", "start_date": "2026-01-01", "billing_rate": "950", "active": True})
        ravi = self.employee("Ravi", kind="site")
        self.record("assignments", {"employee_id": str(ravi.id), "site_id": str(site.id), "start_date": "2026-10-01", "end_date": "2027-03-31", "shift": "DAY", "billing_rate": "950", "status": "active"})
        self.worked(ravi, self.october_weekdays(5), site)
        status, body = self.call(flow_api.labour_invoice, body={"site_id": str(site.id), "month": self.MONTH, "invoice_date": "2026-11-01", "tax_rate": "18",
                                                              "hsn_code": "998519", "billing_details": {"supply_type": "taxable"}})
        self.assertEqual(status, 200, body)
        inv = Invoice.objects(organization=self.org).first()
        self.assertEqual(inv.notes, "Manpower services at Pacific Heights, Baner for October 2026.")
        self.assertEqual(inv.billing_details["place_of_supply"], "27")
        self.assertEqual(str(inv.subtotal), "4750.00")
        status, body = self.call(workforce.summary, method="get", query="month=2026-10")
        site_row = body["data"]["clients"]["sites"][0]
        self.assertEqual((site_row["unbilled"], site_row["drafts"], site_row["client"]), ("0.00", 1, "Pacific Heights"))


if __name__ == "__main__":
    unittest.main()
