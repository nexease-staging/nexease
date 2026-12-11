"""Owner console overview: platform numbers for the signed-in platform owner (read-only)."""
import calendar
from collections import Counter
from datetime import datetime, timedelta

from django.views.decorators.http import require_http_methods
from mongoengine.connection import get_db

from apps.accounts.models import User
from apps.core.services.api_response_service import APIResponseService as R
from apps.organizations.models import Organization

from . import gateway
from .entitlements import ANNUAL_PRICES
from .models import Membership, OwnerAudit, Plan
from .security import owner_required


def _status(m, now):
    if m.suspended:
        return 'suspended'
    if m.status in ('active', 'trial') and m.end <= now:
        return 'expired'
    if m.status == 'active' and m.subscription_id:
        return 'paying'
    if m.status == 'trial':
        return 'trial'
    return 'inactive'


def overview(now=None):
    now = now or datetime.utcnow()
    db = get_db()
    plans = {p.code: p for p in Plan.objects}
    from .demo_seed import current_demo_org_id
    demo = current_demo_org_id()  # the public demo business is not a customer
    orgs = {str(o.id): o for o in Organization.objects.only('id', 'name', 'email', 'created_at') if str(o.id) != demo}
    members = {m.organization_id: m for m in Membership.objects(organization_id__in=list(orgs))}

    counts = Counter(); by_plan = {code: {'name': p.name, 'paying': 0, 'trial': 0} for code, p in plans.items()}
    mrr = 0.0; ending = []
    for oid, org in orgs.items():
        m = members.get(oid)
        st = _status(m, now) if m else 'inactive'
        counts[st] += 1
        if m and st in ('paying', 'trial') and m.plan in by_plan:
            by_plan[m.plan][st] += 1
        if m and st == 'paying' and m.plan in plans:
            if m.cycle == 'yearly':
                mrr += float(ANNUAL_PRICES.get(m.plan) or 0) / 12
            else:
                mrr += plans[m.plan].price_paise / 100
        if m and st == 'trial' and m.end <= now + timedelta(days=7):
            ending.append({'organization_id': oid, 'name': org.name, 'email': org.email, 'plan': m.plan, 'end': m.end.isoformat()})
    ending.sort(key=lambda r: r['end'])

    def since(days):
        return sum(1 for o in orgs.values() if o.created_at and o.created_at >= now - timedelta(days=days))

    start = (now - timedelta(days=29)).date()
    daily = Counter(o.created_at.date() for o in orgs.values() if o.created_at and o.created_at.date() >= start)
    signups = [{'date': (start + timedelta(days=i)).isoformat(), 'count': daily.get(start + timedelta(days=i), 0)} for i in range(30)]

    cutoff = calendar.timegm((now - timedelta(days=30)).timetuple())  # paid_at is a Unix time; now is naive UTC
    revenue = 0; payments = 0
    for p in db.saas_payments.find({'mode': gateway.mode(), 'paid_at': {'$gte': cutoff}}, {'amount_paise': 1, 'refunded_paise': 1}):
        revenue += int(p.get('amount_paise') or 0) - int(p.get('refunded_paise') or 0); payments += 1

    recent = []
    for o in sorted(orgs.values(), key=lambda o: o.created_at or datetime.min, reverse=True)[:6]:
        m = members.get(str(o.id))
        recent.append({'organization_id': str(o.id), 'name': o.name, 'email': o.email,
                       'created_at': o.created_at.isoformat() if o.created_at else '',
                       'plan': m.plan if m else '', 'status': _status(m, now) if m else 'inactive'})

    partners = Counter(r.get('status', 'pending') for r in db.saas_partners.find({}, {'status': 1}))
    return {
        'organizations': {'total': len(orgs), 'new_7d': since(7), 'new_30d': since(30)},
        'users': User.objects.count(),
        'subscriptions': {k: counts.get(k, 0) for k in ('paying', 'trial', 'expired', 'suspended', 'inactive')},
        'plans': [dict(code=c, **v) for c, v in sorted(by_plan.items(), key=lambda kv: plans[kv[0]].price_paise)],
        'mrr': round(mrr, 2),
        'revenue_30d': revenue / 100, 'payments_30d': payments,
        'trials_ending': ending[:10],
        'signups': signups,
        'recent': recent,
        'partners': {'pending': partners.get('pending', 0), 'approved': partners.get('approved', 0), 'total': sum(partners.values())},
        'last_owner_action': (lambda a: a and {'actor': a.actor, 'action': a.action, 'at': a.at.isoformat()})(OwnerAudit.objects.order_by('-at').first()),
        'gateway_mode': gateway.mode(),
    }


@owner_required
@require_http_methods(['GET'])
def owner_stats(request):
    return R.success(data=overview(), request=request)
