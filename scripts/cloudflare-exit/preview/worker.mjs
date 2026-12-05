import { AsyncLocalStorage } from 'node:async_hooks';
import application from '../../../worker.mjs';
import { handleTailEvents } from '../../../workers/upscale-refund-tail/index.ts';
import { CutoverWebhookInbox } from '../../../server/cloudflare/cutover-webhook-inbox.mjs';
import { operateCutover } from '../../../server/cloudflare/cutover-operator.mjs';
import {
  applyAccountBatch,
  applyFinanceBatch,
  importAccountSnapshotPage,
} from '../account-snapshot.mjs';
import { importCreditSnapshotPage } from '../credit-snapshot.mjs';
import { applyCreditBalanceBatch } from '../credit-balance-replication.mjs';
import { applySessionRevocationBatch } from '../session-revocation-replication.mjs';
import { applyIdentityBlockBatch } from '../identity-block-replication.mjs';
import { applyRefreshTokenBatch } from '../refresh-token-replication.mjs';
import { serveFixture } from './fixture.mjs';
import {
  invoiceCapped,
  invoicePayment,
  invoiceRenewal,
  makePreviewInvoice,
} from './invoice-fixture.mjs';
import { oauthFixture } from './oauth-fixture.mjs';
import { stripeWriterEvent } from './stripe-writer-fixture.mjs';
import { previewDispute, previewDisputeProvider } from './dispute-fixture.mjs';
import { planChangeFixture } from './subscription-plan-change-fixture.mjs';
import { lifecycleSubscription, lifecycleInvoice } from './subscription-lifecycle-fixture.mjs';
import {
  acceptPreviewUpload,
  issuePreviewUpload,
  readPreviewInput,
  uploadPath,
} from './r2-input.mjs';

export * from '../../../worker.mjs';
const scope = new AsyncLocalStorage();
const realFetch = globalThis.fetch.bind(globalThis);
const fixtureHost = 'miu-supabase-exit-preview.jfurtado141.workers.dev';
const fixturePrefix = '/__preview/supabase';
const fixtureR2 = 'miu-supabase-exit-fixtures.r2.cloudflarestorage.com';
const fixtureDelivery = 'miu-supabase-exit-preview.replicate.delivery';

const fixtureInput =
  '/miu-private/inputs/dddddddd-dddd-4ddd-8ddd-dddddddddddd/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.webp';
const fixtureOutput = `https://${fixtureDelivery}/synthetic.webp`;
const resetMailKey = 'preview-mail/password-reset';
const previewRegistrationEmail = /^preview-native-[a-f0-9-]{36}@example\.test$/;
const previewAdminCreditTarget = '68333333-3333-4333-8333-333333333333';
const previewBanditAssignment = /^preview-bandit-[a-f0-9-]{36}$/;
const previewBlogSlug = /^preview-worker-blog-[a-f0-9-]{36}$/;
const refillCronOwner = '2e154c28-1d6e-49a9-9d35-034989af8545';
const refillCronCustomer = 'cus_preview_refill_cron';
const refillCronMethod = 'pm_preview_refill_cron';
const refillCronConsent = '3d635ece-857a-4f62-b22b-8bd9dcc940d7';
const refillCronIntent = 'pi_preview_refill_cron';
const subscriptionDeleteOwner = '45293f80-f9db-4be5-a206-76e0dae31c9a';
const subscriptionDeleteCustomer = 'cus_preview_subscription_delete';
const subscriptionDeleteId = 'sub_preview_subscription_delete';
const subscriptionScheduleCustomer = 'cus_preview_schedule_complete';
const subscriptionScheduleId = 'sub_preview_schedule_complete';
const subscriptionSchedulePrice = 'price_preview_hobby_monthly';
const reconciliationInvoice = 'in_preview_reconciliation_initial';
const reconciliationDrift = 'sub_preview_reconciliation_drift';
const reconciliationNew = 'sub_preview_reconciliation_new';

function reconciliationSubscription(id) {
  const recovering = id === reconciliationNew;
  return {
    id,
    customer: recovering ? 'cus_preview_reconciliation_new' : 'cus_preview_reconciliation_drift',
    status: 'active',
    cancel_at_period_end: false,
    latest_invoice: recovering ? reconciliationInvoice : null,
    items: {
      data: [
        {
          price: { id: 'price_preview_hobby_monthly' },
          current_period_start: 1796371200,
          current_period_end: 1799049600,
        },
      ],
    },
  };
}

async function refillCronFixture(request, url, env, priceId) {
  const intentPath = '/v1/payment_intents/' + refillCronIntent;
  const create = request.method === 'POST' && url.pathname === '/v1/payment_intents';
  const confirm = request.method === 'POST' && url.pathname === intentPath + '/confirm';
  const retrieve = request.method === 'GET' && url.pathname === intentPath;
  if (!create && !confirm && !retrieve) return undefined;
  const payload = create || confirm ? new URLSearchParams(await request.clone().text()) : null;
  if (create && payload.get('customer') !== refillCronCustomer) return undefined;
  const row = await env.APP_DB.prepare(
    `SELECT a.id,a.idempotency_key,a.status,a.stripe_payment_intent_id
     FROM auto_top_up_attempts a JOIN auto_top_up_settings s
       ON s.user_id = a.user_id AND s.charge_claim_id = a.id
     WHERE a.user_id = ? AND s.consent_version = ? AND a.stripe_customer_id = ?`
  )
    .bind(refillCronOwner, refillCronConsent, refillCronCustomer)
    .first();
  if (!row) return new Response(null, { status: 404 });
  const metadata = {
    auto_top_up: 'true',
    auto_top_up_user_id: refillCronOwner,
    auto_top_up_attempt_id: row.id,
    auto_top_up_consent_version: refillCronConsent,
    auto_top_up_pack_key: 'small',
    auto_top_up_price_id: priceId,
  };
  const key = request.headers.get('idempotency-key');
  if (
    create &&
    (key !== row.idempotency_key ||
      row.status !== 'claimed' ||
      payload.get('confirm') !== 'false' ||
      payload.get('amount') !== '499' ||
      payload.get('currency') !== 'usd' ||
      payload.get('payment_method') !== refillCronMethod ||
      Object.entries(metadata).some(([name, value]) => payload.get(`metadata[${name}]`) !== value))
  )
    return new Response(null, { status: 400 });
  const recordKey = 'preview-stripe/refill-cron/' + row.id;
  if (confirm) {
    if (
      key !== row.idempotency_key + ':confirm' ||
      payload.get('off_session') !== 'true' ||
      row.status !== 'payment_pending' ||
      row.stripe_payment_intent_id !== refillCronIntent
    )
      return new Response(null, { status: 400 });
    await env.PREVIEW_R2.put(
      recordKey,
      JSON.stringify({ id: refillCronIntent, key, offSession: true })
    );
  }
  const succeeded = confirm || (retrieve && (await env.PREVIEW_R2.head(recordKey)));
  return Response.json({
    id: refillCronIntent,
    status: succeeded ? 'succeeded' : 'requires_confirmation',
    customer: refillCronCustomer,
    payment_method: refillCronMethod,
    amount: 499,
    amount_received: succeeded ? 499 : 0,
    currency: 'usd',
    metadata,
  });
}

// Real Replicate on the preview: Replicate cannot reach the fixture R2 host, so each fixture
// input URL in a prediction is first uploaded to Replicate's file API.
async function forwardReplicate(request) {
  if (request.method !== 'POST' || !request.headers.get('content-type')?.includes('json'))
    return realFetch(request);
  const auth = request.headers.get('authorization');
  const upload = async value => {
    if (typeof value !== 'string' || !value.startsWith('https://' + fixtureR2 + '/')) return value;
    const path = new URL(value).pathname;
    if (!path.startsWith('/miu-private/inputs/')) throw new Error('Unexpected preview input');
    const image = await scope
      .getStore()
      .PREVIEW_R2.get('inputs/' + path.slice('/miu-private/inputs/'.length));
    if (!image) throw new Error('Preview input is unavailable');
    const form = new FormData();
    const type = image.httpMetadata?.contentType ?? 'application/octet-stream';
    form.append('content', new Blob([await image.arrayBuffer()], { type }), 'input');
    const file = await realFetch('https://api.replicate.com/v1/files', {
      method: 'POST',
      headers: { authorization: auth },
      body: form,
    });
    if (!file.ok) throw new Error('Replicate file upload failed: ' + file.status);
    return (await file.json()).urls.get;
  };
  const walk = async value =>
    Array.isArray(value)
      ? Promise.all(value.map(walk))
      : value && typeof value === 'object'
        ? Object.fromEntries(
            await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await walk(v)]))
          )
        : upload(value);
  const body = await request.json();
  try {
    if (body.input) body.input = await walk(body.input);
  } catch (error) {
    console.error('Preview Replicate input upload failed', error.message);
    throw error;
  }
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  return realFetch(request.url, { method: 'POST', headers, body: JSON.stringify(body) });
}

function replicateFixture(request, url) {
  if (request.headers.get('authorization') !== 'Bearer preview-fixture-replicate-token') {
    return new Response(null, { status: 401 });
  }
  if (
    request.method === 'POST' &&
    /^\/v1\/(?:models\/[^/]+\/[^/]+\/)?predictions$/.test(url.pathname)
  ) {
    return Response.json(
      { id: 'preview_prediction_' + crypto.randomUUID(), status: 'processing' },
      { status: 201 }
    );
  }
  const match =
    /^\/v1\/predictions\/((?:preview_(?:prediction_|pred_|stage_)?|primary_|recovery_)[0-9a-f-]{36})$/.exec(
      url.pathname
    );
  if (request.method === 'GET' && match) {
    return Response.json({
      id: match[1],
      status: 'succeeded',
      output: fixtureOutput,
      completed_at: new Date().toISOString(),
    });
  }
  return new Response(null, { status: 404 });
}

