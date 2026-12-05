# Phase 7: Remove Supabase from the code (AC-10)

Status: started 2026-12-05 on João's go. Production runs on Cloudflare since 2026-12-05 05:29:49Z (Phase 6). The Supabase project stays on the Free plan as an offline reference. Do not touch it or production data.

## Goal

The app builds, tests and deploys with zero Supabase code, packages, credentials and network traffic. One branch per concern: the Cloudflare branch of every flag becomes the only code path.

## Accepted side effects

- People still signed in with a pre-cutover Supabase session sign in once more. No data is lost.
- The rollback path to Supabase ends. After this phase, rollback means redeploying an earlier Cloudflare version.

## Inventory (2026-12-05)

- 15 runtime files import `@supabase/*`: `client/analytics/signup-conversion.ts`, `client/store/auth/{authOperations,authStateHandler,authUtils}.ts`, `client/store/userStore.ts`, `server/supabase/{supabaseAdmin,supabaseClient}.ts`, `shared/repositories/{index,base.repository,user.repository,subscription.repository}.ts`, `shared/utils/supabase/{client,server,middleware}.ts`, `lib/middleware/auth.ts`.
- 139 runtime files mention Supabase. 232 test files mention it.
- 42 `*_ON_D1` / `*_ON_DO` flags in `wrangler.json` vars (about 200 references). `WRITE_AUTHORITY=cloudflare`.
- Packages: `@supabase/ssr`, `@supabase/supabase-js`, `pg`, `@types/pg`.
- Config: `next.config.js`, `shared/config/security.ts` (CSP), `app/[locale]/layout.tsx` (preconnect), `client/utils/image-loader.ts`, `shared/config/gallery.config.ts`, `shared/config/env.ts`, `scripts/deploy/steps/05-secrets.sh`, `tests/unit/deploy/worker-secret-allowlist.unit.spec.ts`, `.github/workflows/deploy.yml`, `verify-prod-migration-state.ts`.
- Scripts: `scripts/fix-subscription.ts`, `scripts/diagnostics/paid-funnel-scorecard.ts`, `scripts/setup/*`, `.agents/skills/credit-admin/`.

## Steps (commit and push after each)

1. **Flags:** delete every `*_ON_D1` / `*_ON_DO` check and its Supabase branch, keep the Cloudflare branch. Remove the flags from `wrangler.json`, `scripts/deploy/cutover-version.sh`, the preview config and the config tests.
2. **Auth:** client and middleware use only the native session (Better Auth). Remove the Supabase session bridge fallback and the Supabase JWT path.
3. **Repositories and services:** remove `server/supabase/*`, `shared/utils/supabase/*`, the Supabase repositories and any remaining Supabase-only writer.
4. **Config and secrets:** CSP, preconnect, image loader, remote patterns, `env.ts`, secrets step, allowlist test, CI gates.
5. **Packages:** remove the four packages. `yarn install` updates the lockfile.
6. **Tests:** delete tests that only cover Supabase paths. Move release and integration fixtures that build a Postgres database onto D1/Miniflare. Keep `supabase/migrations/` as a read-only archive only if no test still needs it, otherwise move it to `docs/archive/`.
7. **Scripts and skills:** retire or repoint the operator and support scripts to D1.

## Done when

- `grep -rli supabase app client server shared lib middleware.ts next.config.js workers` finds only archive notes, and `package.json` has no Supabase or `pg` package.
- `yarn verify` and the full pre-push hook pass on Node 22.
- A preview deploy shows zero requests to `*.supabase.co` in the browser and the Worker.
- Production deploy waits for João's go.

## Out of scope

- The cutover control, write leases and `CUTOVER_INBOX`, unless they reference Supabase. Record them as a follow-up.
- Deleting the Supabase project.

## Result (2026-12-05)

Commits: `59fbd64b` (runtime code, all 42 flags, tests) and `5cf2a1de` (config, deploy gates, packages, scripts, `supabase/` moved to `docs/archive/supabase/`).

- Removed packages: `@supabase/ssr`, `@supabase/supabase-js`, `pg`, `@types/pg` (lockfile updated, `yarn install` run).
- `configuredApplicationDatabase()` and `configuredCreditAuthority()` take no flag and throw when the binding is missing. Native Better Auth is the only session. Pre-cutover Supabase sessions sign in again.
- Deleted: `server/supabase/*`, `shared/repositories/*`, `shared/utils/supabase/*`, legacy session exchange and `/api/auth/bridge`, `/api/migrate-blog`, the synchronous non-Replicate `/api/upscale` tail (all 15 registry models are Replicate), Postgres-source cutover tooling, the preview Worker tooling, the Postgres release harness, Supabase operator scripts and skills.
- Deploy pipeline: Supabase backup gate, release gate and Postgres migration step removed. `deploy.sh` applies D1 migrations only.

Evidence (local, Node 22):

| Check                                                                                                           | Result                                                                                           |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `npx vitest run` (full)                                                                                         | 546 files, 6788 tests passed, 5 skipped                                                          |
| `yarn verify` (tsc, lint, i18n, schema, indexation gate, cache config)                                          | exit 0                                                                                           |
| `npx opennextjs-cloudflare build`                                                                               | succeeds; no `supabase` string in `.open-next` except the build-env hostname                     |
| `grep -rli supabase app client server shared lib middleware.ts next.config.js workers worker.mjs wrangler.json` | only `supabase_user_id` Stripe metadata key and the cutover-control `'supabase'` authority value |

Not done or open:

- Preview-trace check (zero `*.supabase.co` requests in a deployed preview): replaced by the static bundle check above, because the preview tooling was removed. Run it again on the first production traffic.
- Production deploy waits for João's go. Full pre-push hook runs on push.
- Follow-up: cutover control, write leases and `CUTOVER_INBOX` still carry the `'supabase'` authority string (out of scope; remove with the control itself).
- Follow-up: `supabase_user_id` Stripe metadata key stays until a data plan renames it on existing Stripe customers.
- Follow-up: blog images that still point at `supabase.co` URLs now load untransformed; move them to R2 before the Supabase project is deleted.
- Follow-up: add a D1 export gate to `deploy.sh` (the Supabase backup gate is gone).
- Follow-up: `docs/technical/**` architecture pages still describe Supabase; Playwright e2e specs were not run in this lane.
