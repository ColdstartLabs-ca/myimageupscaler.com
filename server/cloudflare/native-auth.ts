import { type BetterAuthOptions, betterAuth } from 'better-auth';
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from 'better-auth/api';
import { nativeEmailChangeEndpoints, type SendNativeEmailChange } from './native-email-change';
import {
  claimRefreshToken,
  finishRefreshToken,
  releaseRefreshToken,
} from './legacy-session-exchange';
import { usesNativePasswordAuthority } from './native-session';
import { setSessionCookie } from 'better-auth/cookies';
import { compare } from 'bcryptjs';
import { z } from 'zod';

export type NativeAuthDatabase = Extract<
  NonNullable<BetterAuthOptions['database']>,
  { exec(query: string): Promise<unknown> }
>;

const legacyBcrypt = /^\$2[aby]\$10\$[./0-9A-Za-z]{53}$/;
const signInEmail = z.string().email().max(254);
const activeBlock = `SELECT 1 FROM legacy_identity_blocks
  WHERE user_id = ? AND (deleted = 1 OR julianday(banned_until) > julianday('now'))`;

type LinkContext = Parameters<typeof setSessionCookie>[0];

async function linkLegacySession(
  database: NativeAuthDatabase,
  protectNativePasswords: boolean,
  ctx: LinkContext,
  userId: string,
  email: string,
  legacySessionId: string
): Promise<Response> {
  const { internalAdapter } = ctx.context;
  const user = await internalAdapter.findUserById(userId);
  if (!user?.emailVerified || user.email.toLowerCase() !== email.toLowerCase()) {
    throw new APIError('CONFLICT', { message: 'Verified identity is unavailable' });
  }
  const { results: blocked } = await database.prepare(activeBlock).bind(userId).all();
  if (blocked.length) {
    throw new APIError('UNAUTHORIZED', { message: 'Verified identity is unavailable' });
  }

  if (protectNativePasswords && (await usesNativePasswordAuthority(database, userId))) {
    throw new APIError('UNAUTHORIZED', { message: 'Native sign-in required' });
  }

  const current = await getSessionFromCtx(ctx, {
    disableCookieCache: true,
    disableRefresh: true,
  });
  if (current && current.user.id !== userId) {
    throw new APIError('CONFLICT', {
      message: 'Existing session belongs to another account',
    });
  }

  const findLinkedSession = async () => {
    const {
      results: [linked],
    } = await database
      .prepare('SELECT token FROM session WHERE legacySessionId = ? AND userId = ?')
      .bind(legacySessionId, userId)
      .all<{ token: string }>();
    return linked ? (await internalAdapter.findSession(linked.token))?.session : undefined;
  };
  await database
    .prepare(
      'DELETE FROM session WHERE legacySessionId = ? AND userId = ? AND julianday(expiresAt) <= julianday(?)'
    )
    .bind(legacySessionId, userId, new Date().toISOString())
    .all();
  let session = await findLinkedSession();
  if (!session) {
    try {
      session = await internalAdapter.createSession(userId, false, { legacySessionId }, true);
    } catch (error) {
      session = await findLinkedSession();
      if (!session) throw error;
    }
  }
  if (current?.session.id === session.id) return new Response(null, { status: 204 });
  await setSessionCookie(ctx, { session, user });
  return new Response(null, { status: 204 });
}