globalThis.fetch = async (input, init) => {
  const env = scope.getStore();
  if (!env) return realFetch(input, init);
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === fixtureHost && url.pathname.startsWith(fixturePrefix)) {
    return serveFixture(new Request(input, init), env);
  }
  // A Stripe test-mode key reaches real Stripe; the fixture answers only the fixture key.
  if (url.hostname === 'api.stripe.com' && env.STRIPE_SECRET_KEY?.startsWith('sk_test_'))
    return realFetch(input, init);
  if (url.hostname === 'api.stripe.com') {
    const request = new Request(input, init);
    const deletionCustomer = 'cus_preview_account_delete';
    if (url.pathname === '/v1/customers/' + deletionCustomer) {
      const key = 'preview-stripe/account-deletion/' + deletionCustomer;
      if (request.method === 'DELETE')
        await env.PREVIEW_R2.put(key, 'deleted', {
          onlyIf: { etagDoesNotMatch: '*' },
        });
      if (request.method === 'GET' || request.method === 'DELETE') {
        return Response.json({
          id: deletionCustomer,
          object: 'customer',
          deleted: Boolean(await env.PREVIEW_R2.head(key)),
        });
      }
    }
    const dispute = previewDisputeProvider(request, url);
    if (dispute) return dispute;
    const planChange = await planChangeFixture(request, url.pathname, env.PREVIEW_R2);
    if (planChange) return planChange;
    if (request.method === 'GET') {
      const lifecycle =
        /^\/v1\/(subscriptions\/sub|invoices\/in)_preview_lifecycle_(created|upgrade|failure)$/.exec(
          url.pathname
        );
      if (lifecycle) {
        return Response.json(
          lifecycle[1].startsWith('sub')
            ? lifecycleSubscription(lifecycle[2])
            : lifecycleInvoice(lifecycle[2])
        );
      }
      if (url.pathname === '/v1/subscriptions/' + reconciliationDrift)
        return Response.json(reconciliationSubscription(reconciliationDrift));
      if (url.pathname === '/v1/subscriptions/' + reconciliationNew)
        return Response.json(reconciliationSubscription(reconciliationNew));
      if (
        url.pathname === '/v1/subscriptions' &&
        url.searchParams.get('customer') === 'cus_preview_reconciliation_new'
      )
        return Response.json({
          object: 'list',
          data: [reconciliationSubscription(reconciliationNew)],
        });
      if (url.pathname === '/v1/subscriptions/sub_preview_reconciliation_missing') {
        return Response.json(
          {
            error: {
              type: 'invalid_request_error',
              code: 'resource_missing',
              message: 'No such subscription',
            },
          },
          { status: 404 }
        );
      }
      if (url.pathname === '/v1/invoices/' + reconciliationInvoice) {
        return Response.json({
          ...makePreviewInvoice(reconciliationInvoice),
          customer: 'cus_preview_reconciliation_new',
          billing_reason: 'subscription_create',
          amount_paid: 1900,
          parent: {
            type: 'subscription_details',
            subscription_details: { subscription: reconciliationNew },
          },
          lines: {
            data: [
              {
                amount: 1900,
                parent: { type: 'subscription_item_details' },
                pricing: {
                  type: 'price_details',
                  price_details: { price: 'price_preview_hobby_monthly' },
                },
              },
            ],
          },
        });
      }
    }
    if (request.method === 'GET' && url.pathname === '/v1/invoices/' + invoiceRenewal) {
      return Response.json(makePreviewInvoice(invoiceRenewal));
    }
    const renewalRecovery = /^\/v1\/events\/(evt_preview_[a-f0-9-]{36})$/.exec(url.pathname);
    if (request.method === 'GET' && renewalRecovery) {
      const saved = await env.APP_DB.prepare(
        `SELECT payload FROM webhook_events WHERE event_id = ?
         AND event_type IN ('invoice.paid','invoice.payment_succeeded','invoice_payment.paid')
         AND json_extract(payload,'$.data.object.id') IN (?, ?, ?)
         AND json_extract(payload,'$.livemode') = 0`
      )
        .bind(renewalRecovery[1], invoiceRenewal, invoiceCapped, invoicePayment)
        .first();
      if (saved) return Response.json(JSON.parse(saved.payload));
    }
    if (
      request.method === 'GET' &&
      url.pathname === '/v1/subscriptions/' + subscriptionScheduleId
    ) {
      return Response.json({
        id: subscriptionScheduleId,
        customer: subscriptionScheduleCustomer,
        status: 'active',
        schedule: null,
        items: { data: [{ price: { id: subscriptionSchedulePrice } }] },
      });
    }
    if (request.method === 'GET' && url.pathname === '/v1/payment_intents/pi_preview_auto_top_up') {
      return Response.json({
        id: 'pi_preview_auto_top_up',
        customer: 'cus_preview_auto_top_up',
        status: 'requires_payment_method',
      });
    }
    if (
      request.method === 'POST' &&
      url.pathname === '/v1/payment_intents/pi_preview_auto_top_up/cancel' &&
      request.headers.get('idempotency-key') === 'miu_disable_auto_top_up:pi_preview_auto_top_up'
    ) {
      return Response.json({
        id: 'pi_preview_auto_top_up',
        customer: 'cus_preview_auto_top_up',
        status: 'canceled',
      });
    }
    const recover =
      /^\/v1\/events\/(evt_preview_recovery_(handled|missing|transient|mismatch))$/.exec(
        url.pathname
      );
    if (request.method === 'GET' && recover) {
      const [, id, kind] = recover;
      if (kind === 'missing') {
        return Response.json(
          {
            error: {
              type: 'invalid_request_error',
              code: 'resource_missing',
              message: 'No such event',
            },
          },
          { status: 404 }
        );
      }
      if (kind === 'transient') {
        return Response.json(
          {
            error: { type: 'api_error', message: 'Synthetic provider unavailable' },
          },
          { status: 503 }
        );
      }
      return Response.json({
        id: kind === 'mismatch' ? 'evt_preview_wrong_identity' : id,
        type: 'payment_intent.succeeded',
        object: 'event',
        livemode: false,
        data: { object: { id: 'pi_preview_recovery', metadata: {} } },
      });
    }
    if (request.method === 'GET' && url.pathname === '/v1/payment_intents/pi_preview_refund_v2') {
      return Response.json({
        id: 'pi_preview_refund_v2',
        customer: 'cus_preview_refund_v2',
        status: 'succeeded',
        metadata: {},
      });
    }
    if (
      request.method === 'POST' &&
      url.pathname === '/v1/payment_intents/pi_preview_top_up_declined/cancel' &&
      request.headers.get('idempotency-key') === 'auto-top-up-failed:pi_preview_top_up_declined'
    ) {
      return Response.json({
        id: 'pi_preview_top_up_declined',
        customer: 'cus_preview_top_up_declined',
        status: 'canceled',
      });
    }
    const checkoutOwner = '63333333-3333-4333-8333-333333333333';
    const checkoutCustomer = 'cus_preview_checkout_admin';
    const checkoutPrice = 'price_preview_credit_pack_small';
    const refillResponse = await refillCronFixture(request, url, env, checkoutPrice);
    if (refillResponse) return refillResponse;
    const paidCheckout = /^\/v1\/payment_intents\/(pi_preview_checkout_([a-f0-9-]{36}))$/.exec(
      url.pathname
    );
    if (request.method === 'GET' && paidCheckout) {
      const record = await env.APP_DB.prepare(
        `SELECT consent_version FROM auto_top_up_checkout_consents
         WHERE user_id = ? AND stripe_customer_id = ? AND consent_version = ?
         UNION SELECT consent_version FROM auto_top_up_settings
         WHERE user_id = ? AND stripe_customer_id = ? AND consent_version = ?`
      )
        .bind(
          checkoutOwner,
          checkoutCustomer,
          paidCheckout[2],
          checkoutOwner,
          checkoutCustomer,
          paidCheckout[2]
        )
        .first();
      if (!record) return new Response(null, { status: 404 });
      return Response.json({
        id: paidCheckout[1],
        status: 'succeeded',
        customer: checkoutCustomer,
        payment_method: 'pm_preview_checkout',
        setup_future_usage: 'off_session',
        metadata: { user_id: checkoutOwner, auto_top_up_consent_version: record.consent_version },
      });
    }

    if (request.method === 'GET' && url.pathname === '/v1/prices/' + checkoutPrice) {
      return Response.json({
        id: checkoutPrice,
        active: true,
        type: 'one_time',
        unit_amount: 499,
        product: 'prod_preview_checkout',
        currency: 'usd',
      });
    }
    if (request.method === 'POST' && url.pathname === '/v1/customers') {
      const payload = new URLSearchParams(await request.text());
      if (
        payload.get('metadata[supabase_user_id]') === checkoutOwner &&
        payload.get('email') === 'preview-admin@example.test' &&
        request.headers.get('idempotency-key') === 'miu_customer:' + checkoutOwner + ':new'
      ) {
        return Response.json({ id: checkoutCustomer, object: 'customer' });
      }
    }
    if (request.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
      const payload = new URLSearchParams(await request.text());
      const key = request.headers.get('idempotency-key');
      const threshold = payload.get('metadata[auto_top_up_threshold]');
      const futureUsage = payload.get('payment_intent_data[setup_future_usage]');
      const validPurchaseMode =
        (threshold === null && futureUsage === null) ||
        (threshold === '3' && futureUsage === 'off_session');
      if (
        /^miu_checkout_[a-f0-9]{64}$/.test(key ?? '') &&
        payload.get('customer') === checkoutCustomer &&
        payload.get('mode') === 'payment' &&
        payload.get('metadata[user_id]') === checkoutOwner &&
        payload.get('metadata[price_id]') === checkoutPrice &&
        validPurchaseMode &&
        payload.get('success_url')?.startsWith(env.NEXT_PUBLIC_BASE_URL + '/success?')
      ) {
        const id = 'cs_test_preview_checkout_' + key.slice(-32);
        return Response.json({
          id,
          object: 'checkout.session',
          url: env.NEXT_PUBLIC_BASE_URL + '/success?session_id=' + id,
        });
      }
    }
    if (request.method === 'POST' && url.pathname === '/v1/billing_portal/sessions') {
      const payload = new URLSearchParams(await request.text());
      const billingUrl = new URL('/dashboard/billing', env.NEXT_PUBLIC_BASE_URL).href;
      if (
        payload.get('customer') === 'cus_preview_portal_alt' &&
        payload.get('return_url') === billingUrl
      ) {
        return Response.json({
          id: 'bps_preview_alt',
          object: 'billing_portal.session',
          url: billingUrl + '?previewPortal=1',
        });
      }
    }
    if (request.method === 'GET') {
      const id = url.pathname.split('/').at(-1);
      if (url.pathname === '/v1/subscriptions/sub_preview_expiration_missing') {
        return Response.json(
          {
            error: {
              type: 'invalid_request_error',
              code: 'resource_missing',
              message: 'No such subscription',
            },
          },
          { status: 404 }
        );
      }
      if (
        id &&
        ['renewed', 'wrong_customer'].some(
          state => url.pathname === '/v1/subscriptions/sub_preview_expiration_' + state
        )
      ) {
        return Response.json({
          id,
          customer: 'cus_preview_expiration_renewed',
          status: 'active',
          cancel_at_period_end: false,
          items: {
            data: [
              {
                current_period_start: 1_800_000_000,
                current_period_end: 1_802_592_000,
                price: { id: 'price_preview_pro_monthly' },
              },
            ],
          },
        });
      }
    }
    const cancelId = 'sub_preview_cancel_plan';
    const cancelSchedule = 'sub_sched_preview_cancel_plan';
    const cancelPath = '/v1/subscriptions/' + cancelId;
    const cancelSchedulePath = '/v1/subscription_schedules/' + cancelSchedule;
    const releaseKey = 'preview-stripe/cancellation/schedule-release';
    const cancelKey = 'preview-stripe/cancellation/subscription-update';
    const cancellation = (released, finalized) => ({
      id: cancelId,
      customer: 'cus_preview_cancel_plan',
      status: 'active',
      schedule: released ? null : cancelSchedule,
      cancel_at_period_end: finalized,
      items: {
        data: [
          {
            price: { id: 'price_preview_pro_monthly' },
            current_period_start: 1797408000,
            current_period_end: 1800000000,
          },
        ],
      },
    });
    if (url.pathname === cancelPath && request.method === 'GET') {
      const [released, finalized] = await Promise.all([
        env.PREVIEW_R2.head(releaseKey),
        env.PREVIEW_R2.head(cancelKey),
      ]);
      return Response.json(cancellation(Boolean(released), Boolean(finalized)));
    }
    if (url.pathname === cancelSchedulePath && request.method === 'GET') {
      const released = await env.PREVIEW_R2.head(releaseKey);
      return Response.json({
        id: cancelSchedule,
        status: released ? 'released' : 'active',
        subscription: released ? null : cancelId,
        released_subscription: released ? cancelId : null,
      });
    }
    if (url.pathname === cancelSchedulePath + '/release' && request.method === 'POST') {
      const key = request.headers.get('idempotency-key');
      const body = new URLSearchParams(await request.text());
      if (
        key !== 'cancel-plan-schedule:' + cancelSchedule ||
        body.get('preserve_cancel_date') !== 'true'
      )
        return new Response(null, { status: 400 });
      await env.PREVIEW_R2.put(releaseKey, key, { onlyIf: { etagDoesNotMatch: '*' } });
      return Response.json({
        id: cancelSchedule,
        status: 'released',
        released_subscription: cancelId,
      });
    }
    if (url.pathname === cancelPath && request.method === 'POST') {
      const key = request.headers.get('idempotency-key');
      const body = new URLSearchParams(await request.text());
      if (
        key !== `cancel-subscription:${cancelId}:2026-12-04T04:00:00.000Z` ||
        body.get('cancel_at_period_end') !== 'true' ||
        !(await env.PREVIEW_R2.head(releaseKey))
      ) {
        return new Response(null, { status: 400 });
      }
      await env.PREVIEW_R2.put(cancelKey, key, { onlyIf: { etagDoesNotMatch: '*' } });
      return Response.json(cancellation(true, true));
    }
    const subscriptionId = 'sub_preview_plan_change';
    const scheduleId = 'sub_sched_preview_plan_change';
    const currentPrice = 'price_preview_pro_monthly';
    const nextPrice = 'price_preview_hobby_monthly';
    const endsAt = 1_800_000_000;
    if (request.method === 'GET' && url.pathname === '/v1/subscriptions/' + subscriptionId) {
      return Response.json({
        id: subscriptionId,
        status: 'active',
        schedule: scheduleId,
        items: {
          data: [
            {
              id: 'si_preview_plan_change',
              price: { id: currentPrice },
              current_period_start: endsAt - 2_592_000,
              current_period_end: endsAt,
            },
          ],
        },
      });
    }
    const schedulePath = '/v1/subscription_schedules/' + scheduleId;
    if (request.method === 'GET' && url.pathname === schedulePath) {
      return Response.json({
        id: scheduleId,
        status: 'active',
        subscription: subscriptionId,
        phases: [{ start_date: endsAt, items: [{ price: nextPrice }] }],
      });
    }
    if (request.method === 'POST' && url.pathname === schedulePath + '/release') {
      const payload = new URLSearchParams(await request.text());
      if (
        request.headers.get('idempotency-key') === 'cancel-plan-schedule:' + scheduleId &&
        payload.get('preserve_cancel_date') === 'true'
      ) {
        return Response.json({
          id: scheduleId,
          status: 'released',
          released_subscription: subscriptionId,
        });
      }
    }
    return new Response(null, { status: 404 });
  }
  if (
    [
      'oauth2.googleapis.com',
      'www.googleapis.com',
      'graph.facebook.com',
      'login.microsoftonline.com',
    ].includes(url.hostname)
  ) {
    const oauth = await oauthFixture(new Request(input, init), url);
    if (oauth) return oauth;
    if (url.hostname !== 'oauth2.googleapis.com' && url.hostname !== 'www.googleapis.com')
      return new Response(null, { status: 404 });
  }
  if (url.hostname === 'oauth2.googleapis.com') {
    const request = new Request(input, init);
    if (
      url.pathname === '/token' &&
      request.method === 'POST' &&
      new URLSearchParams(await request.clone().text()).get('grant_type') === 'authorization_code'
    )
      return realFetch(request);
    if (url.pathname !== '/token' || request.method !== 'POST')
      return new Response(null, { status: 404 });
    const credentials = await request.formData();
    const jwt = String(credentials.get('assertion') ?? '').split('.');
    if (
      jwt.length !== 3 ||
      !jwt[2] ||
      credentials.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer'
    ) {
      return new Response(null, { status: 400 });
    }
    const claims = JSON.parse(Buffer.from(jwt[1], 'base64url').toString());
    if (
      claims.iss !== 'preview-gsc@example.test' ||
      claims.aud !== 'https://oauth2.googleapis.com/token'
    ) {
      return new Response(null, { status: 401 });
    }
    return Response.json({
      access_token: 'synthetic-gsc-token',
      token_type: 'Bearer',
      expires_in: 3600,
    });
  }
  if (url.hostname === 'www.googleapis.com' && url.pathname.startsWith('/webmasters/v3/')) {
    const request = new Request(input, init);
    if (
      url.pathname !== '/webmasters/v3/sites/sc-domain%3Aexample.test/searchAnalytics/query' ||
      request.method !== 'POST' ||
      request.headers.get('authorization') !== 'Bearer synthetic-gsc-token'
    ) {
      return new Response(null, { status: 401 });
    }
    const body = await request.json();
    const dimensions = body.dimensions?.join(',');
    if (
      !['page', 'query,page'].includes(dimensions) ||
      body.dataState !== 'final' ||
      body.aggregationType !== (dimensions === 'page' ? 'byPage' : undefined) ||
      body.startRow !== 0 ||
      body.dimensionFilterGroups?.[0]?.filters?.[0]?.expression !== '/blog/'
    ) {
      return new Response(null, { status: 400 });
    }
    const rows = [
      {
        url: 'https://myimageupscaler.com/blog/preview-sitemap-high',
        query: 'best image upscaler',
        clicks: 40,
        impressions: 1000,
        ctr: 0.04,
        position: 7,
      },
      {
        url: 'https://myimageupscaler.com/blog/preview-sitemap-low',
        query: 'example image',
        clicks: 2,
        impressions: 100,
        ctr: 0.02,
        position: 13,
      },
    ].map(({ url: page, query, ...metrics }) => ({
      keys: dimensions === 'page' ? [page] : [query, page],
      ...metrics,
    }));
    return Response.json({ rows });
  }
  if (url.hostname === 'api2.amplitude.com') {
    const request = new Request(input, init);
    if (request.method !== 'POST' || url.pathname !== '/2/httpapi')
      return new Response(null, { status: 404 });
    const payload = await request.json().catch(() => null);
    if (payload?.api_key !== env.AMPLITUDE_API_KEY || !Array.isArray(payload?.events))
      return new Response(null, { status: 400 });
    for (const event of payload.events) {
      if (typeof event.insert_id !== 'string' || !event.insert_id.includes(':pi_preview_writer_'))
        continue;
      const key = 'preview-billing-analytics/' + encodeURIComponent(event.insert_id);
      const accepted = await env.PREVIEW_R2.put(key, JSON.stringify(event), {
        onlyIf: { etagDoesNotMatch: '*' },
      });
      if (!accepted) return new Response(null, { status: 409 });
    }
    return Response.json({ code: 200, events_ingested: payload.events.length });
  }
  if (url.hostname === 'amplitude.com') {
    const request = new Request(input, init);
    const expected = 'Basic ' + btoa(env.AMPLITUDE_API_KEY + ':' + env.AMPLITUDE_SECRET_KEY);
    if (request.method !== 'GET' || request.headers.get('authorization') !== expected) {
      return new Response(null, { status: 401 });
    }
    if (url.pathname === '/api/5/cohorts/request/preview-recovery') {
      return Response.json({ request_id: 'preview-recovery-download' });
    }
    if (url.pathname === '/api/5/cohorts/request-status/preview-recovery-download') {
      return Response.json({ async_status: 'JOB COMPLETED' });
    }
    if (url.pathname === '/api/5/cohorts/request/preview-recovery-download/file') {
      return Response.json({
        users: [
          { email: 'PREVIEW-COHORT@example.test' },
          { user_id: '73333333-3333-4333-8333-333333333333' },
          { email: 'preview-cohort-opt-out@example.test' },
          {
            user_id: '75333333-3333-4333-8333-333333333333',
            email: 'preview-cohort-unverified@example.test',
          },
          { email: 'preview-cohort-unknown@example.test' },
        ],
      });
    }
    if (url.pathname !== '/api/2/events/segmentation') return new Response(null, { status: 404 });
    const event = JSON.parse(url.searchParams.get('e') ?? '{}');
    const total = {
      image_upscale_started: 100,
      upscale_completed: 93,
      processing_failed: 6,
    }[event.event_type];
    const end = url.searchParams.get('end') ?? '';
    const source = event.filters?.some(
      filter => filter.subprop_key === 'telemetrySource' && filter.subprop_value?.[0] === 'server'
    );
    const successful = event.filters?.some(
      filter => filter.subprop_key === 'success' && filter.subprop_value?.[0] === 'true'
    );
    if (
      !Number.isFinite(total) ||
      !/^\d{8}$/.test(end) ||
      !source ||
      (event.event_type === 'upscale_completed' && !successful)
    ) {
      return new Response(null, { status: 400 });
    }
    return Response.json({ data: { xValues: [end], series: [[total]] } });
  }
  if (url.hostname === 'api.replicate.com') {
    const request = new Request(input, init);
    if (request.headers.get('authorization') === 'Bearer preview-fixture-replicate-token')
      return replicateFixture(request, url);
    return forwardReplicate(request);
  }
  if (url.hostname === 'api.brevo.com') {
    const request = new Request(input, init);
    if (
      url.pathname !== '/v3/smtp/email' ||
      request.method !== 'POST' ||
      request.headers.get('api-key') !== 'preview-fixture-brevo-key'
    ) {
      return new Response(null, { status: 401 });
    }
    const { to, htmlContent } = await request.json();
    if (
      !Array.isArray(to) ||
      to.length !== 1 ||
      ![
        'preview-lifecycle@example.test',
        'preview-scheduler-recovery@example.test',
        'preview-provider-quota@example.test',
      ].includes(to[0]?.email) ||
      typeof htmlContent !== 'string' ||
      !htmlContent
    ) {
      return Response.json({ code: 'invalid_recipient' }, { status: 400 });
    }
    const messageId = 'preview-brevo-' + crypto.randomUUID();
    await env.PREVIEW_R2.put('preview-mail/lifecycle/' + messageId + '.html', htmlContent);
    return Response.json({ messageId });
  }
  if (
    url.hostname === 'api.cloudflare.com' &&
    url.pathname === '/client/v4/accounts/miu-supabase-exit-fixtures/email/sending/send'
  ) {
    const request = new Request(input, init);
    if (
      request.method !== 'POST' ||
      request.headers.get('authorization') !== 'Bearer preview-fixture-email-token'
    ) {
      return new Response(null, { status: 401 });
    }
    const { to, html, subject } = await request.json();
    if (to === 'preview-reset@example.test') {
      const link = html?.match(/href="([^"]+\/auth\/reset-password#token=[a-zA-Z0-9]{24})"/)?.[1];
      if (!link || new URL(link).origin !== env.NEXT_PUBLIC_BASE_URL) {
        return new Response(null, { status: 400 });
      }
      await env.PREVIEW_R2.put(resetMailKey, link);
    } else if (
      [
        'preview-lifecycle@example.test',
        'preview-scheduler-recovery@example.test',
        'preview-gallery-warning@example.test',
        'preview-admin-mail@example.test',
      ].includes(to)
    ) {
      if (typeof html !== 'string' || !html || typeof subject !== 'string' || !subject) {
        return new Response(null, { status: 400 });
      }
      const messageId = 'preview-lifecycle-' + crypto.randomUUID();
      await env.PREVIEW_R2.put('preview-mail/lifecycle/latest.html', html);
      return Response.json({ success: true, result: { message_id: messageId } });
    } else if (
      [
        'preview-subscription-delete@example.test',
        'preview-subscription-lifecycle-upgrade@example.test',
      ].includes(to) &&
      typeof html === 'string' &&
      html
    ) {
      const id = 'preview-subscription-delete-' + crypto.randomUUID();
      await env.PREVIEW_R2.put('preview-mail/subscription/' + id + '.html', html);
      return Response.json({ success: true, result: { message_id: id } });
    } else if (
      [
        'preview-refill-paid@example.test',
        'preview-refill-declined@example.test',
        'preview-refill-cron@example.test',
      ].includes(to)
    ) {
      if (typeof html !== 'string' || !html || typeof subject !== 'string' || !subject) {
        return new Response(null, { status: 400 });
      }
      const plan = to.slice('preview-refill-'.length, to.indexOf('@'));
      const id = 'preview-refill-' + crypto.randomUUID();
      await env.PREVIEW_R2.put('preview-mail/refill/' + plan + '/' + id + '.html', html);
      return Response.json({ success: true, result: { message_id: id } });
    } else if (previewRegistrationEmail.test(to)) {
      const link = html?.match(
        /href="([^"]+\/auth\/confirm#(?:native|change-email)=[a-zA-Z0-9_.-]+)"/
      )?.[1];
      if (!link || new URL(link).origin !== env.NEXT_PUBLIC_BASE_URL) {
        return new Response(null, { status: 400 });
      }
      await env.PREVIEW_R2.put('preview-mail/' + to, link);
    } else if (
      to === 'preview-alerts@example.test' &&
      html?.includes('upscale attempts completed')
    ) {
      await env.PREVIEW_R2.put('preview-mail/upscale-completion-health.html', html);
    } else if (to !== 'preview-alerts@example.test') {
      return new Response(null, { status: 400 });
    }
    return Response.json({
      success: true,
      result: { message_id: 'preview-alert-' + crypto.randomUUID() },
    });
  }
  if (url.hostname === fixtureR2 && url.pathname.startsWith('/miu-private/inputs/')) {
    const fallback = url.pathname === fixtureInput ? 'saved/preview/gallery.webp' : undefined;
    return readPreviewInput(
      new Request(input, init),
      env.PREVIEW_R2,
      url.pathname.slice('/miu-private/inputs/'.length),
      fallback
    );
  }
  const savedGalleryKey =
    /^\/miu-private\/(saved\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.(?:jpg|png|webp))$/.exec(
      url.pathname
    )?.[1];
  if (url.hostname === fixtureR2 && savedGalleryKey) {
    const request = new Request(input, init);
    if (request.method === 'PUT') {
      const copySource = /^\/miu-private\/(archive\/gallery\/[a-f0-9-]{36}\/[a-f0-9]{64})$/.exec(
        request.headers.get('x-amz-copy-source') ?? ''
      )?.[1];
      if (copySource) {
        const archiveEtag = request.headers.get('x-amz-copy-source-if-match');
        if (!archiveEtag || request.headers.get('cf-copy-destination-if-none-match') !== '*') {
          return new Response(null, { status: 400 });
        }
        const archive = await env.PREVIEW_R2.get(copySource, {
          onlyIf: new Headers({ 'if-match': archiveEtag }),
        });
        if (!archive || !('body' in archive)) return new Response(null, { status: 412 });
        // shortcut: bound fixture copies to 1 MiB, use a fixed-length stream for larger fixtures.
        if (archive.size > 1024 * 1024) return new Response(null, { status: 413 });
        const stored = await env.PREVIEW_R2.put(savedGalleryKey, await archive.arrayBuffer(), {
          onlyIf: new Headers({ 'if-none-match': '*' }),
          httpMetadata: archive.httpMetadata,
        });
        if (!stored) return new Response(null, { status: 412 });
        return new Response(
          '<CopyObjectResult><ETag>' + stored.httpEtag + '</ETag></CopyObjectResult>'
        );
      }
      if (request.headers.get('if-none-match') !== '*') return new Response(null, { status: 400 });
      const stored = await env.PREVIEW_R2.put(savedGalleryKey, await request.arrayBuffer(), {
        onlyIf: new Headers({ 'if-none-match': '*' }),
        httpMetadata: {
          contentType: request.headers.get('content-type') ?? 'application/octet-stream',
        },
      });
      return new Response(null, { status: stored ? 204 : 412 });
    }
    if (request.method === 'DELETE') {
      await env.PREVIEW_R2.delete(savedGalleryKey);
      return new Response(null, { status: 204 });
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      const object =
        request.method === 'GET'
          ? await env.PREVIEW_R2.get(savedGalleryKey)
          : await env.PREVIEW_R2.head(savedGalleryKey);
      if (!object) return new Response(null, { status: 404 });
      const headers = new Headers({ 'content-length': String(object.size), etag: object.httpEtag });
      object.writeHttpMetadata(headers);
      return new Response('body' in object ? object.body : null, { headers });
    }
    return new Response(null, { status: 405 });
  }
  if (url.hostname === fixtureR2) {
    const staged = /^\/miu-private\/(dev\/blog-transform\/[a-f0-9-]{36})$/.exec(url.pathname)?.[1];
    const published = /^\/miu-public\/(\d{4}\/\d{2}\/\d+-preview-blog-[a-f0-9-]{36}\.webp)$/.exec(
      url.pathname
    )?.[1];
    const key = staged ?? (published && 'preview-blog-public/' + published);
    if (key) {
      const request = new Request(input, init);
      if (request.method === 'PUT') {
        if (request.headers.get('if-none-match') !== '*')
          return new Response(null, { status: 400 });
        const object = await env.PREVIEW_R2.put(key, await request.arrayBuffer(), {
          onlyIf: { etagDoesNotMatch: '*' },
          httpMetadata: {
            contentType: request.headers.get('content-type') ?? 'application/octet-stream',
          },
        });
        return new Response(null, { status: object ? 200 : 412 });
      }
      if (request.method === 'DELETE') {
        await env.PREVIEW_R2.delete(key);
        return new Response(null, { status: 204 });
      }
      if (request.method === 'GET' && staged) {
        const object = await env.PREVIEW_R2.get(key);
        if (!object) return new Response(null, { status: 404 });
        const headers = new Headers();
        object.writeHttpMetadata(headers);
        return new Response(object.body, { headers });
      }
      return new Response(null, { status: 405 });
    }
  }
  if (url.hostname === fixtureR2 || url.hostname === fixtureDelivery) {
    const key =
      url.hostname === fixtureR2
        ? url.pathname.slice('/miu-private/'.length)
        : 'saved/preview/gallery.webp';
    const isPrivateFixture =
      url.hostname === fixtureR2 &&
      url.pathname.startsWith('/miu-private/') &&
      (key === 'saved/preview/gallery.webp' ||
        /^archive\/gallery\/[a-f0-9-]{36}\/[a-f0-9]{64}$/.test(key));
    if (
      !(
        isPrivateFixture ||
        (url.hostname === fixtureDelivery && url.pathname === '/synthetic.webp')
      )
    ) {
      return new Response(null, { status: 404 });
    }
    const method = new Request(input, init).method;
    if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405 });
    const object =
      method === 'HEAD' ? await env.PREVIEW_R2.head(key) : await env.PREVIEW_R2.get(key);
    if (!object) return new Response(null, { status: 404 });
    const headers = new Headers({ 'content-length': String(object.size), etag: object.httpEtag });
    object.writeHttpMetadata(headers);
    return new Response('body' in object ? object.body : null, { headers });
  }
  return realFetch(input, init);
};

