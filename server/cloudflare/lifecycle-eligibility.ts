import type { IAccountDatabase } from './account-database';

export interface ILifecycleEligibility {
  email: string | null;
  hasCompletedJob: boolean;
  hasPurchase: boolean;
  cancelingSubscription: { id: string; periodEnd: Date } | null;
  lastJob: { completedAt: Date; processingMode?: string } | null;
}

interface ILifecycleProfile {
  id: string;
  created_at: string;
  subscription_status: string | null;
  subscription_tier: string | null;
  subscription_credits_balance: number;
  purchased_credits_balance: number;
}

const profileWithBalance = `FROM profiles p JOIN credit_balance_projection b ON b.user_id = p.id`;
const profileFields = `SELECT p.id, p.created_at, p.subscription_status, p.subscription_tier,
  b.subscription AS subscription_credits_balance, b.purchased AS purchased_credits_balance
  ${profileWithBalance}`;

export async function selectLifecycleProfiles(
  database: IAccountDatabase,
  limit: number,
  now: Date
): Promise<ILifecycleProfile[]> {
  const recentLimit = Math.ceil(limit / 2);
  const rotatingLimit = limit - recentLimit;
  const [recent, totals] = await database.batch([
    database
      .prepare(profileFields + ' ORDER BY p.created_at DESC, p.id DESC LIMIT ?')
      .bind(recentLimit),
    database.prepare('SELECT count(*) AS n ' + profileWithBalance),
  ]);
  const profiles = recent.results as ILifecycleProfile[];
  const rotatable = ((totals.results[0] as { n: number } | undefined)?.n ?? 0) - profiles.length;
  if (!rotatingLimit || rotatable <= 0) return profiles;

  const hour = Math.floor(now.getTime() / 3_600_000);
  const offset = (hour * rotatingLimit) % rotatable;
  const [rotating] = await database.batch([
    database
      .prepare(profileFields + ' ORDER BY p.created_at, p.id LIMIT ? OFFSET ?')
      .bind(Math.min(rotatingLimit, rotatable - offset), offset),
  ]);
  return [...profiles, ...(rotating.results as ILifecycleProfile[])];
}

interface IEligibilityRow {
  user_id: string;
  email: string | null;
  purchased: number;
  job_id: string | null;
  job_created: string | null;
  job_completed: string | null;
  processing_mode: string | null;
  subscription_id: string | null;
  period_end: string | null;
}

export async function readLifecycleEligibility(
  database: IAccountDatabase,
  userIds: readonly string[]
): Promise<Map<string, ILifecycleEligibility>> {
  if (!userIds.length) return new Map();
  const [batch] = await database.batch([
    database
      .prepare(
        `SELECT owners.value AS user_id, u.email, j.id AS job_id,
           j.created_at AS job_created, j.completed_at AS job_completed, j.processing_mode,
           s.id AS subscription_id, s.current_period_end AS period_end,
           EXISTS (SELECT 1 FROM credit_transactions
                   WHERE user_id = owners.value AND type IN ('purchase', 'subscription')) AS purchased
         FROM json_each(?) owners
         LEFT JOIN "user" u ON u.id = owners.value AND u.emailVerified = 1
         LEFT JOIN processing_jobs j ON j.id = (
           SELECT id FROM processing_jobs
           WHERE user_id = owners.value AND status = 'completed'
           ORDER BY completed_at DESC NULLS FIRST, id LIMIT 1
         )
         LEFT JOIN subscriptions s ON s.id = (
           SELECT id FROM subscriptions
           WHERE user_id = owners.value AND cancel_at_period_end = 1 AND status IN ('active', 'trialing')
           ORDER BY current_period_end, id LIMIT 1
         )`
      )
      .bind(JSON.stringify(userIds)),
  ]);
  return new Map(
    (batch.results as IEligibilityRow[]).map(row => [
      row.user_id,
      {
        email: row.email,
        hasCompletedJob: row.job_id !== null,
        hasPurchase: row.purchased === 1,
        cancelingSubscription:
          row.subscription_id && row.period_end
            ? { id: row.subscription_id, periodEnd: new Date(row.period_end) }
            : null,
        lastJob:
          row.job_id && row.job_created
            ? {
                completedAt: new Date(row.job_completed ?? row.job_created),
                processingMode: row.processing_mode ?? undefined,
              }
            : null,
      },
    ])
  );
}
