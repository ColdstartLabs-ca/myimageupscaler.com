import { type BetterAuthOptions, betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { compare } from 'bcryptjs';
import { z } from 'zod';

export type NativeAuthDatabase = Extract<
  NonNullable<BetterAuthOptions['database']>,
  { exec(query: string): Promise<unknown> }
>;

const legacyBcrypt = /^\$2[aby]\$10\$[./0-9A-Za-z]{53}$/;
const signInEmail = z.string().email().max(254);

export function createNativeAuth(
  database: NativeAuthDatabase,
  origin: string,
  secret: string
): ReturnType<typeof betterAuth> {
  return betterAuth<BetterAuthOptions>({
    database,
    secret,
    baseURL: origin,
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