const cronPaths = {
  '* * * * *': '/api/cron/provider-health',
  '25 * * * *': '/api/cron/database-retention',
  '0 2 * * *': '/api/cron/quota-guard',
};

export default {
  async scheduled(event, env, ctx) {
    if (!env.CRON_SECRET) throw new Error('Preview cron secret is unavailable');
    const path = cronPaths[event.cron];
    if (!path) throw new Error('Unexpected preview schedule: ' + event.cron);
    const request = new Request(new URL(path, env.NEXT_PUBLIC_BASE_URL), {
      method: 'POST',
      headers: { 'x-cron-secret': env.CRON_SECRET },
    });
    const response = await scope.run(env, () => application.fetch(request, env, ctx));
    if (!response.ok) throw new Error(path + ' returned ' + response.status);
    await response.arrayBuffer();
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    return scope.run(env, async () => {
      let response;
      if (path.startsWith(fixturePrefix)) {
        response = await serveFixture(request, env);
      } else if (path.startsWith(uploadPath) && request.method === 'PUT') {
        response = await acceptPreviewUpload(request, env);
      } else if (
        ['/__preview/reset-mail', '/__preview/verification-mail'].includes(path) &&
        ['GET', 'DELETE'].includes(request.method)
      ) {
        const email = new URL(request.url).searchParams.get('email');
        const key = path === '/__preview/reset-mail' ? resetMailKey : 'preview-mail/' + email;
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else if (
          path === '/__preview/verification-mail' &&
          !previewRegistrationEmail.test(email)
        ) {
          response = new Response(null, { status: 400 });
        } else if (request.method === 'DELETE') {
          await env.PREVIEW_R2.delete(key);
          response = new Response(null, { status: 204 });
        } else {
          const mail = await env.PREVIEW_R2.get(key);
          response = new Response(mail?.body, {
            status: mail ? 200 : 404,
            headers: { 'cache-control': 'private, no-store' },
          });
        }
      } else if (path === '/__preview/credit-authority' && request.method === 'POST') {
        response = await creditAuthorityProbe(request, env);
      } else if (path === '/__preview/credit-snapshot' && request.method === 'POST') {
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          try {
            await importCreditSnapshotPage(
              env.APP_DB,
              env.CREDIT_AUTHORITY.getByName('preview-billing'),
              await request.json()
            );
            response = new Response(null, { status: 204 });
          } catch (error) {
            response = Response.json({ error: error.message }, { status: 409 });
          }
        }
      } else if (
        path === '/api/upscale' &&
        request.method === 'POST' &&
        request.headers.has('x-preview-hard-fail')
      ) {
        // Admit with the real edge ray, then die so Cloudflare delivers a real Tail trace.
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          const admitted = await env.CREDIT_AUTHORITY.getByName('preview-billing').admitAsyncJob({
            ...(await request.json()),
            jobId: request.headers.get('x-upscale-job-id'),
            workerRay: request.headers.get('cf-ray'),
          });
          if (admitted.outcome !== 'admitted') {
            response = Response.json(admitted, { status: 409 });
          } else {
            throw new Error('Preview hard Worker failure after admission');
          }
        }
      } else if (path === '/__preview/upscale-tail' && request.method === 'POST') {
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          const trace = await request.json().catch(() => null);
          if (!trace || trace.scriptName !== 'miu-supabase-exit-preview') {
            response = new Response(null, { status: 400 });
          } else {
            const deliveries = [];
            await handleTailEvents(
              [trace],
              { API_BASE_URL: url.origin, CRON_SECRET: env.CRON_SECRET },
              async (input, init) => {
                const target = await application.fetch(new Request(input, init), env, ctx);
                deliveries.push({ status: target.status, ...(await target.json()) });
                return new Response(null, { status: target.status });
              }
            );
            response = Response.json({ deliveries });
          }
        }
      } else if (path === '/__preview/session-revocations' && request.method === 'POST') {
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          try {
            const result = await applySessionRevocationBatch(env.APP_DB, await request.json());
            response = Response.json({ result });
          } catch (error) {
            response = Response.json({ error: error.message }, { status: 409 });
          }
        }
      } else if (path === '/__preview/refresh-tokens' && request.method === 'POST') {
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          try {
            const result = await applyRefreshTokenBatch(env.APP_DB, await request.json());
            response = Response.json({ result });
          } catch (error) {
            response = Response.json({ error: error.message }, { status: 409 });
          }
        }
      } else if (path === '/__preview/account-snapshot' && request.method === 'POST') {
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          try {
            const { table, rows } = await request.json();
            await importAccountSnapshotPage(env.APP_DB, table, rows);
            response = new Response(null, { status: 204 });
          } catch (error) {
            response = Response.json({ error: error.message }, { status: 409 });
          }
        }
      } else if (path === '/__preview/identity-blocks' && request.method === 'POST') {
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          try {
            const result = await applyIdentityBlockBatch(env.APP_DB, await request.json());
            response = Response.json({ result });
          } catch (error) {
            response = Response.json({ error: error.message }, { status: 409 });
          }
        }
      } else if (
        (path === '/__preview/account-deltas' || path === '/__preview/credit-deltas') &&
        request.method === 'POST'
      ) {
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          try {
            const batch = await request.json();
            const result =
              path === '/__preview/credit-deltas'
                ? await applyFinanceBatch(
                    env.APP_DB,
                    batch,
                    env.CREDIT_AUTHORITY.getByName('preview-billing')
                  )
                : await applyAccountBatch(env.APP_DB, batch);
            response = Response.json({ result });
          } catch (error) {
            response = Response.json({ error: error.message }, { status: 409 });
          }
        }
      } else if (
        path === '/__preview/credit-balances' &&
        ['GET', 'POST'].includes(request.method)
      ) {
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          const authority = env.CREDIT_AUTHORITY.getByName('preview-balance-replication');
          try {
            const result =
              request.method === 'GET'
                ? await authority.readBalancePools(url.searchParams.get('userId'))
                : await applyCreditBalanceBatch(env.APP_DB, authority, await request.json());
            response = Response.json({ result });
          } catch (error) {
            response = Response.json({ error: error.message }, { status: 409 });
          }
        }
      } else if (path === '/__preview/fence' && request.method === 'POST') {
        if (isPreviewOperator(request, env)) {
          const control = env.CUTOVER_CONTROL.getByName('application');
          const { epoch } = await control.status();
          response = Response.json(await control.fence(epoch));
        } else {
          response = new Response(null, { status: 401 });
        }
      } else if (path === '/__preview/rollback-drill' && request.method === 'POST') {
        response = isPreviewOperator(request, env)
          ? await rollbackDrill(request, env)
          : new Response(null, { status: 401 });
      } else if (path === '/__preview/replay-webhook' && request.method === 'POST') {
        response = isPreviewOperator(request, env)
          ? await replayWebhookFixture(request, env, ctx)
          : new Response(null, { status: 401 });
      } else if (path === '/__preview/stripe-writer' && request.method === 'POST') {
        response = isPreviewOperator(request, env)
          ? await prepareStripeWriter(request, env)
          : new Response(null, { status: 401 });
      } else if (path === '/api/webhooks/stripe' && request.method === 'POST') {
        const rehearsal = request.headers.get('x-miu-preview-stripe-writer');
        if (rehearsal) {
          response = isPreviewOperator(request, env)
            ? await deliverStripeWriterFixture(request, env, ctx, rehearsal)
            : new Response(null, { status: 401 });
        } else {
          const control = env.CUTOVER_CONTROL.getByName('application');
          response = (await control.status()).fenced
            ? await application.fetch(request, env, ctx)
            : new Response(null, { status: 503 });
        }
      } else if (
        request.method === 'GET' &&
        /^\/api\/auth\/callback\/(google|facebook|microsoft)$/.test(path)
      ) {
        response = await application.fetch(request, env, ctx);
      } else if (path === '/api/gallery' && ['GET', 'POST'].includes(request.method)) {
        response =
          request.method === 'POST'
            ? await deliverScopedPreviewWrite(request, env, ctx)
            : await application.fetch(request, env, ctx);
        if (response.ok) {
          const gallery = await response.json();
          // The private thumbnail handler returns full fixture bytes on this Worker.
          const images = request.method === 'GET' ? gallery.data.images : [gallery.data];
          for (const image of images) image.signed_url = image.thumbnail_signed_url;
          const headers = new Headers(response.headers);
          headers.delete('content-length');
          response = Response.json(gallery, { status: response.status, headers });
        }
      } else if (request.method === 'DELETE' && /^\/api\/gallery\/[a-f0-9-]{36}$/.test(path)) {
        response = await deliverScopedPreviewWrite(request, env, ctx);
      } else if (path === '/api/upscale/upload' && request.method === 'POST') {
        const original = request.clone();
        response = await application.fetch(request, env, ctx);
        if (response.ok) {
          const { storagePath } = await response.json();
          const uploadUrl = await issuePreviewUpload(
            env.NEXT_PUBLIC_BASE_URL,
            storagePath,
            await original.json(),
            env.PREVIEW_SESSION_KEY
          );
          response = Response.json(
            { storagePath, uploadUrl },
            {
              headers: { 'cache-control': 'private, no-store' },
            }
          );
        } else {
          void original.body?.cancel().catch(() => {});
        }
      } else if (
        [
          '/api/upscale',
          '/api/upscale/output',
          '/api/upscale/failure-observation',
          '/api/credit-estimate',
          '/api/engagement-discount/eligibility',
          '/api/bg-removal/deduct',
          '/api/analyze-image',
          '/api/analytics/event',
        ].includes(path) &&
        request.method === 'POST'
      ) {
        response =
          path === '/api/upscale'
            ? await deliverScopedPreviewWrite(request, env, ctx)
            : await application.fetch(request, env, ctx);
      } else if (path === '/api/cron/recover-webhooks' && request.method === 'POST') {
        const rehearsal = request.headers.get('x-miu-preview-stripe-writer');
        if (!rehearsal) {
          const { CUTOVER_INBOX, ...recoveryEnv } = env;
          response = await application.fetch(request, recoveryEnv, ctx);
        } else if (
          isPreviewOperator(request, env) &&
          stripeWriterId.test(rehearsal) &&
          url.searchParams.get('inboxEventId') === 'evt_preview_writer_' + rehearsal + '_held'
        ) {
          response = await application.fetch(request, stripeWriterEnvironment(env, rehearsal), ctx);
        } else {
          response = new Response(null, { status: 401 });
        }
      } else if (
        [
          ...Object.values(cronPaths),
          '/api/cron/email-lifecycle',
          '/api/cron/gallery-cleanup',
          '/api/cron/upscale-tail-refund',
          '/api/cron/upscale-completion-health',
          '/api/cron/refresh-3kings-sitemap',
          '/api/cron/check-expirations',
          '/api/cron/reconcile',
          '/api/cron/auto-top-up',
        ].includes(path) &&
        request.method === 'POST'
      ) {
        response = await application.fetch(request, env, ctx);
      } else if (
        ['/api/auth/sign-up/email', '/api/auth/email/change'].includes(path) &&
        request.method === 'POST'
      ) {
        const body = await request
          .clone()
          .json()
          .catch(() => null);
        response = previewRegistrationEmail.test(
          path.endsWith('/email/change') ? body?.newEmail : body?.email
        )
          ? await application.fetch(request, env, ctx)
          : new Response(null, { status: 400 });
      } else if (
        [
          '/api/auth/sign-in/email',
          '/api/auth/sign-in/social',
          '/api/auth/sign-out',
          '/api/auth/bridge',
          '/api/auth/legacy-exchange',
          '/api/auth/request-password-reset',
          '/api/auth/reset-password',
          '/api/auth/password/change',
          '/api/auth/verify-email',
          '/api/auth/email/confirm-change',
        ].includes(path) &&
        request.method === 'POST'
      ) {
        response = await application.fetch(request, env, ctx);
      } else if (
        ([
          '/api/users/setup',
          '/api/account/delete',
          '/api/portal',
          '/api/checkout/offer',
          '/api/subscription/preview-change',
          '/api/subscription/change',
          '/api/subscription/cancel-scheduled',
          '/api/subscriptions/cancel',
          '/api/subscriptions/retention-offer',
        ].includes(path) &&
          request.method === 'POST') ||
        (path === '/api/email/preferences' && request.method === 'PATCH') ||
        (path === '/api/subscriptions/retention-offer' && request.method === 'PUT')
      ) {
        response = await application.fetch(request, env, ctx);
      } else if (path === '/api/admin/recovery-cohorts/import' && request.method === 'POST') {
        const body = await request
          .clone()
          .json()
          .catch(() => null);
        response =
          body?.cohortId === 'preview-recovery' && body?.audienceKey === 'checkout_abandoner'
            ? await application.fetch(request, env, ctx)
            : new Response(null, { status: 400 });
      } else if (path === '/api/auto-top-up/settings' && request.method === 'PUT') {
        response = await application.fetch(request, env, ctx);
      } else if (path === '/api/checkout' && request.method === 'POST') {
        const body = await request
          .clone()
          .json()
          .catch(() => null);
        response = [
          env.NEXT_PUBLIC_STRIPE_PRICE_HOBBY,
          env.NEXT_PUBLIC_STRIPE_PRICE_CREDITS_SMALL,
        ].includes(body?.priceId)
          ? await deliverScopedPreviewWrite(request, env, ctx)
          : new Response(null, { status: 400 });
      } else if (path === '/api/email/send' && request.method === 'POST') {
        const body = await request
          .clone()
          .json()
          .catch(() => null);
        response =
          body?.to === 'preview-admin-mail@example.test'
            ? await application.fetch(request, env, ctx)
            : new Response(null, { status: 400 });
      } else if (path === '/api/geo' && url.searchParams.get('__preview_country') === 'BR') {
        if (!isPreviewOperator(request, env)) {
          response = new Response(null, { status: 401 });
        } else {
          const headers = new Headers(request.headers);
          headers.delete('authorization');
          headers.set('cf-ipcountry', 'BR');
          response = await application.fetch(new Request(request, { headers }), env, ctx);
        }
      } else if (path === '/api/experiments/assign' && request.method === 'POST') {
        const body = await request
          .clone()
          .json()
          .catch(() => null);
        response =
          body?.experimentKey === 'preview-bandit' &&
          previewBanditAssignment.test(body.assignmentKey)
            ? await application.fetch(request, env, ctx)
            : new Response(null, { status: 400 });
      } else if (path === '/api/admin/credits/adjust' && request.method === 'POST') {
        const body = await request
          .clone()
          .json()
          .catch(() => null);
        response =
          body?.userId === previewAdminCreditTarget
            ? await application.fetch(request, env, ctx)
            : new Response(null, { status: 400 });
      } else if (path === '/api/blog/images/upload' && request.method === 'POST') {
        response = await application.fetch(request, env, ctx);
      } else if (path === '/api/blog/posts' && request.method === 'POST') {
        const draft = await request
          .clone()
          .json()
          .catch(() => null);
        response = previewBlogSlug.test(draft?.slug)
          ? await application.fetch(request, env, ctx)
          : new Response(null, { status: 400 });
      } else if (
        /^\/api\/blog\/posts\/preview-worker-blog-[a-f0-9-]{36}(?:\/(?:publish|unpublish))?$/.test(
          path
        ) &&
        ['POST', 'PATCH', 'DELETE'].includes(request.method)
      ) {
        response = await application.fetch(request, env, ctx);
      } else if (path.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method)) {
        response = Response.json(
          { error: 'Preview write path is disabled for this test' },
          { status: 405 }
        );
      } else {
        response = await application.fetch(request, env, ctx);
      }
      const headers = new Headers(response.headers);
      headers.set('X-Robots-Tag', 'noindex, nofollow');
      headers.set('X-MIU-Preview', 'supabase-exit');
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    });
  },
};

