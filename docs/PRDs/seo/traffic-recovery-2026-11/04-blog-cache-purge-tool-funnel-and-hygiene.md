# PRD-TR-2026-11-04 — Blog Cache Purge Fix, Free-Tool Upsell Funnel & SEO Test/Sitemap Hygiene

**Status:** IMPLEMENTED LOCALLY — Phases 1–3 done on `feat/prd-tr-2026-11-04`; deploy, GA4 and GSC gates open (see Blocked on)
**Priority:** P1 — Fixes the live blog cache-invalidation bug blocking every blog SEO edit for up to 7 days, repairs the 0-click (`0/66` processed) free-tool upsell funnel leak, and restores 100% green SEO unit test and static-sitemap hygiene.
**Complexity:** 7 (HIGH) — `Complexity: 7 → HIGH; risk override: touches production OpenNext incremental cache invalidation (open-next.config.ts) and primary free-tool conversion surfaces.`
**Owner:** Agent (Phases 1–3 code, tests, `yarn verify`); João (GA4 Admin referral exclusions, manual GSC indexing for 4 un-crawled pages, production deploy, post-purge blog edits & off-page authority).
**Depends on:** `PRD-TR-2026-11-01` (deployed `2026-11-22` as `14238994`)

---

## Context

Live checks on `2026-11-28` across production HTTP headers, `node_modules/@opennextjs/*`, GSC (`Oct 29–Nov 25` + URL Inspection), and GA4 (`Nov 22–27` post-deploy vs `Nov 16–21` pre-deploy) exposed three actionable defects that can be fixed immediately without disturbing waiting SEO experiments:

1. **Live OpenNext blog cache-invalidation bug (`/blog/how-to-clear-up-a-photo` stale 5 days after PATCH; Google crawled stale HTML on Nov 27):**
   - Live `curl -sI https://myimageupscaler.com/blog/how-to-clear-up-a-photo` on `2026-11-28T20:44Z` still returned `x-opennext-cache: HIT` and `cache-control: s-maxage=74874, stale-while-revalidate=2592000` (with ~20h left on its 7-day `revalidate = 604800` TTL), still serving the pre-Nov-23 `why-are-my-photos-blurry` href. Live GSC URL Inspection confirmed Google crawled it on `2026-11-27T11:28:51Z` while stale.
   - **Root cause traced in `@opennextjs/cloudflare` + `@opennextjs/aws`:**
     1. On a regional cache miss, `RegionalCache.get()` (`node_modules/@opennextjs/cloudflare/dist/api/overrides/incremental-cache/regional-cache.js:65-72`) reads `{ value, lastModified }` from R2 and passes the **same `value` object reference** into `ctx.waitUntil(this.putToCache({ key, cacheType, entry: { value, lastModified } }))`.
     2. Synchronously on the same request, `cacheInterceptor.js:218` (`node_modules/@opennextjs/aws/dist/core/routing/cacheInterceptor.js:218`) calls `getTagsFromValue(cachedData.value)` (`node_modules/@opennextjs/aws/dist/utils/cache.js:30-31`), which mutates `value.meta.headers` in place via `delete value.meta?.headers?.["x-next-cache-tags"]` **before** `putToCache` runs `getTagsFromCacheEntry(entry)`.
     3. `getTagsFromCacheEntry(entry)` (`regional-cache.js:127,169-185`) therefore reads `undefined` and falls back to `[key]` (`/en/blog/<slug>` without the `_N_T_` prefix). Meanwhile `revalidatePath('/en/blog/<slug>')` calls `purgeCacheByTags(['_N_T_/en/blog/<slug>'])` (`cache-purge/index.js:9`). Cloudflare's zone `purge_cache` returns `200 { success: true }` while matching zero cached entries; `bypassTagCacheOnCacheHit: true` then skips `doShardedTagCache` on every regional hit for up to 7 days.
     4. Compounding gaps: `lib/blog/revalidate-blog-paths.ts` does not delete the R2/regional entry (`globalThis.incrementalCache?.delete`), `DELETE /api/blog/posts/[slug]` (`app/api/blog/posts/[slug]/route.ts:138-163`) never calls `revalidateBlogPaths(slug)`, and `app/[locale]/blog/[slug]/page.tsx:35` sets `revalidate = 604800` (7 days), turning any purge miss into a week-long stale window.

