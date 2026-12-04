import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET as example } from '@app/api/protected/example/route';
import { POST as sendEmail } from '@app/api/email/send/route';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { verifyApiAuth } from '@/lib/middleware/auth';

const { send, batch, bind, prepare, from } = vi.hoisted(() => {
  const bind = vi.fn();
  return { bind, prepare: vi.fn(() => ({ bind })), batch: vi.fn(), send: vi.fn(), from: vi.fn() };
});
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: vi.fn() }));
vi.mock('@/lib/middleware/auth', () => ({ verifyApiAuth: vi.fn() }));
vi.mock('@server/services/email.service', () => ({
  EmailError: Error,
  getEmailService: () => ({ send }),
}));
vi.mock('@server/supabase/supabaseAdmin', () => ({ supabaseAdmin: { from } }));

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.resetAllMocks();
  prepare.mockReturnValue({ bind });
  vi.mocked(getCloudflareContext).mockReturnValue({
    env: {
      ACCOUNT_READS_ON_D1: '1',
      EMAIL_LIFECYCLE_DELIVERY_ON_D1: '1',
      APP_DB: { prepare, batch },
    },
  } as unknown as ReturnType<typeof getCloudflareContext>);
});

it('returns the D1 profile for the authenticated request and denies an unprovisioned account', async () => {
  const profile = { id: owner, subscription_credits_balance: 7, purchased_credits_balance: 3 };
  batch.mockResolvedValueOnce([{ results: [profile] }]).mockResolvedValueOnce([{ results: [] }]);
  const request = new NextRequest('https://example.test/api/protected/example?userId=' + other, {
    headers: { 'X-User-Id': owner },
  });
  const result = await example(request);
  expect(result.status).toBe(200);
  expect((await result.json()).user.profile).toEqual(profile);
  expect(bind).toHaveBeenCalledWith(owner);
  expect((await example(request)).status).toBe(404);
  expect(from).not.toHaveBeenCalled();
});

it('sends only when the verified D1 account is an administrator', async () => {
  const message = {
    to: 'preview@example.test',
    template: 'welcome',
    data: { userName: 'Preview' },
  };
  const request = () =>
    new NextRequest('https://example.test/api/email/send', {
      method: 'POST',
      headers: { 'X-User-Id': other, 'content-type': 'application/json' },
      body: JSON.stringify(message),
    });
  vi.mocked(verifyApiAuth).mockResolvedValue({ user: { id: owner } });
  batch
    .mockResolvedValueOnce([{ results: [{ role: 'user' }] }])
    .mockResolvedValueOnce([{ results: [{ role: 'admin' }] }]);
  send.mockResolvedValue({ success: true, id: 'preview-message' });
  expect((await sendEmail(request())).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
  expect((await sendEmail(request())).status).toBe(200);
  expect(send).toHaveBeenCalledExactlyOnceWith({ ...message, type: 'transactional' });
  expect(bind.mock.calls).toEqual([[owner], [owner]]);
  expect(from).not.toHaveBeenCalled();
});