function isPreviewOperator(request, env) {
  return (
    env.PREVIEW_OPERATOR_TOKEN &&
    request.headers.get('authorization') === 'Bearer ' + env.PREVIEW_OPERATOR_TOKEN
  );
}

async function rollbackDrill(request, env) {
  const { id, scenario, step, leaseId, epoch, proof: suppliedProof } = await request.json();
  if (
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id ?? '') ||
    !['pre-write', 'confirmed', 'ambiguous'].includes(scenario) ||
    ![
      'prepare',
      'begin',
      'reopen',
      'recover-forward',
      'replay',
      'claim-postgres',
      'confirm-postgres',
    ].includes(step)
  ) {
    return new Response(null, { status: 400 });
  }
  const control = env.CUTOVER_CONTROL.getByName('preview-rollback:' + scenario + ':' + id);
  const event = {
    id: 'evt_preview_rollback_' + id,
    livemode: false,
    type: 'preview.rollback',
    data: { object: { scenario, id } },
  };
  const inbox = new CutoverWebhookInbox(env.CUTOVER_INBOX);
  try {
    if (step === 'prepare') {
      await control.fence(1);
      await control.activate('cloudflare', 1, 'Synthetic preview drill');
      if (scenario !== 'pre-write') {
        await control.acquireWrite(id, 'cloudflare', 2);
        if (scenario === 'confirmed') {
          await control.finishWrite(id, 'committed', 'Synthetic preview write proof');
        } else {
          await control.finishWrite(id, 'uncertain');
        }
      }
      await inbox.enqueue(event, 2);
      return Response.json(await control.status());
    }
    if (['reopen', 'recover-forward'].includes(step)) {
      return Response.json(await operateCutover(control, { step, epoch, proof: suppliedProof }));
    }
    if (['replay', 'claim-postgres', 'confirm-postgres'].includes(step)) {
      const state = await control.status();
      if (state.authority !== 'supabase' || state.epoch !== 3 || state.fenced)
        throw new Error('Legacy fixture is not the active authority');
      if (step !== 'replay') {
        const payload = JSON.stringify(event);
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
        const proof =
          'postgres-fixture:' +
          Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        const delivery = { eventId: event.id, receivedEpoch: 2, proof };
        if (step === 'confirm-postgres') {
          if (suppliedProof !== proof || typeof leaseId !== 'string')
            throw new Error('Invalid PostgreSQL fixture proof');
          if (!(await inbox.acknowledge(event.id, leaseId, proof)))
            throw new Error('PostgreSQL fixture lease could not be acknowledged');
          return Response.json(delivery);
        }
        const delivered = await env.CUTOVER_INBOX.prepare(
          'SELECT delivery_proof FROM cutover_webhook_inbox WHERE event_id=? AND delivered_at IS NOT NULL'
        )
          .bind(event.id)
          .first();
        if (delivered?.delivery_proof === proof) return Response.json({ delivered: delivery });
        const lease = await inbox.claim(Date.now(), event.id);
        if (lease?.receivedEpoch !== 2 || JSON.stringify(lease.event) !== payload)
          throw new Error('PostgreSQL fixture has no available matching lease');
        return Response.json({ lease });
      }
      const key = 'preview-rollback/legacy/' + event.id;
      const proof = 'preview legacy fixture saved ' + event.id;
      const payload = JSON.stringify(event);
      await inbox.replayOne(
        async (queued, epoch) => {
          if (epoch !== 2 || JSON.stringify(queued) !== payload)
            throw new Error('Rollback inbox event differs from the expected fixture');
          await env.PREVIEW_R2.put(key, payload, { onlyIf: { etagDoesNotMatch: '*' } });
          if ((await (await env.PREVIEW_R2.get(key))?.text()) !== payload)
            throw new Error('Legacy fixture payload could not be verified');
          return proof;
        },
        { eventId: event.id }
      );
      const delivered = await env.CUTOVER_INBOX.prepare(
        'SELECT delivery_proof FROM cutover_webhook_inbox WHERE event_id=? AND delivered_at IS NOT NULL'
      )
        .bind(event.id)
        .first();
      if (
        delivered?.delivery_proof !== proof ||
        (await (await env.PREVIEW_R2.get(key))?.text()) !== payload
      )
        throw new Error('Rollback inbox delivery is incomplete');
      return Response.json({ eventId: event.id, receivedEpoch: 2, proof });
    }
    return Response.json(await operateCutover(control, { step: 'begin', epoch }));
  } catch (error) {
    return Response.json({ error: error.message }, { status: 409 });
  }
}