2. **Free-tool conversion leak (`0` `post_tool_upsell_clicked` and `0` `sign_up` out of `66` processed / `39` downloads in Nov 22–27 GA4):**
   - Live GA4 (`2026-11-22 → 2026-11-27`) shows `/tools/*` generated `58` `interactive_tool_processed` (`66` all-channel) and `33` `interactive_tool_downloaded` (`39` all-channel) — led by `/tools/remove-bg` (`20/12`), `/tools/image-cutout-tool` (`13/6`), `/tools/make-image-transparent` (`11/2`), `/tools/remove-gps-from-photo` (`5/4`), `/tools/ai-background-remover` (`4/2`), `/tools/convert/webp-to-png` (`4/4`), and `/tools/resize/resize-image-for-discord` (`3/3`) — yet **`0` `post_tool_upsell_clicked`** and **`0` `sign_up`**s.
   - In the same 6 days, upscaling-intent pages drove all `98` organic `sign_up`s and `6` organic `purchase`s (`/`: `29` sign_ups / `2` purchases; `/scale/*`: `25` sign_ups across 6 pages; `/blog/upscale-image-for-print-300-dpi-guide`: `2` sign_ups / `3` begin_checkout / `2` purchases).
   - **Code causes identified:**
     1. `InteractiveToolPageTemplate.tsx:112-133,193` still renders the legacy static `<PostToolCTA slug={data.slug} />` directly beneath the tool widget as a plain `<a href="/?signup=1">` with **zero analytics tracking** and **no image handoff**, creating competing CTAs and unmeasured clicks.
     2. In `BackgroundRemover.tsx:87-206` (which accounts for >60% of free-tool events) paired with `InteractiveTool.tsx:245-253`, `<PostToolUpsell>` renders _below_ two full `aspect-square` previews, the `File Details` card, and the 3 action buttons — pushed far below the fold — with generic copy (`"Want it sharper and bigger?"`) and no post-download highlight state.
     3. `PostToolUpsell.tsx:33-56` emits no impression event (`post_tool_upsell_shown`) to separate visibility from CTR, and awaits `saveToolHandoffImage(...)` before `analytics.track('post_tool_upsell_clicked')` without error isolation on storage/navigation failures.

3. **5 pre-existing SEO unit test failures & `sitemap-static.xml` dynamic `lastmod`:**
   - `tests/unit/seo/pseo-noindex.unit.spec.ts` (3 failures) and `tests/unit/seo/locale-sitemap-handler.unit.spec.ts` (2 failures) hardcode `lastUpdated: '2026-08-25'` on synthetic slugs (`test-page`, `page-one`, `with-image`) absent from `content/pseo-performance.json`. Crossing `GRACE_PERIOD_DAYS` (`90` days in `lib/seo/page-eligibility.ts:14`) on `2026-11-23` caused them to fail independently of code changes.
   - `app/sitemap-static.xml/route.ts:35` emits `const lastmod = new Date().toISOString()` on every request (changing every second), and GSC Sitemaps API reports `warnings: "1"` on `sitemap-static.xml` (last downloaded `2026-11-19`).

---

## Solution

