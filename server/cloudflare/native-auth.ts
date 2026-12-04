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

const legacySessionBridge = {
  id: 'legacy-session-bridge',
  endpoints: {
    bridgeLegacySession: createAuthEndpoint.serverOnly(
      {
        method: 'POST',
        body: z.object({ userId: z.string().uuid(), email: signInEmail }),
      },
      async ctx => {
        const { userId, email } = ctx.body;
        const { internalAdapter } = ctx.context;
        const user = await internalAdapter.findUserById(userId);
        if (!user?.emailVerified || user.email.toLowerCase() !== email.toLowerCase()) {
          throw new APIError('CONFLICT', { message: 'Verified identity is unavailable' });
        }

        const current = await getSessionFromCtx(ctx, {
          disableCookieCache: true,
          disableRefresh: true,
        });
        if (current?.user.id === userId) return new Response(null, { status: 204 });
        if (current) {
          throw new APIError('CONFLICT', {
            message: 'Existing session belongs to another account',
          });
        }

        const session = await internalAdapter.createSession(userId);
        await setSessionCookie(ctx, { session, user });
        return new Response(null, { status: 204 });
      }
    ),
  },
};
type NativeAuthOptions = BetterAuthOptions & { plugins: [typeof legacySessionBridge] };

export function createNativeAuth(
  database: NativeAuthDatabase,
  origin: string,
  secret: string
): ReturnType<typeof betterAuth<NativeAuthOptions>> {
  return betterAuth<NativeAuthOptions>({
    database,
    secret,
    baseURL: origin,
    plugins: [legacySessionBridge],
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
            `SELECT a.id, a.password FROM account a JOIN "user" u ON u.id = a.userId
             WHERE u.email = ? AND a.providerId = 'credential' AND a.accountId = u.id`
          )
          .bind(email.data.toLowerCase())
          .all<{ id: string; password: string | null }>();
        if (!credential?.password || !legacyBcrypt.test(credential.password)) return;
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
