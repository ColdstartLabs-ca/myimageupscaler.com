import { NextRequest, NextResponse } from 'next/server';
import { configuredAccountDatabase } from '@server/cloudflare/account-database';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';

const headers = { 'Cache-Control': 'private, no-store' };

function readInteger(value: string | null, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const userId = request.headers.get('X-User-Id');
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  }

  const { searchParams } = new URL(request.url);
  const limit = Math.min(100, Math.max(1, readInteger(searchParams.get('limit'), 50)));
  const offset = Math.min(2147483647, Math.max(0, readInteger(searchParams.get('offset'), 0)));

  const respond = (transactions: unknown[], total: number) =>
    NextResponse.json(
      { success: true, data: { transactions, pagination: { limit, offset, total } } },
      { headers }
    );

  try {
    const database = configuredAccountDatabase();
    if (database) {
      // Snapshot rows use PostgreSQL offsets and microseconds. The DO writes ISO UTC milliseconds.
      const [transactions, count] = await database.batch([
        database
          .prepare(
            `SELECT id, user_id, amount, type, reference_id, description, created_at
             FROM credit_transactions WHERE user_id = ?
             ORDER BY unixepoch(substr(created_at, 1, 19) ||
               CASE
                 WHEN substr(created_at, -1) = 'Z' THEN 'Z'
                 WHEN substr(created_at, -3, 1) IN ('+', '-') THEN substr(created_at, -3) || ':00'
                 ELSE substr(created_at, -6)
               END) DESC,
               CASE WHEN substr(created_at, 20, 1) = '.'
                 THEN CAST('0.' || substr(created_at, 21) AS REAL) ELSE 0 END DESC,
               id LIMIT ? OFFSET ?`
          )
          .bind(userId, limit, offset),
        database
          .prepare('SELECT count(*) AS total FROM credit_transactions WHERE user_id = ?')
          .bind(userId),
      ]);
      const { total } = count.results[0] as { total: number };
      return respond(transactions.results, total);
    }

    const { data: transactions, error: fetchError } = await supabaseAdmin
      .from('credit_transactions')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .order('id')
      .range(offset, offset + limit - 1);
    if (fetchError) throw fetchError;

    const { count, error: countError } = await supabaseAdmin
      .from('credit_transactions')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId);
    if (countError) console.error('Error counting transactions:', countError);
    return respond(transactions ?? [], count ?? 0);
  } catch (error) {
    console.error('Credit history error:', error);
    return NextResponse.json({ error: 'Failed to fetch credit history' }, { status: 500, headers });
  }
}