- **Phase 1 — OpenNext Blog Cache Purge & Revalidation Fix:**
  - `open-next.config.ts`: Wrap `withRegionalCache(r2IncrementalCache, ...)` so `get()` shallow-clones `value.meta.headers` (preserving `x-next-cache-tags`) before returning `cachedData` to `cacheInterceptor`, preventing `getTagsFromValue`'s in-place `delete` from stripping `_N_T_` tags prior to `ctx.waitUntil(putToCache)`. Preserve `.opts` and `.name` exposure for existing config tests.
  - `lib/blog/revalidate-blog-paths.ts`: Make `revalidateBlogPaths(slug)` async (safe to `await`), calling `revalidatePath('/${locale}/blog/${slug}')` + `revalidatePath('/${locale}/blog')` across `SUPPORTED_LOCALES` **and** deleting `/${locale}/blog/${slug}` plus `/blog/${slug}` from `globalThis.incrementalCache?.delete(...)` (non-fatal `try/catch` when OpenNext globals are absent).
  - `app/api/blog/posts/[slug]/route.ts`, `publish/route.ts`, `unpublish/route.ts`, `app/api/webhooks/outrank/route.ts`: `await revalidateBlogPaths(slug)` on `PATCH`, `DELETE` (currently missing), publish, unpublish, and Outrank webhook mutations.
  - `app/[locale]/blog/[slug]/page.tsx`: Lower fallback `revalidate` from `604800` (7d) to `86400` (24h) so on-demand purge is primary and any fallback expiry never spans a week.
  - Tests: Extend `tests/unit/seo/opennext-cache-config.unit.spec.ts` with a real `withRegionalCache` + `@opennextjs/aws` `getTagsFromValue` regression test proving `cache-tag` preserves `_N_T_/en/blog/<slug>`, and add `tests/unit/seo/blog-revalidation.unit.spec.ts` proving `PATCH` and `DELETE` invoke both `revalidatePath` and `incrementalCache.delete`.

- **Phase 2 — Free-Tool Upsell Funnel Repair & CTA Unification:**
  - `app/(pseo)/_components/tools/InteractiveTool.tsx`: Position `<PostToolUpsell>` directly alongside/immediately beneath the action row, track `hasDownloaded` state after `handleDownload`, and pass `hasDownloaded` to surface a prominent post-download prompt (`"Downloaded — sharpen & upscale this result 4× with AI"`).
  - `app/(pseo)/_components/tools/BackgroundRemover.tsx`: Pass explicit `toolId="background-remover"` to `<InteractiveTool>` and cap preview container heights (`max-h-72 sm:max-h-80`) so preview + Download + Upsell stay visible above the fold on desktop and within one scroll on mobile.
  - `app/(pseo)/_components/tools/PostToolUpsell.tsx`: Add contextual copy variants keyed by `toolId` (background removal / cutout / resize / convert / metadata), emit `post_tool_upsell_shown` once per mounted result (registered in `shared/analytics/types.ts` / `@server/analytics/types` + `app/api/analytics/event/route.ts`), and fire `analytics.track('post_tool_upsell_clicked', ...)` reliably even if `saveToolHandoffImage` fails.
  - `app/(pseo)/_components/pseo/templates/InteractiveToolPageTemplate.tsx`: Replace the untracked legacy `PostToolCTA` `<a href="/?signup=1">` with a tracked upsell CTA (`placement: 'below_tool'`) so zero clicks escape GA4 telemetry and users don't see competing unmeasured banners.
  - Tests: Extend `tests/unit/seo/interactive-tool-upsell.unit.spec.tsx` and `tests/unit/seo/tool-page-ctas.unit.spec.tsx`.

- **Phase 3 — SEO Test Suite Calendar-Stability & Static Sitemap Hygiene:**
  - `tests/unit/seo/pseo-noindex.unit.spec.ts` & `tests/unit/seo/locale-sitemap-handler.unit.spec.ts`: Replace hardcoded `'2026-08-25'` fixture dates with relative recent ISO dates (e.g., 7 days before `Date.now()`) so synthetic-slug eligibility tests never rot past `GRACE_PERIOD_DAYS` (`90` days).
  - `app/sitemap-static.xml/route.ts`: Replace per-request `new Date().toISOString()` with a deterministic `STATIC_SITEMAP_LASTMOD` constant (`'2026-11-28T00:00:00.000Z'` or repo release date) and add `tests/unit/seo/sitemap-static.unit.spec.ts`.
  - Update `docs/SEO/maintenance/seo-changes-backlog.md` during implementation per `AGENTS.md`.

