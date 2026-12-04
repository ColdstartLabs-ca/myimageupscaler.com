import { NextRequest, NextResponse } from 'next/server';
import { serverEnv } from '@shared/config/env';
import { getAutoTopUpService } from '@server/services/auto-top-up.service';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { runD1AutoTopUp } from '@server/cloudflare/auto-top-up-cron';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!serverEnv.CRON_SECRET || request.headers.get('x-cron-secret') !== serverEnv.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const requested = Number(new URL(request.url).searchParams.get('limit') ?? 25);
  const limit = Number.isFinite(requested) ? Math.min(100, Math.max(1, Math.floor(requested))) : 25;
  try {
    const database = configuredApplicationDatabase('AUTO_TOP_UP_CRON_ON_D1');
    if (database && !configuredApplicationDatabase('AUTO_TOP_UP_SETTLEMENT_ON_D1')) {
      throw new Error('D1 auto top-up settlement must be enabled before processing charges');
    }
    const data = database
      ? await runD1AutoTopUp(database, limit)
      : await getAutoTopUpService().processEligible(limit);
    return NextResponse.json({ data });
  } catch (error) {
    console.error('[AUTO_TOP_UP_CRON] Failed', error);
    return NextResponse.json({ error: 'Auto top-up processing failed' }, { status: 500 });
  }
}
