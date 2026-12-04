import { type BetterAuthOptions, betterAuth } from 'better-auth';
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from 'better-auth/api';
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

const legacySessionBridge = (database: NativeAuthDatabase, protectNativePasswords: boolean) => ({
  id: 'legacy-session-bridge',
  endpoints: {
    bridgeLegacySession: createAuthEndpoint.serverOnly(
      {
        method: 'POST',
        body: z.object({
          userId: z.string().uuid(),
          email: signInEmail,
          legacySessionId: z.string().uuid(),
        }),
      },
      async ctx => {
        const { userId, email, legacySessionId } = ctx.body;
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
    ),
  },
});
type NativeAuthOptions = BetterAuthOptions & { plugins: [ReturnType<typeof legacySessionBridge>] };

interface IAuthEmailDelivery {
  send(user: { id: string; email: string; name: string }, url: string): Promise<void>;
  waitUntil?(promise: Promise<unknown>): void;
}

interface INativeRegistration extends IAuthEmailDelivery {
  provision(user: { id: string; createdAt: Date }): Promise<void>;
}

export function createNativeAuth(
  database: NativeAuthDatabase,
  origin: string,
  secret: string,
  recovery?: IAuthEmailDelivery,
  registration?: INativeRegistration
): ReturnType<typeof betterAuth<NativeAuthOptions>> {
  const waitUntil = recovery?.waitUntil ?? registration?.waitUntil;
  return betterAuth<NativeAuthOptions>({
    database,
    secret,
    baseURL: origin,
    plugins: [legacySessionBridge(database, Boolean(recovery))],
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
    rateLimit: { enabled: true, storage: 'database' },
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
