import { getCloudflareContext } from '@opennextjs/cloudflare';

interface IAccountStatement {
  bind(...values: (string | number | null)[]): IAccountStatement;
}

export interface IAccountDatabase {
  prepare(sql: string): IAccountStatement;
  batch(statements: IAccountStatement[]): Promise<{ results: unknown[] }[]>;
}

type ApplicationDatabaseFlag =
  | 'ACCOUNT_READS_ON_D1'
  | 'SUBSCRIPTION_MANAGEMENT_ON_D1'
  | 'ACCOUNT_SETUP_ON_D1'
  | 'ADMIN_CREDIT_WRITES_ON_DO'
  | 'PAYMENT_RECOVERY_ON_D1'
  | 'ENGAGEMENT_DISCOUNT_ON_D1'
  | 'EMAIL_PREFERENCES_ON_D1'
  | 'EMAIL_LIFECYCLE_DELIVERY_ON_D1'
  | 'REVENUE_RECOVERY_ON_D1'
  | 'STRIPE_RECEIPTS_ON_D1'
  | 'PROCESSING_JOBS_ON_D1'
  | 'APP_HEALTH_ON_D1'
  | 'DATABASE_RETENTION_ON_D1'
  | 'THREE_KINGS_ON_D1'
  | 'BLOG_POSTS_ON_D1'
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
