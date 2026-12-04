import { NextResponse } from 'next/server';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import { serverEnv } from '@shared/config/env';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { getCronJobHealth, type ICronJobHealth } from '@server/services/cronHealth.service';

export const dynamic = 'force-dynamic';

interface IHealthCheckResult {
  status: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  region: string;
  checks: {
    database: {
      status: 'pass' | 'fail';
      message: string;
      duration?: number;
      backend?: 'cloudflare';
    };
    cron: {
      status: 'pass' | 'fail';
      message: string;
      jobs: Array<Pick<ICronJobHealth, 'jobKey' | 'lastSuccessAt' | 'stale'>>;
    };
  };
}

export async function GET(): Promise<NextResponse<IHealthCheckResult>> {
  const checks: IHealthCheckResult['checks'] = {
    database: { status: 'fail', message: '' },
    cron: { status: 'pass', message: '', jobs: [] },
  };

  let overallStatus: IHealthCheckResult['status'] = 'healthy';
  let region = serverEnv.CF_PAGES_URL ? 'Cloudflare' : 'Local';

  // Check 1: Database connectivity
  const dbStart = Date.now();
  try {
    const db = configuredApplicationDatabase('APP_HEALTH_ON_D1');
    if (db) {
      region = 'Cloudflare';
      const credit = configuredCreditAuthority<{ health(): Promise<boolean> }>();
      if (!credit) throw new Error('Credit authority is unconfigured');
      const [, ready] = await Promise.all([
        db.batch([
          db.prepare(
            'SELECT p.id, b.seq FROM profiles p LEFT JOIN credit_balance_projection b ON b.user_id = p.id LIMIT 1'
          ),
        ]),
        credit.authority.health(),
      ]);
      if (!ready) throw new Error('Credit authority is unavailable');
    } else {
      const { error } = await supabaseAdmin.from('profiles').select('id').limit(1);
      if (error) throw new Error(error.message);
    }
    checks.database = {
      status: 'pass',
      message: 'Database connection successful',
      duration: Date.now() - dbStart,
      ...(db && { backend: 'cloudflare' }),
    };
  } catch (error) {
    console.error('Database health check failed:', error);
    checks.database = {
      status: 'fail',
      message: 'Database check failed',
      duration: Date.now() - dbStart,
    };
    overallStatus = 'unhealthy';
  }

  // Check 2: Scheduled job freshness (PRD-SQR-03 AC-1). A stale or missing
  // record degrades the service; it never throws the health route.
  try {
    const jobs = await getCronJobHealth();
    const stale = jobs.filter(job => job.stale);
    checks.cron = {
      status: stale.length ? 'fail' : 'pass',
      message: stale.length
        ? `Stale cron jobs: ${stale.map(job => job.jobKey).join(', ')}`
        : 'All cron jobs are fresh',
      jobs: jobs.map(job => ({
        jobKey: job.jobKey,
        lastSuccessAt: job.lastSuccessAt,
        stale: job.stale,
      })),
    };
    if (stale.length && overallStatus === 'healthy') {
      overallStatus = 'degraded';
    }
  } catch (error) {
    console.error('Cron health check failed:', error);
    checks.cron = {
      status: 'fail',
      message: 'Cron health check failed',
      jobs: [],
    };
    if (overallStatus === 'healthy') {
      overallStatus = 'degraded';
    }
  }

  const result: IHealthCheckResult = {
    status: overallStatus,
    timestamp: new Date().toISOString(),
    region,
    checks,
  };

  // Return 200 for healthy/degraded, 503 for unhealthy
  const statusCode = overallStatus === 'unhealthy' ? 503 : 200;

  return NextResponse.json(result, {
    status: statusCode,
    headers: {
      'Cache-Control': 'no-store, must-revalidate',
    },
  });
}
