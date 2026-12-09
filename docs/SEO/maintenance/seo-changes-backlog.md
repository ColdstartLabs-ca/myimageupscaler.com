# SEO Changes Backlog

Purpose: keep a concise operational trail of SEO changes so future audits can connect ranking, indexing, CTR, and attribution movement to actual site changes.

Maintenance rules:

- Add an entry every time SEO-facing code, metadata, content, sitemap, schema, canonical, hreflang, robots, redirects, IndexNow, GSC, GA4 attribution, pSEO data, or blog SEO changes.
- Keep entries short: what changed, why, files/surfaces touched, validation, and follow-up.
- Keep the last ~3 weeks in full detail. Roll older entries into one monthly rollup (newest month first) when the file passes ~80 KB. See the `seo-changes-backlog` skill for the rollup recipe.
- Full pre-rollup detail for 2026-05 → 2026-10-19 stays in git: `git show 3bdb8f1e:docs/SEO/maintenance/seo-changes-backlog.md`.
- Link related reports, PRDs, or follow-up backlog files instead of pasting long analysis.

## 2026-12-07

### Blog growth — resolution guide now links directly to the canonical print workflow

- **State/selection:** Read current backlogs/changelog, both prior cron outputs, affected history, manifest and turnaround locks. Dec 3 revamps/pruning are inside lag; Topaz's already-recorded Dec 7 FLAT is not permission to restart its ladder, TikTok remains confounded until its Dec 11 diagnostic, format guide locked until Dec 18, and new-post freeze remains active. Chose a narrow contextual link from the mature manual `image-resolution-guide-everything-you-need-to-know` (manifest KEEP; outside the 41 protected Outrank winners; last API edit Oct 12). No winner or destination rewrite, experiment reset, new page or pruning wave.
- **Evidence:** Fresh final GSC Nov 7–Dec 4 versus Oct 10–Nov 6, complete/no failed requests, visible-query click coverage 53.64%; named non-brand 1,707→1,667, brand 156→108, privacy-hidden/unclassified 1,844→1,534. Focused exact-page requests recover the source omitted from the top-pages shortlist: **0→3 clicks / 339→412 impressions**, current position 15.21; print owner **25→12 / 1,636→1,088**, current 9.88. GA4 organic pagePath Nov 9–Dec 6 versus Oct 12–Nov 8: source **13→25 sessions**, target **32→28**; key events are not signup counts. Both URL Inspections report Submitted and indexed/allowed/successful/matching canonicals (source Nov 30, target Nov 29 crawls); public pages 200/self-canonical/index-follow. Source previously had no contextual print-owner link.
- **Action/live proof:** Added one sentence after the unchanged print-size table: `Use the [300 DPI print preparation guide](/blog/upscale-image-for-print-300-dpi-guide) to check pixel dimensions, upscale if needed, and review the export before printing.` PATCH/authenticated GET **2026-12-07T17:37:15.733Z**, body SHA256 `8bde34a196dd57008bf26cc4a190e154e5789b073213fb56185dcf4e64212182`; only content/updated_at changed. Removing that sentence reproduces exact prior body `9d6cf8e62605ba5493dab549f5622a039ae158197c7b97879dd7aed95c096fe5`. Ordinary public GET **17:37:35.300Z** confirms **0→1 followed contextual link inside rendered article/prose**, HTTP 200/one self-canonical/index-follow. Title/H1/meta/free-offer/CTAs/media and destination unchanged. Fresh `backups/backup_2026-12-07_10-35-08.{schema,data}.sql.gz` passed extraction/byte comparison, `yarn db:backups` and `gzip -t` before PATCH; older backups retained. This ships a discoverable navigation path, not proven traffic lift or isolated link causation.
- **Verification/commit/deployment:** Guarded/idempotent helper `scripts/seo/resolution-print-internal-link.cjs` and six tests in `tests/unit/seo/resolution-print-internal-link.unit.spec.ts`, commit **`918e9d39`**. RED→GREEN for missing helper and stale completed indexing state; focused **16/16 tests**, full SEO **1,998/1,998 tests (182 files)** and final **`yarn verify` pass** (0 lint errors/1,832 existing warnings). Aggregate `yarn test`: **228 API pass / 32 skip**, then **300-second E2E timeout (exit 124)**; not full-suite green. Content already public via blog API; no git push, Worker deploy or extra purge. Canonical blog changelog updated and existing source indexing row reopened in place, without duplicating or re-requesting the destination. GSC browser reaches unauthenticated about page; no UI Request indexing claimed. Pre-existing dirty code/ledger/backlog changes remain uncommitted by this run.
- **Exact next trigger:** **Dec 10, 2026**, inspect source for a successful post-write crawl or accepted UI request; resolve that same row only with qualifying evidence. Observe **Dec 8–21**, conservative final-data review **Dec 25**: compare source organic sessions and owner query/page clicks with prior equal windows; investigate ≥30% click loss only with demand/rank and low-volume checks. Target readback is observational amid the Dec 3 turnaround, not a causal experiment; existing Dec 11/18 gates remain unchanged. No repeat PATCH inside this window.

### Three Kings — Topaz rung 3 closes FLAT; no eligible production write

- **Control plane:** refreshed final-only GSC **Aug 6–Dec 3**, 120 unique site dates/all 12 ledger series, three-day holdback plus current-day exclusion. Canonical check **0 EDIT_NOW / 0 REGRESSION / 0 HOLD / 7 GATED / 1 STOP / 4 VERDICT / 0 NO_DATA**. Recorded Topaz's Nov 20–Dec 3 rung-3 outcome **FLAT**: pre Nov 5–18 **40 clicks / 5,134 impressions / pos 6.2458** → post **40 / 5,241 / 7.6140**; rest-of-site ratio **0.954436**, adjusted **1.047739**, impressions **+2.08%**, position **+1.37**. No loss/revert or restart of a completed ladder. Original Nov 16 DB date, Nov 19 exposure, exact prior body, rung and backup evidence retained. TikTok remains confounded/GATED; no judgment, rollback or automatic rebaseline.
- **Live proof/safety:** authenticated GETs for all 11 ledger blogs and all six pending blogs; **18/18** ordinary public URLs return 200/one self-canonical/index-follow. Seven latest recorded field hashes match, TikTok's separately recorded overwritten title/description/body remain unchanged, and all rendered openings/evidence modules match (the poster CTA marker is deliberately rendered as a component, not literal Markdown). Topaz content hash remains `a9fa46705fe9ea9c4c7c9c4301ab1b76f1bddead8b30149d6eedd685c6df199b`, API updated_at Nov 16; successful GSC crawl **Dec 6 11:36:30Z**. No production PATCH/revert, backup required, deployment, purge or unrelated product change.
- **Indexing:** `best-batch-photo-editing-software` existing row **API-resolved**, not a manual request: successful crawl **2026-12-03T21:43:10Z** follows exact API write **2026-12-03T20:10:54.285732Z**, Submitted and indexed/allowed/successful/matching canonicals. Queue **6→5 pending / 159 unique URLs**, no duplicate rows. Other pending URLs' crawls predate their writes, including unchanged format-guide crawl Nov 26; retain pending and direct followed print link. Native browser timed out twice despite healthy CLI connectivity; no fallback bypass, new request or retroactive Dec 3 UI-confirmation claim.
- **Verification/persistence:** two new state assertions RED→GREEN; **1,992/1,992 SEO tests (181 files)** and **`yarn verify` pass** (0 lint errors / 1,832 warnings). Historical Topaz quarantine test now permits a later fully measured outcome while preserving its dates/rung/backup, rather than demanding null forever. Aggregate **`yarn test`: 228 API pass / 32 skip, then 300-second E2E timeout (exit 124)**; no full-suite-green claim. Ledger, blog changelog and unique indexing rows updated locally; unrelated dirty files preserved, no push/deploy.
- **Next:** crawl/browser follow-up **Dec 10, 2026**; TikTok **Dec 11 observational diagnostic only**, explicit rebaseline required before ladder resumption; format-link effect and marketing turnaround stop-loss remain **Dec 18**. No current permission to advance any rung.

## 2026-12-03

### Mobile PageSpeed — server-render creator cards and simplify the phone backdrop

- **Local change:** Render the creator cards once on the server with lazy images and their existing signup button. Removing the entrance animation avoids 41 KB of compressed JavaScript during the mobile load. Keep the homepage glow static on phones and animated on desktop. Reserve the translated navbar signup button's width while auth loads so the language selector stays in place.
- **Validation:** Passed the production build, `yarn verify`, 82 focused unit tests, and five homepage browser tests. The navbar test reproduced a 118 px shift before the fix and confirms the selector stays in place afterward. Checked the hero comparison and both signup buttons at 360, 412, and 1280 px on the hosted preview.
- **Preview:** Two distinct Google PSI mobile reports scored 92 (LCP 2.6–3.1 s, CLS 0–0.016). Chrome DevTools at 412 px reported CLS 0.00. The preview serves the production CDN image variants via a preview-only proxy because `workers.dev` reserves the original image path. Latest live mobile PSI also scored 92 twice. Earlier live runs ranged from 75 to 95.

### Marketing turnaround — GSC indexing requests for the revamps (browser, 2026-12-03)

- **Done in the GSC UI (domain property, URL Inspection → Request indexing, "Indexing requested" confirmed):** `4-k-picture-resolution`, `upscale-logo`, `pictures-with-300-dpi`, `lightroom-super-resolution`, `increase-dpi-in-photoshop`, `etsy-pictures-size`, `how-to-enlarge-photo-without-losing-quality`, `image-size-for-web`, `how-to-digitize-photos`, `how-to-fix-blurry-photos-on-android` (10). `lightroom-super-resolution` was "Crawled - currently not indexed" before the request.
- **Not done:** Google's daily request quota ran out on the 12th attempt. Open: `how-to-enlarge-photos-for-printing`, `jpg-vs-png-quality`, `image-out-of-focus`, `topaz-denoise-ai`, plus a resubmit of `best-batch-photo-editing-software` (confirmation dialog not seen). The quota error was not bypassed. Tracked in `gsc-request-indexing-backlog.md`.
- **Readback:** the 7-day GSC check of the revamped posts is due Dec 10 (clicks, impressions, indexed state); the Dec 18 gate covers Waves 1+2.

### Mobile PageSpeed — homepage payload trim + hero credit-line CLS fix

- **What (live, `e1e6f0b2` via `fac9fdc8`):** server-only i18n namespaces (`interactive-tools`, `privacy`, `terms`) no longer ship in `NextIntlClientProvider` (homepage HTML 64.5 → 42 KB compressed); unused DM Sans font + its 37 KB preload removed (it never rendered: Tailwind asks for `DM Sans`, next/font registers `dmSans`).
- **What (`e76d531d`, layout only, no copy change):** hero credit subtext gets `min-h-8` on phones. The pre-geo text ("Free credits on signup • …") wraps to 2 lines at 412 px and the resolved one ("5 free credits • …") to 1, so the hero copy jumped 16 px (CLS ~0.1 in DevTools + some PSI runs). Free-offer copy untouched.
- **Validation:** perf-preview A/B, 5 mobile PSI runs each: 78 → 92 median (LCP 4.09 → 3.30 s). DevTools: both subtext variants 32 px in all 7 locales at 412 px (de at 360 px still 48 → 32).
- **Follow-up (Dec 10):** 7-day readback of homepage signups/clicks (hero-edit rule) and CrUX mobile CLS/LCP.

### Marketing turnaround — Wave 2 prune shipped early (owner call)

- **What:** 32 one-to-two-click posts 301 (plain + locale) to 6 live owners + `/tools/remove-bg`; 28 two-to-nine-click, zero-conversion posts `noindex, follow` and out of sitemaps/lists. Source: PRD Section 5.3/5.4 Wave 2 rows → `shared/constants/blog-turnaround-waves.json` (now 58 redirects / 51 noindex). All 60 slugs verified `published` on prod; 0 overlap with the 41 winners, the locked format guide or the Nov 21 consolidation; 0 redirect chains. Config-only: no post bodies edited (guardrail 4).
- **Why early:** João decided on Dec 3 to skip the Dec 18 gate for Wave 2 (~160 clicks/180d, 0 conversions at stake). Trade-off: the Dec 18 stop-loss now reads Waves 1+2 together.
- **Tests:** `blog-turnaround-waves.unit.spec.ts` red→green on the new counts; `blog-indexation-report` drops 8 now-blocked baseline slugs (19 → 11). Related suites 2,088/2,088 pass; `yarn verify` exit 0.
- **Gates (durable):** user timers `miu-turnaround-dec18` / `miu-turnaround-jan02` run headless Claude with prompts in `~/.config/miu-turnaround/` and ping João with the result. Rollback = remove the Wave 2 entries from the JSON and redeploy.

### Marketing turnaround — Wave B revamps (7 unlocked posts), gates scheduled, Shorts clips

