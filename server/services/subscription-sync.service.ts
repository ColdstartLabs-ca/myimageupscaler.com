import type { IAccountDatabase } from '@server/cloudflare/account-database';
/**
 * Subscription Sync Service
 *
 * Shared helper functions for synchronizing subscription data between Stripe and Database.
 * Used by both webhook handlers and scheduled cron jobs.
 */

/**
 * Check if error is a Stripe "Not Found" error
 */
export function isStripeNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const stripeError = error as {
    type?: string;
    statusCode?: number;
    message?: string;
  };

  return (
    stripeError.type === 'StripeInvalidRequestError' &&
    (stripeError.statusCode === 404 || (stripeError.message?.includes('No such') ?? false))
  );
}

/**
 * Create a new sync run record
 */
export async function createSyncRun(
  jobType:
    | 'expiration_check'
    | 'webhook_recovery'
    | 'full_reconciliation'
    | 'three_kings_sitemap_refresh',
  database: IAccountDatabase
): Promise<string> {
  const id = crypto.randomUUID();
  await database.batch([
    database.prepare('INSERT INTO sync_runs (id, job_type) VALUES (?, ?)').bind(id, jobType),
  ]);
  return id;
}

/**
 * Complete a sync run with results
 */
export async function completeSyncRun(
  syncRunId: string,
  results: {
    status: 'completed' | 'failed';
    recordsProcessed?: number;
    recordsFixed?: number;
    discrepanciesFound?: number;
    errorMessage?: string;
    metadata?: Record<string, unknown>;
  },
  database: IAccountDatabase
): Promise<void> {
  await database.batch([
    database
      .prepare(
        `UPDATE sync_runs SET status = ?, completed_at = ?, records_processed = ?,
         records_fixed = ?, discrepancies_found = ?, error_message = ?, metadata = ?
         WHERE id = ? AND status = 'running'`
      )
      .bind(
        results.status,
        new Date().toISOString(),
        results.recordsProcessed ?? 0,
        results.recordsFixed ?? 0,
        results.discrepanciesFound ?? 0,
        results.errorMessage ?? null,
        results.metadata ? JSON.stringify(results.metadata) : null,
        syncRunId
      ),
  ]);
}

/**
 * Small delay helper for rate limiting
 */
export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
