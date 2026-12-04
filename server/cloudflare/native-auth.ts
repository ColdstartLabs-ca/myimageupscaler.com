import { type BetterAuthOptions, betterAuth } from 'better-auth';
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from 'better-auth/api';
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

const legacySessionBridge = (database: NativeAuthDatabase) => ({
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

export function createNativeAuth(
  database: NativeAuthDatabase,
  origin: string,
  secret: string
): ReturnType<typeof betterAuth<NativeAuthOptions>> {
  return betterAuth<NativeAuthOptions>({
    database,
    secret,
    baseURL: origin,
    plugins: [legacySessionBridge(database)],
    session: {
      additionalFields: {
        legacySessionId: { type: 'string', required: false, input: false, returned: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
    },
    rateLimit: { enabled: true, storage: 'database' },
    advanced: {
      database: { generateId: () => crypto.randomUUID() },
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
    },
    hooks: {
      before: createAuthMiddleware(async ctx => {
        if (ctx.path !== '/sign-in/email') return;
        if (ctx.request?.headers.get('origin') !== origin) {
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
