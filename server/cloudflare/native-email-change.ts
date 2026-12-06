import { APIError, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api';
import { signJWT, verifyJWT } from 'better-auth/crypto';
import { z } from 'zod';
import type { NativeAuthDatabase } from './native-auth';

const address = z.string().email().max(254);
const approval = z.object({
  purpose: z.literal('native-email-change'),
  userId: z.string().uuid(),
  nonce: z.string().uuid(),
  email: address,
  newEmail: address,
  stage: z.enum(['current', 'new']),
});
type Approval = z.infer<typeof approval>;
const requestOptions = { method: 'POST' as const, body: z.object({ newEmail: address }) };
const confirmOptions = { method: 'POST' as const, body: z.object({ token: z.string().max(4096) }) };
const TTL_SECONDS = 24 * 60 * 60;
const currentStage = 'native-email-change:current';
const newStage = 'native-email-change:new';
const appliedStage = 'native-email-change:applied';
const eligibleAccount = `SELECT u.id FROM "user" u WHERE u.id = ? AND u.email = ? AND u.emailVerified = 1
  AND NOT EXISTS (SELECT 1 FROM legacy_identity_blocks b WHERE b.user_id = u.id
    AND (b.deleted = 1 OR julianday(b.banned_until) > julianday('now')))
  AND NOT EXISTS (SELECT 1 FROM "user" occupied WHERE occupied.email = ?)`;

export type SendNativeEmailChange = (
  user: { id: string; email: string; name: string },
  link: string,
  stage: Approval['stage']
) => Promise<void>;

export function nativeEmailChangeEndpoints(
  database: NativeAuthDatabase,
  origin: string,
  secret: string,
  send?: SendNativeEmailChange
): {
  requestEmailChange: ReturnType<
    typeof createAuthEndpoint<'/email/change', typeof requestOptions, { success: boolean }>
  >;
  confirmEmailChange: ReturnType<
    typeof createAuthEndpoint<'/email/confirm-change', typeof confirmOptions, { stage: string }>
  >;
} {
  const makeLink = async (claims: Approval) => {
    const token = await signJWT(claims, secret, TTL_SECONDS);
    return new URL('/auth/confirm#change-email=' + token, origin).href;
  };
  const sessionOptions = { disableCookieCache: true, disableRefresh: true };

  return {
    requestEmailChange: createAuthEndpoint('/email/change', requestOptions, async ctx => {
      if (!send) throw new APIError('NOT_FOUND');
      if (ctx.request?.headers.get('origin') !== origin) throw new APIError('FORBIDDEN');
      const active = await getSessionFromCtx(ctx, sessionOptions);
      if (!active?.user.emailVerified) throw new APIError('UNAUTHORIZED');
      const { id: userId, email } = active.user;
      const newEmail = ctx.body.newEmail.toLowerCase();
      if (newEmail === email.toLowerCase()) throw new APIError('BAD_REQUEST');
      const pendingId = 'email-change:' + userId;
      const nonce = crypto.randomUUID();
      const now = new Date();
      const expires = new Date(now.getTime() + TTL_SECONDS * 1000).toISOString();
      const started = await database
        .prepare(
          `INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt)
               SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (${eligibleAccount})
               AND EXISTS (SELECT 1 FROM session s WHERE s.id = ? AND s.userId = ?
                 AND julianday(s.expiresAt) > julianday('now'))
               ON CONFLICT(id) DO UPDATE SET identifier = excluded.identifier, value = excluded.value,
                 expiresAt = excluded.expiresAt, updatedAt = excluded.updatedAt
               RETURNING id`
        )
        .bind(
          pendingId,
          currentStage,
          nonce,
          expires,
          now.toISOString(),
          now.toISOString(),
          userId,
          email,
          newEmail,
          active.session.id,
          userId
        )
        .first();
      if (started) {
        const link = await makeLink({
          purpose: 'native-email-change',
          userId,
          nonce,
          email,
          newEmail,
          stage: 'current',
        });
        await send(active.user, link, 'current');
      }
      return ctx.json({ success: true });
    }),
    confirmEmailChange: createAuthEndpoint('/email/confirm-change', confirmOptions, async ctx => {
      if (!send) throw new APIError('NOT_FOUND');
      if (ctx.request?.headers.get('origin') !== origin) throw new APIError('FORBIDDEN');
      const parsed = approval.safeParse(await verifyJWT(ctx.body.token, secret));
      if (!parsed.success) throw new APIError('BAD_REQUEST');
      const { userId, email, newEmail, nonce, stage } = parsed.data;
      const active = await getSessionFromCtx(ctx, sessionOptions);
      if (active && active.user.id !== userId) throw new APIError('FORBIDDEN');
      const pendingId = 'email-change:' + userId;
      const advance = (from: string, to: string) =>
        database
          .prepare(
            `UPDATE verification SET identifier = ?, updatedAt = ?
               WHERE id = ? AND identifier = ? AND value = ? AND julianday(expiresAt) > julianday('now')
               AND EXISTS (${eligibleAccount}) RETURNING id`
          )
          .bind(to, new Date().toISOString(), pendingId, from, nonce, userId, email, newEmail);

      if (stage === 'current') {
        const moved = await advance(currentStage, newStage).first();
        if (!moved) throw new APIError('BAD_REQUEST');
        try {
          const user = await ctx.context.internalAdapter.findUserById(userId);
          if (!user) throw new APIError('BAD_REQUEST');
          const link = await makeLink({ ...parsed.data, stage: 'new' });
          await send({ ...user, email: newEmail }, link, 'new');
        } catch (error) {
          await advance(newStage, currentStage).run();
          throw error;
        }
        return ctx.json({ stage: 'new' });
      }

      const applied =
        'EXISTS (SELECT 1 FROM verification WHERE id = ? AND identifier = ? AND value = ?)';
      const key = [pendingId, appliedStage, nonce] as const;
      const now = new Date().toISOString();
      const [moved] = await database.batch([
        advance(newStage, appliedStage),
        database
          .prepare(`UPDATE "user" SET email = ?, updatedAt = ? WHERE id = ? AND ${applied}`)
          .bind(newEmail, now, userId, ...key),
        database
          .prepare(
            `UPDATE session SET legacySessionId = NULL WHERE id = ? AND userId = ? AND ${applied}`
          )
          .bind(active?.session.id ?? '', userId, ...key),
        database
          .prepare(
            `INSERT INTO native_password_authority (user_id, switched_at)
               SELECT ?, ? WHERE ${applied} ON CONFLICT(user_id) DO NOTHING`
          )
          .bind(userId, now, ...key),
        database
          .prepare(
            `DELETE FROM verification WHERE value = ? AND identifier LIKE 'reset-password:%' AND ${applied}`
          )
          .bind(userId, ...key),
        database
          .prepare('DELETE FROM verification WHERE id = ? AND identifier = ? AND value = ?')
          .bind(...key),
      ]);
      if (!moved.results.length) throw new APIError('BAD_REQUEST');
      return ctx.json({ stage: 'complete' });
    }),
  };
}
