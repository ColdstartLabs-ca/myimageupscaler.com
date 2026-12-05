import type Stripe from 'stripe';
import { stripe } from '@server/stripe';
import { SubscriptionCreditsService } from '@server/services/SubscriptionCredits';
import { getPlanForPriceId } from '@shared/config/stripe';
import { readStripeSubscriptionPeriod } from '@server/stripe/subscription-period';
import type { IAccountDatabase } from './account-database';
import type { IRetentionOfferMeasurement } from './subscription-retention';
import { configuredCreditAuthority } from './credit-authority-binding';
import { readD1ActiveSubscription } from './subscription-management';
import {
  observeD1Subscription,
  resolveD1Subscription,
  writeD1Subscription,
} from './subscription-sync';

export class D1PlanChangeConflict extends Error {
  constructor(
    message: string,
    readonly code = 'PLAN_CHANGE_CONFLICT',
    readonly status = 409
  ) {
    super(message);
  }
}

export async function changeD1Subscription(
  db: IAccountDatabase,
  userId: string,
  target: NonNullable<ReturnType<typeof getPlanForPriceId>>,
  targetPriceId: string,
  retention?: IRetentionOfferMeasurement
): Promise<{
  subscription_id: string;
  status: string;
  effective_immediately: boolean;
  new_price_id?: string;
  current_period_start?: string;
  current_period_end?: string;
  schedule_id?: string;
  current_price_id?: string;
  scheduled_price_id?: string;
  effective_date?: string;
}> {
  const local = await readD1ActiveSubscription(db, userId);
  if (!local)
    throw new D1PlanChangeConflict('No active subscription found', 'NO_ACTIVE_SUBSCRIPTION', 400);
  if (!local.stripe_customer_id)
    throw new D1PlanChangeConflict(
      'User has no Stripe customer ID',
      'STRIPE_CUSTOMER_NOT_FOUND',
      400
    );
  if (local.price_id === targetPriceId)
    throw new D1PlanChangeConflict('Target plan is the same as current plan', 'SAME_PLAN', 400);

  if (
    retention &&
    (local.id !== retention.subscriptionId ||
      local.price_id !== retention.currentPriceId ||
      local.scheduled_price_id)
  )
    throw new D1PlanChangeConflict('A different change is already scheduled for this subscription');

  const claim = crypto.randomUUID();
  const now = new Date();
  const [claimed] = await db.batch([
    db
      .prepare(
        `INSERT INTO subscription_plan_change_claims(subscription_id,claim_id,expires_at)
       SELECT id,?,? FROM subscriptions WHERE id = ? AND user_id = ?
       ON CONFLICT(subscription_id) DO UPDATE SET claim_id=excluded.claim_id, expires_at=excluded.expires_at
       WHERE julianday(subscription_plan_change_claims.expires_at) <= julianday(?) RETURNING claim_id`
      )
      .bind(
        claim,
        new Date(now.getTime() + 180_000).toISOString(),
        local.id,
        userId,
        now.toISOString()
      ),
  ]);
  if (!claimed.results.length)
    throw new D1PlanChangeConflict('A plan change is already in progress');

  const releaseClaim = async (): Promise<void> => {
    await db.batch([
      db
        .prepare(
          'DELETE FROM subscription_plan_change_claims WHERE subscription_id = ? AND claim_id = ?'
        )
        .bind(local.id, claim),
    ]);
  };

  const observed = await observeD1Subscription(db, local.id, local.stripe_customer_id);
  if (observed.user_id !== userId) throw new Error('Subscription owner changed');
  const current = await stripe.subscriptions.retrieve(local.id);
  const customer = typeof current.customer === 'string' ? current.customer : current.customer?.id;
  if (current.id !== local.id || customer !== local.stripe_customer_id)
    throw new Error('Stripe returned a different subscription or customer');
  if (!['active', 'trialing'].includes(current.status) || current.cancel_at_period_end) {
    await releaseClaim();
    throw new D1PlanChangeConflict('Subscription has a pending cancellation or is inactive');
  }

  const resolved = resolveD1Subscription(current);
  if (
    retention &&
    (resolved.priceId !== retention.currentPriceId ||
      resolved.plan.creditsPerMonth <= target.creditsPerMonth)
  ) {
    await releaseClaim();
    throw new D1PlanChangeConflict('Offer is no longer eligible');
  }
  const item = current.items.data[0];
  if (current.items.data.length !== 1 || !item?.id)
    throw new Error('Unsupported Stripe subscription items');
  const providerPrice = item.price.id;
  const alreadyChanged = resolved.priceId === targetPriceId;
  const previousPrice = alreadyChanged ? observed.price_id : resolved.priceId;
  const previous = previousPrice ? getPlanForPriceId(previousPrice) : null;
  if (!previousPrice || !previous)
    throw new Error('Previous subscription price could not be verified');
  // updated_at versions the key: cancelling a schedule bumps it, so re-scheduling the same
  // downgrade within Stripe's 24h replay window cannot return the released schedule.
  const idempotencyKey = `plan-change:${current.id}:${previousPrice}:${targetPriceId}:${resolved.start}:${observed.updated_at ?? 'new'}`;
  const attached = typeof current.schedule === 'string' ? current.schedule : current.schedule?.id;
  let schedule: Stripe.SubscriptionSchedule | undefined;
  if (attached) {
    schedule = await stripe.subscriptionSchedules.retrieve(attached);
    const owner = typeof schedule.customer === 'string' ? schedule.customer : schedule.customer?.id;
    const sub =
      typeof schedule.subscription === 'string' ? schedule.subscription : schedule.subscription?.id;
    if (
      schedule.id !== attached ||
      owner !== customer ||
      sub !== current.id ||
      !['active', 'not_started'].includes(schedule.status)
    )
      throw new Error('Stripe schedule belongs to a different subscription or customer');
  }

  if (!alreadyChanged && previous.creditsPerMonth > target.creditsPerMonth) {
    const period = readStripeSubscriptionPeriod(current);
    if (!period.end || period.end <= Math.floor(Date.now() / 1000)) {
      await releaseClaim();
      throw new D1PlanChangeConflict('Stripe is advancing this billing period');
    }
    schedule ??= await stripe.subscriptionSchedules.create(
      { from_subscription: current.id },
      { idempotencyKey: idempotencyKey + ':create' }
    );
    const scheduledSub =
      typeof schedule.subscription === 'string' ? schedule.subscription : schedule.subscription?.id;
    const scheduledCustomer =
      typeof schedule.customer === 'string' ? schedule.customer : schedule.customer?.id;
    if (scheduledSub !== current.id || scheduledCustomer !== customer)
      throw new Error('Stripe created a schedule for a different subscription or customer');
    const phaseStart = schedule.current_phase?.start_date ?? schedule.phases.at(-1)?.start_date;
    if (!phaseStart || phaseStart >= period.end)
      throw new Error('Stripe schedule phase is invalid');
    const updated = await stripe.subscriptionSchedules.update(
      schedule.id,
      {
        end_behavior: 'release',
        phases: [
          {
            items: [{ price: providerPrice, quantity: item.quantity ?? 1 }],
            start_date: phaseStart,
            end_date: period.end,
            proration_behavior: 'none',
          },
          {
            items: [{ price: targetPriceId, quantity: item.quantity ?? 1 }],
            start_date: period.end,
            proration_behavior: 'none',
          },
        ],
      },
      { idempotencyKey: idempotencyKey + ':schedule' }
    );
    const updatedSub =
      typeof updated.subscription === 'string' ? updated.subscription : updated.subscription?.id;
    const updatedCustomer =
      typeof updated.customer === 'string' ? updated.customer : updated.customer?.id;
    const future = updated.phases.at(-1);
    if (
      updated.id !== schedule.id ||
      updatedSub !== current.id ||
      updatedCustomer !== customer ||
      future?.start_date !== period.end ||
      !future.items.some(
        entry => (typeof entry.price === 'string' ? entry.price : entry.price.id) === targetPriceId
      )
    )
      throw new Error('Stripe did not confirm the planned downgrade');
    const [saved, , matching] = await db.batch([
      db
        .prepare(
          `UPDATE subscriptions SET price_id = ?, scheduled_price_id = ?, scheduled_change_date = ?, updated_at = ?
         WHERE id = ? AND user_id = ? AND updated_at = ? AND cancel_at_period_end = 0
           AND status IN ('active','trialing') AND (? = 0 OR scheduled_price_id IS NULL)
           AND EXISTS (SELECT 1 FROM profiles WHERE id = ? AND stripe_customer_id = ?) RETURNING id`
        )
        .bind(
          resolved.priceId,
          targetPriceId,
          resolved.end,
          new Date().toISOString(),
          local.id,
          userId,
          observed.updated_at,
          Number(Boolean(retention)),
          userId,
          customer
        ),
      retention
        ? db
            .prepare(
              `INSERT INTO subscription_retention_events(id,event_key,subscription_id,user_id,event_type,
             variant,reason,current_price_id,target_price_id,current_monthly_cents,target_monthly_cents)
             SELECT ?,?,s.id,s.user_id,'offer_accepted','treatment',?,?,?,?,?
             FROM subscriptions s WHERE changes() = 1 AND s.id = ? AND s.user_id = ?
             ON CONFLICT(event_key) DO NOTHING`
            )
            .bind(
              crypto.randomUUID(),
              `accepted:${local.id}:${targetPriceId}`,
              retention.reason,
              retention.currentPriceId,
              targetPriceId,
              retention.currentMonthlyCents,
              retention.targetMonthlyCents,
              local.id,
              userId
            )
        : db.prepare('SELECT 1'),
      db
        .prepare(
          `SELECT id FROM subscriptions WHERE id = ? AND user_id = ? AND scheduled_price_id = ?
           AND julianday(scheduled_change_date) = julianday(?) AND cancel_at_period_end = 0
           AND EXISTS (SELECT 1 FROM profiles WHERE id = ? AND stripe_customer_id = ?)`
        )
        .bind(local.id, userId, targetPriceId, resolved.end, userId, customer),
    ]);
    if (!saved.results.length && (retention || !matching.results.length))
      throw new D1PlanChangeConflict('Subscription changed while scheduling the downgrade');
    await releaseClaim();
    return {
      subscription_id: local.id,
      schedule_id: schedule.id,
      status: 'scheduled',
      current_price_id: resolved.priceId,
      scheduled_price_id: targetPriceId,
      effective_immediately: false,
      effective_date: resolved.end,
    };
  }

  if (schedule && !alreadyChanged) {
    const released = await stripe.subscriptionSchedules.release(
      schedule.id,
      { preserve_cancel_date: true },
      { idempotencyKey: idempotencyKey + ':release' }
    );
    if (released.status !== 'released' || released.released_subscription !== current.id)
      throw new Error('Stripe did not release the existing schedule');
  }
  const changed = alreadyChanged
    ? current
    : await stripe.subscriptions.update(
        current.id,
        {
          items: [{ id: item.id, price: targetPriceId }],
          metadata: { ...current.metadata, plan_key: target.key },
          proration_behavior: 'always_invoice',
          payment_behavior: 'error_if_incomplete',
        },
        { idempotencyKey: idempotencyKey + ':update' }
      );
  const changedCustomer =
    typeof changed.customer === 'string' ? changed.customer : changed.customer?.id;
  if (
    changed.id !== current.id ||
    changedCustomer !== customer ||
    changed.items.data[0]?.price.id !== targetPriceId ||
    !['active', 'trialing'].includes(changed.status)
  )
    throw new Error('Stripe did not confirm the plan change');
  const state = resolveD1Subscription(changed);
  const difference = target.creditsPerMonth - previous.creditsPerMonth;
  if (difference > 0) {
    const authority = configuredCreditAuthority<{
      addSubscriptionCredits(
        id: string,
        amount: number,
        reference: string,
        description: string
      ): Promise<number>;
      flush(): Promise<void>;
    }>()?.authority;
    if (!authority) throw new Error('Credit authority unavailable for plan change');
    const reference = SubscriptionCreditsService.buildPlanChangeCreditRefId({
      subscriptionId: current.id,
      previousPriceId: previousPrice,
      newPriceId: targetPriceId,
      periodStart: state.start,
    });
    await authority.addSubscriptionCredits(
      userId,
      difference,
      reference,
      `Plan upgrade - ${previous.name} to ${target.name}`
    );
    await authority.flush();
  }
  await writeD1Subscription(db, observed, changed, state, true);
  await releaseClaim();
  return {
    subscription_id: local.id,
    status: changed.status,
    new_price_id: targetPriceId,
    effective_immediately: true,
    current_period_start: state.start,
    current_period_end: state.end,
  };
}
