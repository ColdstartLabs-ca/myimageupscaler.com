import { NextRequest } from 'next/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { POST } from '../../../app/api/webhooks/stripe/route';
import { beginWebhookRecovery } from '../../../app/api/webhooks/stripe/services/webhook-cutover.service';

const mocks = vi.hoisted(() => ({
  bindings: vi.fn(),
  verify: vi.fn(),
  status: vi.fn(),
  acquire: vi.fn(),
  finish: vi.fn(),
  enqueue: vi.fn(),
  claimReceipt: vi.fn(),
  process: vi.fn(),
  completeReceipt: vi.fn(),
  failReceipt: vi.fn(),
  deliveryProof: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.bindings }));
vi.mock('@server/cloudflare/cutover-webhook-inbox.mjs', () => ({
  CutoverWebhookInbox: class {
    enqueue = mocks.enqueue;
  },
}));
vi.mock('../../../app/api/webhooks/stripe/services/webhook-verification.service', () => ({
  WebhookVerificationService: { verifyWebhook: mocks.verify },
}));
vi.mock('../../../app/api/webhooks/stripe/services/idempotency.service', () => ({
  IdempotencyService: {
    checkAndClaimEvent: mocks.claimReceipt,
    markEventCompleted: mocks.completeReceipt,
    markEventFailed: mocks.failReceipt,
  },
}));
vi.mock('@server/services/stripe-webhook-event-processor', () => ({
  extractPreviousPriceId: vi.fn(),
  processStripeWebhookEvent: mocks.process,
}));

vi.mock('@server/cloudflare/webhook-events.mjs', () => ({
  D1WebhookEvents: class {
    checkAndClaimEvent = mocks.claimReceipt;
    markEventCompleted = mocks.completeReceipt;
    markEventFailed = mocks.failReceipt;
    deliveryProof = mocks.deliveryProof;
  },
}));

const event = {
  id: 'evt_test_cutover',
  type: 'invoice.paid',
  data: { object: { id: 'in_test_cutover' } },
};
const post = () =>
  POST(new NextRequest('https://example.test/api/webhooks/stripe', { method: 'POST' }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.verify.mockResolvedValue({ event });
  mocks.bindings.mockReturnValue({
    env: {
      CUTOVER_INBOX: {},
      CUTOVER_CONTROL: {
        getByName: () => ({
          status: mocks.status,
          acquireWrite: mocks.acquire,
          finishWrite: mocks.finish,
        }),
      },
    },
  });
  mocks.status.mockResolvedValue({ authority: 'supabase', epoch: 2, fenced: true });
  mocks.claimReceipt.mockResolvedValue({ isNew: true });
  mocks.deliveryProof.mockResolvedValue('Stripe receipt d1-row');
  mocks.process.mockResolvedValue({ handled: true });
});

test('acknowledges a signed webhook after durable inbox acceptance while fenced', async () => {
  const response = await post();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ received: true, queued: true });
  expect(mocks.enqueue).toHaveBeenCalledWith(event, 2);
  expect(mocks.claimReceipt).not.toHaveBeenCalled();
  expect(mocks.process).not.toHaveBeenCalled();
});

