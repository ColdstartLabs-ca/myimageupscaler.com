import { NextRequest, NextResponse } from 'next/server';
import { configuredAccountDatabase } from '@server/cloudflare/account-database';
import { requireAdmin } from '@/server/middleware/requireAdmin';

// HIGH-11 FIX: Maximum limit cap to prevent DoS
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

export async function GET(req: NextRequest) {
  const { isAdmin, error } = await requireAdmin(req);
  if (!isAdmin) return error;

  const { searchParams } = new URL(req.url);
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
  // HIGH-11 FIX: Cap limit to prevent memory exhaustion
  const requestedLimit =
    parseInt(searchParams.get('limit') || String(DEFAULT_LIMIT), 10) || DEFAULT_LIMIT;
  const limit = Math.min(Math.max(1, requestedLimit), MAX_LIMIT);
  const search = searchParams.get('search') || '';
  const offset = (page - 1) * limit;

  try {
    const database = configuredAccountDatabase();
    const [profiles, counts] = await database.batch([
      database
        .prepare(
          `SELECT p.*, COALESCE(u.email, 'unknown@example.com') AS email,
                b.subscription AS subscription_credits_balance, b.purchased AS purchased_credits_balance
         FROM profiles p LEFT JOIN "user" u ON u.id = p.id
         LEFT JOIN credit_balance_projection b ON b.user_id=p.id
         ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`
        )
        .bind(limit, offset),
      database.prepare('SELECT count(*) AS total FROM profiles'),
    ]);
    const matchingEmail = search.toLowerCase();
    const users = (profiles.results as { email: string }[]).filter(profile =>
      profile.email.toLowerCase().includes(matchingEmail)
    );
    const total = (counts.results[0] as { total: number }).total;
    return NextResponse.json(
      { success: true, data: { users, total, page, limit, maxLimit: MAX_LIMIT } },
      { headers: { 'cache-control': 'private, no-store' } }
    );
  } catch (err) {
    console.error('Admin users list error:', err);
    return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
  }
}