const stripeWriterId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

async function prepareStripeWriter(request, env) {
  const body = await request.json().catch(() => null);
  if (!stripeWriterId.test(body?.id)) return new Response(null, { status: 400 });
  const control = env.CUTOVER_CONTROL.getByName('preview-signed-stripe:' + body.id);
  const state = await control.status();
  if (body.action === 'state') return Response.json(state);
  if (body.action === 'fence') return Response.json(await control.fence(state.epoch));
  if (body.action === 'rollback') return Response.json(await control.beginRollback(state.epoch));
  if (body.action === 'resolve') {
    if (!state.fenced || state.authority !== 'cloudflare' || state.epoch !== 2)
      return new Response(null, { status: 409 });
    const event = stripeWriterEvent(body.id, 0);
    const payment = event.data.object.payment_intent;
    const proof = 'Stripe receipt ' + event.id;
    const receipt = await env.APP_DB.prepare(
      `SELECT w.event_id
       FROM webhook_events w JOIN credit_balance_projection b ON b.user_id=?
       WHERE w.event_id=? AND w.status='completed' AND w.event_type='checkout.session.completed'
         AND json_extract(w.payload,'$.data.object.payment_intent')=?
         AND json_extract(w.payload,'$.data.object.metadata.user_id')=?
         AND b.purchased=6 AND b.subscription=0
         AND (SELECT count(*) FROM credit_transactions
              WHERE user_id=b.user_id AND reference_id=? AND amount=6 AND type='purchase')=1`
    )
      .bind(body.id, event.id, payment, body.id, 'pi_' + payment)
      .first();
    if (!receipt || (state.unsettled !== 1 && state.firstCloudflareWrite?.proof !== proof))
      return new Response(null, { status: 409 });
    return Response.json(await control.finishWrite(body.id, 'committed', proof));
  }
  if (body.action === 'resume' && state.unsettled > 0) return new Response(null, { status: 409 });
  if (body.action === 'resume' && state.authority === 'cloudflare' && state.fenced)
    return Response.json(
      await control.activate(
        'cloudflare',
        state.epoch,
        'preview verified Stripe destination receipt'
      )
    );
  if (state.authority === 'supabase' && body.action === 'prime' && !state.fenced) {
    await env.CREDIT_AUTHORITY.getByName('preview-billing').importBalances(body.id, 0, 0);
    return Response.json(state);
  }
  if (state.authority === 'supabase' && body.action === 'promote' && state.fenced) {
    const [baseline, receipt] = await Promise.all([
      env.APP_DB.prepare(
        'SELECT user_id FROM credit_balance_projection WHERE user_id=? AND seq=0 AND subscription=0 AND purchased=0'
      )
        .bind(body.id)
        .first(),
      env.CUTOVER_INBOX.prepare(
        'SELECT event_id FROM cutover_webhook_inbox WHERE event_id=? AND epoch=? AND delivered_at IS NULL'
      )
        .bind('evt_preview_writer_' + body.id + '_held', state.epoch)
        .first(),
    ]);
    if (!baseline || !receipt || state.unsettled !== 0) return new Response(null, { status: 409 });
    return Response.json(
      await control.activate(
        'cloudflare',
        state.epoch,
        'Preview verified source baseline and held Stripe receipt ' + receipt.event_id
      )
    );
  }
  if (body.action !== 'activate' || state.authority !== 'supabase')
    return new Response(null, { status: 409 });
  await env.CREDIT_AUTHORITY.getByName('preview-billing').importBalances(body.id, 0, 0);
  await control.fence(state.epoch);
  return Response.json(
    await control.activate('cloudflare', state.epoch, 'preview signed Stripe checkout baseline')
  );
}

