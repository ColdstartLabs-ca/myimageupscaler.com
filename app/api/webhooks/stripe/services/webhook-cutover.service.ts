import { getCloudflareContext } from '@opennextjs/cloudflare';
import { CutoverWebhookInbox } from '@server/cloudflare/cutover-webhook-inbox.mjs';
import type Stripe from 'stripe';

interface ICutoverState {
  authority: 'supabase' | 'cloudflare';
  epoch: number;
  fenced: boolean;
}

interface IWebhookCutoverBindings {
  CUTOVER_INBOX?: unknown;
  CUTOVER_CONTROL?: {
    getByName(name: string): {
      status(): Promise<ICutoverState>;
      acquireWrite(operationId: string, authority: 'supabase', epoch: number): Promise<unknown>;
      finishWrite(
        operationId: string,
        outcome: 'committed' | 'uncertain',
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
  const { CUTOVER_INBOX, CUTOVER_CONTROL } = getWebhookBindings();
  if (!CUTOVER_INBOX) return;
  if (!CUTOVER_CONTROL) throw new Error('Webhook cutover control is unavailable');

  const control = CUTOVER_CONTROL.getByName('application');
  let state = await control.status();
  if (!state.fenced && state.authority === 'supabase') {
    const operationId = crypto.randomUUID();
    try {
      await control.acquireWrite(operationId, 'supabase', state.epoch);
      return (outcome: 'committed' | 'uncertain') =>
        outcome === 'committed'
          ? control.finishWrite(operationId, outcome, `Stripe receipt ${event.id}`)
          : control.finishWrite(operationId, outcome);
    } catch (error) {
      state = await control.status();
      if (!state.fenced && state.authority === 'supabase') throw error;
    }
  }

  await new CutoverWebhookInbox(CUTOVER_INBOX).enqueue(event, state.epoch);
  return 'queued';
}