test('asks Stripe to retry when inbox acceptance fails and verifies signatures before intake', async () => {
  mocks.enqueue.mockRejectedValueOnce(new Error('D1 unavailable'));
  expect((await post()).status).toBe(500);
  expect(mocks.process).not.toHaveBeenCalled();

  mocks.enqueue.mockClear();
  mocks.verify.mockRejectedValueOnce(new Error('Invalid Stripe signature'));
  expect((await post()).status).toBe(400);
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

test('holds a legacy writer lease until processing finishes and keeps an uncertain write fenced', async () => {
  mocks.status.mockResolvedValue({ authority: 'supabase', epoch: 2, fenced: false });
  expect((await post()).status).toBe(200);
  expect(mocks.acquire).toHaveBeenCalledWith(expect.any(String), 'supabase', 2);
  const operationId = mocks.acquire.mock.calls[0][0];
  expect(mocks.acquire.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.process.mock.invocationCallOrder[0]
  );
  expect(mocks.finish).toHaveBeenCalledWith(
    operationId,
    'committed',
    'Stripe receipt evt_test_cutover'
  );

  mocks.process.mockRejectedValueOnce(new Error('Processor response timed out'));
  expect((await post()).status).toBe(500);
  expect(mocks.finish).toHaveBeenLastCalledWith(mocks.acquire.mock.calls[1][0], 'uncertain');
});

test('queues an event when the fence closes during legacy lease acquisition', async () => {
  mocks.status
    .mockResolvedValueOnce({ authority: 'supabase', epoch: 2, fenced: false })
    .mockResolvedValueOnce({ authority: 'supabase', epoch: 2, fenced: true });
  mocks.acquire.mockRejectedValueOnce(new Error('Writes are fenced'));
  expect((await post()).status).toBe(200);
  expect(mocks.enqueue).toHaveBeenCalledWith(event, 2);
  expect(mocks.process).not.toHaveBeenCalled();
});

test('fails closed if controlled legacy processing cannot record the Stripe receipt', async () => {
  mocks.status.mockResolvedValue({ authority: 'supabase', epoch: 2, fenced: false });
  mocks.claimReceipt.mockRejectedValueOnce(new Error('Receipt database unavailable'));
  expect((await post()).status).toBe(500);
  expect(mocks.process).not.toHaveBeenCalled();
  expect(mocks.finish).toHaveBeenCalledWith(mocks.acquire.mock.calls[0][0], 'uncertain');
});

test('holds events while Cloudflare processing is pending and refuses intake without a controller', async () => {
  mocks.status.mockResolvedValueOnce({ authority: 'cloudflare', epoch: 3, fenced: false });
  expect((await post()).status).toBe(200);
  expect(mocks.enqueue).toHaveBeenCalledWith(event, 3);
  expect(mocks.acquire).not.toHaveBeenCalled();

  mocks.bindings.mockReturnValueOnce({ env: { CUTOVER_INBOX: {} } });
  expect((await post()).status).toBe(500);
  expect(mocks.process).not.toHaveBeenCalled();
});

test('runs the signed webhook through D1 under an active Cloudflare writer lease', async () => {
  const { env } = mocks.bindings();
  Object.assign(env, { APP_DB: {}, STRIPE_RECEIPTS_ON_D1: '1' });
  mocks.status.mockResolvedValue({ authority: 'cloudflare', epoch: 3, fenced: false });

  expect((await post()).status).toBe(200);
  expect(mocks.enqueue).not.toHaveBeenCalled();
  expect(mocks.acquire).toHaveBeenCalledWith(expect.any(String), 'cloudflare', 3);
  expect(mocks.completeReceipt).toHaveBeenCalledWith(event.id);
  expect(mocks.finish).toHaveBeenCalledWith(
    mocks.acquire.mock.calls[0][0],
    'committed',
    'Stripe receipt evt_test_cutover'
  );
});

test('closes a duplicate write lease without recording a new Cloudflare write', async () => {
  const { env } = mocks.bindings();
  Object.assign(env, { APP_DB: {}, STRIPE_RECEIPTS_ON_D1: '1' });
  mocks.status.mockResolvedValue({ authority: 'cloudflare', epoch: 3, fenced: false });
  mocks.claimReceipt.mockResolvedValue({ isNew: false, existingStatus: 'completed' });

  expect((await post()).status).toBe(200);
  expect(mocks.process).not.toHaveBeenCalled();
  expect(mocks.finish).toHaveBeenCalledWith(
    mocks.acquire.mock.calls[0][0],
    'aborted',
    expect.stringContaining(event.id)
  );
});

test('leaves a Cloudflare writer uncertain when the durable receipt cannot be confirmed', async () => {
  const { env } = mocks.bindings();
  Object.assign(env, { APP_DB: {}, STRIPE_RECEIPTS_ON_D1: '1' });
  mocks.status.mockResolvedValue({ authority: 'cloudflare', epoch: 3, fenced: false });
  mocks.deliveryProof.mockResolvedValue(null);

  expect((await post()).status).toBe(500);
  expect(mocks.finish).toHaveBeenCalledWith(mocks.acquire.mock.calls[0][0], 'uncertain');
});

test('fails closed when write leases are on but the inbox is not bound', async () => {
  mocks.bindings.mockReturnValue({ env: { CUTOVER_WRITE_LEASES: '1' } });
  expect((await post()).status).toBe(500);
  expect(mocks.process).not.toHaveBeenCalled();
  await expect(beginWebhookRecovery('supabase')).rejects.toThrow('inbox is unavailable');

  mocks.bindings.mockReturnValue({ env: {} });
  expect((await post()).status).toBe(200);
  expect(mocks.process).toHaveBeenCalledTimes(1);
});
