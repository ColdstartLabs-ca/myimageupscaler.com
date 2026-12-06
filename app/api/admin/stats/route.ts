import { NextRequest, NextResponse } from 'next/server';
import { configuredAccountDatabase } from '@server/cloudflare/account-database';
import { requireAdmin } from '@/server/middleware/requireAdmin';

export async function GET(req: NextRequest) {
  const { isAdmin, error } = await requireAdmin(req);
  if (!isAdmin) return error;

  try {
    const database = configuredAccountDatabase();
    const [stats] = await database.batch([
      database.prepare(
        `SELECT (SELECT count(*) FROM profiles) AS totalUsers,
                (SELECT count(*) FROM subscriptions WHERE status = 'active') AS activeSubscriptions,
                COALESCE(sum(CASE WHEN amount > 0 THEN amount END), 0) AS totalCreditsIssued,
                abs(COALESCE(sum(CASE WHEN type = 'usage' THEN amount END), 0)) AS totalCreditsUsed
         FROM credit_transactions`
      ),
    ]);
    return NextResponse.json(
      { success: true, data: stats.results[0] },
      { headers: { 'cache-control': 'private, no-store' } }
    );
  } catch (err) {
    console.error('Admin stats error:', err);
    return NextResponse.json({ error: 'Failed to fetch admin stats' }, { status: 500 });
  }
}