const nativeCutoverAuth = (
  database: NativeAuthDatabase,
  origin: string,
  protectNativePasswords: boolean,
  emailChange: ReturnType<typeof nativeEmailChangeEndpoints>
) => ({
  id: 'native-cutover-auth',
  endpoints: {
    ...emailChange,
    changeNativePassword: createAuthEndpoint(
      '/password/change',
      {
        method: 'POST',
        body: z.object({ currentPassword: z.string().min(1), newPassword: z.string() }),
      },
      async ctx => {
        if (!protectNativePasswords) throw new APIError('NOT_FOUND');
        if (ctx.request?.headers.get('origin') !== origin) {
          throw new APIError('FORBIDDEN', { message: 'Invalid password change origin' });
        }
        const active = await getSessionFromCtx(ctx, {
          disableCookieCache: true,
          disableRefresh: true,
        });
        if (!active?.user.emailVerified) throw new APIError('UNAUTHORIZED');
        const { currentPassword, newPassword } = ctx.body;
        const { minPasswordLength, maxPasswordLength } = ctx.context.password.config;
        if (
          currentPassword.length > maxPasswordLength ||
          newPassword.length < minPasswordLength ||
          newPassword.length > maxPasswordLength
        ) {
          throw new APIError('BAD_REQUEST', { message: 'Invalid password length' });
        }
        const userId = active.user.id;
        const {
          results: [credential],
        } = await database
          .prepare(
            `SELECT id, password FROM account WHERE userId = ? AND providerId = 'credential'
             AND accountId = ? AND password IS NOT NULL AND NOT EXISTS (${activeBlock})`
          )
          .bind(userId, userId, userId)
          .all<{ id: string; password: string }>();
        if (
          !credential ||
          !(legacyBcrypt.test(credential.password)
            ? await compare(currentPassword, credential.password)
            : await ctx.context.password.verify({
                hash: credential.password,
                password: currentPassword,
              }))
        ) {
          throw new APIError('UNAUTHORIZED', { message: 'Invalid current password' });
        }
        const replacement = await ctx.context.password.hash(newPassword);
        const timestamp = new Date().toISOString();
        const fromSameChange = 'EXISTS (SELECT 1 FROM account WHERE id = ? AND password = ?)';
        const [updated] = await database.batch([
          database
            .prepare(
              `UPDATE account SET password = ?, updatedAt = ? WHERE id = ? AND password = ?
             AND EXISTS (
               SELECT 1 FROM session s JOIN "user" u ON u.id = s.userId
               WHERE s.id = ? AND u.id = ? AND u.emailVerified = 1
                 AND julianday(s.expiresAt) > julianday(?)
             ) AND NOT EXISTS (${activeBlock})
             RETURNING id`
            )
            .bind(
              replacement,
              timestamp,
              credential.id,
              credential.password,
              active.session.id,
              userId,
              timestamp,
              userId
            ),
          database
            .prepare(
              `UPDATE session SET legacySessionId = NULL WHERE id = ? AND userId = ? AND ${fromSameChange}`
            )
            .bind(active.session.id, userId, credential.id, replacement),
          database
            .prepare(
              `INSERT INTO native_password_authority (user_id, switched_at) SELECT ?, ?
             WHERE ${fromSameChange} ON CONFLICT(user_id) DO NOTHING`
            )
            .bind(userId, timestamp, credential.id, replacement),
          database
            .prepare(`DELETE FROM session WHERE userId = ? AND id <> ? AND ${fromSameChange}`)
            .bind(userId, active.session.id, credential.id, replacement),
          database
            .prepare(
              `DELETE FROM verification WHERE value = ? AND identifier LIKE 'reset-password:%' AND ${fromSameChange}`
            )
            .bind(userId, credential.id, replacement),
        ]);
        if (!updated.results.length)
          throw new APIError('CONFLICT', { message: 'Password change interrupted' });
        return ctx.json({ success: true });
      }
    ),
    bridgeLegacySession: createAuthEndpoint.serverOnly(
      {
        method: 'POST',
        body: z.object({
          userId: z.string().uuid(),
          email: signInEmail,
          legacySessionId: z.string().uuid(),
        }),
      },
      ctx =>
        linkLegacySession(
          database,
          protectNativePasswords,
          ctx,
          ctx.body.userId,
          ctx.body.email,
          ctx.body.legacySessionId
        )
    ),
    exchangeLegacyRefresh: createAuthEndpoint.serverOnly(
      { method: 'POST', body: z.object({ refreshToken: z.string().min(1).max(512) }) },
      async ctx => {
        const { refreshToken } = ctx.body;
        const claim = await claimRefreshToken(database, refreshToken);
        if (!claim)
          throw new APIError('UNAUTHORIZED', { message: 'Verified identity is unavailable' });
        let response: Response;
        try {
          const user = await ctx.context.internalAdapter.findUserById(claim.userId);
          if (!user)
            throw new APIError('CONFLICT', { message: 'Verified identity is unavailable' });
          response = await linkLegacySession(
            database,
            protectNativePasswords,
            ctx,
            user.id,
            user.email,
            claim.sessionId
          );
        } catch (error) {
          // The token produced no session, so the customer may retry once the cause is gone.
          await releaseRefreshToken(database, refreshToken);
          throw error;
        }
        // Outside the try: a failure here leaves the claim closed instead of reopening it.
        await finishRefreshToken(database, refreshToken);
        return response;
      }
    ),
  },
});
type NativeAuthOptions = BetterAuthOptions & { plugins: [ReturnType<typeof nativeCutoverAuth>] };

