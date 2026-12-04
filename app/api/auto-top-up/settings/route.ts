import { verifyApiAuth } from '@/lib/middleware/auth';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import {
  disableD1AutoTopUp,
  readD1AutoTopUpSettings,
} from '@server/cloudflare/auto-top-up-settings';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { stripe } from '@server/stripe';
import { isRevenueFeatureEligible } from '@server/services/revenue-feature-rollout.service';
import { trackServerEvent } from '@server/analytics';
import { serverEnv } from '@shared/config/env';

async function authenticate(request: NextRequest) {
  const token = request.headers.get('authorization')?.replace('Bearer ', '');
  if (!token) return null;
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  return error ? null : data.user;
}

export async function GET(request: NextRequest) {
  const database = configuredApplicationDatabase('AUTO_TOP_UP_SETTINGS_ON_D1');
  const auth = database ? await verifyApiAuth(request) : null;
  if (auth && 'error' in auth) return auth.error;
  const user = auth?.user ?? (await authenticate(request));
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (database) {
    try {
      const [settings, autoTopUpEligible, repeatPurchaseEligible] = await Promise.all([
        readD1AutoTopUpSettings(database, user.id),
        isRevenueFeatureEligible(user.id, 'auto_top_up', database),
        isRevenueFeatureEligible(user.id, 'repeat_purchase', database),
      ]);
      return NextResponse.json({
        ...settings,
        autoTopUpEligible,
        repeatPurchaseEligible,
        repeatPackKey: repeatPurchaseEligible ? settings.repeatPackKey : null,
      });
    } catch {
      return NextResponse.json({ error: 'Unable to load settings' }, { status: 500 });
    }
  }
  const [settingsResult, autoTopUpEligible, repeatPurchaseEligible] = await Promise.all([
    supabaseAdmin
      .from('auto_top_up_settings')
      .select(
        'enabled, pending_enabled, threshold_credits, pack_key, last_refill_at, failure_reason'
      )
      .eq('user_id', user.id)
      .maybeSingle(),
    isRevenueFeatureEligible(user.id, 'auto_top_up'),
    isRevenueFeatureEligible(user.id, 'repeat_purchase'),
  ]);
  const { data, error } = settingsResult;
  if (error) return NextResponse.json({ error: 'Unable to load settings' }, { status: 500 });
  const { data: purchase } = await supabaseAdmin
    .from('credit_transactions')
    .select('description')
    .eq('user_id', user.id)
    .eq('type', 'purchase')
    .like('description', 'Credit pack purchase - %')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const match = purchase?.description?.match(/^Credit pack purchase - (small|medium|large) -/);
  return NextResponse.json({
    data,
    autoTopUpEligible,
    repeatPurchaseEligible,
    repeatPackKey: repeatPurchaseEligible ? (match?.[1] ?? null) : null,
  });
}

const disableSchema = z.object({ enabled: z.literal(false) }).strict();

export async function PUT(request: NextRequest) {
  const database = configuredApplicationDatabase('AUTO_TOP_UP_SETTINGS_ON_D1');
  const auth = database ? await verifyApiAuth(request) : null;
  if (auth && 'error' in auth) return auth.error;
  const user = auth?.user ?? (await authenticate(request));
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const parsed = disableSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Invalid settings update' }, { status: 400 });
  if (database) {
    try {
      const status = await disableD1AutoTopUp(database, user.id);
      if (status === 'charge_pending') {
        return NextResponse.json(
          { error: 'Unable to safely cancel the active auto top-up charge' },
          { status: 503 }
        );
      }
      if (status === 'setting_changed') {
        return NextResponse.json(
          { error: 'Auto top-up settings changed. Refresh and retry.' },
          { status: 409 }
        );
      }
      await trackServerEvent(
        'auto_top_up_disabled',
        { cancelledAttempt: status === 'cancelled' },
        {
          apiKey: serverEnv.AMPLITUDE_API_KEY,
          userId: user.id,
        }
      );
      return NextResponse.json({ data: { enabled: false, pending_enabled: false } });
    } catch {
      return NextResponse.json({ error: 'Unable to disable auto top-up' }, { status: 500 });
    }
  }
  const { data: attempt, error: attemptError } = await supabaseAdmin
    .from('auto_top_up_attempts')
    .select('id, stripe_payment_intent_id')
    .eq('user_id', user.id)
    .in('status', ['claimed', 'payment_pending'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (attemptError) {
    return NextResponse.json(
      { error: 'Unable to inspect the active auto top-up charge' },
      { status: 500 }
    );
  }

  if (attempt?.stripe_payment_intent_id) {
    try {
      const paymentIntent = await stripe.paymentIntents.retrieve(attempt.stripe_payment_intent_id);
      if (paymentIntent.status !== 'canceled') {
        const canceled = await stripe.paymentIntents.cancel(attempt.stripe_payment_intent_id);
        if (canceled.status !== 'canceled') {
          throw new Error(`unexpected_cancel_status_${canceled.status}`);
        }
      }
    } catch (cancelError) {
      console.error('[AUTO_TOP_UP_DISABLE] PaymentIntent cancellation failed', cancelError);
      return NextResponse.json(
        { error: 'Unable to safely cancel the active auto top-up charge' },
        {
          status: 503,
        }
      );
    }
  }

  const updateQuery = supabaseAdmin
    .from('auto_top_up_settings')
    .update({
      enabled: false,
      pending_enabled: false,
      failure_reason: 'disabled_by_user',
      charge_claim_id: null,
      charge_claimed_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', user.id);
  const { data, error } = await (
    attempt?.id ? updateQuery.eq('charge_claim_id', attempt.id) : updateQuery
  )
    .select('enabled, pending_enabled')
    .maybeSingle();
  if (error) return NextResponse.json({ error: 'Unable to disable auto top-up' }, { status: 500 });

  if (attempt?.id) {
    const { error: attemptUpdateError } = await supabaseAdmin
      .from('auto_top_up_attempts')
      .update({ status: 'cancelled', error_class: 'disabled_by_user' })
      .eq('id', attempt.id);
    if (attemptUpdateError) {
      return NextResponse.json(
        { error: 'Auto top-up disabled; charge reconciliation is pending' },
        { status: 503 }
      );
    }
  }
  await trackServerEvent(
    'auto_top_up_disabled',
    { cancelledAttempt: Boolean(attempt?.id) },
    { apiKey: serverEnv.AMPLITUDE_API_KEY, userId: user.id }
  );
  return NextResponse.json({ data: data ?? { enabled: false, pending_enabled: false } });
}
