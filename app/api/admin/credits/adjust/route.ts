import { NextRequest, NextResponse } from 'next/server';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import { requireAdmin } from '@/server/middleware/requireAdmin';
import { z } from 'zod';

type BalanceWrite =
  | { outcome: 'updated'; purchased: number }
  | { outcome: 'not_found' | 'stale' | 'pool_limit' };

interface IAdminCreditAuthority {
  setAdminCreditBalance(
    userId: string,
    adminId: string,
    total: number,
    expected: number | null,
    reason: string | null
  ): Promise<BalanceWrite>;
  flush(): Promise<void>;
}

const totalBalance = z
  .number()
  .int()
  .min(0)
  .max(2 * 2_147_483_647);
const setCreditsSchema = z.object({
  userId: z.string().uuid(),
  newBalance: totalBalance,
  expectedBalance: totalBalance.optional(),
  reason: z.string().trim().max(500).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const database = configuredApplicationDatabase();
    const { isAdmin, userId: adminId, error } = await requireAdmin(req, database);
    if (!isAdmin || !adminId) return error;

    const body = await req.json();
    const validation = setCreditsSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: validation.error.errors },
        { status: 400 }
      );
    }

    const { userId, newBalance, expectedBalance, reason } = validation.data;
    const stale = () =>
      NextResponse.json(
        { error: 'The balance changed. Refresh before trying again.' },
        { status: 409 }
      );
    const binding = configuredCreditAuthority<IAdminCreditAuthority>();
    const result = await binding.authority.setAdminCreditBalance(
      userId,
      adminId,
      newBalance,
      expectedBalance ?? null,
      reason ?? null
    );
    if (result.outcome === 'not_found') {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }
    if (result.outcome === 'stale') return stale();
    if (result.outcome !== 'updated') {
      return NextResponse.json(
        { error: 'Requested total is outside the purchased credit pool limits' },
        { status: 409 }
      );
    }
    await binding.authority.flush();
    return NextResponse.json({ success: true, data: { newBalance: result.purchased } });
  } catch (err) {
    console.error('Admin credit adjustment error:', err);
    return NextResponse.json({ error: 'Failed to set credits' }, { status: 500 });
  }
}
