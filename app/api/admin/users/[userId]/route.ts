import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { deleteD1Account } from '@server/cloudflare/account-deletion';
import { requireAdmin } from '@/server/middleware/requireAdmin';

// SECURITY FIX: Validate userId is a valid UUID
const userIdSchema = z.string().uuid('Invalid user ID format');

// SECURITY FIX: Validate PATCH body with proper types
const updateProfileSchema = z.object({
  role: z.enum(['user', 'admin']).optional(),
  subscription_tier: z.enum(['hobby', 'pro', 'business']).optional(),
  subscription_status: z
    .enum(['active', 'canceled', 'trialing', 'past_due', 'incomplete'])
    .optional(),
});

export async function GET(req: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  const { isAdmin, error } = await requireAdmin(req);
  if (!isAdmin) return error;

  const { userId: rawUserId } = await params;

  // SECURITY FIX: Validate userId is a valid UUID
  const userIdResult = userIdSchema.safeParse(rawUserId);
  if (!userIdResult.success) {
    return NextResponse.json(
      { error: 'Invalid user ID format', details: userIdResult.error.errors },
      { status: 400 }
    );
  }
  const userId = userIdResult.data;

  try {
    const database = configuredApplicationDatabase();
    const [profiles, subscriptions, ledger] = await database.batch([
      database
        .prepare(
          `SELECT p.*, COALESCE(u.email, 'unknown@example.com') AS email,
                b.subscription AS subscription_credits_balance, b.purchased AS purchased_credits_balance
         FROM profiles p LEFT JOIN "user" u ON u.id = p.id
         LEFT JOIN credit_balance_projection b ON b.user_id = p.id WHERE p.id = ?`
        )
        .bind(userId),
      database.prepare('SELECT * FROM subscriptions WHERE user_id = ? LIMIT 2').bind(userId),
      database
        .prepare(
          'SELECT * FROM credit_transactions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20'
        )
        .bind(userId),
    ]);
    if (!profiles.results.length) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }
    const subscription =
      subscriptions.results.length === 1
        ? (subscriptions.results[0] as { cancel_at_period_end: number })
        : null;
    return NextResponse.json(
      {
        success: true,
        data: {
          profile: profiles.results[0],
          subscription: subscription
            ? { ...subscription, cancel_at_period_end: subscription.cancel_at_period_end === 1 }
            : null,
          recentTransactions: ledger.results,
        },
      },
      { headers: { 'cache-control': 'private, no-store' } }
    );
  } catch (err) {
    console.error('Admin user detail error:', err);
    return NextResponse.json({ error: 'Failed to fetch user details' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  const database = configuredApplicationDatabase();
  const { isAdmin, error } = await requireAdmin(req, database);
  if (!isAdmin) return error;

  const { userId: rawUserId } = await params;

  // SECURITY FIX: Validate userId is a valid UUID
  const userIdResult = userIdSchema.safeParse(rawUserId);
  if (!userIdResult.success) {
    return NextResponse.json(
      { error: 'Invalid user ID format', details: userIdResult.error.errors },
      { status: 400 }
    );
  }
  const userId = userIdResult.data;

  try {
    const body = await req.json();

    // SECURITY FIX: Validate body with Zod schema (validates types, not just field names)
    const bodyResult = updateProfileSchema.safeParse(body);
    if (!bodyResult.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: bodyResult.error.errors },
        { status: 400 }
      );
    }

    const updates: Record<string, unknown> = { ...bodyResult.data };

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 });
    }

    updates.updated_at = new Date().toISOString();

    // The D1 profiles table does not store 'incomplete'.
    if (updates.subscription_status === 'incomplete') {
      return NextResponse.json({ error: 'Unsupported subscription status' }, { status: 400 });
    }
    const columns = Object.keys(updates);
    const [result] = await database.batch([
      database
        .prepare(
          `UPDATE profiles SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE id = ? RETURNING *`
        )
        .bind(...columns.map(column => updates[column] as string), userId),
    ]);
    if (!result.results.length)
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    return NextResponse.json({ success: true, data: result.results[0] });
  } catch (err) {
    console.error('Admin user update error:', err);
    return NextResponse.json({ error: 'Failed to update user' }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const database = configuredApplicationDatabase();
  const { isAdmin, error } = await requireAdmin(req, database);
  if (!isAdmin) return error;

  const { userId: rawUserId } = await params;

  // SECURITY FIX: Validate userId is a valid UUID
  const userIdResult = userIdSchema.safeParse(rawUserId);
  if (!userIdResult.success) {
    return NextResponse.json(
      { error: 'Invalid user ID format', details: userIdResult.error.errors },
      { status: 400 }
    );
  }
  const userId = userIdResult.data;

  try {
    if (!(await deleteD1Account(database, userId))) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true, message: 'User deleted successfully' });
  } catch (err) {
    console.error('Admin user delete error:', err);
    return NextResponse.json({ error: 'Failed to delete user' }, { status: 500 });
  }
}
