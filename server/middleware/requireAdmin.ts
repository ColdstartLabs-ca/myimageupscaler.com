import { NextRequest, NextResponse } from 'next/server';
import {
  configuredAccountDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import { supabaseAdmin } from '@/server/supabase/supabaseAdmin';
import { verifyApiAuth } from '@/lib/middleware/auth';

export interface IAdminCheckResult {
  isAdmin: boolean;
  userId: string | null;
  error?: NextResponse;
}

/**
 * Middleware to verify the requesting user has admin role
 * @param req - Next.js request object
 * @returns Admin check result with error response if not authorized
 *
 * Verifies the request's session or bearer token independently of forwarded headers.
 */
export async function requireAdmin(
  req: NextRequest,
  authorizedDatabase?: IAccountDatabase
): Promise<IAdminCheckResult> {
  const authResult = await verifyApiAuth(req);
  if ('error' in authResult) {
    return {
      isAdmin: false,
      userId: null,
      error: authResult.error,
    };
  }
  const userId = authResult.user.id;

  if (!userId) {
    return {
      isAdmin: false,
      userId: null,
      error: NextResponse.json({ error: 'Unauthorized', code: 'NO_USER' }, { status: 401 }),
    };
  }

  let profile: { role: string } | null = null;
  try {
    const database =
      authorizedDatabase ?? (req.method === 'GET' ? configuredAccountDatabase() : undefined);
    if (database) {
      const [profiles] = await database.batch([
        database.prepare('SELECT role FROM profiles WHERE id = ?').bind(userId),
      ]);
      profile = (profiles.results[0] as { role: string } | undefined) ?? null;
    } else {
      const { data, error } = await supabaseAdmin
        .from('profiles')
        .select('role')
        .eq('id', userId)
        .single();
      if (!error) profile = data;
    }
  } catch {
    return {
      isAdmin: false,
      userId,
      error: NextResponse.json({ error: 'Account verification unavailable' }, { status: 503 }),
    };
  }

  if (!profile) {
    return {
      isAdmin: false,
      userId,
      error: NextResponse.json(
        { error: 'User not found', code: 'USER_NOT_FOUND' },
        { status: 404 }
      ),
    };
  }

  if (profile.role !== 'admin') {
    return {
      isAdmin: false,
      userId,
      error: NextResponse.json(
        { error: 'Forbidden: Admin access required', code: 'NOT_ADMIN' },
        { status: 403 }
      ),
    };
  }

  return { isAdmin: true, userId };
}
