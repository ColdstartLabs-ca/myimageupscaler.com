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

type ApplicationDatabaseFlag =
  | 'ACCOUNT_READS_ON_D1'
  | 'CHECKOUT_ON_D1'
  | 'AUTO_TOP_UP_SETTINGS_ON_D1'
  | 'AUTO_TOP_UP_CRON_ON_D1'
  | 'AUTO_TOP_UP_SETTLEMENT_ON_D1'
  | 'SUBSCRIPTION_MANAGEMENT_ON_D1'
  | 'SUBSCRIPTION_CANCELLATION_WEBHOOK_ON_D1'
  | 'SUBSCRIPTION_SCHEDULE_WEBHOOK_ON_D1'
  | 'SUBSCRIPTION_RECONCILIATION_ON_D1'
  | 'SUBSCRIPTION_LIFECYCLE_ON_D1'
  | 'SUBSCRIPTION_PLAN_CHANGE_ON_D1'
  | 'SUBSCRIPTION_RETENTION_ON_D1'
  | 'BILLING_DISPUTES_ON_D1'
  | 'BILLING_ANALYTICS_ON_D1'
  | 'ACCOUNT_DELETE_ON_D1'
  | 'SUBSCRIPTION_INVOICES_ON_D1'
  | 'SUBSCRIPTION_EXPIRATION_ON_D1'
  | 'ACCOUNT_SETUP_ON_D1'
  | 'ADMIN_CREDIT_WRITES_ON_DO'
  | 'PAYMENT_RECOVERY_ON_D1'
  | 'ENGAGEMENT_DISCOUNT_ON_D1'
  | 'EMAIL_PREFERENCES_ON_D1'
  | 'EMAIL_LIFECYCLE_DELIVERY_ON_D1'
  | 'REVENUE_RECOVERY_ON_D1'
  | 'STRIPE_RECEIPTS_ON_D1'
  | 'WEBHOOK_RECOVERY_ON_D1'
  | 'REFUNDS_ON_DO'
  | 'PROCESSING_JOBS_ON_D1'
  | 'APP_HEALTH_ON_D1'
  | 'DATABASE_RETENTION_ON_D1'
  | 'QUOTA_GUARD_ON_D1'
  | 'THREE_KINGS_ON_D1'
  | 'BLOG_POSTS_ON_D1'
  | 'BLOG_IMAGES_ON_D1'
  | 'BANDITS_ON_D1'
  | 'GALLERY_READS_ON_D1'
  | 'GALLERY_WRITES_ON_D1';

export function configuredApplicationDatabase(
  feature: ApplicationDatabaseFlag
): IAccountDatabase | undefined {
  let env;
  try {
    env = getCloudflareContext()?.env as
      | (Partial<Record<ApplicationDatabaseFlag, string>> & { APP_DB?: IAccountDatabase })
      | undefined;
  } catch {
    return;
  }
  if (env?.[feature] !== '1') return;
  if (!env.APP_DB) throw new Error('D1 application database binding is unavailable');
  return env.APP_DB;
}

export function configuredAccountDatabase(): IAccountDatabase | undefined {
  return configuredApplicationDatabase('ACCOUNT_READS_ON_D1');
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