- **Wave B (prod API PATCH 2026-12-03 ~20:36–20:41Z):** `4-k-picture-resolution`, `lightroom-super-resolution` → Technical/Comparisons; `image-out-of-focus`, `upscale-logo`, `pictures-with-300-dpi`, `increase-dpi-in-photoshop`, `etsy-pictures-size` → Guides. 1,119–1,388 words each, answer-first tables + FAQ, own hero + alt, 0 `cdnimg.co`/YouTube/"10 free credits". Facts sourced from CTA/ITU (4K), Library of Congress (DPI), Adobe Help (Super Resolution 2× linear → `-Enhanced.dng`; Resample/Preserve Details 2.0) and Etsy Help (listing ≥2000 px, first photo ≥635 px, digital downloads 5 × 20 MB); unverifiable Etsy claims (photo count, 4:3) left out. Real panels only: bicubic (Catrom) vs MIU on PD/CC0 inputs, never Lightroom/Photoshop output. Pre-edit JSON in `backups/turnaround-2026-12-03/`. ⚠️ Blog API caps `seo_title` at 60 chars (Section 6 says 70).
- **Still locked:** `best-high-resolution-image-format` (Wave B row 9) until the **Dec 18** readback.
- **Gates scheduled:** session cron Dec 18 09:17 (stop-loss → Wave 2 + locked revamp + deploy) and Jan 2 09:23 (Wave 3); durable user timers `miu-turnaround-dec18/jan02.timer` ping João if the session is gone.
- **G4-2 assets:** 3 vertical 12 s before/after clips (real MIU outputs, labelled) in `~/Downloads/miu-turnaround-2026-12/shorts/` for João to post.
- **P0-1:** Outrank dashboard already shows MyImageUpscaler "Pausing 24.12.2026" and ConvertBankToExcel "Paused"; the account subscription spans both sites, so the cancel stays João's billing call.

### Marketing turnaround PRD — Phase 0 + Wave 0/1 prune + Wave A revamps (Outrank shutdown)

- **PRD:** `docs/PRDs/seo/marketing-turnaround-2026-12-outrank-and-growth.md`. Pre-write backup `backups/backup_2026-12-03_12-54-57.{schema,data}.sql.gz` (both `gzip -t` OK); per-post pre-edit JSON in `backups/turnaround-2026-12-03/` (git-ignored).
- **P0-2 Outrank ingestion removed (commit `4a677f21`):** `/api/webhooks/outrank`, its schema, `workers/outrank-proxy`, `OUTRANK_WEBHOOK_SECRET` (env schema, secret upload, allowlist) and the proxy deploy step deleted. `tests/unit/outrank-webhook.unit.spec.ts` now asserts the decommission (red→green).
- **P0-3 `/blog/how-to-clear-up-a-photo` (winner, single allowed edit):** body, description, `seo_title`, `seo_description` restored from `backup_2026-11-30_10-34-11` (Nov 23 version). Removed the Dec 3 00:39 Outrank `veo3ai.io` link and fabricated "How I Tested" section; the 3 false "10 free credits" lines reworded to "free starter credits" (free framing kept). Canonical owner link to `/blog/best-app-for-unblurring-photos` kept (×1). Public GET 200, injected content 0.
- **P0-4 Wave 0 + draft:** draft `sample-article-title-for-testing` deleted (API GET 404). Wave 0 (`credit-based-pricing`, `anime-wallpapers-high-quality`, `business-photo-ideas`) noindexed via `shared/constants/blog-turnaround-waves.json`.
- **Wave 1 prune (same commit):** 26 zero-click/new cannibals 301 (plain + locale) to live owners; 20 zero/one-click off-topic posts noindex + removed from sitemaps/lists. All 49 slugs verified `published` in the fresh backup; 0 overlap with the 41 protected winners, locked posts or the Nov 21 consolidation; 0 redirect chains (`tests/unit/seo/blog-turnaround-waves.unit.spec.ts`). Rollback = revert the JSON file entries.
- **P0-5:** `scripts/seo/check-cdnimg-uptime.mjs` + user systemd timer `miu-cdnimg-check.timer` (Mon 10:00, pings João on failure). Baseline Dec 3: 247 posts, 909 `cdnimg.co` images, 0 down (retry absorbs sporadic cdnimg 500s).
- **G2-2 `/tools/*` upsell gate (GA4, Nov 28–Dec 3):** `post_tool_upsell_clicked` 7 / `interactive_tool_processed` 84 = **8.3%** (target ≥3–5%), `/tools/*` landing `sign_up` 2. Small sample; recheck Dec 12.
- **G2-1:** not built. `server/services/email-lifecycle.service.ts` already sends `signup-no-upload-2h/24h/3d-blog`, `first-result-followup`, `blog-education-*` and winback emails under a 1-per-7-days lifecycle-education cap; a second Day 0/2/5 sequence would collide with that cap.
- **Stop-loss:** first 14-day check **Dec 18** (protected 41-winner cohort + sitewide non-brand clicks must not drop >10%). Wave 2 waits for that gate.
- **Wave A revamps (8 posts, prod API PATCH 2026-12-03 ~20:05–20:35Z):** `topaz-denoise-ai`, `best-batch-photo-editing-software` → Comparisons; `jpg-vs-png-quality`, `image-size-for-web` → Technical; `how-to-enlarge-photo-without-losing-quality`, `how-to-enlarge-photos-for-printing`, `how-to-digitize-photos`, `how-to-fix-blurry-photos-on-android` → Guides. Each cut from 2.4–3.6k to **1,073–1,360 words**, answer-first table + FAQ, all `cdnimg.co` images and YouTube iframes removed, own Muse Image hero + `featured_image_alt`, competitor/market-report links stripped (1–3 verified authority links kept), internal links checked against both block lists, "10 free credits" → "free starter credits". Real proofs only: MIU Replicate runs (real-esrgan 4×, gfpgan 2×) on public-domain Commons photos with the degradation stated in captions; no competitor output shown. Total image spend ≈ $0.25. ⚠️ Batch/print "export UI" screenshots are logged-out public pages (logged-in capture needs a prod test account).
- **Deploy:** `yarn deploy --skip-tests --skip-i18n` from local master `4a677f21` (935 s; gates + checkout smoke pass). Pre-deploy: full `vitest run` **587 files / 7,735 tests pass**, `yarn verify` 0 errors. Post-deploy: `/api/webhooks/outrank` 404; Wave 1 slugs 308 to owners (plain + `/de/`); Wave 0/1 noindex slugs `noindex, follow`; winners `index, follow`; `/sitemap-blog.xml` **248 → 199** URLs. Cloudflare secret `OUTRANK_WEBHOOK_SECRET` and worker `myimageupscaler-outrank-proxy` deleted; GCloud `myimageupscaler-api-prod` **v35** drops the line (v34 = rollback).
- **Next:** request indexing for the 8 Wave A URLs (indexing backlog); Dec 7 cdnimg timer; **Dec 18 stop-loss** before Wave 2; Wave B after Dec 18; João-only items (Outrank billing cancel, disavow, outreach, Reddit/Shorts/creators, Bing Ads) listed in the PRD execution log.

### Three Kings — no eligible write; format-guide crawl follow-up remains pending

- **Control plane:** refreshed final-only GSC **Aug 2–Nov 29**, three-day holdback/excluded current day, 120 unique site dates/all 12 ledger URLs. Canonical ledger check: **0 EDIT_NOW / 0 REGRESSION / 1 HOLD / 6 GATED / 1 STOP / 4 VERDICT / 0 NO_DATA**; no new experiment outcomes, rung advances or completed-ladder restarts. Demand-shift/healthy-CTR/position-band/STOP/confounded gates respected. No production write/revert, deployment or purge; no fresh backup required. Ledger and blog changelog unchanged.
- **Readback/indexing:** authenticated GETs for all 11 ledger blogs plus the format guide; ordinary public GETs for all 12 ledger URLs plus that guide are **13/13 HTTP 200/self-canonical/index-follow**. Seven recorded latest field hashes match; TikTok's separately recorded confounded title/description/body are unchanged. Topaz body remains `a9fa46705fe9ea9c4c7c9c4301ab1b76f1bddead8b30149d6eedd685c6df199b`, updated_at Nov 16, and normal rendered article exposes its full opening/evidence/refund module. Fresh URL Inspection: Topaz successful crawl **Nov 29 17:43:50Z**, TikTok **Dec 2 10:16:49Z**, both Submitted and indexed/allowed/matching canonicals. Format-guide API body/hash/timestamp and direct followed print link remain correct, but crawl **Nov 26 10:14:36Z** still predates its Nov 30 write. Updated its existing pending row in place, **1 pending / 147 unique rows**, no duplicates or new request/API-resolution. Native browser preflight timed out twice despite CLI connectivity; no fallback bypass.
- **Verification/next:** pending-state evidence assertions RED→GREEN; **1,970/1,970 SEO tests (179 files)** and **`yarn verify` pass** (0 lint errors/1,836 warnings). Required aggregate `yarn test`: **228 API pass / 32 skip**, then **300-second E2E timeout (exit 124)**; auth network-error test failed its first attempt and passed retry, full E2E/aggregate green not claimed. Scoped diff check passes; unrelated Reddit work preserved. **Next eligible final-data review Dec 7, 2026 (Topaz Nov 20–Dec 3)**; TikTok **Dec 11 observational-only**, explicit rebaseline required before ladder resumption. Format crawl follow-up Dec 7; format effect review Dec 18. Repository-only maintenance; no push/deploy.

### GSC-safe code fixes: blog FAQ template, Quick Verdict copy, real freshness dates, sitemap lastmod, IndexNow on publish

