import { getCloudflareContext } from '@opennextjs/cloudflare';

export function configuredCreditAuthority<T>():
  | { authority: T; env: Record<string, unknown> }
  | undefined {
  let env;
  try {
    env = getCloudflareContext()?.env as
      | (Record<string, unknown> & {
          CREDIT_AUTHORITY_NAME?: string;
          CREDIT_AUTHORITY?: { getByName(name: string): T };
        })
      | undefined;
  } catch {
    // Local Next.js and unit tests may run without a Workers execution context.
    return;
  }
  if (!env?.CREDIT_AUTHORITY_NAME) return;
  if (!env.CREDIT_AUTHORITY) throw new Error('Credit authority binding is unavailable');
  return { authority: env.CREDIT_AUTHORITY.getByName(env.CREDIT_AUTHORITY_NAME), env };
}
