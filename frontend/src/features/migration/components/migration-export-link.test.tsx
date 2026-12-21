import {render, screen} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {describe, it, expect, vi} from 'vitest';
import MigrationHub from './migration-hub';

const role = vi.hoisted(() => ({name: 'Admin'}));
vi.mock('@/features/auth/auth-context', () => ({useAuth: () => ({authentication: {role: {name: role.name, permissions: []}}})}));
vi.mock('../api', () => ({listMigrationBatches: async () => ({migrations: []})}));
vi.mock('./migration-wizard', () => ({default: () => null, errorText: () => ''}));

function show() {
  return render(<QueryClientProvider client={new QueryClient()}><MigrationHub/></QueryClientProvider>);
}

describe('Data migration export link', () => {
  it('admins see the link to Export all data', () => {
    show();
    expect(screen.getByRole('link', {name: /Moving from NexEase to other software/})).toHaveAttribute('href', '/settings/export');
  });
  it('other roles do not', () => {
    role.name = 'Staff';
    show();
    expect(screen.queryByRole('link', {name: /Moving from NexEase/})).toBeNull();
  });
});
