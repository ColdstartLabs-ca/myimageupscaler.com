import { getCloudflareContext } from '@opennextjs/cloudflare';
import { CutoverWebhookInbox } from '@server/cloudflare/cutover-webhook-inbox.mjs';
import type Stripe from 'stripe';

type WebhookWriter = 'supabase' | 'cloudflare';

interface ICutoverState {
  authority: WebhookWriter;
  epoch: number;
  fenced: boolean;
}

interface IWebhookCutoverBindings {
  CUTOVER_INBOX?: unknown;
  STRIPE_RECEIPTS_ON_D1?: string;
  CUTOVER_CONTROL?: {
    getByName(name: string): {
      status(): Promise<ICutoverState>;
      acquireWrite(operationId: string, authority: WebhookWriter, epoch: number): Promise<unknown>;
      finishWrite(
        operationId: string,
        outcome: 'committed' | 'aborted' | 'uncertain',
        proof?: string
      ): Promise<unknown>;
    };
  };
}

function getWebhookBindings(): IWebhookCutoverBindings {
  try {
    const { env } = getCloudflareContext();
    return env as typeof env & IWebhookCutoverBindings;
  } catch {
    return {};
  }
}

export async function beginWebhookDelivery(event: Stripe.Event) {
  const { CUTOVER_INBOX, CUTOVER_CONTROL, STRIPE_RECEIPTS_ON_D1 } = getWebhookBindings();
  if (!CUTOVER_INBOX) return;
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

export async function beginWebhookRecovery(authority: WebhookWriter) {
  const { CUTOVER_INBOX, CUTOVER_CONTROL, STRIPE_RECEIPTS_ON_D1 } = getWebhookBindings();
  if (!CUTOVER_INBOX) return;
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