async function deliverStripeWriterFixture(request, env, ctx, id) {
  if (!stripeWriterId.test(id)) return new Response(null, { status: 400 });
  const event = await request
    .clone()
    .json()
    .catch(() => null);
  const held = event?.id === 'evt_preview_writer_' + id + '_held';
  if (
    !Number.isSafeInteger(event?.created) ||
    JSON.stringify(event) !== JSON.stringify(stripeWriterEvent(id, event.created, held))
  )
    return new Response(null, { status: 400 });
  const appEnv = stripeWriterEnvironment(env, id);
  if (request.headers.get('x-miu-preview-ambiguous-write') !== '1')
    return application.fetch(request, appEnv, ctx);
  if (held) return new Response(null, { status: 400 });
  const control = appEnv.CUTOVER_CONTROL.getByName('application');
  appEnv.CUTOVER_CONTROL = {
    getByName: () => ({
      status: () => control.status(),
      acquireWrite: (_operationId, authority, epoch) => control.acquireWrite(id, authority, epoch),
      finishWrite: (_operationId, outcome, proof) =>
        outcome === 'committed'
          ? control.finishWrite(id, 'uncertain')
          : control.finishWrite(id, outcome, proof),
    }),
  };
  const response = await application.fetch(request, appEnv, ctx);
  if (!response.ok) return response;
  await response.body?.cancel();
  return new Response(null, { status: 503 });
}

