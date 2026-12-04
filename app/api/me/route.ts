import { NextRequest, NextResponse } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import type { ICurrentUserResponse } from '@shared/types/current-user';

const responseHeaders = { 'Cache-Control': 'private, no-store' };
const subscriptionFields =
  'id, user_id, status, price_id, current_period_start, current_period_end, trial_end, cancel_at_period_end, canceled_at, created_at, updated_at';
const scheduledChangeFields = 'scheduled_price_id, scheduled_change_date';
const profileFields =
  'id, stripe_customer_id, subscription_credits_balance, purchased_credits_balance, subscription_status, subscription_tier, role, created_at, updated_at';

interface IAccountStatement {
  bind(userId: string): IAccountStatement;
}

interface IAccountDatabase {
  prepare(sql: string): IAccountStatement;
  batch(statements: IAccountStatement[]): Promise<{ results: unknown[] }[]>;
}

type D1Subscription = Omit<
  NonNullable<ICurrentUserResponse['subscription']>,
  'cancel_at_period_end'
> & {
  cancel_at_period_end: number;
};

function accountDatabase() {
  let env;
  try {
    env = getCloudflareContext()?.env as
      | { ACCOUNT_READS_ON_D1?: string; APP_DB?: IAccountDatabase }
      | undefined;
  } catch {
    return;
  }
  if (env?.ACCOUNT_READS_ON_D1 !== '1') return;
  if (!env.APP_DB) throw new Error('D1 account database binding is unavailable');
  return env.APP_DB;
}

async function readCloudflareAccount(
  db: IAccountDatabase,
  userId: string
): Promise<ICurrentUserResponse> {
  const [profiles, subscriptions] = await db.batch([
    db
      .prepare(
        `SELECT p.id, p.stripe_customer_id, b.subscription AS subscription_credits_balance,
        b.purchased AS purchased_credits_balance, p.subscription_status, p.subscription_tier,
        p.role, p.created_at, p.updated_at
       FROM profiles p LEFT JOIN credit_balance_projection b ON b.user_id = p.id WHERE p.id = ?`
      )
      .bind(userId),
    db
      .prepare(
        `SELECT ${subscriptionFields}, ${scheduledChangeFields}
       FROM subscriptions WHERE user_id = ? AND status IN ('active', 'trialing')
       ORDER BY created_at DESC LIMIT 1`
      )
      .bind(userId),
  ]);
  const profile = (profiles.results[0] ?? null) as ICurrentUserResponse['profile'];
  if (
    profile &&
    (profile.subscription_credits_balance == null || profile.purchased_credits_balance == null)
  ) {
    throw new Error('Account credit projection is unavailable');
  }
  const subscription = subscriptions.results[0] as D1Subscription | undefined;
  return {
    userId,
    profile,
    subscription: subscription
      ? { ...subscription, cancel_at_period_end: subscription.cancel_at_period_end === 1 }
      : null,
  };
}

async function loadSubscription(userId: string) {
  const read = (fields: string) =>
    supabaseAdmin
      .from('subscriptions')
      .select(fields)
      .eq('user_id', userId)
      .in('status', ['active', 'trialing'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle<ICurrentUserResponse['subscription']>();

  const subscription = await read(`${subscriptionFields}, ${scheduledChangeFields}`);
  if (
    subscription.error?.code === '42703' &&
    /\bscheduled_(price_id|change_date)\b/.test(subscription.error.message)
  ) {
    // Older schemas lack the optional scheduled change columns.
    return read(subscriptionFields);
  }
  return subscription;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const userId = request.headers.get('X-User-Id');
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: responseHeaders });
  }

  try {
    const nativeEmail =
      !request.headers.has('Authorization') && request.headers.get('X-User-Email');
    const identity = nativeEmail ? { email: nativeEmail } : {};
    const db = accountDatabase();
    if (db) {
      return NextResponse.json(
        { ...(await readCloudflareAccount(db, userId)), ...identity },
        {
          headers: responseHeaders,
        }
      );
    }
    const [profile, subscription] = await Promise.all([
      supabaseAdmin.from('profiles').select(profileFields).eq('id', userId).maybeSingle(),
      loadSubscription(userId),
    ]);

    if (profile.error || subscription.error) {
      throw profile.error ?? subscription.error;
    }

    return NextResponse.json<ICurrentUserResponse>(
      { userId, profile: profile.data, subscription: subscription.data, ...identity },
      { headers: responseHeaders }
    );
  } catch (error) {
    console.error('Failed to load current user', error);
    return NextResponse.json(
      { error: 'Failed to load account' },
      { status: 500, headers: responseHeaders }
    );
  }
}
