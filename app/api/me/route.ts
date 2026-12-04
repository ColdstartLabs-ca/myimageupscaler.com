import { NextRequest, NextResponse } from 'next/server';
import {
  accountProfile,
  accountProfileStatement,
  configuredAccountDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import type { ICurrentUserResponse } from '@shared/types/current-user';

const responseHeaders = { 'Cache-Control': 'private, no-store' };
const subscriptionFields =
  'id, user_id, status, price_id, current_period_start, current_period_end, trial_end, cancel_at_period_end, canceled_at, created_at, updated_at';
const scheduledChangeFields = 'scheduled_price_id, scheduled_change_date';
const profileFields =
  'id, stripe_customer_id, subscription_credits_balance, purchased_credits_balance, subscription_status, subscription_tier, role, created_at, updated_at';

type D1Subscription = Omit<
  NonNullable<ICurrentUserResponse['subscription']>,
  'cancel_at_period_end'
> & {
  cancel_at_period_end: number;
};

async function readCloudflareAccount(
  db: IAccountDatabase,
  userId: string,
  nativeSession: boolean
): Promise<ICurrentUserResponse> {
  const [profiles, subscriptions, credential] = await db.batch([
    accountProfileStatement(db, userId),
    db
      .prepare(
        `SELECT ${subscriptionFields}, ${scheduledChangeFields}
       FROM subscriptions WHERE user_id = ? AND status IN ('active', 'trialing')
       ORDER BY created_at DESC LIMIT 1`
      )
      .bind(userId),
    ...(nativeSession
      ? [
          db
            .prepare(
              `SELECT EXISTS (
           SELECT 1 FROM account WHERE userId = ? AND accountId = ?
             AND providerId = 'credential' AND password IS NOT NULL
         ) AS has_password`
            )
            .bind(userId, userId),
        ]
      : []),
  ]);
  const subscription = subscriptions.results[0] as D1Subscription | undefined;
  return {
    userId,
    ...(nativeSession && {
      canChangePassword:
        (credential?.results[0] as { has_password: number } | undefined)?.has_password === 1,
    }),
    profile: accountProfile(profiles.results),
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
    const db = configuredAccountDatabase();
    if (db) {
      return NextResponse.json(
        { ...(await readCloudflareAccount(db, userId, Boolean(nativeEmail))), ...identity },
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