---

## Non-Goals

- **Mass-creating new free SEO tools:** Explicitly rejected per the `2026-11-28` Decision below — MIU already has 67 English tool entries (`122` `/tools/*` URLs in GSC, `82.0%` zero-click, `0` signups in Nov 22–27). Creating new tool URLs stays frozen until Phase 2 proves the existing tool funnel converts (`≥3–5%` upsell CTR + real `sign_up`s) and GSC `Crawled - currently not indexed` recovers from `939`.
- Editing waiting/protected SEO experiments (`/` hero until `Dec 11–14`, `/blog/topaz-labs-free-trial` until `Dec 7`, `/blog/tiktok-profile-picture-ideas` until `Dec 11`, Nov 2 4-page pSEO prune until `Nov 30`).
- Executing live Supabase blog PATCHes (`/blog/how-to-upscale-dalle-images`, flagship 5-image benchmark) before Phase 1 deploys and passes live cache-purge verification.

---

## Acceptance Criteria

- [x] AC-1 [local]: Wrapped OpenNext regional cache preserves `_N_T_` tags from `x-next-cache-tags` after `@opennextjs/aws` `getTagsFromValue` runs, and `PATCH`/`DELETE` `/api/blog/posts/[slug]` invoke both `revalidatePath` and `incrementalCache.delete` across locale blog paths while fallback `revalidate` is `86400` — proof: `npx vitest run tests/unit/seo/opennext-cache-config.unit.spec.ts tests/unit/seo/blog-revalidation.unit.spec.ts` — Evidence: 2026-11-28 local, 2 files / 24 tests pass; aliasing test and 4 blog-revalidation tests RED before the fix.
- [x] AC-2 [local]: `InteractiveTool` + `BackgroundRemover` render `PostToolUpsell` paired with the result/download state with contextual copy and post-download highlight, `PostToolUpsell` tracks `post_tool_upsell_shown` and `post_tool_upsell_clicked` even if IndexedDB fails, and `InteractiveToolPageTemplate` removes the untracked legacy `PostToolCTA` link — proof: `npx vitest run tests/unit/seo/interactive-tool-upsell.unit.spec.tsx tests/unit/seo/tool-page-ctas.unit.spec.tsx` — Evidence: 2026-11-28 local, 2 files / 73 tests pass; 17 new or changed tests RED before the fix, plus 5 review round-1 tests (pre-result headline, image-to-text).
- [x] AC-3 [local]: Calendar-independent fixture dates restore 100% pass rate across the entire `tests/unit/seo/` suite (0 failures, including `pseo-noindex` and `locale-sitemap-handler`) — proof: `npx vitest run tests/unit/seo/` — Evidence: 2026-11-28 local, 168 files / 1,845 tests pass, 0 failures. The unchanged HEAD fixtures fail 5 of 19.
- [x] AC-4 [local]: `app/sitemap-static.xml/route.ts` emits a deterministic `lastmod` across repeated requests and the full repository verification gate passes — proof: `npx vitest run tests/unit/seo/sitemap-static.unit.spec.ts && yarn verify` — Evidence: 2026-11-28 local, sitemap-static 3/3 pass (RED before); `yarn verify` exit 0 (tsc, lint 0 errors / 1,835 warnings, i18n ICU, SEO schema, indexation gate, cache config).

---

## Blocked on

