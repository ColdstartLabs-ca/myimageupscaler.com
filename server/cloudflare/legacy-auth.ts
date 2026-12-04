import { z } from 'zod';

const verifiedLegacyClaims = z.object({
  sub: z.string().uuid(),
  session_id: z
    .string()
    .uuid()
    .refine(id => id !== '00000000-0000-0000-0000-000000000000'),
});

export function readVerifiedLegacySessionId(
  authorization: string | null,
  userId: string
): string | null {
  if (!authorization?.startsWith('Bearer ')) return null;
  const payload = authorization.slice(7).split('.')[1];
  if (!payload) return null;
  try {
    // Middleware has already verified this same bearer with Supabase Auth.
    const claims = verifiedLegacyClaims.safeParse(
      JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/')))
    );
    return claims.success && claims.data.sub === userId ? claims.data.session_id : null;
  } catch {
    return null;
  }
}
