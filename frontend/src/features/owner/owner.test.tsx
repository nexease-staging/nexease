import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import OwnerConsole from './owner-console';
import OwnerLogin from './owner-login';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('@/lib/api/client', () => ({ apiRequest: api, clearCSRFToken: vi.fn() }));

const plans = [{ code: 'plus', name: 'NexEase Plus', price: 349, annual_price: 3499, limits: { users: 10 }, features: [], published: false }];
const org = { id: 'o1', name: 'Mahadev Car Accessories', email: 'm@example.com', active: true, users: 2, membership: { plan: 'plus', status: 'trial', start: '2026-12-01T00:00:00', end: '2026-12-14T00:00:00', suspended: false, limits: {}, features: [], subscription_id: '' } };
const consoleData = { organizations: [org], total: 1, page: 1, plans, billing: [], health: { payments: false, gateway_mode: 'test', ai: true }, audit: [] };
const stats = {
  organizations: { total: 12, new_7d: 2, new_30d: 5 }, users: 30,
  subscriptions: { paying: 4, trial: 3, expired: 1, suspended: 0, inactive: 4 },
  plans: [{ code: 'plus', name: 'NexEase Plus', paying: 3, trial: 2 }], mrr: 1547, revenue_30d: 1396, payments_30d: 4,
  trials_ending: [{ organization_id: 'o1', name: 'Mahadev Car Accessories', email: 'm@example.com', plan: 'plus', end: '2026-12-14T00:00:00' }],
  signups: Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, count: i % 3 })),
  recent: [], partners: { pending: 2, approved: 5, total: 8 }, last_owner_action: null, gateway_mode: 'test',
};

beforeEach(() => {
  vi.clearAllMocks();
  api.mockImplementation(async (path: string) => {
    if (path.startsWith('/saas/owner/stats/')) return { data: stats };
    if (path.startsWith('/saas/owner/console/')) return { data: consoleData };
    return { data: { message: 'Owner action completed.' } };
  });
});

describe('Owner console', () => {
  it('shows platform numbers, trials ending and pending partners', async () => {
    render(<OwnerConsole ownerEmail="owner@nexease.in" onSignedOut={vi.fn()}/>);
    expect(await screen.findByText('₹1,547')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByText('owner@nexease.in')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Partners/ })).toHaveTextContent('2');
    expect(screen.getByText('Trials ending in 7 days').parentElement).toHaveTextContent('Mahadev Car Accessories');
  });

  it('asks for a reason, password and fresh code before an account change', async () => {
    render(<OwnerConsole ownerEmail="owner@nexease.in" onSignedOut={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button', { name: /Organizations/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const drawer = screen.getByRole('dialog', { name: /Mahadev Car Accessories/ });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Suspend' }));
    const confirm = within(drawer).getByRole('group', { name: /Suspend organization/ });
    const apply = within(confirm).getByRole('button', { name: 'Confirm and apply' });
    expect(apply).toBeDisabled();
    fireEvent.change(within(confirm).getByLabelText('Reason or support reference'), { target: { value: 'Customer asked to pause' } });
    fireEvent.change(within(confirm).getByLabelText('Owner password'), { target: { value: 'secret-password' } });
    fireEvent.change(within(confirm).getByLabelText('Fresh authenticator code'), { target: { value: '12ab3456' } });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    await waitFor(() => expect(api).toHaveBeenCalledWith('/saas/owner/console/', expect.objectContaining({ method: 'POST', body: expect.objectContaining({ action: 'suspend', organization_id: 'o1', reason: 'Customer asked to pause', code: '123456' }) })));
    expect(await screen.findByRole('status')).toHaveTextContent('Suspend organization: done.');
  });

  it('returns to sign-in when the owner session has expired', async () => {
    const onSignedOut = vi.fn();
    api.mockRejectedValue(Object.assign(new Error('Owner sign-in with authenticator code is required.'), { status: 401 }));
    render(<OwnerConsole ownerEmail="" onSignedOut={onSignedOut}/>);
    await waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });
});

describe('Owner sign-in', () => {
  it('only enables sign-in with a 6-digit code and shows the server error', async () => {
    api.mockRejectedValueOnce(new Error('Invalid owner credentials or authenticator code.'));
    render(<OwnerLogin onSignedIn={vi.fn()}/>);
    const button = screen.getByRole('button', { name: 'Sign in securely' });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@nexease.in' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Authenticator code'), { target: { value: '654321' } });
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid owner credentials');
  });
});