- **GA4 Admin referral exclusions:** Add `accounts.google.com`, `accounts.google.com.*`, and `checkout.stripe.com` under _GA4 Admin → Data Streams → List unwanted referrals_ (`accounts.google.com / referral` still captured `64` sessions / `110` key events in `Nov 21–27`) — unblocked by João.
- **GSC manual Request Indexing & sitemap warning check:** Request indexing in GSC UI for the 4 rewritten Nov 22 pages Google has not yet recrawled (`/tools/make-image-transparent`, `/alternatives/vs-iloveimg`, `/alternatives/vs-adobe-express`, `/tools/image-cutout-tool`), inspect the `1` warning on `sitemap-static.xml` in GSC UI, and verify Mobile CWV "Validate Fix" — unblocked by João.
- **Production deploy (`yarn deploy`) & live blog purge readback:** Deploy Phases 1–3, verify a real blog PATCH reflects on the next normal GET (including re-verifying `/blog/how-to-clear-up-a-photo`), and check GA4 `post_tool_upsell_shown` / `post_tool_upsell_clicked` / `/tools/*` `sign_up` after 7–14 days — unblocked by João.
- **Post-purge blog content wave (gated on Phase 1 deploy):** Apply `/blog/how-to-upscale-dalle-images` brief (`pos 4.46`, `0.36%` CTR) after `yarn db:backup`, and capture the 5-image competitor benchmark for `/blog/best-free-ai-image-upscaler-2026-tested-compared` (Nov 26 drop confirmed: `0–2` clicks/day `Nov 15–25`) per [blog-edit-briefs-2026-11-21.md](blog-edit-briefs-2026-11-21.md) — unblocked by João.
- **Off-page authority & disavow review:** Export Ahrefs RDs + GSC links to clean `27/51` spam referring domains and pitch `5–10` editorial links to `/` per [guest-trial-and-authority-spec.md](guest-trial-and-authority-spec.md) — unblocked by João.

---

## Integration Ledger

| Capability                                        | Reachable consumer/trigger                                                                                                                                                                                                          | Replaces / disposition                                                                                                                                        | Evidence          |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Tag-preserving regional cache & blog invalidation | `open-next.config.ts:24` → `lib/blog/revalidate-blog-paths.ts:14` → `app/api/blog/posts/[slug]/route.ts:90,156`, `publish/route.ts:41,65`, `unpublish/route.ts:54`, `app/api/webhooks/outrank/route.ts:88,141`                      | Unwrapped `withRegionalCache` losing `x-next-cache-tags`, `revalidatePath`-only invalidation, missing `DELETE` purge, 7d `revalidate = 604800`                | AC-1 (local pass) |
| Unified tracked free-tool upsell funnel           | `app/(pseo)/_components/tools/InteractiveTool.tsx:245`, `BackgroundRemover.tsx:80`, `PostToolUpsell.tsx:24`, `InteractiveToolPageTemplate.tsx:193` → `client/analytics/analyticsClient.ts` → `app/api/analytics/event/route.ts:103` | Legacy untracked `PostToolCTA` `<a href="/?signup=1">` (`InteractiveToolPageTemplate.tsx:112`), buried below-fold placement, missing `post_tool_upsell_shown` | AC-2 (local pass) |
| Clock-safe SEO eligibility test fixtures          | `tests/unit/seo/pseo-noindex.unit.spec.ts:37`, `tests/unit/seo/locale-sitemap-handler.unit.spec.ts:28`                                                                                                                              | Hardcoded `'2026-08-25'` fixture dates aging past `GRACE_PERIOD_DAYS` (`90`)                                                                                  | AC-3 (local pass) |
| Deterministic static sitemap lastmod              | `app/sitemap-static.xml/route.ts:35`                                                                                                                                                                                                | Per-request `new Date().toISOString()` changing `lastmod` on every fetch                                                                                      | AC-4 (local pass) |

---

## Decisions

