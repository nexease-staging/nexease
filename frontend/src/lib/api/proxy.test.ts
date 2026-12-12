import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';

const fetchMock = vi.fn();
vi.mock('@/lib/mobile-config', () => ({savedServer: () => ''}));
vi.mock('@/components/nex-feedback', () => ({notify: vi.fn()}));

async function load(proxy: string) {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_API_BASE_URL', 'https://nexease-backend.example/api/v1');
  vi.stubEnv('NEXT_PUBLIC_API_PROXY', proxy);
  return import('./client');
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({success: true, data: {csrf: {token: 't'}, ok: 1}}), {status: 200, headers: {'content-type': 'application/json'}}));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('same-site API proxy (iPhone and Safari sign-in)', () => {
  it('sends web requests through the app address without the trailing slash', async () => {
    const {proxiedURL} = await load('/nx-api');
    expect(proxiedURL('/auth/csrf/')).toBe('/nx-api/auth/csrf');
    expect(proxiedURL('/invoices/?page=2&q=a/b')).toBe('/nx-api/invoices?page=2&q=a/b');
    expect(proxiedURL('/business/quotations/EST-1/pdf/')).toBe('/nx-api/business/quotations/EST-1/pdf');
  });
  it('uses the proxy for real requests, CSRF included', async () => {
    const {apiRequest} = await load('/nx-api');
    await apiRequest('/auth/login/', {method: 'POST', body: {email: 'a@b.c'}});
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual(['/nx-api/auth/csrf', '/nx-api/auth/login']);
  });
  it('calls the API directly when there is no proxy', async () => {
    const {apiRequest} = await load('');
    await apiRequest('/auth/me/');
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://nexease-backend.example/api/v1/auth/me/');
  });
});
