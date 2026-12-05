/**
 * Cron Endpoint: Full Subscription Reconciliation
 *
 * Runs daily to perform comprehensive comparison between database and Stripe.
 * Detects and auto-fixes discrepancies in subscription status, price IDs, and periods.
 *
 * Triggered by: Cloudflare Cron Trigger (daily)
 * Schedule: 5 3 * * * (daily at 3:05 AM UTC)
 */

import { NextRequest, NextResponse } from 'next/server';
import { serverEnv } from '@shared/config/env';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { runD1SubscriptionReconciliation } from '@server/cloudflare/subscription-reconciliation';

/**
 * POST handler for full reconciliation cron job
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  // Verify cron secret for authentication
  const cronSecret = request.headers.get('x-cron-secret');
  if (!serverEnv.CRON_SECRET || cronSecret !== serverEnv.CRON_SECRET) {
    console.error('Unauthorized cron request - invalid CRON_SECRET');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  console.log('[CRON] Starting full subscription reconciliation...');

  try {
    return NextResponse.json(
      await runD1SubscriptionReconciliation(configuredApplicationDatabase())
    );
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('[CRON] Reconciliation failed:', errorMessage);

    return NextResponse.json(
      {
        error: errorMessage,
        processed: 0,
        discrepancies: 0,
        fixed: 0,
        issues: [],
      },
      { status: 500 }
    );
  }
}