- **2026-11-28 (investigation / strategy): Do NOT build a bulk free-tools SEO PRD right now.**
  - **Evidence:** MIU already publishes 67 English tool entries across `tools.json` (`7`), `interactive-tools.json` (`38`), `social-media-resize.json` (`10`), `format-conversion.json` (`10`), and `bulk-tools.json` (`2`), producing `122` `/tools/*` URLs in GSC (`28d`). Of those `122` URLs, **`100` (`82.0%`) get `0` clicks** (`en:convert`: `6/6` zero-click / `12` imp; localized tools: `78/82` zero-click / `15` clicks total). **`91.8%` (`423/461`)** of all `/tools/*` clicks come from just three pockets: Background Removal (`274` clicks), `/tools/ai-image-upscaler` (`93` clicks), and 3 social resizers (`56` clicks). Worse, in GA4 (`Nov 22–27`), free browser tools drove **`0` `post_tool_upsell_clicked`** and **`0` organic `sign_up` / `begin_checkout` / `purchase`**, while upscaling-intent pages drove all **`98` organic `sign_up`s** and **`6` organic `purchase`s** (`/`: `29` sign*ups / `2` purchases; `/scale/*`: `25`sign_ups;`/blog/upscale-image-for-print-300-dpi-guide`: `2`sign_ups /`3`begin_checkout /`2`purchases). With GSC reporting`939`\_Crawled - currently not indexed* pages and`753`indexed vs`3,640`excluded, mass-adding more commodity converters/utilities adds index bloat with`0%` proven conversion.
  - **Reopen gate for a narrow 2–4 tool PRD:** Only reopen for upscaler-adjacent utilities with direct upgrade intent (e.g., standalone Print DPI / Resolution Checker) **after** (1) Phase 2 achieves `≥3–5%` `post_tool_upsell_clicked / interactive_tool_processed` and measurable `/tools/*` `sign_up`s in GA4, AND (2) GSC _Crawled - currently not indexed_ drops materially from `939`.

---

- **2026-11-28 (implementation): The regional-cache tag race does not reproduce locally.** With the real `withRegionalCache` + `r2IncrementalCache` and the interceptor call order, `putToCache` reads `x-next-cache-tags` one microtask before `getTagsFromValue` deletes it (open-next.config compiles to node18/es2020, so async semantics are native). The shared-object aliasing is real and is fixed. The observed 5-day stale delivery stays **unexplained** until the post-deploy PATCH readback. The robust parts of the fix are the direct `incrementalCache.delete` (R2 + the PATCH colo) and the 24h fallback cap for other colos.
- **2026-11-28 (implementation): `BackgroundRemover` analytics id changes** from the title-derived `remove-background` to `background-remover`, as this PRD asks. GA4 comparisons of `interactive_tool_processed` / `interactive_tool_downloaded` by `tool` across the deploy date must join both values. `post_tool_upsell_clicked` gains a `placement` param (`result` or `below_tool`).

## Execution Phases

#### Phase 1: OpenNext Blog Cache Purge & Revalidation Fix

**Status:** DONE (local)
**Files:** `open-next.config.ts`, `lib/blog/revalidate-blog-paths.ts`, `app/api/blog/posts/[slug]/route.ts`, `app/api/blog/posts/[slug]/publish/route.ts`, `app/api/blog/posts/[slug]/unpublish/route.ts`, `app/api/webhooks/outrank/route.ts`, `app/[locale]/blog/[slug]/page.tsx`, `tests/unit/seo/opennext-cache-config.unit.spec.ts`, `tests/unit/seo/blog-revalidation.unit.spec.ts` (new).
**Implementation:**

