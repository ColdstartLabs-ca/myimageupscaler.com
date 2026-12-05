import {
  configuredApplicationDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import {
  findD1ExpiredSubscriptions,
  refreshD1ExpiredSubscription,
} from '@server/cloudflare/subscription-expiration';
/**
 * Cron Endpoint: Check Expired Subscriptions
 *
 * Runs hourly to detect subscriptions past their billing period and sync with Stripe.
 * Ensures database stays in sync even if webhooks fail or are delayed.
 *
 * Triggered by: Cloudflare Cron Trigger (hourly)
 * Schedule: 5 * * * * (every hour at :05)
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverEnv } from '@shared/config/env';
import { createSyncRun, completeSyncRun } from '@server/services/subscription-sync.service';

/**
 * POST handler for expiration check cron job
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  // Verify cron secret for authentication
  const cronSecret = request.headers.get('x-cron-secret');
  if (!serverEnv.CRON_SECRET || cronSecret !== serverEnv.CRON_SECRET) {
    console.error('Unauthorized cron request - invalid CRON_SECRET');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  console.log('[CRON] Starting expiration check...');

  let syncRunId: string | null = null;
  let database: IAccountDatabase | undefined;
  let processed = 0;
  let fixed = 0;

  try {
    // Create sync run record
    database = configuredApplicationDatabase();
    syncRunId = await createSyncRun('expiration_check', database);
    const { subscriptions, nextId } = await findD1ExpiredSubscriptions(database);
    for (const subscription of subscriptions) {
      processed++;
      try {
        if (await refreshD1ExpiredSubscription(database, subscription)) fixed++;
      } catch (error) {
        console.error(`[CRON] Error checking subscription ${subscription.id}:`, error);
      }
    }
    await completeSyncRun(
      syncRunId,
      {
        status: 'completed',
        recordsProcessed: processed,
        recordsFixed: fixed,
        metadata: { nextId },
      },
      database
    );
    return NextResponse.json({
      success: true,
      processed,
      fixed,
      syncRunId,
      hasMore: Boolean(nextId),
    });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('[CRON] Expiration check failed:', errorMessage);

    // Mark sync run as failed if we created one
    if (syncRunId && database) {
      try {
        await completeSyncRun(
          syncRunId,
          {
            status: 'failed',
            recordsProcessed: processed,
            recordsFixed: fixed,
            errorMessage,
          },
          database
        );
      } catch (completeError) {
        console.error('[CRON] Failed to mark sync run as failed:', completeError);
      }
    }

    return NextResponse.json(
      {
        error: errorMessage,
        processed,
        fixed,
      },
      { status: 500 }
    );
  }
}
