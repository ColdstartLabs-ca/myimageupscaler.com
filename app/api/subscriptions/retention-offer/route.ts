import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getPlanForPriceId } from '@shared/config/stripe';
import { verifyApiAuth } from '@/lib/middleware/auth';
import {
  configuredApplicationDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import {
  changeD1Subscription,
  D1PlanChangeConflict,
} from '@server/cloudflare/subscription-plan-change';
import { readD1ActiveSubscription } from '@server/cloudflare/subscription-management';
import {
  readD1AcceptedRetention,
  readD1RetentionTreatment,
} from '@server/cloudflare/subscription-retention';
import { getPlanByKey, resolvePriceId } from '@shared/config/subscription.utils';
import { resolveCancellationRetentionOffer } from '@shared/config/cancellation-retention';

const schema = z
  .object({
    reason: z.enum([
      'too_expensive',
      'not_using_enough',
      'missing_features',
      'switching_competitor',
      'technical_issues',
      'other',
    ]),
  })
  .strict();

async function handleD1RetentionOffer(request: NextRequest, db: IAccountDatabase, accept: boolean) {
  const auth = await verifyApiAuth(request);
  if ('error' in auth) return auth.error;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: accept ? 'Invalid offer request' : 'Invalid reason' },
      { status: 400 }
    );
  const userId = auth.user.id;
  const local = await readD1ActiveSubscription(db, userId);
  const noOffer = () => NextResponse.json({ data: { offer: null } });
  if (!local?.price_id)
    return accept
      ? NextResponse.json({ error: 'No active subscription' }, { status: 400 })
      : noOffer();
  if (local.cancel_at_period_end)
    return accept
      ? NextResponse.json(
          { error: 'Subscription cancellation is already scheduled' },
          { status: 409 }
        )
      : noOffer();
  if (!accept && local.scheduled_price_id) return noOffer();

  const current = resolvePriceId(local.price_id);
  const offer =
    current?.type === 'plan'
      ? resolveCancellationRetentionOffer(parsed.data.reason, current.key)
      : null;
  const target = offer ? getPlanByKey(offer.targetPlanKey) : null;
  const plan = target?.stripePriceId ? getPlanForPriceId(target.stripePriceId) : null;
  const ineligible = () =>
    NextResponse.json({ error: 'Offer is no longer eligible' }, { status: 409 });
  if (current?.type !== 'plan' || !offer || !target?.stripePriceId || !plan)
    return accept ? ineligible() : noOffer();

  const measurement = {
    subscriptionId: local.id,
    currentPriceId: local.price_id,
    targetPriceId: target.stripePriceId,
    reason: parsed.data.reason,
    currentMonthlyCents: current.priceInCents,
    targetMonthlyCents: target.priceInCents,
  };
  try {
    const treatment = await readD1RetentionTreatment(db, userId, measurement, !accept);
    if (!treatment) return accept ? ineligible() : noOffer();
    if (!accept) {
      return NextResponse.json({
        data: { offer: { targetPlanKey: offer.targetPlanKey, targetPlanName: target.name } },
      });
    }
    if (local.scheduled_price_id) {
      const date = await readD1AcceptedRetention(db, userId, measurement);
      if (!date)
        return NextResponse.json(
          { error: 'A different downgrade is already scheduled for this subscription' },
          { status: 409 }
        );
      return NextResponse.json({
        success: true,
        data: {
          subscription_id: local.id,
          status: 'scheduled',
          scheduled_price_id: target.stripePriceId,
          effective_immediately: false,
          effective_date: date,
          idempotent_replay: true,
        },
      });
    }
    const data = await changeD1Subscription(db, userId, plan, target.stripePriceId, measurement);
    return NextResponse.json({ success: true, data });
  } catch (error) {
    if (error instanceof D1PlanChangeConflict) {
      if (error.message === 'A plan change is already in progress')
        return NextResponse.json(
          {
            success: true,
            data: { subscription_id: local.id, status: 'processing', idempotent_replay: true },
          },
          { status: 202 }
        );
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[retention-offer] D1 operation failed', error);
    return NextResponse.json({ error: 'Unable to process retention offer' }, { status: 503 });
  }
}

export async function POST(request: NextRequest) {
  return handleD1RetentionOffer(request, configuredApplicationDatabase(), false);
}

export async function PUT(request: NextRequest) {
  return handleD1RetentionOffer(request, configuredApplicationDatabase(), true);
}
