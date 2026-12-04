import { createInternalContext } from 'better-call';
import type { NativeAuthDatabase } from './native-auth';

interface INativeSessionUser {
  id: string;
  email: string;
}

export function nativeSessionCookieName(origin: string): string {
  return new URL(origin).protocol === 'https:'
    ? '__Secure-better-auth.session_token'
    : 'better-auth.session_token';
}

export async function readNativeSessionUser(
  database: NativeAuthDatabase,
  headers: Headers,
  origin: string,
  secret: string
): Promise<INativeSessionUser | null> {
  const context = await createInternalContext({ headers }, { options: { method: 'GET' } });
  const token = await context.getSignedCookie(nativeSessionCookieName(origin), secret);
  if (!token) return null;

  const {
    results: [user],
  } = await database
    .prepare(
      `SELECT u.id, u.email FROM session s JOIN "user" u ON u.id = s.userId
       WHERE s.token = ? AND julianday(s.expiresAt) > julianday(?) AND u.emailVerified = 1`
    )
    .bind(token, new Date().toISOString())
    .all<INativeSessionUser>();
  return user ?? null;
}

export async function usesNativePasswordAuthority(
  database: NativeAuthDatabase,
  userId: string
): Promise<boolean> {
  const { results } = await database
    .prepare('SELECT 1 FROM native_password_authority WHERE user_id = ?')
    .bind(userId)
    .all();
  return results.length > 0;
}