1. Wrap `withRegionalCache(r2IncrementalCache, ...)` in `open-next.config.ts` so `get()` returns a cloned `value.meta.headers` object (protecting `x-next-cache-tags` from `getTagsFromValue`'s synchronous `delete` before `ctx.waitUntil(putToCache)` runs), while preserving `.opts` and `.name`.
2. Update `revalidateBlogPaths(slug)` in `lib/blog/revalidate-blog-paths.ts` to be async, invoke `revalidatePath` for `/${locale}/blog/${slug}` and `/${locale}/blog` across `SUPPORTED_LOCALES`, and call `globalThis.incrementalCache?.delete` for `/${locale}/blog/${slug}` and `/blog/${slug}` inside a safe `try/catch`.
3. `await revalidateBlogPaths(slug)` across `PATCH` and `DELETE` in `app/api/blog/posts/[slug]/route.ts`, plus `publish/route.ts`, `unpublish/route.ts`, and `app/api/webhooks/outrank/route.ts`.
4. Lower `revalidate` in `app/[locale]/blog/[slug]/page.tsx` from `604800` to `86400`.
5. Add RED→GREEN unit specs proving `_N_T_` cache tags survive `getTagsFromValue` in `RegionalCache` and `PATCH`/`DELETE` trigger both `revalidatePath` and `incrementalCache.delete`.

- [x] Wrapped regional cache preserves `_N_T_` purge tags and blog API mutations invalidate both tag and incremental caches — proof: `npx vitest run tests/unit/seo/opennext-cache-config.unit.spec.ts tests/unit/seo/blog-revalidation.unit.spec.ts` — covers AC-1.

#### Phase 2: Free-Tool Upsell Funnel Repair & CTA Unification

**Status:** DONE (local)
**Files:** `app/(pseo)/_components/tools/InteractiveTool.tsx`, `app/(pseo)/_components/tools/BackgroundRemover.tsx`, `app/(pseo)/_components/tools/PostToolUpsell.tsx`, `app/(pseo)/_components/pseo/templates/InteractiveToolPageTemplate.tsx`, `shared/analytics/types.ts` (or `@server/analytics/types` event union), `app/api/analytics/event/route.ts`, `tests/unit/seo/interactive-tool-upsell.unit.spec.tsx`, `tests/unit/seo/tool-page-ctas.unit.spec.tsx`.
**Implementation:**

1. Register `post_tool_upsell_shown` in analytics event types and `app/api/analytics/event/route.ts`.
2. Update `PostToolUpsell.tsx` to fire `post_tool_upsell_shown` once per result, tailor copy by `toolId` + `hasDownloaded` state, and ensure `analytics.track('post_tool_upsell_clicked', ...)` fires reliably even if IndexedDB handoff throws.
3. Update `InteractiveTool.tsx` to track `hasDownloaded` and render `PostToolUpsell` inline beside/right below the action controls so users see it immediately upon processing and downloading; pass `toolId="background-remover"` and cap preview height (`max-h-72 sm:max-h-80`) in `BackgroundRemover.tsx`.
4. Replace the legacy untracked `PostToolCTA` `<a href="/?signup=1">` in `InteractiveToolPageTemplate.tsx` with a tracked CTA (`placement: 'below_tool'`) so no clicks bypass GA4 telemetry and avoid competing banners.

- [x] Free-tool upsell placement, tracked CTA unification, and `post_tool_upsell_shown`/`clicked` telemetry pass component tests — proof: `npx vitest run tests/unit/seo/interactive-tool-upsell.unit.spec.tsx tests/unit/seo/tool-page-ctas.unit.spec.tsx` — covers AC-2.

#### Phase 3: SEO Test Suite Calendar-Stability & Static Sitemap Hygiene

**Status:** DONE (local)
**Files:** `tests/unit/seo/pseo-noindex.unit.spec.ts`, `tests/unit/seo/locale-sitemap-handler.unit.spec.ts`, `app/sitemap-static.xml/route.ts`, `tests/unit/seo/sitemap-static.unit.spec.ts` (new), `docs/SEO/maintenance/seo-changes-backlog.md`.
**Implementation:**

1. Replace expired `'2026-08-25'` fixture dates in `tests/unit/seo/pseo-noindex.unit.spec.ts` and `tests/unit/seo/locale-sitemap-handler.unit.spec.ts` with relative recent dates inside `GRACE_PERIOD_DAYS` so synthetic-slug tests are calendar-independent.
2. Replace `new Date().toISOString()` in `app/sitemap-static.xml/route.ts` with a deterministic `STATIC_SITEMAP_LASTMOD` constant and cover it in `tests/unit/seo/sitemap-static.unit.spec.ts`.
3. Append the implementation entry to `docs/SEO/maintenance/seo-changes-backlog.md` and verify the full SEO unit suite and `yarn verify`.

- [x] SEO unit suite passes 100%, static sitemap `lastmod` is deterministic, and `yarn verify` is green — proof: `npx vitest run tests/unit/seo/ && yarn verify` — covers AC-3, AC-4.
