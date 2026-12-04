import { getCloudflareContext } from '@opennextjs/cloudflare';
import { CutoverWebhookInbox } from '@server/cloudflare/cutover-webhook-inbox.mjs';
import type Stripe from 'stripe';
import type { ICutoverWriteBindings, WriteAuthority } from '@server/cloudflare/cutover-write';

interface IWebhookCutoverBindings extends ICutoverWriteBindings {
  CUTOVER_INBOX?: unknown;
  STRIPE_RECEIPTS_ON_D1?: string;
}

function getWebhookBindings(): IWebhookCutoverBindings {
  try {
    const { env } = getCloudflareContext();
    return env as typeof env & IWebhookCutoverBindings;
  } catch {
    return {};
  }
}

// These routes are exempt from the request gate, so a fenced deployment without the inbox must
// fail closed (Stripe retries) instead of writing through an active fence.
function requireInboxWhenFenced({ CUTOVER_INBOX, CUTOVER_WRITE_LEASES }: IWebhookCutoverBindings) {
  if (CUTOVER_INBOX) return true;
  if (CUTOVER_WRITE_LEASES === '1') throw new Error('Webhook cutover inbox is unavailable');
  return false;
}

export async function beginWebhookDelivery(event: Stripe.Event) {
  const bindings = getWebhookBindings();
  const { CUTOVER_INBOX, CUTOVER_CONTROL, STRIPE_RECEIPTS_ON_D1 } = bindings;
  if (!requireInboxWhenFenced(bindings)) return;
  if (!CUTOVER_CONTROL) throw new Error('Webhook cutover control is unavailable');

  const authority = STRIPE_RECEIPTS_ON_D1 === '1' ? 'cloudflare' : 'supabase';
  const control = CUTOVER_CONTROL.getByName('application');
  let state = await control.status();
  if (!state.fenced && state.authority === authority) {
    const operationId = crypto.randomUUID();
    try {
      await control.acquireWrite(operationId, authority, state.epoch);
      return (outcome: 'committed' | 'aborted' | 'uncertain') =>
        outcome === 'uncertain'
          ? control.finishWrite(operationId, outcome)
          : control.finishWrite(
              operationId,
              outcome,
              outcome === 'aborted'
                ? `Duplicate Stripe event ${event.id}`
                : `Stripe receipt ${event.id}`
            );
    } catch (error) {
      state = await control.status();
      if (!state.fenced && state.authority === authority) throw error;
    }
  }

  await new CutoverWebhookInbox(CUTOVER_INBOX).enqueue(event, state.epoch);
  return 'queued';
}

export async function beginWebhookRecovery(authority: WriteAuthority) {
  const bindings = getWebhookBindings();
  const { CUTOVER_INBOX, CUTOVER_CONTROL, STRIPE_RECEIPTS_ON_D1 } = bindings;
  if (!requireInboxWhenFenced(bindings)) return;
  if (!CUTOVER_CONTROL) throw new Error('Webhook cutover control is unavailable');

  const processingAuthority = STRIPE_RECEIPTS_ON_D1 === '1' ? 'cloudflare' : 'supabase';
  const control = CUTOVER_CONTROL.getByName('application');
  const state = await control.status();
  if (state.fenced || state.authority !== authority || processingAuthority !== authority)
    return 'deferred';

  const operationId = crypto.randomUUID();
  try {
    await control.acquireWrite(operationId, authority, state.epoch);
  } catch (error) {
    const current = await control.status();
    if (current.fenced || current.authority !== authority || current.epoch !== state.epoch)
      return 'deferred';
    throw error;
  }
  return {
    inbox: new CutoverWebhookInbox(CUTOVER_INBOX),
    finish(syncRunId: string | null) {
      return syncRunId
        ? control.finishWrite(operationId, 'committed', 'Stripe recovery run ' + syncRunId)
        : control.finishWrite(operationId, 'uncertain');
    },
  };
}
