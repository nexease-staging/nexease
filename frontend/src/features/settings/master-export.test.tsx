import {render, screen, fireEvent, waitFor} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {describe, it, expect, vi, beforeEach} from 'vitest';
import MasterExport, {fileSize} from './master-export';
import {navigationSections} from '@/config/navigation';
import {allReports} from '@/features/reports/catalog';

const mocks = vi.hoisted(() => ({role: 'Admin', api: vi.fn(), binary: vi.fn(), download: vi.fn(), confirm: vi.fn(), notify: vi.fn()}));
vi.mock('@/features/auth/auth-context', () => ({useAuth: () => ({authentication: {role: {name: mocks.role, permissions: []}}})}));
vi.mock('@/lib/api/client', () => ({apiRequest: mocks.api, apiBinaryRequest: mocks.binary}));
vi.mock('@/lib/browser/download', () => ({downloadBlob: mocks.download}));
vi.mock('@/components/nex-feedback', () => ({confirmAction: mocks.confirm, notify: mocks.notify}));

const ready = {id: 'e1', status: 'ready', created_at: '2026-12-21T08:00:00', expires_at: '2026-12-28T08:00:00', size: 2_400_000, filename: 'NexEase-kulkarni-full-export-2026-12-21.zip', files: 64, records: 1520, error: '', requested_by: 'owner@kulkarni.example'};

function show() {
  return render(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}><MasterExport/></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.role = 'Admin';
  mocks.api.mockImplementation(async (path: string, options?: {method?: string}) => {
    if (options?.method === 'POST') return {data: {...ready, id: 'e2', status: 'queued'}};
    if (options?.method === 'DELETE') return {data: {id: 'e1'}};
    return {data: {exports: [ready], keep_days: 7}};
  });
});

describe('Export all data', () => {
  it('lists exports and downloads the ZIP', async () => {
    mocks.binary.mockResolvedValue({blob: new Blob(['zip']), filename: null, contentType: 'application/zip'});
    show();
    expect(await screen.findByText(/1,520 records/)).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name: /Download export/}));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(expect.any(Blob), ready.filename));
    expect(mocks.binary).toHaveBeenCalledWith('/business/master-export/e1/');
  });

  it('starts a new export', async () => {
    show();
    await screen.findByText(/1,520 records/);
    fireEvent.click(screen.getByRole('button', {name: 'Prepare full export'}));
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/business/master-export/', {method: 'POST', body: {}}));
  });

  it('asks before deleting', async () => {
    mocks.confirm.mockResolvedValue(true);
    show();
    await screen.findByText(/1,520 records/);
    fireEvent.click(screen.getByRole('button', {name: /Delete export/}));
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/business/master-export/e1/', {method: 'DELETE'}));
  });

  it('explains that only an Admin can export', () => {
    mocks.role = 'Staff';
    show();
    expect(screen.getByRole('status')).toHaveTextContent('Only a system Admin');
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('formats sizes', () => {
    expect(fileSize(2_400_000)).toBe('2.3 MB');
    expect(fileSize(300)).toBe('1 KB');
  });
});

describe('Reports menu', () => {
  it('lives under Administration, not Sales', () => {
    const find = (label: string) => navigationSections.find((s) => s.label === label)!;
    expect(find('Sales').items.some((i) => i.href === '/reports')).toBe(false);
    expect(find('Administration').items.map((i) => i.href)).toEqual(expect.arrayContaining(['/reports', '/settings/export']));
  });

  it('covers every part of the business with unique reports', () => {
    const ids = allReports.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const group of ['Sales', 'Purchases', 'Payments', 'Documents', 'GST', 'Stock', 'Expenses', 'Accounts', 'Workforce', 'Lists']) {
      expect(allReports.some((r) => r.group === group)).toBe(true);
    }
  });
});

describe('links between import and export', () => {
  it('export page links to Data migration', async () => {
    show();
    expect(await screen.findByRole('link', {name: 'Data migration'})).toHaveAttribute('href', '/data-migration');
  });
});
