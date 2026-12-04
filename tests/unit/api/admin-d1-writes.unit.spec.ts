import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  verify: vi.fn(),
  from: vi.fn(),
  auth: { admin: { deleteUser: vi.fn() } },
  cancel: vi.fn(),
  deleteAccount: vi.fn(),
}));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.context }));
vi.mock('@/lib/middleware/auth', () => ({ verifyApiAuth: mocks.verify }));
vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, auth: mocks.auth },
}));
vi.mock('@/server/stripe', () => ({ stripe: { subscriptions: { cancel: mocks.cancel } } }));
vi.mock('@server/cloudflare/account-deletion', () => ({ deleteD1Account: mocks.deleteAccount }));

import { POST as postSubscription } from '@app/api/admin/subscription/route';
import { PATCH, DELETE } from '@app/api/admin/users/[userId]/route';

function d1(flag: string, rows: Record<string, unknown[]> = {}) {
  const statements: { sql: string; values: unknown[] }[] = [];
  const database = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({ sql, values }),
    }),
    batch: vi.fn(async (batch: { sql: string; values: unknown[] }[]) =>
      batch.map(statement => {
        statements.push(statement);
        if (statement.sql.includes('SELECT role FROM profiles'))
          return { results: [{ role: 'admin' }] };
        const key = Object.keys(rows).find(fragment => statement.sql.includes(fragment));
        return { results: key ? rows[key] : [] };
      })
    ),
  };
  mocks.context.mockReturnValue({ env: { [flag]: '1', APP_DB: database } });
  return statements;
}

const request = (method: string, body?: unknown) =>
  new NextRequest(`https://preview.example.test/api/admin/x`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const params = { params: Promise.resolve({ userId: USER_ID }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verify.mockResolvedValue({ user: { id: 'admin-id' } });
});

describe('admin writers on Cloudflare D1', () => {
  it('cancels a subscription through D1 without touching Supabase', async () => {
    const statements = d1('SUBSCRIPTION_MANAGEMENT_ON_D1', {
      'FROM subscriptions': [{ id: 'sub_1', status: 'active', price_id: 'price_1' }],
    });
    mocks.cancel.mockResolvedValue({});
    const response = await postSubscription(request('POST', { userId: USER_ID, action: 'cancel' }));
    expect(response.status).toBe(200);
    expect(mocks.cancel).toHaveBeenCalledWith('sub_1');
    const writes = statements.filter(s => s.sql.startsWith('UPDATE'));
    expect(writes.map(s => s.sql.split(' SET')[0])).toEqual([
      'UPDATE subscriptions',
      'UPDATE profiles',
    ]);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('clears the profile on D1 when an admin cancels a user without a subscription', async () => {
    const statements = d1('SUBSCRIPTION_MANAGEMENT_ON_D1');
    const response = await postSubscription(request('POST', { userId: USER_ID, action: 'cancel' }));
    expect(response.status).toBe(200);
    expect(statements.filter(s => s.sql.startsWith('UPDATE profiles'))).toHaveLength(1);
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('patches the profile through D1 and returns the updated row', async () => {
    const statements = d1('ACCOUNT_SETUP_ON_D1', {
      'UPDATE profiles': [{ id: USER_ID, role: 'admin' }],
    });
    const response = await PATCH(request('PATCH', { role: 'admin' }), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { id: USER_ID, role: 'admin' } });
    const update = statements.find(s => s.sql.startsWith('UPDATE profiles'));
    expect(update?.sql).toContain('role = ?');
    expect(update?.values).toContain(USER_ID);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('answers 404 when the D1 profile does not exist', async () => {
    d1('ACCOUNT_SETUP_ON_D1');
    expect((await PATCH(request('PATCH', { role: 'user' }), params)).status).toBe(404);
  });

  it('rejects a status the D1 profile table cannot store', async () => {
    d1('ACCOUNT_SETUP_ON_D1');
    expect(
      (await PATCH(request('PATCH', { subscription_status: 'incomplete' }), params)).status
    ).toBe(400);
  });

  it('deletes the account through the D1 account deletion and skips the Supabase auth admin', async () => {
    const statements = d1('ACCOUNT_DELETE_ON_D1');
    mocks.deleteAccount.mockResolvedValue({ hadStripeCustomer: false });
    const response = await DELETE(request('DELETE'), params);
    expect(response.status).toBe(200);
    expect(mocks.deleteAccount).toHaveBeenCalledWith(expect.anything(), USER_ID);
    expect(statements.some(s => s.sql.startsWith('DELETE'))).toBe(false);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it('answers 404 when the D1 account is already gone', async () => {
    d1('ACCOUNT_DELETE_ON_D1');
    mocks.deleteAccount.mockResolvedValue(null);
    expect((await DELETE(request('DELETE'), params)).status).toBe(404);
  });
});