function deliverScopedPreviewWrite(request, env, ctx) {
  const id = request.headers.get('x-miu-preview-stripe-writer');
  if (!id) return application.fetch(request, env, ctx);
  if (!stripeWriterId.test(id) || !isPreviewOperator(request, env))
    return new Response(null, { status: 401 });

  const headers = new Headers(request.headers);
  headers.delete('authorization');
  return application.fetch(
    new Request(request, { headers }),
    { ...stripeWriterEnvironment(env, id), CUTOVER_WRITE_LEASES: '1' },
    ctx
  );
}

function stripeWriterEnvironment(env, id) {
  return {
    ...env,
    CUTOVER_CONTROL: {
      getByName: () => env.CUTOVER_CONTROL.getByName('preview-signed-stripe:' + id),
    },
    STRIPE_RECEIPTS_ON_D1: '1',
    CREDIT_PACK_WRITES_ON_DO: '1',
  };
}

async function replayWebhookFixture(request, env, ctx) {
  const { eventId, interrupt } = await request.json();
  if (
    typeof eventId !== 'string' ||
    !/^evt_preview_[a-f0-9-]{36}$/.test(eventId) ||
    typeof interrupt !== 'boolean'
  ) {
    return new Response(null, { status: 400 });
  }
  const control = env.CUTOVER_CONTROL.getByName('application');
  if (!(await control.status()).fenced) return new Response(null, { status: 409 });

  const deliver = async event => {
    if (event.id !== eventId || event.livemode !== false) throw new Error('Invalid preview event');
    const session = event.data?.object;
    const purchaseMode = session?.metadata?.preview_purchase;
    const topUpCheckout = purchaseMode === 'application_top_up';
    const refund = session?.metadata?.preview_refund === 'application';
    const settlement = session?.metadata?.preview_refill === 'application';
    const subscriptionDeletion = session?.metadata?.preview_subscription === 'delete';
    const subscriptionSchedule = session?.metadata?.preview_subscription === 'schedule';
    const lifecycle = session?.metadata?.preview_subscription === 'lifecycle';
    const dispute = session?.metadata?.preview_dispute === 'd1';
    const renewal =
      session?.metadata?.preview_subscription === 'invoice' ||
      (event.type === 'invoice_payment.paid' && session?.id === invoicePayment);
    const applicationPurchase =
      purchaseMode === 'application' ||
      topUpCheckout ||
      refund ||
      settlement ||
      subscriptionDeletion ||
      subscriptionSchedule ||
      lifecycle ||
      dispute ||
      renewal;
    if (dispute) {
      const status = {
        'charge.dispute.created': 'needs_response',
        'charge.dispute.updated': 'under_review',
        'charge.dispute.closed': 'won',
      }[event.type];
      if (!status || JSON.stringify(session) !== JSON.stringify(previewDispute(status)))
        throw new Error('Invalid preview dispute event');
      await replayApplicationPurchase(request, env, ctx, event);
    } else if (lifecycle) {
      const variant = session.metadata.variant;
      const expected = {
        'customer.subscription.created':
          variant === 'created' ? lifecycleSubscription(variant) : undefined,
        'customer.subscription.updated':
          variant === 'upgrade' ? lifecycleSubscription(variant) : undefined,
        'invoice.payment_succeeded': ['created', 'upgrade'].includes(variant)
          ? lifecycleInvoice(variant)
          : undefined,
        'invoice.payment_failed':
          variant === 'failure'
            ? lifecycleInvoice(variant, session.id.endsWith('_stale'))
            : undefined,
      }[event.type];
      if (!expected || JSON.stringify(session) !== JSON.stringify(expected))
        throw new Error('Invalid preview subscription lifecycle event');
      await replayApplicationPurchase(request, env, ctx, event);
    } else if (renewal) {
      const direct =
        ['invoice.payment_succeeded', 'invoice.paid'].includes(event.type) &&
        [invoiceRenewal, invoiceCapped].includes(session.id) &&
        JSON.stringify(session) === JSON.stringify(makePreviewInvoice(session.id));
      const payment =
        event.type === 'invoice_payment.paid' &&
        session.id === invoicePayment &&
        session.object === 'invoice_payment' &&
        session.status === 'paid' &&
        session.invoice === invoiceRenewal &&
        session.currency === 'usd' &&
        session.amount_paid === 4900;
      if (!direct && !payment) throw new Error('Invalid preview renewal');
      await replayApplicationPurchase(request, env, ctx, event);
    } else if (subscriptionSchedule) {
      const phases = session.phases;
      if (
        event.type !== 'subscription_schedule.completed' ||
        session.object !== 'subscription_schedule' ||
        session.id !== 'sub_sched_preview_complete' ||
        session.status !== 'completed' ||
        session.customer !== subscriptionScheduleCustomer ||
        session.subscription !== null ||
        session.released_subscription !== subscriptionScheduleId ||
        phases?.length !== 1 ||
        ![1796371200, 1796371140].includes(phases[0].start_date) ||
        phases[0].items?.length !== 1 ||
        phases[0].items[0].price !== subscriptionSchedulePrice
      )
        throw new Error('Invalid preview subscription schedule');
      await replayApplicationPurchase(request, env, ctx, event);
    } else if (subscriptionDeletion) {
      const creation =
        event.type === 'customer.created' &&
        session.object === 'customer' &&
        [subscriptionDeleteCustomer, subscriptionDeleteCustomer + '_stale'].includes(session.id) &&
        session.metadata.supabase_user_id === subscriptionDeleteOwner &&
        Object.keys(session.metadata).length === 2;
      const deletion =
        event.type === 'customer.subscription.deleted' &&
        session.object === 'subscription' &&
        session.id === subscriptionDeleteId &&
        session.customer === subscriptionDeleteCustomer &&
        session.status === 'canceled' &&
        session.canceled_at === 1796371200 &&
        Object.keys(session.metadata).length === 1;
      if (!creation && !deletion) throw new Error('Invalid preview subscription deletion');
      await replayApplicationPurchase(request, env, ctx, event);
    } else if (settlement) {
      const declined = event.type === 'payment_intent.payment_failed';
      const variant = declined ? 'declined' : 'paid';
      const owner = declined
        ? '9ac4da2f-e299-4597-8ad4-571f6b5fc792'
        : '2cc4191e-ef0d-47ca-b927-1281ee286ae6';
      const attempt = declined
        ? '30b68c59-dbfe-436d-aae7-789947d318a1'
        : 'af659150-4181-454f-90da-a17a740a08d0';
      if (
        (!declined && event.type !== 'payment_intent.succeeded') ||
        session.object !== 'payment_intent' ||
        session.id !== 'pi_preview_top_up_' + variant ||
        session.customer !== 'cus_preview_top_up_' + variant ||
        session.status !== (declined ? 'requires_payment_method' : 'succeeded') ||
        session.amount_received !== (declined ? 0 : 499) ||
        session.amount !== 499 ||
        session.currency !== 'usd' ||
        session.metadata.auto_top_up !== 'true' ||
        session.metadata.auto_top_up_user_id !== owner ||
        session.metadata.auto_top_up_attempt_id !== attempt ||
        session.metadata.auto_top_up_pack_key !== 'small'
      ) {
        throw new Error('Invalid preview auto top-up payment intent');
      }
      await replayApplicationPurchase(request, env, ctx, event);
    } else if (refund) {
      const charge =
        event.type === 'charge.refunded' &&
        session.object === 'charge' &&
        session.id === 'ch_preview_refund_v2' &&
        session.customer === 'cus_preview_refund_v2' &&
        session.payment_intent === 'pi_preview_refund_v2' &&
        session.amount_refunded === 499;
      const invoice =
        event.type === 'invoice.payment_refunded' &&
        session.object === 'invoice' &&
        session.id === 'in_preview_refund_v2' &&
        session.customer === 'cus_preview_invoice_refund_v2' &&
        session.amount_paid === 900;
      if ((!charge && !invoice) || Object.keys(session.metadata).length !== 1)
        throw new Error('Invalid preview refund');
      await replayApplicationPurchase(request, env, ctx, event);
    } else if (topUpCheckout) {
      const owner = '63333333-3333-4333-8333-333333333333';
      const customer = 'cus_preview_checkout_admin';
      const version = session.metadata.auto_top_up_consent_version;
      const key = [owner, customer, version, session.id];
      const paid = event.type === 'checkout.session.completed' && session.payment_status === 'paid';
      const expired =
        event.type === 'checkout.session.expired' && session.payment_status === 'unpaid';
      if (
        (!paid && !expired) ||
        session.mode !== 'payment' ||
        session.customer !== customer ||
        session.customer_email ||
        session.customer_details ||
        session.metadata.user_id !== owner ||
        session.metadata.pack_key !== 'small' ||
        session.metadata.price_id !== 'price_preview_credit_pack_small' ||
        session.currency !== 'usd' ||
        session.amount_total !== 499 ||
        !/^[a-f0-9-]{36}$/.test(version ?? '') ||
        !/^cs_test_preview_checkout_[a-f0-9]{32}$/.test(session.id ?? '') ||
        (paid
          ? session.payment_intent !== 'pi_preview_checkout_' + version
          : session.payment_intent !== null) ||
        Object.keys(session.metadata).some(
          k =>
            ![
              'preview_purchase',
              'user_id',
              'pack_key',
              'price_id',
              'type',
              'auto_top_up_consent_version',
            ].includes(k)
        )
      ) {
        throw new Error('Invalid preview automatic top-up consent event');
      }
      const consent = await env.APP_DB.prepare(
        `SELECT consent_version FROM auto_top_up_checkout_consents
         WHERE user_id = ? AND stripe_customer_id = ? AND consent_version = ? AND checkout_session_id = ?
         UNION SELECT consent_version FROM auto_top_up_settings
         WHERE user_id = ? AND stripe_customer_id = ? AND consent_version = ? AND checkout_session_id = ?`
      )
        .bind(...key, ...key)
        .first();
      if (!consent) throw new Error('Missing preview automatic top-up consent');
      await replayApplicationPurchase(request, env, ctx, event);
    } else if (purchaseMode === 'true' || applicationPurchase) {
      const userId = session.metadata.user_id;
      const paymentIntent = session.payment_intent;
      if (
        event.type !== 'checkout.session.completed' ||
        session.mode !== 'payment' ||
        session.payment_status !== 'paid' ||
        !/^[a-f0-9-]{36}$/.test(userId ?? '') ||
        !/^pi_preview_[a-f0-9-]{36}$/.test(paymentIntent ?? '')
      ) {
        throw new Error('Invalid preview credit pack event');
      }
      if (applicationPurchase) {
        const lifecycleFixture =
          userId === '67333333-3333-4333-8333-333333333333' &&
          /^cs_test_preview_[a-f0-9-]{36}$/.test(session.id ?? '') &&
          session.amount_total === 412;
        const banditFixture =
          /^cs_test_preview_[a-f0-9-]{36}$/.test(session.id ?? '') &&
          session.amount_total === 412 &&
          session.currency === 'usd' &&
          session.metadata.exp_key === 'preview-bandit' &&
          session.metadata.exp_ctx === 'global' &&
          session.metadata.exp_arm_id === '3921' &&
          session.metadata.exp_arm_key === 'fixture' &&
          previewBanditAssignment.test(session.metadata.exp_assign_key) &&
          session.metadata.bandit_arm_id === '3922';
        const metadataKeys = [
          'credits',
          'user_id',
          'preview_purchase',
          'engagement_discount_applied',
        ];
        if (banditFixture) {
          metadataKeys.push(
            'exp_key',
            'exp_ctx',
            'exp_arm_id',
            'exp_arm_key',
            'exp_assign_key',
            'bandit_arm_id'
          );
        }
        if (
          session.customer ||
          session.customer_email ||
          session.customer_details ||
          (session.amount_total && !lifecycleFixture && !banditFixture) ||
          session.metadata.credits !== '6' ||
          Object.keys(session.metadata).some(key => !metadataKeys.includes(key)) ||
          (session.metadata.engagement_discount_applied !== undefined &&
            (session.metadata.engagement_discount_applied !== 'true' ||
              userId !== '65333333-3333-4333-8333-333333333333'))
        ) {
          throw new Error('Preview application purchase must use a synthetic, no-charge session');
        }
        await replayApplicationPurchase(request, env, ctx, event);
      } else {
        const credit = env.CREDIT_AUTHORITY.getByName('preview-billing');
        await credit.addPurchasedCredits(userId, 6, 'pi_' + paymentIntent, 'Preview credit pack');
        await credit.flush();
        if (interrupt)
          throw new Error('Interrupted after preview credit grant before saving receipt');
      }
    }
    const received = new Date().toISOString();
    const payload = JSON.stringify(event);
    if (!applicationPurchase) {
      await env.APP_DB.prepare(
        `INSERT INTO webhook_events (id, event_id, event_type, payload, status, completed_at)
         VALUES (?, ?, ?, ?, 'completed', ?) ON CONFLICT(event_id) DO NOTHING`
      )
        .bind(crypto.randomUUID(), event.id, event.type, payload, received)
        .run();
    }
    const record = await env.APP_DB.prepare(
      'SELECT id, payload, status FROM webhook_events WHERE event_id = ?'
    )
      .bind(event.id)
      .first();
    if (record?.status !== 'completed' || record.payload !== payload) {
      throw new Error('Preview destination receipt could not be verified');
    }
    if (interrupt) throw new Error('Interrupted after saving preview destination receipt');
    return 'preview D1 receipt ' + record.id;
  };
  try {
    return Response.json(
      await new CutoverWebhookInbox(env.CUTOVER_INBOX).replayOne(deliver, { eventId })
    );
  } catch (error) {
    return Response.json({ error: error.message }, { status: 409 });
  }
}

