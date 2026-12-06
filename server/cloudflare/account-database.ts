import { getCloudflareContext } from '@opennextjs/cloudflare';
import type { ICurrentUserResponse } from '@shared/types/current-user';

interface IAccountStatement {
  bind(...values: (string | number | null)[]): IAccountStatement;
}

export interface IAccountDatabase {
  prepare(sql: string): IAccountStatement;
  batch(
    statements: IAccountStatement[]
  ): Promise<{ results: unknown[]; meta?: { size_after?: number } }[]>;
}

/**
 * Returns the D1 application database. Cloudflare is the only data authority since the 2026-12-05
 * cutover, so there is no flag and no fallback: a missing binding is a deployment error.
 */
export function configuredApplicationDatabase(): IAccountDatabase {
  const env = getCloudflareContext()?.env as { APP_DB?: IAccountDatabase } | undefined;
  if (!env?.APP_DB) throw new Error('D1 application database binding is unavailable');
  return env.APP_DB;
}

export function configuredAccountDatabase(): IAccountDatabase {
  return configuredApplicationDatabase();
}

export function accountProfileStatement(db: IAccountDatabase, userId: string): IAccountStatement {
  return db
    .prepare(
      `SELECT p.id, p.stripe_customer_id, b.subscription AS subscription_credits_balance,
       b.purchased AS purchased_credits_balance, p.subscription_status, p.subscription_tier,
       p.role, p.created_at, p.updated_at
       FROM profiles p LEFT JOIN credit_balance_projection b ON b.user_id = p.id WHERE p.id = ?`
    )
    .bind(userId);
}

export function accountProfile(results: unknown[]): ICurrentUserResponse['profile'] {
  const profile = (results[0] ?? null) as ICurrentUserResponse['profile'];
  if (
    profile &&
    (profile.subscription_credits_balance == null || profile.purchased_credits_balance == null)
  ) {
    throw new Error('Account credit projection is unavailable');
  }
  return profile;
}
