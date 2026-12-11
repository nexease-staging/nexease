import bootstrap
import os, json, time, unittest
from datetime import datetime, timedelta
from unittest.mock import patch
from django.test import RequestFactory
from django.contrib.auth.hashers import make_password
from cryptography.fernet import Fernet
from mongoengine.connection import get_db
from apps.organizations.models import Organization
from apps.saas.models import Membership, PlatformOwner
from apps.saas.entitlements import seed
from apps.saas.security import cipher
from apps.saas import owner_stats


class Session(dict):
    def cycle_key(self): pass


class OwnerStatsTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {'SAAS_ENFORCEMENT': 'true', 'OWNER_ENCRYPTION_KEY': Fernet.generate_key().decode()})
        self.env.start()
        for c in get_db().list_collection_names(): get_db().drop_collection(c)
        seed()
        now = datetime.utcnow()
        self.paying = Organization(name='Paying Co', email='p@example.com').save()
        self.yearly = Organization(name='Yearly Co', email='y@example.com').save()
        self.trial = Organization(name='Trial Co', email='t@example.com').save()
        self.old = Organization(name='Old Co', email='o@example.com', created_at=now - timedelta(days=60)).save()
        Membership(organization_id=str(self.paying.id), plan='plus', status='active', subscription_id='sub_1', end=now + timedelta(days=20)).save()
        Membership(organization_id=str(self.yearly.id), plan='pro', cycle='yearly', status='active', subscription_id='sub_2', end=now + timedelta(days=300)).save()
        Membership(organization_id=str(self.trial.id), plan='pro', status='trial', end=now + timedelta(days=3)).save()
        Membership(organization_id=str(self.old.id), plan='basic', status='trial', end=now - timedelta(days=1)).save()
        get_db().saas_payments.insert_many([
            {'_id': 'pay_1', 'mode': 'test', 'amount_paise': 34900, 'refunded_paise': 0, 'paid_at': int(time.time()) - 86400},
            {'_id': 'pay_2', 'mode': 'test', 'amount_paise': 59900, 'refunded_paise': 59900, 'paid_at': int(time.time()) - 86400},
            {'_id': 'pay_3', 'mode': 'test', 'amount_paise': 99900, 'refunded_paise': 0, 'paid_at': int(time.time()) - 86400 * 45},
        ])
        get_db().saas_partners.insert_many([{'_id': 'a', 'status': 'pending'}, {'_id': 'b', 'status': 'approved'}])

    def tearDown(self): self.env.stop()

    def test_overview_counts_and_money(self):
        with patch('apps.saas.gateway.mode', return_value='test'):
            d = owner_stats.overview()
        self.assertEqual(d['organizations'], {'total': 4, 'new_7d': 3, 'new_30d': 3})
        self.assertEqual(d['subscriptions']['paying'], 2)
        self.assertEqual(d['subscriptions']['trial'], 1)
        self.assertEqual(d['subscriptions']['expired'], 1)
        self.assertAlmostEqual(d['mrr'], 349 + 5999 / 12, places=2)  # monthly Plus + yearly Pro spread over 12 months
        self.assertEqual(d['revenue_30d'], 349.0)  # refunded and older payments are left out
        self.assertEqual([t['name'] for t in d['trials_ending']], ['Trial Co'])
        self.assertEqual(d['partners'], {'pending': 1, 'approved': 1, 'total': 2})
        self.assertEqual(len(d['signups']), 30)
        self.assertEqual(sum(s['count'] for s in d['signups']), 3)
        plus = next(p for p in d['plans'] if p['code'] == 'plus'); pro = next(p for p in d['plans'] if p['code'] == 'pro')
        self.assertEqual((plus['paying'], pro['paying'], pro['trial']), (1, 1, 1))

    def test_requires_owner_session(self):
        r = RequestFactory().get('/'); r.session = Session()
        self.assertEqual(owner_stats.owner_stats(r).status_code, 401)
        o = PlatformOwner(email='owner@example.com', password=make_password('Owner-password-long123!'), totp_secret=cipher().encrypt(b'JBSWY3DPEHPK3PXP').decode()).save()
        r.session['nexease_owner'] = {'email': o.email, 'generation': o.generation, 'at': time.time()}
        res = owner_stats.owner_stats(r)
        self.assertEqual(res.status_code, 200)
        self.assertIn('mrr', json.loads(res.content)['data'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