interface IAuthEmailDelivery {
  send(user: { id: string; email: string; name: string }, url: string): Promise<void>;
  waitUntil?(promise: Promise<unknown>): void;
}

interface INativeRegistration extends IAuthEmailDelivery {
  sendEmailChange?: SendNativeEmailChange;
  provision(user: { id: string; createdAt: Date }): Promise<void>;
}

export function createNativeAuth(
  database: NativeAuthDatabase,
  origin: string,
  secret: string,
  recovery?: IAuthEmailDelivery,
  registration?: INativeRegistration,
  socialProviders?: BetterAuthOptions['socialProviders']
): ReturnType<typeof betterAuth<NativeAuthOptions>> {
  const waitUntil = recovery?.waitUntil ?? registration?.waitUntil;
  return betterAuth<NativeAuthOptions>({
    database,
    secret,
    baseURL: origin,
    ...(socialProviders && {
      socialProviders,
      account: {
        storeStateStrategy: 'database' as const,
        encryptOAuthTokens: true,
        updateAccountOnSignIn: false,
        accountLinking: { disableImplicitLinking: true },
      },
      user: {
        validateUserInfo({ user, source }) {
          if (
            source.method === 'oauth' &&
            source.action === 'create-user' &&
            (source.oauth?.providerId !== 'google' || user.emailVerified !== true)
          ) {
            return { error: 'verified_google_email_required' };
          }
        },
      },
      databaseHooks: {
        session: {
          create: {
            before: async (session, context) => {
              const { results } = await database.prepare(activeBlock).bind(session.userId).all();
              if (results.length)
                throw new APIError('UNAUTHORIZED', { message: 'Account unavailable' });
              if (registration && context?.path === '/callback/:id') {
                const pending = await database
                  .prepare(
                    `SELECT u.createdAt FROM "user" u WHERE u.id=? AND u.emailVerified=1
                   AND NOT EXISTS (SELECT 1 FROM profiles p JOIN credit_balance_projection b ON b.user_id=p.id WHERE p.id=u.id)`
                  )
                  .bind(session.userId)
                  .first<{ createdAt: string | number }>();
                if (pending)
                  await registration.provision({
                    id: session.userId,
                    createdAt: new Date(pending.createdAt),
                  });
              }
            },
          },
        },
      },
    }),
    plugins: [
      nativeCutoverAuth(
        database,
        origin,
        Boolean(recovery),
        nativeEmailChangeEndpoints(
          database,
          origin,
          secret,
          recovery ? registration?.sendEmailChange : undefined
        )
      ),
    ],
    session: {
      additionalFields: {
        legacySessionId: { type: 'string', required: false, input: false, returned: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: !registration,
      requireEmailVerification: true,
      ...(recovery && {
        revokeSessionsOnPasswordReset: true,
        resetPasswordTokenExpiresIn: 24 * 60 * 60,
        sendResetPassword: async ({ user, token }) => {
          const { results } = await database.prepare(activeBlock).bind(user.id).all();
          if (!user.emailVerified || results.length) return;
          await recovery.send(
            user,
            new URL('/auth/reset-password#token=' + encodeURIComponent(token), origin).href
          );
        },
      }),
    },
    ...(registration && {
      emailVerification: {
        sendOnSignUp: true,
        sendOnSignIn: true,
        expiresIn: 24 * 60 * 60,
        async sendVerificationEmail({ user, token }) {
          const { results } = await database.prepare(activeBlock).bind(user.id).all();
          if (results.length) return;
          await registration.send(
            user,
            new URL('/auth/confirm#native=' + encodeURIComponent(token), origin).href
          );
        },
        async beforeEmailVerification(user) {
          const { results } = await database.prepare(activeBlock).bind(user.id).all();
          if (results.length) throw new APIError('FORBIDDEN', { message: 'Account unavailable' });
          const credential = await database
            .prepare("SELECT 1 FROM account WHERE userId = ? AND providerId = 'credential'")
            .bind(user.id)
            .first();
          if (!credential) throw new APIError('CONFLICT', { message: 'Account unavailable' });
          await registration.provision(user);
        },
      },
    }),
    rateLimit: {
      enabled: true,
      storage: 'database',
      customRules: {
        '/password/change': { window: 60, max: 5 },
        '/email/change': { window: 60, max: 5 },
      },
    },
    advanced: {
      database: { generateId: () => crypto.randomUUID() },
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      ...(waitUntil && { backgroundTasks: { handler: waitUntil } }),
    },
    hooks: {
      before: createAuthMiddleware(async ctx => {
        const requestOrigin = ctx.request?.headers.get('origin');
        if (ctx.path === '/sign-up/email' && requestOrigin !== origin) {
          throw new APIError('FORBIDDEN', { message: 'Invalid registration origin' });
        }
        if (ctx.path === '/request-password-reset' || ctx.path === '/reset-password') {
          if (requestOrigin !== origin) {
            throw new APIError('FORBIDDEN', { message: 'Invalid password recovery origin' });
          }
          if (ctx.path === '/reset-password' && recovery) {
            const token = ctx.body?.token ?? ctx.query?.token;
            const password = ctx.body?.newPassword;
            const { minPasswordLength, maxPasswordLength } = ctx.context.password.config;
            if (
              typeof token !== 'string' ||
              !/^[a-zA-Z0-9]{24}$/.test(token) ||
              typeof password !== 'string' ||
              password.length < minPasswordLength ||
              password.length > maxPasswordLength
            ) {
              throw new APIError('BAD_REQUEST', { message: 'Invalid recovery token or password' });
            }
            const identifier = 'reset-password:' + token;
            const {
              results: [verification],
            } = await database
              .prepare(
                `SELECT v.value AS user_id FROM verification v JOIN "user" u ON u.id = v.value
               WHERE v.identifier = ? AND julianday(v.expiresAt) > julianday('now')
                 AND u.emailVerified = 1 AND NOT EXISTS (
                   SELECT 1 FROM legacy_identity_blocks b WHERE b.user_id = u.id
                     AND (b.deleted = 1 OR julianday(b.banned_until) > julianday('now'))
                 )`
              )
              .bind(identifier)
              .all<{ user_id: string }>();
            if (!verification)
              throw new APIError('BAD_REQUEST', { message: 'Invalid recovery token or password' });
            // Disable legacy sign-in before handing this credential over to native auth.
            await database
              .prepare(
                'INSERT INTO native_password_authority (user_id, switched_at) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING'
              )
              .bind(verification.user_id, new Date().toISOString())
              .all();
          }
          return;
        }

        if (ctx.path !== '/sign-in/email') return;
        if (requestOrigin !== origin) {
          throw new APIError('FORBIDDEN', { message: 'Invalid sign-in origin' });
        }
        const email = signInEmail.safeParse(ctx.body?.email);
        const password: unknown = ctx.body?.password;
        if (
          !email.success ||
          typeof password !== 'string' ||
          password.length > ctx.context.password.config.maxPasswordLength
        )
          return;

        const {
          results: [credential],
        } = await database
          .prepare(
            `SELECT a.id, a.password, EXISTS(
               SELECT 1 FROM legacy_identity_blocks WHERE user_id = u.id
                 AND (deleted = 1 OR julianday(banned_until) > julianday('now'))
             ) AS blocked
             FROM "user" u LEFT JOIN account a
               ON a.userId = u.id AND a.providerId = 'credential' AND a.accountId = u.id
             WHERE u.email = ?`
          )
          .bind(email.data.toLowerCase())
          .all<{ id: string | null; password: string | null; blocked: 0 | 1 }>();
        if (credential?.blocked) {
          throw new APIError('UNAUTHORIZED', { message: 'Invalid email or password' });
        }
        if (!credential?.id || !credential.password || !legacyBcrypt.test(credential.password))
          return;
        if (!(await compare(password, credential.password))) {
          throw new APIError('UNAUTHORIZED', { message: 'Invalid email or password' });
        }

        const upgraded = await ctx.context.password.hash(password);
        // Better Auth rereads the credential after the hook before it creates a session.
        await database
          .prepare('UPDATE account SET password = ?, updatedAt = ? WHERE id = ? AND password = ?')
          .bind(upgraded, new Date().toISOString(), credential.id, credential.password)
          .all();
      }),
    },
  });
}
