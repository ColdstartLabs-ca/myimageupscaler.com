import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Server-side `process.env` is a RUNTIME lookup on the Cloudflare Worker.
 *
 * Next.js only inlines `NEXT_PUBLIC_*` at build time, so any other server variable
 * is empty in production unless `scripts/deploy/steps/05-secrets.sh` uploads it as a
 * Worker secret. The failure is silent: `serverEnv.X` resolves to its zod default
 * (usually `''`) and the feature reading it degrades without an error.
 *
 * This is not hypothetical. `BLOG_API_KEY` was present in the production secret but
 * missing from the allowlist, so every authenticated blog admin route answered
 * `500 INTERNAL_ERROR "Server configuration error"`. `GA4_API_SECRET` was missing the
 * same way, and `trackGA4ServerEvent` returns early without it — dropping every
 * server-side GA4 conversion, including Stripe purchases, with no log line.
 *
 * `AMPLITUDE_API_KEY` survived only because it falls back to its `NEXT_PUBLIC_` twin;
 * see `tests/unit/config/amplitude-env-fallback.unit.spec.ts`.
 */
const SECRETS_STEP = 'scripts/deploy/steps/05-secrets.sh';

/**
 * Runtime-consumed server variables with no `NEXT_PUBLIC_` fallback and no usable
 * default. Each must reach the Worker, so each must be in the allowlist.
 */
const REQUIRED_AT_RUNTIME: { name: string; consumer: string }[] = [
  { name: 'SUPABASE_SERVICE_ROLE_KEY', consumer: 'server/supabase/supabaseAdmin.ts' },
  { name: 'STRIPE_SECRET_KEY', consumer: 'app/api/checkout/route.ts' },
  { name: 'STRIPE_WEBHOOK_SECRET', consumer: 'app/api/webhooks/stripe/route.ts' },
  { name: 'REPLICATE_API_TOKEN', consumer: 'server/services/replicate.service.ts' },
  { name: 'GEMINI_API_KEY', consumer: 'server/services/image-generation.service.ts' },
  { name: 'BREVO_API_KEY', consumer: 'server/services/email-providers' },
  { name: 'CRON_SECRET', consumer: 'app/api/cron/*' },
  { name: 'BETTER_AUTH_SECRET', consumer: 'app/api/auth/[...path]/route.ts' },
  { name: 'CUTOVER_OPERATOR_TOKEN', consumer: 'server/cloudflare/cutover-operator.mjs' },
  { name: 'NEXT_PUBLIC_GOOGLE_CLIENT_ID', consumer: 'app/api/auth/[...path]/route.ts' },
  { name: 'GOOGLE_CLIENT_SECRET', consumer: 'app/api/auth/[...path]/route.ts' },
  { name: 'NEXT_PUBLIC_FACEBOOK_CLIENT_ID', consumer: 'app/api/auth/[...path]/route.ts' },
  { name: 'FACEBOOK_CLIENT_SECRET', consumer: 'app/api/auth/[...path]/route.ts' },
  { name: 'NEXT_PUBLIC_AZURE_CLIENT_ID', consumer: 'app/api/auth/[...path]/route.ts' },
  { name: 'AZURE_CLIENT_SECRET', consumer: 'app/api/auth/[...path]/route.ts' },
  { name: 'AZURE_TENANT_ID', consumer: 'app/api/auth/[...path]/route.ts' },
  { name: 'SUPABASE_JWT_SECRET', consumer: 'app/api/auth/[...path]/route.ts' },
  { name: 'FREE_CREDIT_GRANT_SALT', consumer: 'server/cloudflare/credit-authority.mjs' },
  { name: 'BLOG_API_KEY', consumer: 'lib/middleware/blogApiAuth.ts' },
  { name: 'GA4_API_SECRET', consumer: 'server/analytics/analyticsService.ts' },
  { name: 'AMPLITUDE_SECRET_KEY', consumer: 'server/services/amplitude-cohort.service.ts' },
  { name: 'INDEXNOW_KEY', consumer: 'lib/seo/indexnow.ts' },
  { name: 'GSC_PRIVATE_KEY', consumer: 'app/api/cron/refresh-3kings-sitemap/route.ts' },
  { name: 'GSC_SERVICE_ACCOUNT_EMAIL', consumer: 'app/api/cron/refresh-3kings-sitemap/route.ts' },
  { name: 'GSC_SITE_URL', consumer: 'app/api/cron/refresh-3kings-sitemap/route.ts' },
  { name: 'OUTRANK_WEBHOOK_SECRET', consumer: 'app/api/webhooks/outrank/route.ts' },
  { name: 'OPENROUTER_API_KEY', consumer: 'server/services/openrouter.service.ts' },
  { name: 'CLOUDFLARE_API_TOKEN', consumer: 'server/services/cloudflareImages.service.ts' },
  { name: 'R2_ACCESS_KEY_ID', consumer: 'server/services/r2-storage.service.ts' },
  { name: 'R2_SECRET_ACCESS_KEY', consumer: 'server/services/r2-storage.service.ts' },
  { name: 'GALLERY_EXPIRY_ENABLED', consumer: 'server/services/galleryCleanup.service.ts' },
  {
    name: 'STRIPE_ENGAGEMENT_DISCOUNT_COUPON_ID',
    consumer: 'server/services/engagement-discount.service.ts',
  },
  { name: 'CACHE_PURGE_API_TOKEN', consumer: 'open-next.config.ts cachePurge' },
  { name: 'CACHE_PURGE_ZONE_ID', consumer: 'open-next.config.ts cachePurge' },
];

function allowlistedNames(script: string): string[] {
  const block = script.match(/local secrets=\(([\s\S]*?)\)/);
  const fromArray = block ? block[1].split('\n').map(line => line.trim()) : [];
  const publicVars = script.match(/for var in ([A-Z_0-9 ]+); do/);
  const fromLoop = publicVars ? publicVars[1].trim().split(/\s+/) : [];

  return [...fromArray, ...fromLoop].filter(name => /^[A-Z][A-Z_0-9]*$/.test(name));
}

describe('Worker secret allowlist', () => {
  const script = readFileSync(SECRETS_STEP, 'utf8');
  const allowlisted = allowlistedNames(script);

  it('parses the allowlist out of the deploy step', () => {
    expect(allowlisted.length).toBeGreaterThan(10);
    expect(allowlisted).toContain('STRIPE_SECRET_KEY');
    expect(allowlisted).toContain('NEXT_PUBLIC_SUPABASE_URL');
  });

  // A secret and a var with one name collide ("binding already in use") when the cutover
  // version sets the flag with --var.
  it('keeps *_ON_D1 and *_ON_DO flags out of the secret allowlist', () => {
    expect(allowlisted.filter(name => /_ON_(D1|DO)$/.test(name))).toEqual([]);
  });

  it.each(REQUIRED_AT_RUNTIME)(
    'uploads $name to the Worker (read at runtime by $consumer)',
    ({ name }) => {
      expect(allowlisted).toContain(name);
    }
  );
});
