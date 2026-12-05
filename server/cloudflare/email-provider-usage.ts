import type {
  EmailProvider,
  IEmailProviderUsage,
  IProviderFreeTier,
} from '@shared/types/provider-adapter.types';
import type { IAccountDatabase } from './account-database';

interface IUsageRow {
  daily_requests: number;
  monthly_credits: number;
  last_daily_reset: string | null;
  last_monthly_reset: string | null;
}

const currentUsage = 'FROM email_provider_usage WHERE provider = ? AND month = ?';

function openUsageWindow(database: IAccountDatabase, provider: EmailProvider, timestamp: string) {
  return database
    .prepare(
      `INSERT INTO email_provider_usage
        (id, provider, date, month, last_daily_reset, last_monthly_reset, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?5, ?5, ?5, ?5)
      ON CONFLICT(provider, month) DO UPDATE SET
        date = excluded.date,
        daily_requests = 0,
        last_daily_reset = excluded.last_daily_reset,
        updated_at = excluded.updated_at
      WHERE COALESCE(substr(email_provider_usage.last_daily_reset, 1, 10), email_provider_usage.date) < excluded.date`
    )
    .bind(crypto.randomUUID(), provider, timestamp.slice(0, 10), timestamp.slice(0, 7), timestamp);
}

export async function readEmailProviderUsage(
  database: IAccountDatabase,
  provider: EmailProvider,
  now: Date
): Promise<IEmailProviderUsage> {
  const timestamp = now.toISOString();
  const [, row] = await database.batch([
    openUsageWindow(database, provider, timestamp),
    database
      .prepare(
        `SELECT daily_requests, monthly_credits, last_daily_reset, last_monthly_reset ${currentUsage}`
      )
      .bind(provider, timestamp.slice(0, 7)),
  ]);
  const usage = row.results[0] as IUsageRow;
  return {
    provider,
    todayRequests: usage.daily_requests,
    monthCredits: usage.monthly_credits,
    lastDailyReset: usage.last_daily_reset ?? timestamp,
    lastMonthlyReset: usage.last_monthly_reset ?? timestamp,
    totalRequests: 0,
    totalCredits: 0,
  };
}

export async function incrementEmailProviderUsage(
  database: IAccountDatabase,
  provider: EmailProvider,
  now: Date,
  limits: Pick<IProviderFreeTier, 'dailyRequests' | 'monthlyCredits'>,
  requests: number,
  credits: number
): Promise<{
  success: boolean;
  dailyRemaining: number | null;
  monthlyRemaining: number | null;
  error?: string;
}> {
  if (
    !Number.isSafeInteger(requests) ||
    requests < 0 ||
    !Number.isSafeInteger(credits) ||
    credits < 0
  ) {
    throw new Error('Email usage counters require nonnegative integer increments');
  }
  const timestamp = now.toISOString();
  const month = timestamp.slice(0, 7);
  const [, updated, current] = await database.batch([
    openUsageWindow(database, provider, timestamp),
    database
      .prepare(
        `UPDATE email_provider_usage SET daily_requests = daily_requests + ?1,
          monthly_credits = monthly_credits + ?2, updated_at = ?3
        WHERE provider = ?4 AND month = ?5
          AND (?6 = 0 OR daily_requests + ?1 <= ?6)
          AND (?7 = 0 OR monthly_credits + ?2 <= ?7)
        RETURNING id`
      )
      .bind(
        requests,
        credits,
        timestamp,
        provider,
        month,
        limits.dailyRequests,
        limits.monthlyCredits
      ),
    database
      .prepare(`SELECT daily_requests, monthly_credits ${currentUsage}`)
      .bind(provider, month),
  ]);
  const usage = current.results[0] as Pick<IUsageRow, 'daily_requests' | 'monthly_credits'>;
  const success = updated.results.length === 1;
  const dailyRemaining = limits.dailyRequests ? limits.dailyRequests - usage.daily_requests : null;
  const monthlyRemaining = limits.monthlyCredits
    ? limits.monthlyCredits - usage.monthly_credits
    : null;
  const error =
    dailyRemaining !== null && requests > dailyRemaining
      ? 'Daily email limit exceeded'
      : 'Monthly email limit exceeded';
  return { success, dailyRemaining, monthlyRemaining, ...(success ? {} : { error }) };
}

export async function resetEmailProviderUsage(
  database: IAccountDatabase,
  provider: EmailProvider,
  now: Date,
  period: 'daily' | 'monthly'
): Promise<void> {
  const timestamp = now.toISOString();
  const counters =
    period === 'daily'
      ? 'daily_requests = 0, last_daily_reset = ?1'
      : 'monthly_credits = 0, last_monthly_reset = ?1';
  await database.batch([
    database
      .prepare(
        `UPDATE email_provider_usage SET ${counters}, updated_at = ?1
      WHERE provider = ?2 AND month = ?3`
      )
      .bind(timestamp, provider, timestamp.slice(0, 7)),
  ]);
}