async function replayApplicationPurchase(request, env, ctx, event) {
  const { CUTOVER_INBOX, ...appEnv } = env;
  const encoder = new TextEncoder();
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify(event);
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(env.STRIPE_WEBHOOK_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(timestamp + '.' + body));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(
    ''
  );
  const response = await application.fetch(
    new Request(new URL('/api/webhooks/stripe', request.url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${timestamp},v1=${hash}`,
      },
      body,
    }),
    { ...appEnv, STRIPE_RECEIPTS_ON_D1: '1', CREDIT_PACK_WRITES_ON_DO: '1' },
    ctx
  );
  await response.body?.cancel();
  if (!response.ok)
    throw new Error('Preview application delivery returned HTTP ' + response.status);
}

async function creditAuthorityProbe(request, env) {
  if (!isPreviewOperator(request, env)) {
    return new Response(null, { status: 401 });
  }
  const body = await request.json();
  if (body.quotaFixture !== undefined) {
    if (
      !stripeWriterId.test(body.quotaFixture) ||
      !['importBalances', 'reconcileLegacyBatchUsage', 'checkAndIncrementBatchLimit'].includes(
        body.method
      ) ||
      !Array.isArray(body.args)
    )
      return new Response(null, { status: 400 });
    try {
      const authority = env.CREDIT_AUTHORITY.getByName('preview-quota:' + body.quotaFixture);
      const result = await authority[body.method](...body.args);
      return Response.json(result ?? null);
    } catch (error) {
      return Response.json({ error: error.message }, { status: 409 });
    }
  }
  if (
    ![
      'importBalances',
      'importSubscriptionReferences',
      'importPurchaseReferences',
      'addSubscriptionCredits',
      'addPurchasedCredits',
      'consumeCredits',
      'refundReservation',
      'checkAndIncrementBatchLimit',
      'importBatchUsage',
      'acquireProviderPermit',
      'recordProviderOutcome',
      'claimProviderHealthAlert',
      'releaseProviderHealthAlert',
      'admitAsyncJob',
      'importLegacyAsyncJob',
      'recordAsyncPrediction',
      'claimAsyncObservation',
      'applyAsyncObservation',
      'readAsyncJob',
      'claimAsyncTerminalEffects',
      'prepareAsyncRecovery',
      'claimAsyncRecovery',
      'claimAsyncDelivery',
      'releaseAsyncDelivery',
      'acknowledgeAsyncDelivery',
      'flush',
    ].includes(body.method) ||
    !Array.isArray(body.args)
  ) {
    return new Response(null, { status: 400 });
  }
  const credits = env.CREDIT_AUTHORITY.getByName('preview-billing');
  try {
    const value = await credits[body.method](...body.args);
    return Response.json(value ?? null);
  } catch (error) {
    return Response.json({ error: error.message }, { status: 409 });
  }
}
