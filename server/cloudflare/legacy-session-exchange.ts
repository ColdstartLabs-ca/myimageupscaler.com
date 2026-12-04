import { z } from 'zod';
import type { NativeAuthDatabase } from './native-auth';

// Session continuity after cutover. Supabase Auth is no longer a fallback, so a legacy browser
// session proves itself either with a Supabase access token that verifies locally (HS256) or with
// one single-use exchange of the refresh token imported into D1 (SHA-256 hash only).

export interface ILegacyClaims {
  sub: string;
  sessionId: string;
  email: string;
}

const claims = z.object({
  sub: z.string().uuid(),
  session_id: z
    .string()
    .uuid()
    .refine(id => id !== '00000000-0000-0000-0000-000000000000'),
  email: z.string().email().max(254),
  aud: z.literal('authenticated'),
  exp: z.number(),
});

const encoder = new TextEncoder();

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), c =>
    c.charCodeAt(0)
  );
}

const readJson = (value: string): unknown =>
  JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));

/** Returns the claims of an unexpired, correctly signed HS256 Supabase access token, else null. */
export async function verifyLegacyJwt(
  token: string,
  secret: string,
  nowSeconds = Date.now() / 1000
): Promise<ILegacyClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3 || !secret) return null;
  try {
    const header = readJson(parts[0]) as { alg?: unknown } | null;
    if (header?.alg !== 'HS256') return null;
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    // WebCrypto verify compares the signature in constant time.
    const signed = await crypto.subtle.verify(
      'HMAC',
      key,
      decodeBase64Url(parts[2]),
      encoder.encode(parts[0] + '.' + parts[1])
    );
    if (!signed) return null;
    const parsed = claims.safeParse(readJson(parts[1]));
    if (!parsed.success || parsed.data.exp <= nowSeconds) return null;
    return { sub: parsed.data.sub, sessionId: parsed.data.session_id, email: parsed.data.email };
  } catch {
    return null;
  }
}

export async function hashRefreshToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Reads the access and refresh token from the `sb-*-auth-token` cookie (including chunks). */
export function readLegacyAuthCookie(
  cookies: { name: string; value: string }[]
): { accessToken: string; refreshToken: string | null } | null {
  const chunks = cookies
    .map(({ name, value }) => ({ match: /^sb-[\w-]+-auth-token(?:\.(\d+))?$/.exec(name), value }))
    .filter(({ match }) => match)
    .sort((a, b) => Number(a.match![1] ?? 0) - Number(b.match![1] ?? 0));
  if (!chunks.length) return null;
  try {
    const joined = chunks.map(({ value }) => value).join('');
    const text = joined.startsWith('base64-')
      ? new TextDecoder().decode(decodeBase64Url(joined.slice(7)))
      : decodeURIComponent(joined);
    const session = z
      .object({ access_token: z.string().min(1), refresh_token: z.string().min(1).nullish() })
      .parse(JSON.parse(text));
    return { accessToken: session.access_token, refreshToken: session.refresh_token ?? null };
  } catch {
    return null;
  }
}

/** True when the account was blocked, its source session was revoked, or it has moved to native passwords. */
export async function legacyIdentityDenied(
  database: NativeAuthDatabase,
  userId: string,
  sessionId: string
): Promise<boolean> {
  const { results } = await database
    .prepare(
      `SELECT 1 FROM legacy_identity_blocks
         WHERE user_id = ?1 AND (deleted = 1 OR julianday(banned_until) > julianday('now'))
       UNION ALL SELECT 1 FROM legacy_session_revocations WHERE session_id = ?2
       UNION ALL SELECT 1 FROM native_password_authority WHERE user_id = ?1`
    )
    .bind(userId, sessionId)
    .all();
  return results.length > 0;
}

/**
 * Claims one imported refresh token (revoked 0 -> 2). A single UPDATE decides the winner, so two
 * concurrent exchanges of the same token cannot both succeed. State 2 is "in progress": a source
 * revocation sets 1 over it, and only a claim that is still 2 can finish (1) or be released (0).
 */
export async function claimRefreshToken(
  database: NativeAuthDatabase,
  token: string
): Promise<{ userId: string; sessionId: string } | null> {
  const { results } = await database
    .prepare(
      `UPDATE legacy_refresh_token SET revoked = 2
       WHERE token_hash = ? AND revoked = 0
         AND NOT EXISTS (SELECT 1 FROM legacy_session_revocations r WHERE r.session_id = legacy_refresh_token.session_id)
       RETURNING user_id AS userId, session_id AS sessionId`
    )
    .bind(await hashRefreshToken(token))
    .all<{ userId: string; sessionId: string }>();
  return results[0] ?? null;
}

/** The exchange produced a session: the token is spent for good. */
export async function finishRefreshToken(
  database: NativeAuthDatabase,
  token: string
): Promise<void> {
  await database
    .prepare('UPDATE legacy_refresh_token SET revoked = 1 WHERE token_hash = ? AND revoked = 2')
    .bind(await hashRefreshToken(token))
    .run();
}

/** The exchange failed before a session existed. A source revocation (1) is never reopened. */
export async function releaseRefreshToken(
  database: NativeAuthDatabase,
  token: string
): Promise<void> {
  await database
    .prepare('UPDATE legacy_refresh_token SET revoked = 0 WHERE token_hash = ? AND revoked = 2')
    .bind(await hashRefreshToken(token))
    .run();
}
