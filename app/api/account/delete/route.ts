import { NextRequest, NextResponse } from 'next/server';
import { trackServerEvent } from '@server/analytics';
import { verifyApiAuth } from '@/lib/middleware/auth';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { deleteD1Account } from '@server/cloudflare/account-deletion';
import { serverEnv } from '@shared/config/env';

export async function POST(req: NextRequest) {
  const auth = await verifyApiAuth(req);
  if ('error' in auth) return auth.error;
  try {
    const database = configuredApplicationDatabase();
    const deleted = await deleteD1Account(database, auth.user.id);
    if (!deleted) return NextResponse.json({ error: 'Account is unavailable' }, { status: 409 });
    await trackServerEvent(
      'account_delete_completed',
      { method: 'self_serve', ...deleted },
      { apiKey: serverEnv.AMPLITUDE_API_KEY, userId: auth.user.id }
    ).catch(error => console.warn('Account deletion analytics failed', error));
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('D1 account deletion failed', error);
    return NextResponse.json({ error: 'Failed to delete account' }, { status: 500 });
  }
}
