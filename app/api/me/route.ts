import { NextRequest, NextResponse } from 'next/server';
import {
  accountProfile,
  accountProfileStatement,
  configuredAccountDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import type { ICurrentUserResponse } from '@shared/types/current-user';

const responseHeaders = { 'Cache-Control': 'private, no-store' };
const subscriptionFields =
  'id, user_id, status, price_id, current_period_start, current_period_end, trial_end, cancel_at_period_end, canceled_at, created_at, updated_at';
const scheduledChangeFields = 'scheduled_price_id, scheduled_change_date';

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

export async function GET(request: NextRequest): Promise<NextResponse> {
  const userId = request.headers.get('X-User-Id');
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: responseHeaders });
  }

  try {
    const nativeEmail =
      !request.headers.has('Authorization') && request.headers.get('X-User-Email');
    const identity = nativeEmail ? { email: nativeEmail } : {};
    return NextResponse.json(
      {
        ...(await readCloudflareAccount(configuredAccountDatabase(), userId, Boolean(nativeEmail))),
        ...identity,
      },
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