- **FAQ template (`lib/blog/blog-faq.ts`, `app/[locale]/blog/[slug]/page.tsx`):** extraction now owns H3/H4 and line-opening bold (`**Question?**` / `**Question?** Answer`) questions under a FAQ H2, `hasFaqSection` suppresses the generated fallback section so a post never renders two FAQ blocks, and a body FAQ with no extractable Q&A emits no FAQPage at all (Google's "visibly rendered" rule). `cleanTopicFromTitle` strips `[2026]`/`(2026)`/`[]`/`()`/em-en dashes and dangling punctuation, so generated questions no longer read `… online [] —?`.
- **Quick Verdict:** `lib/blog/blog-post-meta.ts#getQuickVerdict` returns a category/workflow takeaway instead of pasting `post.description`; the `Quick Verdict` block, `BlogSectionHeader` and all conversion copy are unchanged.
- **Freshness:** `getPostsFromDatabase()` selects `updated_at` and exposes optional `IBlogPostMeta.updatedAt` (static posts omit it). `getPostModifiedDate` feeds `BlogPosting.dateModified` and OG `modifiedTime` only when the edit is a valid ISO timestamp strictly newer than the publish date; the hero shows `Updated <date>` only when the edit is at least one calendar day later, so untouched posts never repeat the date.
- **Sitemap lastmod:** removed the per-request `new Date().toISOString()`. `sitemap.xml` index entries omit `<lastmod>` (optional in Sitemaps 0.9); blog posts use `updatedAt || date` and the `/blog` listing uses the newest post date; 9 category hubs use `getMostRecentLastUpdated(pages)`; `sitemap-ai-photo-editor.xml`, `sitemap-generator` fallbacks and `locale-sitemap-handler` use `SITEMAP_FALLBACK_LASTMOD` / `AI_PHOTO_EDITOR_SITEMAP_LASTMOD` (`2026-11-28T00:00:00.000Z`, bump when hub copy changes). `<loc>` set, sitemap filenames/count (46 total / 27 localized), hreflang, canonicals and noindex eligibility are untouched.
- **IndexNow:** `lib/blog/notify-blog-indexnow.ts` submits `https://{PRIMARY_DOMAIN}/blog/{slug}` only for `status === 'published'` slugs that are neither in `BLOCKED_BLOG_SLUGS` nor noindex, and swallows failures. Called after `revalidateBlogPaths` in `PATCH /api/blog/posts/[slug]` (published only) and `POST …/publish`.
- **Verification:** RED→GREEN specs `tests/unit/seo/{blog-faq-topic-cleaning,blog-faq-duplicate-suppression,blog-faq-schema,blog-fallback-faq,blog-quick-verdict,blog-freshness,blog-post-hero-updated,blog-indexnow-notify,sitemap-lastmod}`. Full `tests/unit/seo/` 179 files / 1,968 tests pass; `yarn verify` exit 0 (0 lint errors). Repository-only: no DB write, no commit, no push, no deploy.
- **Follow-up (post-deploy):** watch GSC/Bing sitemap processing for `sitemap.xml` after the `<lastmod>` removal and confirm the next real blog PATCH/publish appears in Bing Webmaster IndexNow submissions. Bump `SITEMAP_FALLBACK_LASTMOD` / `AI_PHOTO_EDITOR_SITEMAP_LASTMOD` in the same change as any hub copy edit.

## 2026-11-30

### Blog growth — canonical print-support link repaired and verified live

- **State/selection:** Read both prior cron outputs, current backlogs/changelog, manifest and affected history. Nov 28 deploy `23bafca4` and accepted clear-photo indexing request supersede its old HOLD: do not repeat. Freeze active; Topaz **Dec 7**, confounded TikTok **Dec 11** retained. Chose the still-open Nov 23 format-guide link defect, not another snippet experiment or duplicate post.
- **Evidence:** Complete final GSC **Oct 31–Nov 27 vs Oct 3–30**, no failed requests, query click coverage **53.34%**: named non-brand **1,813→1,678**, brand **152→126**, privacy-hidden **1,928→1,578** clicks (unclassified). GA4 organic **Nov 2–29 vs Oct 5–Nov 1**, **4,349→3,891** sessions, not signups. `/blog/best-high-resolution-image-format` has **2 clicks / 1,955 impressions / pos 8.18**; print owner **14 / 1,063 / 6.96**. Their GA4 pagePath sessions **7→6 / 37→27**. Source unchanged since Sep 18/KEEP, no open experiment. Both URLs indexed/allowed/successful/matching canonicals; source crawl Nov 26, owner Nov 24.
- **Action/proof:** In the format guide, replace the single retired `/blog/best-file-type-for-printing-photos` **308** link-support sentence with a direct `/blog/upscale-image-for-print-300-dpi-guide` link and accurate pixel-dimension context. Only content/updated_at changed; metadata, CTAs, media and destination untouched. Fresh `backups/backup_2026-11-30_10-34-11.{schema,data}.sql.gz` passed test extraction/listing/`gzip -t`, older sets retained. PATCH/GET **2026-11-30T17:37:01.552252Z**, SHA256 `51f89430a0fc96c983df0f67d8536ee97b82d3dd4c77edfd192531959dd6c25c`; inverse sentence restores original `4dcf90024132723637e94769ec0335524bb939a6ff3389a048a07d9751f09be8`. First ordinary public GET **17:37:23.992933Z**: **200/self-canonical/index-follow, old body href 0/direct followed link 1**. One removed hop, no traffic-lift/global-cache claim.
- **Verification/state:** Helper + 4 RED→GREEN tests commit **`b7f1a613`** (`scripts/seo/format-print-canonical-link.cjs`, matching SEO spec); indexing-state guard also RED→GREEN. Canonical indexing row added once: **1 pending / 147 unique URLs**, prior completions unchanged; changelog updated. Browser has no signed-in GSC session; no request claimed. Final **1,850/1,850 SEO tests** and **`yarn verify` pass** (0 lint errors/1,835 existing warnings); scoped diff check clean (unrelated Reddit EOF warning left untouched). Aggregate `yarn test`: **228 API pass/32 skip**, then **300s timeout in E2E**, not full-suite green. No push/Worker deploy; API edit already public; unrelated Reddit log preserved. Nov 5–9 rolled up with raw Git anchor `88efc647`.
- **Exact next trigger:** **Dec 3, 2026**, inspect source for a successful post-write crawl; close only with qualifying crawl or accepted UI request. João may request indexing for the source now, never re-request the owner. Observe **Dec 1–14**, earliest final-data review **Dec 18**; investigate ≥30% click loss only after checking demand/rank and low-volume noise. Do not repeat this PATCH or reset other experiment windows.

## 2026-11-28

### PRD-TR-2026-11-04 — blog cache invalidation, tracked tool upsell, sitemap/test hygiene (deployed 2026-11-28)

- **Deploy (2026-11-28):** `yarn deploy --skip-tests --skip-i18n` from local master `7ba6e614`, worker `myimageupscaler` version `23bafca4`. Pre-deploy: `vitest related` on the 33 changed code files, 30 files / 451 tests pass. Deploy gates passed (health, anonymous HTML cache, webhook signature, checkout smoke). Post-deploy GETs: `/sitemap-static.xml` 200 with 15 × `2026-11-28` lastmod; `/blog/how-to-clear-up-a-photo` 200, self-canonical, owner link ×2, old `/why-are-my-photos-blurry` link ×0. Browser: `/tools/convert/png-to-jpg` shows "Converted — now sharpen it with AI" after a conversion. Purge smoke test: see below (PASS).
  **Blog purge smoke test (2026-11-28, post-deploy, PASS):** fresh `yarn db:backup` verified first (`backup_2026-11-28_18-38-37`, `gzip -t` ok). Test post `image-line-art` (published, no Three Kings experiment) had a public GET 200 served from a cache entry about 54 min old (`s-maxage=83161`), with no marker. PATCH 1 appended `_Last reviewed November 2026._` (200); the very next ordinary public GET already contained it. PATCH 2 restored the exact original body (200, body SHA256 match `efd23c8b…309`); the next public GET no longer had the marker. Net content change: none. Locale paths (`/de|es|fr/blog/…`) 301 to the canonical, so only the root path is cached. Note: the Cloudflare edge cache was warm for this colo only; other colos still rely on the tag purge and the 24h cap.
- **GSC (2026-11-28, post-deploy):** Request Indexing for `/blog/how-to-clear-up-a-photo` accepted (priority crawl queue). All 9 submitted sitemaps show Success (`sitemap.xml` 651 discovered). Mobile INP validation stays un-clicked until an INP code fix ships.

- **Blog cache:** `revalidateBlogPaths(slug)` is now async. It keeps the per-locale `revalidatePath` calls and also deletes `/<locale>/blog/<slug>` + `/blog/<slug>` from the OpenNext incremental cache (R2 + this colo's regional copy; non-fatal). `DELETE /api/blog/posts/[slug]` now revalidates; PATCH/publish/unpublish/Outrank `await` it. Blog post fallback `revalidate` **604800 → 86400**. `open-next.config.ts` wraps the regional cache `get()` so cacheInterceptor's `getTagsFromValue` deletes `x-next-cache-tags` from a copy, not from the entry being written to the per-colo cache. **Root cause of the `/blog/how-to-clear-up-a-photo` stale delivery is not proven:** in Node the regional `putToCache` reads tags before the interceptor's delete, so the aliasing is a hazard, not a reproduced miss. Other colos still depend on the tag purge, now capped at 24h.
- **Tool funnel:** `PostToolUpsell` emits `post_tool_upsell_shown` (new event, registered in `server/analytics/types.ts` + `/api/analytics/event`) once per result, tracks `post_tool_upsell_clicked` (now with `placement`) before the IndexedDB handoff, and navigates even if the handoff fails. Headline per tool id; post-download highlight "Downloaded — sharpen & upscale this result 4× with AI". BackgroundRemover passes `toolId="background-remover"` (**GA4 `tool` value changes from `remove-background`**) and caps previews at `max-h-72 sm:max-h-80`. The untracked `PostToolCTA` `<a href="/?signup=1">` on tool pages is replaced by a tracked `PostToolUpsell placement="below_tool"`. Free-offer copy kept.
- **Hygiene:** `sitemap-static.xml` `lastmod` is the constant `STATIC_SITEMAP_LASTMOD = 2026-11-28T00:00:00.000Z` (bump when static pages change). `pseo-noindex` / `locale-sitemap-handler` fixtures use a date 7 days before now, which restores the 5 failures noted on Nov 23.
- **Verification:** RED→GREEN specs `tests/unit/seo/{opennext-cache-config,blog-revalidation,interactive-tool-upsell,tool-page-ctas,sitemap-static}`. Full `tests/unit/seo/` 168 files / 1,845 tests pass. The page-level `below_tool` upsell keeps the neutral headline "Want it sharper and bigger?" because it renders before any upload. No deploy, purge, GSC or GA4 action.
- **Next trigger (João):** after deploy, PATCH one blog post and confirm the next ordinary GET shows the change (re-check `/blog/how-to-clear-up-a-photo`). After 7–14 days, read GA4 `post_tool_upsell_shown` / `post_tool_upsell_clicked` by `placement` and `/tools/*` `sign_up`.

### GA4 referral exclusions, GSC indexing requests, and sitemap/CWV check

- **GA4 unwanted referrals (`G-P0G0S658L5` Version 2 live):** Published `List unwanted referrals` with `Referral domain contains` matching `accounts.google.com` and `checkout.stripe.com` (`2026-11-28`), closing the `2026-11-22` GA4 referral follow-up (`accounts.google.com.*` omitted because `contains` already matches country variants).
- **GSC Request Indexing:** Submitted priority indexing requests in URL Inspection for `/tools/make-image-transparent`, `/alternatives/vs-iloveimg`, and `/alternatives/vs-adobe-express`; confirmed `/tools/image-cutout-tool` already recrawled `2026-11-24` post-deploy and updated `docs/SEO/maintenance/gsc-request-indexing-backlog.md`.
- **Sitemap & Mobile CWV check (read-only):** Verified `/sitemap-static.xml` warning-free in GSC (`Success`, 15 discovered pages). Mobile CWV shows `LCP > 4s` Passed (`0` URLs), `LCP > 2.5s` Started (`194` URLs), and **`INP > 200ms` Failed (`194` URLs)** — needs a dedicated future mobile INP code-fix lane.

## 2026-11-23

### Blog growth operator — direct canonical body link saved; public delivery still blocked

- **State/evidence:** read the newest two cron outputs (Nov 16/Nov 2), canonical backlogs/changelog, consolidation manifest and affected history. Today's TikTok overwrite quarantine supersedes the old Nov 27 gate: diagnostic review **Dec 11**, Topaz **Dec 7** unchanged; new-post freeze active. Fresh final GSC **Oct 24–Nov 20 vs Sep 26–Oct 23**, complete/zero failed requests/query click coverage **53.14%**: named non-brand 1,950→1,736 clicks, branded 171→128, privacy-hidden 1,990→1,644 (do not assign hidden clicks to either brand segment). GA4 Organic Search **Oct 26–Nov 22 vs Sep 28–Oct 25**, sessions **4,692→3,914**; not signup counts. No forced CTR rewrite or duplicate post.
- **Concrete action:** mature `/blog/how-to-clear-up-a-photo` (manifest KEEP; last API edit Apr 26) contains one body link to `/blog/why-are-my-photos-blurry`, now verified **308** to `/blog/best-app-for-unblurring-photos`. Source/owner are 200/self-canonical/index-follow, Submitted and indexed; final GSC source **13/2,167 clicks/impressions, pos 20.55**, owner **34/4,794, pos 9.87**; GA4 source **15→13**, owner **28→45** organic pagePath sessions. Replaced that one href with the existing destination, preserving anchor/prose/title/meta/CTAs/media and the guarded owner's content. Guarded/idempotent helper, 4 repair tests, strengthened historical/indexing-state tests and in-place queue reopening committed **`d8c22b8a`** (`scripts/seo/clear-photo-canonical-link.cjs`, `tests/unit/seo/{clear-photo-canonical-link,indexing-backlog-state}.unit.spec.ts`, indexing backlog).
- **Safety/readback:** fresh **`backups/backup_2026-11-23_10-35-21.{schema,data}.sql.gz`** exported/test-extracted, listed with `yarn db:backups` and passed `gzip -t` before PATCH at **2026-11-23T17:38:36.31237+00:00**. Authenticated GET exactly matches body **`74f48ab47d6508a2eef308d9e8b08a57479af698a1634543960449643118aafe`**; inverse href replacement reproduces prior **`ae09f72ddebfbf9ac9010fc7288164acc57ce3f9cf0b0c5a1af573e1fc81389e`**. Only content/updated_at changed. **Not live-complete:** four ordinary public GETs through **17:46:02.896Z** still expose old href (200/one self-canonical/index-follow). Source crawl **2026-11-19T01:31:43Z** predates write; owner healthy crawl **2026-11-21T21:21:35Z**. Do not call API success a removed public redirect or a traffic win; cause of stale delivery not established here.
- **Verification/backlogs:** repair and state guards RED→GREEN; **17/17 affected tests**, final **`yarn verify` pass** (0 lint errors / 1,839 existing warnings). Final full SEO **1,812 pass / same 5 pre-existing failures** in untouched `locale-sitemap-handler`/`pseo-noindex` suites, already reproduced on unchanged HEAD in today's earlier run. Aggregate `yarn test <affected path>` reached **300-second cap during Playwright Chromium installation before API/E2E results**; not full-suite green. Source indexing row updated in place retaining Oct 12 accepted request/Oct 19 inspection: **0→1 pending / 143 unique rows**; no new manual request. Blog changelog updated, no dated report. Nov 1–2 detail rolled up under raw Git anchor `4872d5fc` to keep this backlog bounded; historical open triggers retained. Unrelated Reddit work preserved; no push, Worker deploy or cache purge.
- **Exact next trigger:** **Nov 26, 2026**, check ordinary source HTML and successful post-write crawl. While old href persists: **HOLD measurement/indexing**, no repeat PATCH and no manual request for João. If still stale, pursue the already-open shared blog invalidation/delivery defect, not another content rewrite. Only after public exposure can the redirect-hop improvement be claimed and any 14-complete-day readback anchored. Other audit findings (format guide's consolidated-link hop; unblur owner's redirected self-link) remain unedited, not represented as fixed. Existing Topaz/TikTok gates and Nov 29 homepage/tool readback remain intact.

### Three Kings — TikTok overlapping overwrite quarantined; no production edit

- Final GSC **Jul 23–Nov 19**, 120 site days/all 12 ledger URLs, final-only/three-day holdback: **0 EDIT_NOW / 0 REGRESSION / 1 HOLD / 6 GATED / 1 STOP / 4 VERDICT / 0 NO_DATA**. No eligible content write, rollback or ladder restart; no new backup required.
- `/blog/tiktok-profile-picture-ideas`: API `updated_at` **2026-11-22T00:12:23.939533+00:00** and normal rendered HTML prove title/description/body replacement inside the Nov 10–23 window. Actor unproven. Preserve original Nov 9 rung 2/date/backup/prior values; mark measurement confounded, GATED. Checker now refuses contaminated judgments/rollback/next rung (four RED→GREEN guards). **Nov 27 isolated verdict canceled**; observe new copy Nov 24–Dec 7, diagnostic review **Dec 11**, explicit rebaseline before resuming. Ledger stores exact observed values/hashes.
- All 11 blog URLs return 200/self-canonical/index-follow; seven existing latest field hashes still match. Topaz API/body/module unchanged, successful post-write crawl **2026-11-19T20:01:39Z**; retain Nov 22 recorded request and **Dec 7** review. TikTok post-overwrite crawl **2026-11-23T10:41:38Z**, Submitted and indexed/allowed/matching canonicals. Updated existing rows/changelog, **0 pending / 143 unique rows**, no new request. No deploy/purge/product change.
- **Validation/safety:** **51/51 affected tests** and `yarn verify` pass (0 lint errors/1,839 warnings). Full SEO: **1,807 pass / 5 fail** in untouched `locale-sitemap-handler` and `pseo-noindex` suites; isolated rerun and a detached unchanged-HEAD worktree both reproduce the same five, source/test files match HEAD. Aggregate `yarn test` hit its 300-second cap during Playwright Chromium installation, before API/E2E results. `git diff --check` passes. Historical TikTok Nov 9 / Topaz Nov 16 schema/data archives are **absent at all four ledger paths**, despite earlier successful checks; historical verification records retained, not silently rewritten. Latest available `backups/backup_2026-11-21_22-46-31.{schema,data}.sql.gz` is listed and passes `gzip -t`; not a replacement for missing historical anchors or a fresh pre-write gate. No prior value guessed. Oct 26–29 detail rolled into October with raw Git anchor `16ae2100`. Repository-only changes; no push/deploy.

## 2026-11-22

### Traffic recovery rounds 1+2 deployed; indexing requested for 5 pages; two backlog URLs closed as noindex

Deployed from local `master` `14238994` at 2026-11-22 06:19 UTC (Worker version `e791abe8`), after rounds 1+2 (`cf3a5617`, `36df5e0b`) and two deploy-script fixes (`edb2505a`, `14238994`: chunked, rate-paced R2 cache upload).

- **Live-checked after deploy:** homepage FAQ shows the 2×/4×/8×, HEIC and regional free-credit answers; `/blog/windows-11-snap-layouts` and `/blog/4-k-youtube-to-mp-4` serve `noindex, follow`; a zero-click translated twin (`/de/alternatives/vs-gigapixel`) serves `noindex`; the tool pages render `gradient-cta`.
- **GSC manual indexing requested 2026-11-22 (5):** `format-scale/heic-upscale-8x`, `industry-insights/travel-tourism-enhancement`, `platform-format/canva-upscaler-bmp`, `use-cases/cartoon-image-upscaler`, `blog/topaz-labs-free-trial`.
- **Closed, not requested (2):** `platform-format/midjourney-upscaler-webp` and `platform-format/photoshop-upscaler-webp` carry `noindex: true` from the PRD-01 pruning; the GSC live test confirms "Excluded by 'noindex' tag". The old backlog entries were stale.
- **Follow-up (post-deploy):** In GSC, check the five requested URLs reach "URL is on Google" within about 7 days. Read signups and clicks for the homepage and tool pages 7 days after deploy (2026-11-29). Confirm GA4 `sign_up` and async-upscale events carry the visitor `client_id` (GA4 DebugView). Add `accounts.google.com` and `checkout.stripe.com` to GA4 unwanted referrals (needs the GA4 admin UI).

## 2026-11-21

### pSEO prune, hreflang twins, ImageObject, homepage deferral, publishing freeze (PRD-TR-2026-11-02/03)

- **Why:** Cut crawl spent on zero-click templates, stop hreflang pairs that point at noindex pages, give Image Search explicit image signals, and cut homepage hydration on mobile.
- **Changes:** 35 zero-click `platform-format` pages get `noindex` (row flag, sitemap + meta); `content/pseo-performance.json` refreshed to Aug 21–Nov 18; pSEO hreflang alternates keep only `shouldSubmit` locale twins; `ImageObject` JSON-LD on `/`, tool and scale pages with before/after images; `CreatorsSection` hydrates through `DeferredSection`; `blog-opportunities-publisher` freezes new posts until PRD-TR-2026-11-02 closes.
- **Files:** `app/seo/data/platform-format.json`, `content/pseo-performance.json`, `lib/seo/metadata-factory.ts`, `lib/seo/schema-generator.ts`, `app/[locale]/page.tsx`, `client/components/landing/DeferredCreatorsSection.tsx`, `.claude/skills/blog-opportunities-publisher/SKILL.md`.
- **Validation:** `platform-format-prune`, `hreflang-indexable-pairs` (red: `vs-topaz → fr`, `remove-bg → pt`), `homepage-performance`, `schema-generator` unit specs.
- **Follow-up:** After deploy, check GSC Page Indexing (`939` crawled-not-indexed baseline) at 30 and 60 days, and the CWV report from Dec 15.

### Blog contextual links to intent-owning tool pages

- **Why:** Route blog traffic to the tool or alternative page that owns the intent (PRD-TR-2026-11-02 AC-4) without editing Supabase blog content.
- **Changes:** New `getBlogContextualToolLinks` maps a post slug through an ordered rule list (background/transparent/cutout → remove-bg + make-image-transparent; adobe/photoshop → vs-adobe-express; image-upscaler-8x → ai-image-upscaler; upscale/resolution/enlarge → homepage), max 2 links, with 4 open experiment slugs excluded. Blog post page renders a server-only "Try it" box after the article body and before related posts.
- **Files:** `lib/seo/blog-tool-links.ts`, `app/[locale]/blog/[slug]/page.tsx`, `tests/unit/seo/internal-links-funnel.unit.spec.ts`.
- **Validation:** `tests/unit/seo/internal-links-funnel.unit.spec.ts` 10/10; full `tests/unit/seo/` 1,722/1,722 pass; `tsc --noEmit` clean.
- **Follow-up:** Read back outbound click and tool-page sessions from the 4 mapped blog clusters after 14 days.

### Index-bloat consolidation — 66 blog 301s, 14 noindex, list filtering

- **Why:** Execute the Phase 2 dispositions in the 2026-11-21 index-bloat manifest so duplicate-intent posts stop competing and zero-demand posts leave the index.
- **Changes:** Generated `shared/constants/blog-consolidation.json` from the manifest (reproducible with `node scripts/seo/audit-index-bloat.cjs --emit-consolidation`); appended plain and locale-prefixed 301s in `next.config.js`; unioned redirect and noindex slugs into `BLOCKED_BLOG_SLUGS`; noindexed the 14 consolidation slugs in blog post metadata (follow stays true); filtered blocked slugs from `getAllPublishedPosts` and `server/blog.getPostsBySlugs`, keeping single-post reads available.
- **Files:** `shared/constants/blog-consolidation.json`, `shared/constants/blocked-blog-slugs.ts`, `next.config.js`, `app/[locale]/blog/[slug]/page.tsx`, `server/services/blog.service.ts`, `server/blog.ts`, `scripts/seo/audit-index-bloat.cjs`, `scripts/seo/blog-indexation-report.ts`.
- **Validation:** new RED-first assertions for redirect parity, no chains, guarded targets, blocked sets, noindex helper and list filtering; `tests/unit/seo/` 1,710/1,710 pass; `tsc --noEmit` clean.
- **Follow-up:** After deploy, confirm 301 responses for the 66 sources and `noindex` on the 14 rendered posts in GSC URL Inspection.

### Translated pSEO twins need clicks to stay indexable; homepage FAQ states capabilities; tool CTAs

- **Why:** PRD-TR-2026-11-02 Phase 3 (zero-click translated templates) and PRD-TR-2026-11-03 Phase 2 (homepage capability clarity).
- **Changes:** `lib/seo/page-eligibility.ts` `hasDemand`: non-English twins need clicks > 0, not only impressions. This drops 30 zero-click `alternatives` twins (108 impressions total) from sitemaps, adds `noindex`, and removes them from hreflang. The homepage FAQ adds "What scale factors and file formats are supported?" and "Is there a free option?" in 7 locales (visible FAQ) and in the English FAQPage schema. Non-English homepages keep the pre-existing default FAQPage items (follow-up). Hero, H1 and CTAs are unchanged. Every tool widget shows the gradient AI-upscaler upsell after a result.
- **Files:** `lib/seo/page-eligibility.ts`, `client/components/pages/HomePageClient.tsx`, `locales/*/common.json`, `app/(pseo)/_components/tools/*`.
- **Validation:** `translated-zero-click-noindex`, `homepage-faq-capabilities`, `tool-page-ctas` (all red-first), plus the full `tests/unit/seo/` suite.
- **Follow-up (post-deploy):** In GSC, check that `/fr/alternatives/vs-canva` and `/it/alternatives/vs-imgupscaler` drop out of the localized sitemaps. Track the homepage FAQ rich result. Track `post_tool_upsell_clicked` by `tool`.

### Off-topic blog posts with 0 GA4 conversions leave the index

- **Why:** Phase 2 of the index-bloat PRD: off-topic posts that convert nothing should stop consuming crawl and index space.
- **Changes:** `audit-index-bloat.cjs` now reads `inputs/2026-11-21-index-bloat/ga4-blog-landing-90d.json`, adds `ga4Sessions90` and `ga4Conversions90` to every blog row, and noindexes off-topic posts with 0 GA4 conversions in 90 days, after the guarded rule and before the clicks KEEP rule. Regenerated the manifest and consolidation file (noindex 14 → 16).
- **Files:** `scripts/seo/audit-index-bloat.cjs`, `docs/SEO/reports/2026-11-21-index-bloat-manifest.json`, `shared/constants/blog-consolidation.json`, `tests/unit/seo/bloat-audit-manifest.unit.spec.ts`, `tests/unit/seo/blog-redirects-blocked-from-sitemap.unit.spec.ts`.
- **Validation:** new RED-first rule-order and real-slug assertions; 3 targeted SEO specs 50/50 pass; `tsc --noEmit` clean.
- **Follow-up:** After deploy, confirm `noindex` on `4-k-youtube-to-mp-4` and `windows-11-snap-layouts` in GSC URL Inspection.

### SERP snippet repair for 5 pSEO pages and plain-link llms.txt

- **Why:** Remove broken English and false promises from high-impression snippets, and align llms.txt with real product facts.
- **Changes:** Rewrote `vs-iloveimg` title to "AI Upscaling Compared (2026)"; made `vs-adobe-express` meta description and intro open with an at-a-glance limits summary (limited free features vs. free credits for AI detail recovery), keeping the "Adobe Express image upscaler" keyword; rewrote `make-image-transparent`, `remove-bg`, and `image-cutout-tool` titles/descriptions around verified free, no-signup, no-watermark, in-browser processing; added free/account and upload FAQs to `make-image-transparent` and `image-cutout-tool`; removed every `utm_source=chatgpt` suffix from `/llms.txt`, corrected the max scale to 8x (`MODEL_COSTS.MAX_SCALE_PREMIUM`), and added a "Free Tools (No Signup)" list.
- **Files:** `app/seo/data/alternatives.json`, `app/seo/data/tools.json`, `app/seo/data/interactive-tools.json`, `app/llms.txt/route.ts`.
- **Validation:** new RED-first assertions in `tests/unit/seo/llms-txt.unit.spec.ts` and `tests/unit/seo/pseo-alternatives-quality.unit.spec.ts`; full `tests/unit/seo/` suite 1,663/1,663 pass.
- **Follow-up:** Read back GSC CTR for the 5 URLs after 14 complete days.

### Squash `release/miu-recovery-20261101` onto `master` (local, awaiting deploy)

- **Why:** Reconciled and landed the remaining unshipped Nov 1 recovery commits on `master` alongside Nov 2–19 cache, sitemap, and `fetchPriority` work so the next production deploy ships all pending SEO, attribution, and static-caching fixes together.
- **Changes landed:**
  1. **Homepage King-3 subhead (`locales/en/common.json`):** English `heroSubtitle` `"Upscale images to 4K in seconds."` and `heroDescription` `"AI image upscaler that"` (title, H1, CTA, region-tiered free offer, and other locales unchanged; Oct 22–Nov 18 baseline for `image upscaler` on `/`: `416` clicks / `18,989` imp / `2.19%` CTR / pos `9.9`).
  2. **GA4 organic `sign_up` attribution & auth race hardening (`app/api/users/setup/route.ts`, `client/analytics/signup-conversion.ts`, `client/components/analytics/AnalyticsProvider.tsx`, `client/utils/account-setup.ts`, `shared/analytics/types.ts`):** `sanitizeGa4Params` strips `null`/`undefined`; `/api/users/setup` extracts verified JWT provider and new-account signal; browser emits `signup_completed` → GA4 `sign_up` once bound to account owner without delaying redirect.
  3. **Static pSEO/homepage caching (`app/(pseo)/**`, `app/[locale]/page.tsx`, `app/[locale]/blog/[slug]/page.tsx`, `open-next.config.ts`, `public/\_headers`):** `revalidate = false` on 29 static pSEO/homepage routes (`604800`on`/blog/[slug]`), `defaultLongLivedTtlSec: 2592000`in`open-next.config.ts`(preserving Nov 13 non-blocking DO queue & direct cache purge), immutable`Cache-Control`on`/\_next/static/\*`.
  4. **E2E guard (`tests/e2e/pseo-new-categories.e2e.spec.ts`, `tests/e2e/landing-page-seo.e2e.spec.ts`):** HTTP hub-link checks + King-3 hero/cache unit test coverage.
- **Follow-up (post-deploy):** Deploy `master` (also ships Nov 16 `6f9e1a46` LCP `fetchPriority="high"` + 2× navbar logo), confirm GA4 `sign_up` within 48h, run `node scripts/perf/psi-profile.mjs https://myimageupscaler.com/` (`LCP ≤ 2.5s`), manually request indexing for `/`, and read back `image upscaler` after 14 complete GSC days. See [2026-11-21 traffic recovery report](../reports/2026-11-21-traffic-recovery-report.md) and [traffic-recovery-2026-11 PRD suite](../../PRDs/seo/traffic-recovery-2026-11/README.md).

## 2026-11-19

### Three Kings — public-exposure blockers cleared; Photoshop post-repair crawl resolved

- **Final evidence/control plane:** refreshed live final GSC **Jul 19–Nov 15**, three-day holdback/excluded current day, 120 site days / all 12 ledger URLs. **0 EDIT_NOW / 0 REGRESSION / 2 HOLD / 4 GATED / 1 STOP / 5 VERDICT / 0 NO_DATA**; no new closed experiment outcome. No eligible content write or rollback; completed ladders remain closed. Text/tool healthy-CTR, best-ai position-band, restoration junk-position and pixelated STOP gates respected; TikTok window still open.
- **Public reconciliation, not another edit:** `https://myimageupscaler.com/blog/topaz-labs-free-trial` authenticated content SHA256 remains `a9fa46705fe9ea9c4c7c9c4301ab1b76f1bddead8b30149d6eedd685c6df199b`, API updated_at `2026-11-16T16:21:29.640128+00:00`; normal rendered article now exposes the direct answer/full official-source module/refund guidance outside scripts/RSC. Preserve Nov 16 dbEditDate, exact prior body, backup and rung 3; first confirmed exposure conservatively anchors date/lastEdit **Nov 19**, requiring **Nov 20–Dec 3** complete GSC days, earliest final-data verdict **2026-12-07**. `https://myimageupscaler.com/blog/photoshop-upscale-image` API hash remains `9d9b92103fc566f838b221d065ac527a30825f0e2212a762ad88d6a0fa0132d2`, updated_at `2026-11-16T17:37:03.466358+00:00`; all **5/5** first-screen method jumps now match real heading IDs, three old dead targets absent. Both normal URLs **200 / one self-canonical / index-follow**; no cache-buster, new PATCH, purge or deployment. This clears delivery, not proof of traffic lift or purge effectiveness/earlier exposure.
- **Indexing/sitemaps:** Photoshop existing row **API-resolved, not a manual request**, successful post-repair crawl **2026-11-19T12:24:21Z**, Submitted and indexed / fetch successful / indexing allowed / matching Google/user canonicals. Topaz remains pending because Nov 19 inspection's **2026-11-07T19:47:30Z** crawl predates the write. Native browser timed out twice despite successful CLI connectivity; no fallback bypass or manual request claimed. Existing rows updated in place, **8→7 unique pending / 143 unique checkbox rows**, Sep 4 Photoshop accepted-request history retained. Seven Nov 16 sitemap submissions now **7/7 downloaded, isPending: false, errors/warnings 0**; lastDownloaded Nov 16 17:48:06.924Z–17:48:12.800Z. Processing follow-up closed without resubmitting; no per-URL indexing inference.
- **Safety/verification/persistence:** no production write, so no fresh backup required or claimed. Original Topaz/Photoshop pairs `backups/backup_2026-11-16_{09-18-37,10-34-45}.{schema,data}.sql.gz` remain listed by `yarn db:backups` and all four pass `gzip -t`. Ledger, blog changelog, canonical indexing/SEO backlogs updated; four new exposure/state tests proved RED before reconciliation, then GREEN. **1,658/1,658 SEO unit tests** pass; `yarn verify` passes (TypeScript, ICU, schema, indexation, 17 cache-config tests; 0 lint errors / 1,832 existing warnings). Required aggregate `yarn test <affected paths>` passed **228 API tests / 32 skipped**, then reached the **300-second E2E cap (exit 124)**; full E2E/aggregate green is not claimed. Historical rollback dates and rung-2 LOSS wording retained in the existing Topaz indexing row; no tests weakened to force stale state. Scoped diff check passes. Repository-only bookkeeping, no push/deploy; unrelated changes preserved.
- **Next:** Topaz post-write crawl follow-up **Nov 23**; next eligible final-data experiment review **Nov 27, 2026** (TikTok Nov 10–23). Topaz verdict **Dec 7**, never from the unexposed Nov 16 DB date. No new rung before the respective full windows; no repeat indexing request without evidence.

## 2026-11-16

### Homepage mobile CWV — LCP fetch priority + navbar logo 2x candidate

- **Signal:** PSI mobile `https://myimageupscaler.com/` (2026-11-16): Performance 84, LCP 3.8s with **2,403ms resource load delay**; `lcp-discovery-insight` (no `fetchpriority`) and `image-size-responsive` (Best Practices 96) failing.
- **Root cause:** Next 16.0.11 `priority` only emits a preload link, it no longer sets `fetchpriority="high"` (`next/dist/shared/lib/get-img-props.js`). The hero "after" image therefore loaded at Low priority behind CSS/fonts/scripts. The mobile navbar `<picture>` served a single 100px compact candidate (91×32 CSS px at DPR 1.75) with no 2x.
- **Change:** `fetchPriority="high"` next to `priority` in `client/components/landing/HeroSection.tsx` and `client/components/blog/BlogFeaturedImage.tsx`; the hero "before" image stays preload-only so the LCP image wins. `client/components/navigation/NavBar.tsx` now serves `1x/2x` CDN candidates (compact 100/200, full 200/400) via `srcSet`.
- **Tests:** new `tests/unit/seo/mobile-psi-lcp-hints.unit.spec.ts` (RED 3 → GREEN); `tests/e2e/homepage-performance.e2e.spec.ts` asserts the fetchpriority preload/`<img>` and, at DPR 2, the 2x logo candidate (RED without the `srcSet` → GREEN 3/3); `tests/unit/blog/blog-featured-image.unit.spec.ts` extended. `yarn verify` passes.
- **Follow-up:** AC-5 is post-deploy — re-run `node scripts/perf/psi-profile.mjs https://myimageupscaler.com/` and confirm LCP ≤ 2.5s plus those two insights passing. Legacy-JS chunk `3794` is recorded won't-fix in `docs/PRDs/platform/homepage-mobile-pagespeed-fixes.md` (Next's own polyfill module).

### Blog growth operator — seven live sitemap resubmissions completed; Photoshop jump repair API-saved, public HOLD

- **Governing state/evidence:** read Nov 2/Oct 26 cron outputs, canonical backlogs/changelog, Nov 1 report and affected git history before acting. Today's newer Three Kings state (0 EDIT_NOW / 0 REGRESSION; Topaz public-exposure HOLD and TikTok Nov 27 gate) governs, not the old cron's pending counts/indexing advice. Fresh GSC Oct 17–Nov 13 vs Sep 19–Oct 16 is complete (zero failed requests; query click coverage 50.82%): named non-brand clicks 2,387→1,655, branded 176→133, privacy-hidden 2,176→1,730. GA4 Organic Search Oct 19–Nov 15 vs Sep 21–Oct 18 sessions 5,350→4,065; not signup counts. No forced CTR experiment or duplicate-intent post. Photoshop guide has 22→30 clicks / 4,558→6,956 impressions, position 6.86→6.29; GA4 27→37 organic sessions. Chosen class B is confirmed broken navigation, not an invented explanation of traffic loss.
- **Completed class E/live action:** reconciled the Nov 2 sitemap follow-up against all seven current sitemap GETs and eight page GETs. The three still-noindex URLs (`/compare/midjourney-vs-stable-diffusion`, `/es/alternatives/vs-imgupscaler`, `/fr/alternatives/vs-adobe-express`) are absent from `<loc>`. The five Adobe Express locales `es,pt,de,it,ja` are now 200/self-canonical/index-follow and remain correctly submitted; do not remove restored indexable pages using stale Nov 2 evidence. All actual localized category hubs and the indexable English owner remain. Submitted `/sitemap-compare.xml` and `/sitemap-alternatives-{es,pt,de,fr,it,ja}.xml`: **7/7 GSC PUT 204**, exact-target **7/7 GET 200**, `lastSubmitted` **17:48:04.920Z–17:48:06.134Z on Nov 16**, errors/warnings 0, `isPending: true`. Submission accepted, processing/indexing not proven; no URL Inspection Request indexing claimed. No robots or sitemap code changed in this run.
- **Class B/API action and blocker:** on `/blog/photoshop-upscale-image`, normal rendered HTML proves three of five first-screen jump links target nonexistent IDs. Changed only those Neural Filters/batch/print fragment destinations to existing headings, with visible labels/headings/all other text/metadata/media/CTAs unchanged. Fresh `yarn db:backup` pair `backups/backup_2026-11-16_10-34-45.{schema,data}.sql.gz` passed test extraction/byte comparison, `yarn db:backups` and `gzip -t` before PATCH 200 at **2026-11-16T17:37:03.466358+00:00**. Authenticated GET exactly matches body SHA256 `9d9b92103fc566f838b221d065ac527a30825f0e2212a762ad88d6a0fa0132d2`; prior hash `c8eff25b547c78fe2f3e5af8f54e75941f1d98e5b421a177555b63e4fb761d32`, reversible three-string mapping in `scripts/seo/photoshop-jump-links.cjs`. Only content/automatic reading_time (14→15 min)/updated_at differ. Matching API fragments against real unchanged public heading IDs gives **2/5→5/5 valid**, but **four normal public GETs still serve old targets** (200/one self-canonical/index-follow). Public repair is incomplete, not a live navigation or traffic win. No repeat PATCH/purge/deploy to force it; shared invalidation diagnosis remains open.
- **Tests/state/commit:** **1,651/1,651 SEO unit tests**, including five new guarded/idempotent/content-only repair tests, pass; `yarn verify` passes (0 lint errors / 1,832 existing warnings). Required aggregate `yarn test <affected path>` passes 228 API tests / 32 skipped, then reaches the 300-second E2E cap; full E2E green is not claimed. Change artifact/tests committed **`538a4738`**; the Sep 3 historical indexing guard now retains the accepted Sep 4 request while permitting only the evidence-backed Nov 16 public-HOLD reopening (RED after the state change, then GREEN), instead of forcing a stale checked box. Updated blog changelog plus both canonical backlogs, no dated report. Existing Photoshop row reopened once with public-HOLD gate and Sep 4 accepted-request history retained: **7→8 unique pending URLs, 143 unique rows**, no duplicates; no >10 queue alert. Unrelated dirty Reddit log preserved. Repository commits local-only; no push, deploy or runtime config change.
- **Exact next triggers:** **Nov 19, 2026** read the seven GSC sitemap records; investigate errors or pending processing rather than resubmitting blindly. Same date, check ordinary Photoshop and already-pending Topaz HTML before any further edit/indexing action; if still stale, fix/test the shared invalidation path and seek release authorization, not another content write. Photoshop indexing remains deferred until all five public jumps work; no new CTR-rung/measurement dates. Preserve TikTok's **Nov 27** final-data review. No traffic-lift claim.

### Three Kings — Topaz rung-3 saved; public HTML stale, measurement/indexing HOLD

- **Final evidence/verdicts:** live final GSC Jul 16–Nov 12, three-day holdback/excluded current day. Initial 1 EDIT_NOW / 0 REGRESSION / 1 HOLD / 4 GATED / 1 STOP / 5 VERDICT; final **0 EDIT_NOW / 0 REGRESSION / 2 HOLD / 4 GATED / 1 STOP / 5 VERDICT / 0 NO_DATA**, all 12 URLs. Newly closed outcomes: Oct 26 Topaz rollback **FLAT** (44→37 clicks/14d, adjusted 0.85), best-ai rollback **LOSS** (9→8, position +5.1), YouTube rollback **LOSS** (10→3, position +0.3), Oct 29 text description **FLAT** (7→7, adjusted 1.01). Rollback outcomes are diagnostic, never permission to reapply losing variants. Completed ladders remain closed; TikTok window remains open.
- **One eligible rung/API:** `https://myimageupscaler.com/blog/topaz-labs-free-trial`, rung 3 content-only direct answer and official Photo/Video/account/refund evidence table. Latest exact-canonical 14d windows 37/4,189→31/3,445 clicks/impressions, position 5.33→5.29, CTR 0.90%; no ≥40% stable-position demand collapse. Trial queries have one canonical owner (fragments excluded); preserve sibling video/denoise and free-comparison intent. Google SERP was a JS shell; no verified top-three/depth claim or broad expansion. All three linked primary-source docs fetched 200. Metadata, original remainder/CTAs/media/slug/status unchanged.
- **Safety/readback blocker:** fresh `backups/backup_2026-11-16_09-18-37.{schema,data}.sql.gz` exported through the Supabase CLI fallback, test-extracted/byte-compared, listed by `yarn db:backups`, and passed `gzip -t` before PATCH 200 at `2026-11-16T16:21:29.640128+00:00`. All older backup sets retained. GET verifies only content, automatic reading_time (13 min read), updated_at changed; SHA256 `a9fa46705fe9ea9c4c7c9c4301ab1b76f1bddead8b30149d6eedd685c6df199b`, exact previous body retained. **Normal public rendered article still serves old copy on three ordinary GETs**, 200 / one self-canonical / index-follow / cache HIT. Not live success: ledger `liveVerification.status=pending`, original DB date retained, measurement and indexing HOLD. No retry PATCH, cache-buster, site purge, deploy, new post or unrelated product change.
- **Canonical state/indexing:** ledger stores the four outcomes and reversible rung-3 anchor/backup/API hash. Blog changelog updated; existing Topaz row reopened in place as request-deferred, **6→7 unique pending URLs / 143 unique checkbox rows**. Nov 7 crawl predates this write. Fresh TikTok inspection confirms the already-recorded Nov 13 successful post-description crawl / Submitted and indexed / allowed / matching canonicals; row evidence clarified, no new request or measurement reset. Native browser timed out twice despite healthy CLI connectivity: no fallback bypass or manual request claimed. Historical tests now retain exact experiment dates/rollback records while allowing subsequent judged outcomes/rungs and evidence-backed API resolutions.
- **Verification/persistence:** payload and state tests RED→GREEN; **62/62 affected SEO tests and 1,646/1,646 full SEO unit tests pass**. `yarn verify` passes after final code changes (TypeScript, lint 0 errors / 1,832 existing warnings, ICU, schema, indexation, 17 cache-config tests). Required aggregate `yarn test <affected paths>` passed **228 API tests / 32 skipped**, then reached the **300-second cap in E2E**; full-suite/E2E green is not claimed. Final normal-HTML recheck still serves the old Topaz article; retain the explicit pending blocker. Scoped diff check passes; the pre-existing Reddit-log blank-EOF warning remains untouched and its SHA256 is identical to the start. Repository bookkeeping local-only, no push of unrelated commits. Older Oct 3–22 details consolidated below with raw recovery anchor `a9ed2715`.
- **Next:** reconcile Topaz normal rendered HTML **Nov 19, 2026**; after a match, preserve dbEditDate, anchor first confirmed exposure, require 14 complete post-exposure GSC days plus exporter holdback. No fixed Topaz verdict date before exposure. Next already-anchored final-data review **Nov 27, 2026** (TikTok Nov 10–23). Known Nov 13 blog-purge readback remains blocked by this real edit; no unrelated cache fix authorized here.

## November 2026 Rollup (Nov 1–13)

Nov 13 raw detail: `git show dec4197c:docs/SEO/maintenance/seo-changes-backlog.md` (last committed raw-detail anchor before this rollup).

- **Blog link/sitemap hygiene (Nov 13):** disabled prefetch for `/blog` breadcrumb/category/tag links after measuring 12 uncached RSC prefetches/view at 0.8–1.8s Worker time each; pagination now uses `getLocalizedPath('/blog', locale)` instead of an `/en/blog` redirect. Links remain crawlable. Sitemap HEAD audit found 315 × 200 / one 308 (`best-ai-image-quality-enhancer`→`best-ai-image-enhancer`); added that slug and `best-image-upscaling-tools-2026` to `BLOCKED_BLOG_SLUGS`. Guards: `blog-link-hygiene`, `blog-redirects-blocked-from-sitemap`.
- **Cache/LCP deployment (Nov 13):** GSC mobile 174 Poor-LCP URLs/group 4.5s; origin CrUX TTFB 3.3s/FCP 4.2s/LCP 4.4s. OpenNext STALE hits awaited `doQueue.send` RPC: measured 0.97s vs HIT 0.48s. Wrapper moves queue send into `ctx.waitUntil`; 500ms-stub proof 503–507ms→0–1ms. Tag-cache bypass/direct-purge wiring (`424d99fa`) retained lazy cross-region refresh; permission probe passed after owner-approved token change. Preview HIT A/B 30 URLs×5 rounds: TTFB p50 55→42ms, p75 66→51ms; tag calls 0.61→0/GET. Deployed `2dc88220` at 19:37Z (rollback `f9e50230`); warm production blog p50 70ms/p75 94ms/p90 133ms. **Do not generalize the preview tag-DO win to blogs:** real warm blog reads still measured ~2.6 tag calls/GET, cause unproven. Guard: `opennext-cache-config`.
- **Carried forward, not reverified by this rollup:** re-sample blog STALE/HIT latency and tag calls; field CWV review around **Dec 15**. The old blog-edit purge blocker is superseded by the **Nov 28** real-edit/restoration readback, not still awaiting the next edit. Later release entries govern deployment; no token/permission change authorized by this summary.

Raw Nov 5–9 detail: `git show 88efc647:docs/SEO/maintenance/seo-changes-backlog.md`. Nov 9 TikTok title rung judged **FLAT** (14→10 clicks/14d, adjusted 0.80208); description-only rung 2 replaced vague branding copy with eight PFP styles, live verified at `2026-11-09T16:19:55.531234+00:00`, description SHA256 `e2746a9f380b3eb77c089a135a21758a702a6e6e1751954feef1c527274c35e1`. Original rung/prior values/backup remain in ledger/changelog. **Superseded gate:** Nov 22 overwrite confounded the Nov 10–23 window; Nov 23 quarantine cancels the former Nov 27 verdict and requires **Dec 11** diagnostic review, no automatic rollback/rebaseline. Nov 5 text/YouTube indexing rows were API-resolved from successful post-change crawls Nov 4 / Nov 3, not manual requests; preserve those completions. Historical 67/68-pending totals and Nov 6/13/16 deadlines are superseded by current rows and outcomes. Guards: tiktok-pfp-title, three-kings-confounder-2026-11-23, indexing-backlog-state. No carried-forward permission to repeat a write or request.

Raw detail: `git show 4872d5fc:docs/SEO/maintenance/seo-changes-backlog.md`. Later dated entries and the live canonical indexing backlog supersede historical queue totals, deploy blockers and experiment gates.

- **Performance/indexation:** Nov 2 refreshed `content/pseo-performance.json` from GSC Aug 2–Oct 30 (472 pages; 66.95% indexation), removing stale `impressions: 1` flags. Pruned 107→144 (73 added, 36 restored); 57 newly pruned pages had zero impressions/180d, four had 1–2 clicks. Earning-page loss 23.4% stayed below the 25% guard. Do not call the 76.06%→66.95% flag cleanup a measured traffic decline or pin pages without evidence. Eight snapshot-based fixture tests updated (`page-eligibility`, `pruned-page-signals`, `sitemap-noindex-parity`). **Carried forward, not reverified:** Nov 30 review of `ai-sharpness-enhancement-upscaler`, `tiff-upscale-4x`, `free-ai-photo-enhancer`, `free-background-remover` and organic clicks; noindexed pages cannot recover impressions. Prod/local GSC credentials returned invalid_grant; the working gsc-analysis service account was used. Verify access before next monthly refresh; no credential changes authorized by this rollup.
- **Sitemap conflict repair:** `af9cc7f0` fixes explicit-noindex eligibility and translated-record loading in three `lib/seo` helpers/six locale alternatives sitemap routes; guards in `sitemap-noindex-parity.unit.spec.ts`. Eight then-live noindex URLs were submitted: `/compare/midjourney-vs-stable-diffusion`, `/es/alternatives/vs-imgupscaler`, `/{es,pt,de,fr,it,ja}/alternatives/vs-adobe-express`. English owner/hubs retained; 48 focused tests passed. **Superseded deploy state:** Nov 16 reconciled three still-excluded URLs versus five restored indexable Adobe locales, submitted seven current sitemaps; Nov 19 processing completed. Never remove restored pages or resubmit from this old eight-URL list. This zero-click cleanup does not explain/reverse the traffic loss.
- **Measured Three Kings outcomes:** flagship Oct 13 recovery FLAT, Sep 29–Oct 12→Oct 14–27 **103/3,892→78/4,176** clicks/impressions, position 6.12→6.11, adjusted ratio 0.93; post CTR **1.87%**, not the >5% target. Best-image Oct 15 final exposure WIN, Oct 1–14→Oct 16–29 **9/2,701→10/2,896**, position 10.00→8.31, adjusted 1.38. Low-volume policy verdict, not proof of causation/38% raw growth. Original rungs/prior values retained; no restart. Best-ai and print-link API-resolved from post-write crawls **Nov 1 12:58:39Z** / **Oct 27 16:07:15Z**, Submitted and indexed/allowed/matching canonicals, not manual requests. Historical 69-pending queue and Nov 6/13/16 gates are superseded by later November state. Do not undo evidence-backed resolutions to satisfy stale tests.
- **Analysis tooling/baseline:** Nov 1 GSC fetcher gained completeness/retries/trends/freshness/splits/inspection and signed-in UI-only extraction; ctr-tracker no longer truncates at 1,000 rows. Guards `gsc-analysis-gaps`/`gsc-phantom-quarantine` (98 tests). Oct 2–29 vs Sep 4–Oct 1 clicks 5,464→3,939; impressions −17.3% raw/−10.9% ex-spike; ex-quarantine position 10.76→11.65. Locale loss −81 of −1,525 does not explain the site decline. Historical 139 mobile Poor-LCP URLs and 156 non-watch-page video exclusions were not fixed by the fetcher; later performance entries govern.

## October 2026 Rollup (Oct 3–29)

Oct 26–29 raw detail: `git show 16ae2100:docs/SEO/maintenance/seo-changes-backlog.md`. Oct 26 restored Topaz rung-2 description (5.00→3.57 clicks/day LOSS), best-ai rung-3 body (0.86→0.64 LOSS), and bounded YouTube proof-module removal (15→12/14d LOSS), preserving factual repairs/R2 assets; fresh verified backups preceded each PATCH. Diagnostic rollback LOSS is never a reason to undo-loop. Oct 26 added a followed contextual link `/blog/what-resolution-for-print`→`/blog/best-high-resolution-image-format` (`b129699d`), with a ≥30% non-demand/rank click-loss review trigger. Oct 29 changed only `/blog/text-image-enhancer` seo_description to crop/straighten/contrast/letter-review preparation (9/1,098, pos 10.71; sole readability owner, generic intent stays with `/blog/enhance-text-in-image`). Later November outcome/indexing entries supersede the old queue totals and gates; exact rollback values/hashes/backups remain in ledger/changelog. Guards: three-kings-2026-10-26, print-format-internal-link, text-readability-description.

Raw detail: `git show a9ed2715:docs/SEO/maintenance/seo-changes-backlog.md`; prior anchors `e0ef9919`, `cf5af57c`, `b129699d`; [Oct 3 analysis](../reports/seo-report-2026-10-03.md). Later dated entries and the canonical ledger/indexing backlog govern current state.

- **Recovery/offer evidence:** Sep 12 Product Truth exposure coincided with signups ~100→60/day, Google sessions 249→175/day and flagship CTR 7%→2.2% at stable rank; these are associations, not isolated causation. Oct 3 restored free/no-card homepage framing without false guest access, corrected llms signup wording, restored scale/free/guides to 43→46 sitemap children and unblocked `/_next/`. Oct 13 recovery changed flagship title to `Best Free AI Image Upscaler Online 2026: 12 Compared`, descriptions and self-negating body wording while retaining signup/region facts and no-benchmark disclosure. Later Nov 2 **FLAT** verdict governs; >5% CTR was a target, not achieved proof. Homepage `HeroCreditOffer` now uses client region tiers (5/3/0), avoiding frozen ISR country promises; tier-safe fallback. Head-emitter cleanup removed duplicated canonicals/hreflang and repeated brand suffixes. Guards: free-offer-conversion-copy, llms-txt, robots, sitemap-index, pseo-category-coverage, single-head-emitter.
- **Three Kings/exposure discipline:** Oct 5 YouTube content-only diagnostic/PPI/source guidance and factual guest/DPI corrections initially stayed behind old HTML; verified Oct 8 and API-resolved from Oct 7 crawl. Oct 12 best-image software-workflow/PNG/equal-size evidence pass corrected regional-credit claims, including same-run closing CTA; final body hash `f3180ce35db4a0f7b910faa9a2bddae130d2fc66bb4a0efa74e8b84a555473a9`. First final-copy exposure Oct 15, Oct 16–29 measurement; later Nov 2 **WIN** governs. Prior description rollback retained. Oct 19 TikTok PFP title-only experiment (`25cfc942`) changed only seo_title to `TikTok Profile Picture Ideas: 8 PFP Styles (2026)`, exact prior/backup preserved, after stable-rank 6/4,305→16/4,257 clicks/impressions. Query ownership was unique; Google blocked reliable top-three inspection. Recurring exact-canonical daily collection added. Later Nov 9 title **FLAT** and rung-2 description govern. Guards: three-kings-2026-10-05, three-kings-2026-10-12, three-kings-exposure-2026-10-15, tiktok-pfp-title, indexing-backlog-state. Never start measurement or request indexing from API success alone; pending normal-HTML exposure remains HOLD. Fresh backup/list/gzip gates before every production write; preserve truthful corrections and later R2 media on rollbacks.
- **Indexing:** actual UI requests accepted Oct 12 for flagship/clear-up (`ec2c253b`) and Oct 17 for homepage/remove-bg, visible priority-queue confirmations. Oct 19 post-request crawls: flagship Oct 19 and clear-up Oct 17. Oct 5 poster/best-ai/Topaz Video/Topaz trial API-resolved from successful post-write crawls, anchoring conservative Oct 5 public exposure without claiming manual requests. Oct 15 best-image API-resolved after its Oct 13 crawl. Later rows/outcomes/reopenings supersede historical queue totals and gate dates; never submit again from an old report. Native browser failures were not bypassed with isolated sessions.
- **Performance/assets:** Oct 5 persistent sharded tags/queue (`7240bd83`) guarded scoped invalidation and restart persistence; later release entries govern deployment. Oct 7 removed hydration-hidden opacity from pSEO intro/H1, moving lab LCP ~6.8s (1/5) to FCP-aligned 3.4–4.4s (5/5), not field proof (pseo-hero-lcp, web-vitals-fixes). Oct 10–11 blog image writes moved to R2 WebP with legacy read compatibility; Cloudflare transforms replaced native sharp in the Worker. Upload proof returned 201/exact bytes after a reverted ownership-tag failure; no content/indexing edit. Oct 14 Inter/DM Sans moved from failing next/font/google downloads to committed local variable woff2, preserving CSS variables/design; homepage-performance guards. Later Nov 13 cache/LCP deployment and real-edit purge readback govern current work.
- **Carried forward (not reverified):** do not revive superseded deploy/head-emitter blockers or restore flagship `Only 3 Worked` as a fabricated benchmark. Generic upload-error mapping and missing asset `1769887240667-tools-inline-1.webp` remain unresolved (`1769887231945` is not a proven replacement). Gallery expiry copy is 30-day free inactivity/≥7-day warning/sign-in preservation/paid exemption; PRD-SQR-04 AC-5 integration proof was pending. Temporary uploads have a separate two-day lifecycle; never delete shared input on one job's terminal event. Preserve gallery/tools-input/async-upscale/email guards. Require measured post-deploy PSI/CrUX evidence. HR/security/Outrank scheduling/OAuth branding remain owner actions, not this operator's authority.

## September 2026 Rollup

Detail for 2026-09-03 → 2026-09-28 (plus late-filed Sep entries): see git history of this file before the rollup commit.

### Product Truth, then the free-offer regression and restore (Sep 10 → Sep 25)

- **Sep 10 "Product Truth" (PRD seo-recovery-2026-09 #1–3):** `shared/config/product-capabilities.ts` became the single derived source for credits, guest access, formats, scale and batch limits. All hardcoded "5/3/10 free credits" claims became "welcome credits"; 58 false "no signup" claims were dropped from account-backed pSEO pages; the animated-GIF promise was retired in all locales; four Supabase-only posts (flagship, poster, topaz-labs-free-trial, photo-restoration-program) were corrected (flagship title became "…Limits Compared"). Gate: `capability-claims.unit.spec.ts` (sweeps every pSEO JSON, `locales/en`, and `content/blog-data.json`).
- **Also Sep 10:** funnel attribution (`landing_page`/`device`/`mode` on every event, `yarn seo:funnel:report`); blog index topic links moved to client-side `BlogQueryLink` (no crawlable `?q=` URLs); `PrintReadinessChecker` on the poster article (`[!CTA_PRINT_READINESS]`); `upscale-16x` copy aligned to two 4x passes. Review of the checker (`b960b7b3`) fixed three defects: `MISSING_MESSAGE` errors on every render, a missing crop requirement, and a verdict that compared raw instead of displayed PPI. Worker secret allowlist fix brought the blog admin API back from 500 and enabled server-side GA4 (`GA4_API_SECRET` only reached the Worker on Sep 10, so earlier server-side conversions are absent from GA4).
- **Root defect found with it:** blog PATCH/publish/unpublish called `revalidatePath` on non-existent non-locale routes, so every blog edit since the locale refactor stayed behind ISR HTML. Fixed with `lib/blog/revalidate-blog-paths.ts` (locale segment for every supported locale). `CLOUDFLARE_API_TOKEN` still lacks purge scope.
- **Result:** the stripped "free" wording cut signups ~101 → ~61/day from Sep 12 and branded clicks 184 → 43/wk. **Sep 25 restored** the free framing ("N free credits", "Free to start", "No credit card required", "Fix My Images Free") while keeping the accuracy fixes. Guards: `free-offer-conversion-copy` and `protected-pages` unit specs, plus a rule in `CLAUDE.md`. See the Oct 3 and Oct 13 entries for the later readbacks.

### Three Kings ladder program (Sep 3 → Sep 28)

- **Tooling (Sep 3):** `.claude/skills/three-kings-manager/` (`tkm.cjs`) with the per-URL ledger `three-kings-ledger.json`, and `.claude/skills/gsc-causation-correlation/` (day-by-day GSC series, pre/post windows, weekly buckets, non-brand trend). Added eligibility gates (demand change, phantom cluster, junk-position bloat, open window, position 5–15, healthy-CTR) and outcome thresholds (WIN ≥1.2x clicks/day; LOSS ≤0.8x or +2 positions without gain). Sep 28: a `rollback` row can no longer emit a second `REGRESSION`.
- **Edits:** Sep 3 poster + photoshop-upscale-image + `/alternatives/vs-adobe-express`; Sep 4 rung-2 `seo_description` on best-ai-upscaler, topaz-video-upscaler, best-image-upscaler; Sep 10 rollback of three LOSS body passes (best-free flagship, fixing-pixelated-photos, photo-restoration-program); Sep 14 YouTube thumbnails rung 2; Sep 21 topaz-labs-free-trial rung 2 + poster rung 3; Sep 24 rung 3 on best-ai-upscaler and topaz-video-upscaler, plus rollback of the best-image rung 2.
- **Measured:** best-ai-upscaler rung 2 WIN (0.79 → 1.00 clicks/day, position 17.3 → 8.2); topaz-video-upscaler rung 2 WIN; topaz-labs-free-trial rung 1 WIN (6.43 → 8.14); poster rung 2 FLAT; best-image rung 2 LOSS (rolled back); historical 07-22 / 08-10 / 08-17 body passes LOSS.
- **Lessons:** the API write precedes public HTML (ISR), so no GSC request until live HTML matches. Never re-apply a copy state that a rollback already proved to lose. Every production write follows `yarn db:backup` → `yarn db:backups` → `gzip -t`.

### Technical SEO and performance

- **Sep 7:** `/blog` stays `index, follow`; any `q` filter or `page ≠ 1` returns `noindex, follow` with canonical `/blog` (`blog-index-params-noindex.unit.spec.ts`, `e4819767`).
- **Sep 8:** GSC 404 repair: 13 new paths merged, `jpg-en-png` alias, three article-owner redirects, exact `/use-cases-expanded` → `/use-cases` hub redirect. Mobile LCP: eager responsive hero image, single breakpoint-aware navbar logo, deferred below-fold sections, Stripe and analytics.
- **Sep 16:** OpenNext cache interception re-enabled (`e364d0aa`) on top of the durable-object revalidation queue; prerendered pages serve `x-opennext-cache: HIT`; measured TTFB 976 → 627 ms; variance cause still unproven. Homepage `creditOffer` locale-key mismatch fixed (raw `homepage.*` keys had rendered; `0fff2b59`). Flagship vendor facts corrected (heading "Tested" → "Compared"). IndexNow accepted the flagship and the YouTube guide. `yarn diag:paid-funnel` added (paid stage = `purchase_confirmed`).
- **Sep 28 `/tools/remove-bg`:** metadata refresh to front-load "Remove Background Online Free" (`95ab08c4`); the Sep 24–26 impression spike (30,148 impressions, 4 clicks) was an external SERP episode, so exclude it from page-level CTR evidence; `remove-bg-demand-capture.unit.spec.ts` guards its sitemap eligibility; `pseo-performance.json` sync now refuses refreshes that lose ≥20 earning pages and ≥25% of identities (a truncated export had almost de-listed 323 pages). pSEO final-CTA contract: optional `ctaTitle`/`ctaHighlightText`/`ctaDescription`/`ctaTrustItems`, honored first on remove-bg only (`pseo-cta-contract.unit.spec.tsx`).
- **Sep 3–4:** post-deploy HTML cache gate made deterministic (warm TTFB is a best-of-five warning).

### Carried forward

- Page-level CTR for `/tools/remove-bg` after Sep 28: judge only 14 complete days after the first post-deploy crawl, excluding Sep 24–26.
- Do not restore "Only 3 Worked" verbatim; it implies the removed benchmark.

## August 2026 Rollup

Detail for 2026-08-03 → 2026-08-31: see git history of this file before the rollup commit.

### GSC recovery PRD set (Aug 13, `docs/PRDs/gsc-recovery-2026-08/`)

Six lanes, five squashed to master on Aug 13 (PRD 01 `63bb04f9`, 05 `52619af4`, 06 `c1c24ba5`, 04 `e95af3c0`, 03 `a8c0514d`); deployed as `a9d583e3`. PRD 02 (locale indexation integrity, `78cfa256`) was NOT merged: its cache-record budget gate was red and its `translatedLocales` hreflang design conflicted with PRD 01's `availableLocales`.

- **PRD 01 – 404 elimination:** 24 interactive resize/convert/compress slugs centralized; 314 permanent 301s generated into `lib/seo/legacy-redirects.ts`; `use-cases-expanded` page restored; `yarn seo:verify:gsc --set=404|noindex|5xx|dup|cni`. The live 404 gate went from 212/303 to 1/303 violating. Aug 17: four case-only redirect rules were removed because they looped in `next dev` (310 rules; `legacy-redirect-loops.unit.spec.ts`).
- **PRD 03 – index-bloat pruning:** committed `content/pseo-performance.json` snapshot, shared eligibility filter for sitemaps and robots, 85% indexation gate. Found and fixed before deploy: redirect owners were pruned (`REDIRECT_OWNER_KEYS` now derived from `LEGACY_REDIRECTS`), duplicate snapshot rows hid traffic (rows merge with `Math.max`), and every locale was judged by the English record. 474 of 991 identities left the sitemaps (almost all non-English).
- **PRD 04 – taxonomy cannibalization:** `lib/seo/intent-ownership.ts` table-driven ownership, `yarn seo:measure:cluster`; fixed GIF baseline (2026-06-16 → 2026-07-13, ≥847 clicks); `/scale/upscale-16x` stays outside `memberPaths`. The GIF 301 consolidation later proved a failure (owner position 7 → 33, cluster 847 → ~100 clicks); never repeat it without the stop-loss in `cannibalization-consolidation-technique`.
- **PRD 05 – LCP:** custom image loader (Cloudflare Image Resizing, Supabase render, Unsplash AVIF) replaced global `unoptimized`; preconnects; public-asset size guard; `seo:pagespeed` budget command.
- **PRD 06 – blog indexation:** fail-closed indexation and CTR reports, ≥2 inbound links per published slug (`content/seo-equity.json`), above-fold CTA on `fixing-pixelated-photos`, 33 crawled-not-indexed URLs queued. `getAllPublishedSlugsStrict()` fails closed for reports; `getAllPublishedSlugs()` degrades for static generation.
- **Aug 25 batch:** exact legacy redirect coverage plus a titled/noindex 404 page; locale pSEO metadata parity and retraction of English mirrors; `/en/*` → canonical 301s and locale-less URLs as explicit English rewrites; no public cookies; honest GSC segments (`branded`, `nonBranded`, `unclassified`) with phantom-query quarantine. Added PRDs 4–6 from "The August 12 Cliff" triage.

### Blog CTR passes and the Aug 17 root cause

- **Aug 10:** `/blog/fixing-pixelated-photos` proof-led snippet and body pass (later judged LOSS and rolled back Sep 10); blog post route made `force-static` with 24h ISR and lazy iframes (`blog-core-web-vitals.unit.spec.ts`).
- **Aug 17:** `/blog/best-free-ai-image-upscaler-2026-tested-compared` proof-led snippet (`638179f3`, later LOSS and rolled back Sep 10).
- **Aug 31:** `/blog/topaz-labs-free-trial` alternative-led `seo_description` (became rung 1 WIN, see September).
- **Aug 17 GSC decline root cause** ([report](../reports/2026-08-17-gsc-decline-root-cause.md)): not SEO. Non-brand clicks were near all-time high. Brand clicks reverted to baseline after a Jun 20–Jul 17 spike. The real loss was signups per organic click (0.83 → 0.44) after the Jul 17 abuse-prevention deploy. `/api/users/setup` was made non-blocking (Aug 17) and the Worker OOM (~300/day) plus the `setupStatus: 'pending'` blocker were fixed Aug 18 (`0e9c7140`). Segment brand vs non-brand before reading site-wide averages; query day-by-day, because `rowLimit: 25000` truncates multi-day `date,query` pulls.

### Technical changes

- **Aug 3:** `sitemap-use-cases-expanded.xml` retired with `410 Gone`; GIF owner `lastUpdated` refreshed.
- **Aug 24:** `/dashboard/` removed from robots disallow and served with `X-Robots-Tag: noindex, follow` (so Google can recrawl and drop it); `seo-guard.e2e` realigned. Verified live Aug 25; GSC refuses indexing requests for it by design.
- **Aug 25–26 caching:** OpenNext long-lived regional R2 cache, `Cache anonymous HTML` zone rule with auth/dashboard exclusions, Turbopack → Webpack build (upload 12.17 → 7.89 MiB), localized homepages as SSG with 24h revalidation, and the HTML cache gate moved to post-deploy (accepts `x-opennext-cache: HIT`). Deploy hardening: R2 permission fallback to Wrangler OAuth, Worker upload retry. Dev-only `/cdn-cgi/image` rewrite (`lib/dev/cdn-cgi-rewrite.ts`).
- **Aug 25:** 11 blog URLs accepted into the GSC priority crawl queue; the daily quota stopped the rest (about 10 requests per property per day).
- **Aug 31:** Durable Object revalidation queue configured (`NEXT_CACHE_DO_QUEUE`, `DOQueueHandler`) with interception still off. It was enabled on Sep 16.

### Carried forward (status not re-verified in this rollup)

- Complete the [GSC request indexing backlog](./gsc-request-indexing-backlog.md) after each deploy.
- Reduce Worker/cache CPU for localized pSEO pages (Cloudflare `1102` on 63 of 1,927 URLs in the 2026-07-30 crawl; a localized OpenNext cache record is about 1.1 MB).
- Run GSC **Validate fix** for the four Japanese social-resize 5xx examples; sampling the `Crawled - currently not indexed` and `Google chose different canonical` groups still needs the GSC UI.
- Record the 28-day evaluation of the [GSC SEO recovery PRD](../../PRDs/gsc-opportunity-recovery-2026-07-22.md) before it moves to `done/`.
- Fix `deploy.sh` so its test stage does not point a test server at the production database; `yarn i18n` still reports 962 missing keys (deploys use `--skip-i18n`).
- Rotate `CLOUDFLARE_API_TOKEN` with cache-purge and R2 Object Read & Write scope.

## July 2026 Rollup

Detail for 2026-07-03 → 2026-07-31: see git history of this file before the rollup commit.

### Blog CTR and ranking edits (production blog API; backup-before-write evidence is recorded from Jul 22 on)

- **Jul 3:** `fixing-pixelated-photos`, `best-ai-upscaler`, `topaz-video-upscaler` titles, descriptions and openings (best-ai-upscaler also got a quick-answer table). Jul 7 early signal: impressions up on all three, clicks too small to judge.
- **Jul 10:** SEO growth plan execution: `/tools/ai-image-upscaler`, `/formats/upscale-gif-images` and `/scale/upscale-16x` copy corrected (five-credit signup requirement, no animated-GIF promise, honest two-pass 4x); `/blog/topaz-labs-free-trial` refreshed to current Topaz terms (no trial mode, two-day refund); `/blog/pixelcut-ai-photo-editor` first-screen disclosure. Canonical `/blog/...` always serves the internal English route and `/es/blog/...` style variants 301 to the unprefixed URL. Commercial-funnel `entry_page` moved to session storage and is captured before consent checks. GA4 key-event audit (property `519826120`) found all nine funnel events and six GA4 names configured.
- **Jul 13:** `content/seo-equity.json` refreshed from 90-day GSC (poster, YouTube thumbnails and photoshop-upscale-image promoted; poster gets related-post links from 54 pages); snapshot script keeps `meta.dateRange`.
- **Jul 14:** `best-image-upscaler` and `how-to-upscale-youtube-thumbnails` title/description/H1/opening refresh.
- **Jul 20:** flagship title `Best Free AI Image Upscaler Online 2026: 12 Tested` → `…2026: Only 3 Worked` (later rolled back, see September).
- **Jul 22:** GSC opportunity recovery PRD ([PRD](../../PRDs/gsc-opportunity-recovery-2026-07-22.md)): `text-image-enhancer` H1/title/opening/table, poster snippet fields, `photo-restoration-program` comparison expansion (body pass later judged LOSS and rolled back Sep 10). Backlog deduplicated to one row per URL.
- **Jul 27:** `fixing-pixelated-photos` `seo_title` → `How to Fix Pixelated Photos Online: 3 Fast AI Fixes` (28-day: 56,994 impressions, 9 clicks, position 9.69).

### Product-terms and schema corrections

- **Jul 17, Jul 20, Jul 31:** removed every "recurring/monthly free credits", "10 free credits", "no-signup" and "3 free images per day" claim in favor of the one-time five-credit welcome policy (regional grant 5 / 3 / 0). Guard: `free-credit-policy-copy.unit.spec.ts`. (Sep 10 later made the wording tier-safe, Sep 25 restored the "free" framing.)
- **Jul 26:** portrait-upscaler tier and FAQ credit claims aligned with provider-aware pricing (`use-cases-credits.unit.spec.ts`).
- **Jul 30:** four homepage subscription `Product` JSON-LD blocks gained a valid image, stable IDs and canonical URLs; pricing schema no longer points at the missing `/og-image-pricing.png` (`homepage-plan-schema.unit.spec.ts`).

### Jul 30 GSC diagnosis and execution ([report](../reports/gsc-performance-diagnosis-2026-07-30.md))

- GIF consolidation: `/format-scale/gif-upscale-{2x,4x,8x,16x}` and localized variants 301 to the English-only owner `/formats/upscale-gif-images` (later judged a failure, see August).
- Five legacy social-resize paths missing `/resize/` redirect locale-preservingly; unrouted `use-cases-expanded` sitemap dropped from the index (85 children; retired with `410` on Aug 3); deploy SEO guard aligned.
- Stripe loads only on intent; the homepage comparison slider stops downloading a duplicate LCP image. Production crawl: 1,927 URLs, 63 returned Worker CPU error `1102`.
- Held homepage and active blog snippet edits to protect measurement windows.

### Carried forward

- Complete the pending requests in the [GSC request indexing backlog](./gsc-request-indexing-backlog.md); do not check a URL off without GSC UI confirmation.
- After deploy, confirm the four homepage Merchant listings no longer report a missing image.

## June 2026 Rollup

Detail for 2026-06-01 → 2026-06-29: see git history of this file before the rollup commit.

### Three Kings and blog metadata passes (production blog via Supabase/API)

- **Jun 5:** seven thin-content refreshes (`poster-size-dimensions-pixels`, `what-resolution-for-print`, `best-image-upscaler`, `best-free-ai-photo-enhancer-online`, `how-to-upscale-midjourney-images-for-print`, `photoshop-upscaler-vs-ai-tools`, `how-to-upscale-youtube-thumbnails`); `/tools/ai-image-upscaler` H1/first paragraph front-loads "free AI image upscaler", "up to 8x", "no signup" (`locales/en/tools.json` synced).
- **Jun 7:** 3 Kings execution: `fixing-pixelated-photos` (H1/title, answer table, three internal links in), `topaz-video-upscaler`, `topaz-labs-free-trial` (truncated description fixed); `how-ai-image-upscaling-works-explained` consolidated into the `-guide` post with redirects and sitemap exclusion; Adobe Express alternative refreshed. Best-free flagship `seo_title` → `Best Free AI Image Upscaler Online 2026: 12 Tested` (90-day: 77,603 impressions, 238 clicks, position 7.08). CTR baseline recorded; judge only after 14 complete GSC days.
- **Jun 12:** `fixing-pixelated-photos` was last crawled before the Jun 7 refresh. Resubmitted `sitemap.xml` and `sitemap-static.xml` through the Sitemaps API (204); manual indexing stayed pending.
- **Jun 20–21:** `video-upscaling-software`; trending-down fixes on `best-free-ai-photo-enhancer-online`, `how-to-upscale-images-for-instagram`, `free-photo-restoration-app`; `[!CTA_TRY]`/`[!CTA_DEMO]` body CTA blocks on the nine highest-impression low-CTR posts, plus the reusable skill `seo-blog-ctr-body-cta`; new featured image for `fixing-pixelated-photos`.
- **Jun 29:** flagship `description`/`seo_description` only (zero-click exact queries at positions 3–10).
- **Blog growth maintenance runs (Jun 1, 2, 22, 29):** opportunities publisher chose no new post each time because every strong candidate duplicated existing canonical ownership (anti-cannibalization gate); the performance monitor applied edits only outside the 14-day lag windows. Reports are under `docs/SEO/reports/`.

### Template, schema and technical changes

- **Jun 5:** blog template rebuilt for CTR (problem-led `/blog` index, Blog/ItemList/BreadcrumbList JSON-LD, article hero with quick-answer panel, bounded pagination; `blog-template-signals.unit.spec.ts`); `BlogSpecialistSection` author bio for E-E-A-T (`reviewedBy.sameAs`); `BlogPostFooter` consolidation; homepage trimmed of duplicate feature and guide blocks while keeping hero `h1`, Popular Tools links, FAQ + JSON-LD and the blog module.
- **Jun 7:** SEO equity flywheel: `content/seo-equity.json` snapshot, scoring/loader helpers, diff gate and scheduled offline workflow; homepage blog picks, blog index cards and related posts read it.
- **Jun 21:** public unlocalized pSEO pages no longer refresh Supabase sessions in middleware (Worker `1102` CPU guard; `middleware-public-page-auth.unit.spec.ts`).
- **Jun 29:** added the missing localized `meta.homepage` blocks for `es`, `it`, `pt`, `ja` (they fell back to English) and aligned Spanish with GSC terms (`locale-homepage-meta.unit.spec.ts`).

### Carried forward

- Do not rewrite a page again before Google recrawls the edit and 14 complete post-recrawl GSC days exist.
- Complete the pending requests in the [GSC request indexing backlog](./gsc-request-indexing-backlog.md) (30 unchecked at the Jun 29 count).

## May 2026 Rollup

Detail for 2026-05-06 → 2026-05-31: see git history of this file before the rollup commit.

### Blog CTR metadata passes (production blog via Supabase/API)

- **May 6 (Batch 1, [report](../reports/seo-next-steps-2026-05-05.md)):** five posts refreshed (title/SEO title, H1, first paragraph); `ai-image-upscaling-vs-sharpening-explained` gained an answer block, comparison table and FAQ. IndexNow accepted 6 URLs; the Sitemaps API resubmit returned 204. The GSC request-indexing backlog file was created here.
- **May 12:** flagship `best-free-ai-image-upscaler-2026-tested-compared` refresh (short answer, comparison table, FAQs); six thin SEO descriptions expanded; `sample-article-title-for-testing` unpublished to draft.
- **May 14:** Three Kings on `best-ai-upscaler`, `topaz-video-upscaler`, `how-to-upscale-anime-images-with-ai`.
- **May 19:** blog CTAs repointed to `/tools/ai-image-upscaler` and `/tools/ai-photo-enhancer`; stale static slugs removed from `BLOCKED_BLOG_SLUGS` so they re-enter `sitemap-blog.xml`; fixed `Invalid Date` on static posts.
- **May 24:** metadata-only SERP pass on five posts after a 14-day GSC drop (clicks −40.89%, CTR −40.08%, position −4.42): flagship, upscaling-vs-sharpening, best-ai-upscaler, free-ai-upscaler-no-watermark, anime. Judge only after Jun 7.
- **May 26:** "fix-before-pushing" pages ([report](../reports/fix-before-pushing-pages-deep-dive-2026-05-26.md)): `/comparisons-expanded/ai-models-comparison`, `photoshop-upscale-image`, `sharpen-a-video`, `topaz-denoise-ai`, `best-ai-image-enhancer`, `topaz-video-upscaler`, `upscale-image-for-print-300-dpi-guide`; 308 from `best-ai-image-quality-enhancer` to `best-ai-image-enhancer`; internal links added; hero CTA click tracking and `acquisition_page_type` page-view dimensions. CTR baselines are in [ctr-baselines-2026-05-26.md](../monitoring/ctr-baselines-2026-05-26.md). The flagship was deliberately not touched that day.
- **May 31:** flagship `seo_title`/`seo_description` front-loaded `best free ai image upscaler 2026` (positions 5–6, 0% CTR).
- **Blog growth maintenance runs (May 13, 15, 18, 20, 22, 25):** opportunities publisher chose no new post each time (anti-cannibalization gate); the performance monitor triggered no `blog-edit` because candidates were inside GSC lag, consolidated, or improving. Redirects for retired blog URLs verified as `308`.

### Technical and measurement changes

- **May 12–13 GA4:** `GA4_EVENT_MAP` centralized for client and server; all nine internal SEO funnel events plus the five emitted GA4 names (`select_content`, `generate_lead`, `sign_up`, `begin_checkout`, `add_payment_info`) created as key events (`ga4-key-events.cjs --create`, after Editor access was granted; `purchase` already existed). May 6 added first-touch attribution fields and mapped `upscale_completed` to `generate_lead`.
- **May 12:** English-only pSEO sitemaps require only `en` and `x-default` hreflang; localized sitemaps keep all supported locales.
- **May 6 / May 13:** non-English homepages (including `/it`) added to `sitemap-static.xml`; verified live on May 13, and URL Inspection showed `/it` as `Submitted and indexed` with the sitemap association.
- **May 13 tools:** duplicate brand suffix removed from tool metadata; static `relatedTools` clusters honored first; `/tools` hub got a popular-tools block; the empty `sitemap-images.xml` expectation was dropped.

### Carried forward

- Complete the [GSC request indexing backlog](./gsc-request-indexing-backlog.md); the 2026-05-24 and 2026-05-26 batches had their CTR readbacks scheduled for Jun 7 onward (June and July rollups show the follow-on edits).

## April 2026 Rollup

### Late April: Analytics + SEO Reporting Foundation

Related commits: `a48521c4`, `69fa5d26`, `ab773797`, `f7009f7e`

Changes:

- Added GA4/Amplitude provider split and analytics multiplexer.
- Added SEO report for 2026-04-25 and content gap report for the high-impression `best-free-ai-image-upscaler-2026-tested-compared` page.
- Updated blog content tracking and blog changelog discipline.
- Added content-gap skill/reporting workflow.

Why it mattered:

- Created a clearer connection between SEO traffic, behavior, and conversion attribution.
- Established evidence for the May 2026 Batch 1 CTR refresh.

### 2026-04-23: pSEO Expansion + Sitemap Coverage + CTR Planning

Related commits: `0522dd3b`, `46e2ea01`, `657401e5`, `41337187`, `5746e0cb`, `37907518`, `81621be0`

Changes:

- Added FormatConverter pSEO pages and tests.
- Added expanded comparison, technical guide, and persona sitemap coverage.
- Added AI Photo Editor hub page and metadata handling.
- Added PRD for SEO CTR quick wins and tools enhancement.
- Consolidated 6 cannibalizing blog URLs with 301 redirects and sitemap exclusions.
- Added GA4 analysis skill for SEO-focused reporting.

Why it mattered:

- Improved sitemap completeness for new pSEO surfaces.
- Reduced duplicate/cannibalizing blog URLs.
- Set up the next CTR improvement workstream.

### Mid April: Blog SERP Validation + 3-Kings Sitemap

Related commits: `9891f9be`, `30242052`, `fe795b60`

Changes:

- Added blog CTR audit report for 2026-04-15.
- Added SERP length validation for blog SEO title/description fields.
- Added 3-Kings sitemap route tests.
- Added hreflang/data-aware SEO tests and cannibalization coverage.

Why it mattered:

- Made SEO metadata changes testable.
- Added infrastructure to keep ranking-opportunity pages discoverable and internally prioritized.

### Early April: Blog Cannibalization + CTR Fixes

Related commits: `8e6bfe8c`, `d4e18873`, `f2d8fc64`

Changes:

- Added blog changelog discipline and wired content skills to it.
- Fixed blog cannibalization with redirects/unpublishing duplicate intent posts.
- Added blog CTR metadata tests, blog sitemap tests, cannibalization redirect tests, and tool metadata tests.

Why it mattered:

- Reduced ranking-signal dilution across overlapping blog posts.
- Established the pattern that SEO changes need regression tests.

## March 2026 Rollup

### Late March: Schema, Referral, and 3-Kings Tracking

Related commits: `7854c880`, `e6380caf`, `5e166033`, `0b08c682`

Changes:

- Added referral classification, robots, and schema generator tests.
- Added 3-Kings refresh report for 2026-03-25.
- Updated schema generator and metadata factory for pricing/copy/regional free-credit changes.

Why it mattered:

- Improved AI/search attribution visibility.
- Created historical baseline for blog CTR and 3-Kings refresh work.
