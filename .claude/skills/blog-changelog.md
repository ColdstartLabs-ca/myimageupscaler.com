# Blog Changelog

## 2026-12-07

### Internal link: resolution guide supports the existing 300-DPI print owner — live verified

**Affected:** image-resolution-guide-everything-you-need-to-know → upscale-image-for-print-300-dpi-guide
**Why:** Source is manual/manifest KEEP, outside the 41 protected winners and unchanged since Oct 12, with no existing contextual print-owner link. Fresh final GSC Nov 7–Dec 4: source 3 clicks/412 impressions, target 12/1,088 at position 9.88; GA4 Nov 9–Dec 6 organic pagePath sessions 13→25 / 32→28 (key events are not signups). Both indexed/allowed/successful/matching canonicals and public 200/self-canonical/index-follow. Dec 3 revamp lag, publishing freeze and existing experiment locks respected; no destination edit.
**Changes/proof:** Added only one contextual sentence under the existing print-size table linking `300 DPI print preparation guide` directly to the owner. Fresh `backups/backup_2026-12-07_10-35-08.{schema,data}.sql.gz` passed export/extraction/list/gzip checks before PATCH/authenticated GET `2026-12-07T17:37:15.733Z`; content SHA256 `8bde34a196dd57008bf26cc4a190e154e5789b073213fb56185dcf4e64212182`. Removing the added sentence reproduces exact prior body `9d6cf8e62605ba5493dab549f5622a039ae158197c7b97879dd7aed95c096fe5`; only content/updated_at differ. Ordinary public GET `2026-12-07T17:37:35.300Z`: one followed link in rendered article/prose, 200/one self-canonical/index-follow. All metadata, existing prose/CTAs/media preserved. Guarded/idempotent helper plus tests commit `918e9d39`; canonical SEO backlog holds final test results. No traffic-lift/global-cache claim.
**Indexing/next:** Reopened the existing source row in place, not a duplicate; its Nov 30 crawl predates this write. GSC browser redirects to unauthenticated about page, **not a manual request**. No extra destination request, push, deploy or purge. Crawl/UI follow-up **Dec 10**; observe **Dec 8–21**, earliest conservative final-data review **Dec 25**. Owner trends are observational alongside the Dec 3 turnaround, not isolated link causation; TikTok Dec 11 and format/turnaround Dec 18 gates unchanged.

### Measurement: Topaz rung 3 closes FLAT; no production edit or revert

**Affected:** topaz-labs-free-trial; indexing follow-up best-batch-photo-editing-software / best-high-resolution-image-format
**Evidence/action:** Refreshed final GSC through Dec 3. Topaz's first complete post-public-exposure window Nov 20–Dec 3 versus Nov 5–18 has **40→40 clicks**, impressions **5,134→5,241**, position **6.2458→7.6140**; site-adjusted click ratio **1.047739**, policy **FLAT**, not a traffic-lift or isolated-causation claim. Canonical checker records the outcome without changing Nov 16 DB date / Nov 19 public exposure / rung 3 / exact prior body / original backup. Current verdicts **0 EDIT_NOW / 0 REGRESSION / 0 HOLD / 7 GATED / 1 STOP / 4 VERDICT**. No authorized write/revert; no fresh backup needed, cache purge, deployment or ladder restart. TikTok's overwritten copy remains unchanged and confounded, original experiment not judged.
**Verification/indexing:** Authenticated API and ordinary rendered article still expose Topaz's recorded body hash `a9fa46705fe9ea9c4c7c9c4301ab1b76f1bddead8b30149d6eedd685c6df199b` with Nov 16 timestamp; 200/self-canonical/index-follow, successful crawl Dec 6. All 18 inspected public URLs are healthy. The batch-editing existing row is **API-resolved 2026-12-07, not a manual request**, from successful post-revamp crawl `2026-12-03T21:43:10Z` after API timestamp `2026-12-03T20:10:54.285732Z`, Submitted and indexed/allowed/matching canonicals. Five other indexing rows remain pending because crawls predate their changes; format guide still exposes its one direct followed print-owner link. Queue **5 pending / 159 unique URLs**. Browser preflight timed out twice; no UI request claimed. Two new state tests RED→GREEN; **1,992 SEO tests / yarn verify pass**; aggregate yarn test **228 API pass / 32 skip, E2E 300-second timeout**, not full-suite green. Ledger/changelog/backlogs local-only; unrelated dirty files preserved.
**Next:** indexing crawl/browser follow-up **Dec 10**; TikTok **Dec 11 observational-only diagnostic**, explicit rebaseline required before resuming; format-link effect / turnaround gates **Dec 18**. No new experiment or measurement reset.

## 2026-11-30

### Repair: format guide links directly to the canonical print workflow — live verified

**Affected:** best-high-resolution-image-format → upscale-image-for-print-300-dpi-guide
**Why:** The Nov 23 backlog explicitly left this consolidation hop unresolved. Normal public GET confirmed the old `best-file-type-for-printing-photos` body link now returns 308 to the existing 300-DPI guide; source/owner are indexed, self-canonical, indexable 200s. Fresh final GSC Oct 31–Nov 27: source 2 clicks / 1,955 impressions / position 8.18; owner 14 / 1,063 / 6.96. GA4 Nov 2–29 organic pagePath sessions: source 7→6, owner 37→27 (key events are not signups). Source last changed Sep 18, manifest KEEP, no active experiment; no title/meta or guarded-owner rewrite.
**Changes:** Replaced one link-support sentence with `The [300 DPI print preparation guide](https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide) explains how to calculate required pixel dimensions before enlarging an image.` Anchor/context now match the surviving destination. Only content/updated_at changed. Fresh `backups/backup_2026-11-30_10-34-11.{schema,data}.sql.gz` passed export/test extraction, `yarn db:backups` and `gzip -t` before PATCH at `2026-11-30T17:37:01.552252+00:00`. Authenticated GET exactly matches SHA256 `51f89430a0fc96c983df0f67d8536ee97b82d3dd4c77edfd192531959dd6c25c`; inverse sentence replacement reproduces original `4dcf90024132723637e94769ec0335524bb939a6ff3389a048a07d9751f09be8`. Helper/test commit `b7f1a613`; rejects concurrent/unreviewed/partial edits, idempotent after repair.
**Delivery/next:** The first ordinary public GET at `17:37:23.992933Z` exposes exactly one followed direct body link and zero retired hrefs, 200 / one self-canonical / index-follow. This removes one redirect hop, not proof of traffic lift or global cache propagation. No Worker deploy/push or additional purge. Added the previously absent source indexing row once; GSC browser has no signed-in session, no request claimed. Pre-write source crawl Nov 26 cannot close this write. Crawl follow-up **Dec 3**; measure Dec 1–14, earliest final-data review **Dec 18**. Respect freeze, Topaz Dec 7 and TikTok Dec 11; clear-photo Nov 28 accepted request remains closed. Canonical SEO backlog holds final test counts and queue state.

## 2026-11-23

### Repair: clear-photo body link points directly to the consolidated owner; public delivery HOLD

**Affected:** how-to-clear-up-a-photo → best-app-for-unblurring-photos
**Why:** Nov 22 consolidation is already deployed, so the source's existing `why-are-my-photos-blurry` body link now incurs a confirmed 308. Both source and owner are 200/self-canonical/index-follow and GSC Submitted and indexed. Fresh final GSC Oct 24–Nov 20: source 13 clicks / 2,167 impressions / position 20.55; owner 34 / 4,794 / 9.87. GA4 Oct 26–Nov 22 Organic Search pagePath sessions: source 13 (previous 15), owner 45 (previous 28); key events are not signup counts. Source API unchanged since Apr 26; manifest KEEP, destination DEFER_GUARDED; no destination or experiment edits.
**Changes:** Only one href in production `content` now links directly to `/blog/best-app-for-unblurring-photos`. Anchor/prose/title/meta/CTAs/media unchanged. Fresh `backups/backup_2026-11-23_10-35-21.{schema,data}.sql.gz` passed export/test extraction, `yarn db:backups` and `gzip -t` before PATCH at `2026-11-23T17:38:36.31237+00:00`. Authenticated GET exactly matches SHA256 `74f48ab47d6508a2eef308d9e8b08a57479af698a1634543960449643118aafe`; inverse href replacement reproduces original `ae09f72ddebfbf9ac9010fc7288164acc57ce3f9cf0b0c5a1af573e1fc81389e`. Only content/updated_at changed. Guarded/idempotent helper + tests/state commit `d8c22b8a`.
**Delivery/next:** Four ordinary GETs through `17:46:02.896Z` still expose the old href; API success is **not** live navigation improvement. Source crawl `2026-11-19T01:31:43Z` predates the write; owner crawl `2026-11-21T21:21:35Z` is healthy. Reopened the existing source row in place, retaining Oct 12 accepted-request/Oct 19 inspection history: **1 pending / 143 unique URLs**. No new manual request, repeat PATCH, purge, deploy or measurement reset. **Nov 26** check normal HTML and post-write crawl; if still stale, continue the shared blog-delivery investigation, not another content edit. TikTok Dec 11 diagnostic and Topaz Dec 7 gates unchanged; new-post freeze respected. 17/17 affected tests and `yarn verify` pass; full SEO 1,812 pass / same 5 existing unrelated failures in locale-sitemap-handler/pseo-noindex. Aggregate `yarn test` timed out after 300 seconds while installing Playwright Chromium, before test results. No full-suite-green or traffic-lift claim.

### Verification: TikTok overlapping rewrite invalidates rung-2 measurement; Topaz crawl confirmed

**Affected:** tiktok-profile-picture-ideas, topaz-labs-free-trial
**Changes:** No production blog write/revert. TikTok's authenticated API timestamp `2026-11-22T00:12:23.939533+00:00`, changed title/description/body and normal rendered article prove another writer interrupted the Nov 10–23 description window; actor/source unproven. Ledger retains original Nov 9 rung 2/date/backup/exact prior values and adds the observed replacement hashes plus `measurementInvalidation.status=confounded`. Checker gates next-rung/rollback/judgment rather than manufacturing a Nov 27 outcome. Current description SHA256 `83b96e6819d3e4347593db69260ab841e2b99937d70920438cb9e698931a8ba3`, body `4b4881d625aa109ed54d60b91168b666d0d7e612f1fd7e2cac45caa7b4d91113`. New-copy diagnostic baseline Nov 24–Dec 7, final review Dec 11; explicit rebaseline required before another rung. Topaz original API timestamp/body hash and normal public evidence module remain unchanged; Nov 23 inspection reports successful post-write crawl `2026-11-19T20:01:39Z`, Submitted and indexed/allowed/matching canonicals. Its Nov 22 recorded request remains checked and Dec 7 verdict gate unchanged. TikTok's successful post-overwrite crawl is `2026-11-23T10:41:38Z`, same healthy indexing/canonical states. Updated both existing indexing rows in place, 0 pending/143 unique URLs, no new request. Final GSC Jul 23–Nov 19: 0 EDIT_NOW / 0 REGRESSION / 1 HOLD / 6 GATED / 1 STOP / 4 VERDICT / 0 NO_DATA. No fresh backup required without a production write, no deploy/purge/product change. Verification results are in the canonical SEO backlog.

## 2026-11-19

### Verification: Topaz rung-3 and Photoshop jump repairs now exposed publicly

**Affected:** topaz-labs-free-trial, photoshop-upscale-image
**Changes:** No new production edit or rollback. Authenticated API body hashes and Nov 16 timestamps remain unchanged. Normal public rendered articles now expose Topaz's direct answer/full official-source evidence module and Photoshop's 5/5 working method jumps; both 200 / one self-canonical / index-follow. Topaz retains original DB date Nov 16, rung 3, prior body and backup; first confirmed public exposure conservatively moves ledger date/lastEdit to Nov 19. Measure 14 complete days Nov 20–Dec 3; earliest final-data verdict **Dec 7**. Its Nov 7 crawl still predates the write, so indexing remains pending; native browser timed out twice, no manual request claimed. Photoshop API-resolved from successful post-repair crawl **2026-11-19T12:24:21Z**, Submitted and indexed / allowed / matching canonicals, retaining the Sep 4 accepted-request history. Existing indexing rows updated once: **8→7 pending / 143 unique rows**, no duplicates. Seven sitemap processing follow-ups verified downloaded, not pending, zero errors/warnings; no resubmission. Final GSC Jul 19–Nov 15 control plane: **0 EDIT_NOW / 0 REGRESSION / 2 HOLD / 4 GATED / 1 STOP / 5 VERDICT / 0 NO_DATA**. Completed ladders stay closed; TikTok Nov 27 gate unchanged. Original Nov 16 Topaz/Photoshop schema/data backup pairs remain listed and pass `gzip -t`; no new backup needed because no production write. Four new state guards proven RED before reconciliation; final test/verification results are recorded in the canonical SEO backlog. No deploy, cache purge, new post or unrelated product change. Next Topaz crawl follow-up Nov 23; next eligible experiment review Nov 27 (TikTok).

## 2026-11-16

### Repair: Photoshop method jump targets saved; public delivery pending

**Affected:** photoshop-upscale-image
**Why:** Normal public HTML confirmed three of five first-screen method links point to nonexistent IDs. This mature guide was last API-updated Sep 4, not inside an open content experiment. Fresh complete GSC Oct 17–Nov 13: 30 clicks / 6,956 impressions, position 6.29 (previous 22 / 4,558 / 6.86); GA4 Oct 19–Nov 15: 37 organic sessions (previous 27). This is a concrete navigation repair, not a CTR rewrite or explanation of the traffic decline.
**Changes:** Only the Neural Filters, batch and print jump-link fragment strings now match the existing headings. No heading/visible link label/metadata/CTA/media/other prose changes. Fresh `backups/backup_2026-11-16_10-34-45.{schema,data}.sql.gz` passed test extraction/byte comparison, listing and `gzip -t` before PATCH 200 at `2026-11-16T17:37:03.466358+00:00`. Authenticated GET verifies content SHA256 `9d9b92103fc566f838b221d065ac527a30825f0e2212a762ad88d6a0fa0132d2`; previous `c8eff25b547c78fe2f3e5af8f54e75941f1d98e5b421a177555b63e4fb761d32`. Only content, automatic reading_time (14→15 min) and updated_at differ. `scripts/seo/photoshop-jump-links.cjs` retains exact forward/inverse fragment pairs, refuses concurrent/unreviewed/partial edits, and is idempotent. API-body jumps checked against real unchanged rendered heading IDs improve 2/5→5/5. **Incomplete public delivery:** four ordinary GETs still serve old targets, 200 / self-canonical / index-follow. No retry PATCH, broad purge, deploy or claimed live/navigation/traffic win. Existing indexing row reopened once, retaining the Sep 4 accepted request; HOLD until normal HTML matches, check **Nov 19**. Topaz/TikTok gates unaffected. Five repair tests and all 1,651 SEO tests pass; `yarn verify` passes; aggregate `yarn test` passes 228 API / 32 skipped then times out in E2E after 300 seconds. Artifact/tests commit `538a4738`; bookkeeping local-only, unrelated Reddit log preserved.

### SEO: Topaz trial rung-3 body saved; public exposure pending

**Affected:** topaz-labs-free-trial
**Why:** Final GSC Jul 16–Nov 12 closes the Oct 26 rollback as FLAT (44→37 clicks/14d, adjusted 0.85); latest exact-canonical windows 37/4,189→31/3,445, position 5.33→5.29, CTR 0.90%, no demand-collapse gate. Trial queries have one canonical owner; fragment sitelinks are not competitors. Google returned a JS shell, so no verified top-three/depth claim or broad expansion. Current Photo/Video/refund primary-source pages were fetched successfully and confirm the small evidence gap.
**Changes:** Rung 3 changes only content: direct Photo/Video desktop answer plus three linked official product/account/refund checks above the existing article. Metadata, remainder/media/CTAs and ownership retained. Fresh `backups/backup_2026-11-16_09-18-37.{schema,data}.sql.gz` passed extraction/byte comparison, `yarn db:backups`, and `gzip -t` before PATCH 200 at `2026-11-16T16:21:29.640128+00:00`. GET exactly matches content SHA256 `a9fa46705fe9ea9c4c7c9c4301ab1b76f1bddead8b30149d6eedd685c6df199b`; only content, automatic reading_time (13 min read) and updated_at differ. Exact prior body SHA256 `0dc14432e92264121caee750b033d097af5af64aa119489b39dbe262e8f6b2eb` retained in ledger. **Incomplete live delivery:** three normal public GETs remain old HTML (200/self-canonical/index-follow/cache HIT); ledger explicitly pending/HOLD. Reopened the unique indexing row as deferred, not submitted. No extra write, cache purge or deployment to force exposure. Browser timed out twice; no manual request claimed. Nov 7 crawl predates the write. Existing TikTok Nov 13 API-resolution evidence strengthened after fresh inspection, without a request or date reset. Four newly closed outcomes recorded: Topaz rollback FLAT, best-ai/YouTube diagnostic rollback LOSS (never undo-loop), text description FLAT. Final control plane: 0 EDIT_NOW / 0 REGRESSION / 2 HOLD / 4 GATED / 1 STOP / 5 VERDICT / 0 NO_DATA. Seven unique pending URLs (6+1), no duplicate rows. Verification results recorded in the canonical SEO entry. **Next:** Nov 19 normal-HTML reconciliation; Topaz's 14-complete-day measurement starts only after verified exposure, no fixed verdict date yet. TikTok final-data review Nov 27. Local bookkeeping only; unrelated Reddit log preserved.

## 2026-11-09

### SEO: TikTok PFP rung-2 description verified live

**Affected:** tiktok-profile-picture-ideas
**Why:** Final GSC through Nov 5 closes the Oct 19 title window as FLAT (14→10 clicks/14d, site-adjusted ratio 0.80208, position flat, impressions −37%). Latest exact-page windows have 9/3,731→9/2,730 clicks/impressions at position 7.98→8.00, CTR 0.33%; demand/phantom/position gates do not fire. Four PFP/ideas queries have this sole canonical owner. The previous description promised branding/click gains rather than naming the article's eight styles. Google returned a JS shell; no verified competitive top-three/depth claim or body expansion.
**Changes:** Only `seo_description` → `Explore 8 TikTok PFP ideas: headshots, anime avatars, neon designs, logos, and more. Choose a style and use crop and clarity tips to prepare your photo.` (152 chars). Fresh `backups/backup_2026-11-09_09-17-02.{schema,data}.sql.gz` passed extraction/byte comparison, `yarn db:backups`, and `gzip -t` before PATCH 200 at `2026-11-09T16:19:55.531234+00:00`. Authenticated GET proves only seo_description/updated_at changed; normal public meta matches SHA256 `e2746a9f380b3eb77c089a135a21758a702a6e6e1751954feef1c527274c35e1`, 200 / one self-canonical / index-follow. Title/H1, body, CTAs, media and other fields retained; body SHA256 unchanged `3f619d58bff5fc2f1aa1e19c7fc3385cb4823e5f271cd5eb7333b5e87067ab49`. Ledger records exact prior description, rung 2, backup and verified exposure; original title history retained. Existing indexing row reopened once: 67→68 unique pending URLs, oldest Aug 13; Nov 4 crawl predates today's write. Native browser timed out twice; no manual request claimed. Payload/state tests RED→GREEN; all 1,631 SEO unit tests and `yarn verify` pass (0 lint errors / 1,832 existing warnings); aggregate `yarn test` passed 228 API / 32 skipped then timed out after 300 seconds during E2E, not full-suite green. Final verdicts 0 EDIT_NOW / 0 REGRESSION / 5 HOLD / 2 GATED / 1 STOP / 4 VERDICT / 0 NO_DATA. No rollback, deploy, purge, new post or unrelated product change. Crawl check Nov 12; measure Nov 10–23, earliest conservative final-data verdict **Nov 27**. Other program gates remain Nov 13/16; repository bookkeeping local-only.

## 2026-11-05

### Verification: Text and YouTube post-change crawls API-resolved

**Affected:** text-image-enhancer, how-to-upscale-youtube-thumbnails; tiktok-profile-picture-ideas verified unchanged
**Changes:** No production edit or rollback. Refreshed final GSC Jul 5–Nov 1; all 12 ledger rows checked: 0 EDIT_NOW / 0 REGRESSION / 5 HOLD / 2 GATED / 1 STOP / 4 VERDICT / 0 NO_DATA. No new complete edit window or ladder restart; ledger dates, rungs, outcomes and rollback anchors unchanged. Authenticated API hashes/updated_at and normal rendered HTML match recorded text-description, YouTube rollback and TikTok title states (200, one self-canonical, index/follow); YouTube diagnostic module remains absent and factual repairs retained. Existing text/YouTube indexing rows API-resolved from successful post-write crawls `2026-11-04T11:13:45Z` / `2026-11-03T09:37:41Z`, both Submitted and indexed, indexing allowed, matching Google/user canonicals. No manual request: native browser preflight timed out twice; no bypass. Pending unique URLs 69→67, oldest Aug 13; no duplicate rows. No backup required or claimed because no production write. RED (two evidence assertions)→GREEN; 61/61 affected tests, all 1,626 SEO tests and `yarn verify` pass (0 lint errors / 1,832 existing warnings). Aggregate `yarn test` passed 228 API / 32 skipped, then timed out after 300 seconds during E2E; not full-suite green. No deploy, push, new post, purge or experiment reset. Next eligible final-data reviews Nov 6 (TikTok), Nov 13 (Oct 26 rollbacks/link), Nov 16 (text).

## 2026-11-02

### Verification: Two closed Three Kings windows; two post-change crawls resolved

**Affected:** best-free-ai-image-upscaler-2026-tested-compared, best-image-upscaler, best-ai-upscaler, what-resolution-for-print
**Changes:** No production edit or rollback. Final GSC through Oct 29 judges the Oct 13 flagship recovery **FLAT** (103→78 clicks/14d; site-adjusted ratio 0.93, position flat, impressions +7%) and Oct 15 software-body exposure **WIN** (9→10 clicks/14d; site-adjusted ratio 1.38, position improved 1.7, impressions +7%). The latter is a low-volume policy result, not proof of causation. Recorded both outcomes without advancing/restarting rung 3. Authenticated API and normal rendered HTML remain correct for six inspected pages (200, one self-canonical, index/follow); best-image body hash and previous rollback bodies match ledger anchors. API-resolved existing best-ai and print-link indexing rows from successful post-Oct-26 crawls Nov 1 and Oct 27 respectively, with Submitted and indexed / indexing allowed / matching canonicals; no manual request claimed. Text and YouTube crawl timestamps still predate their writes and remain pending. Native browser timed out twice despite a successful CLI connectivity test; no isolated-browser bypass. Backlog 71→69 unique pending URLs. No backup required because no production write; no deployment, new post or experiment reset. Next final-data gate Nov 6 (TikTok), Nov 13 (Oct 26 rollbacks/link), Nov 16 (text); next pending-crawl check Nov 5.

## 2026-10-29

### SEO: Text-readability rung-2 meta description live

**Affected:** text-image-enhancer
**Why:** Final GSC through Oct 25 closes the July title window. Exact-canonical Sep 28–Oct 11 → Oct 12–25: 10/430 → 9/1,098 clicks/impressions, position 15.42 → 10.71, current CTR 0.82%. Increased impressions accompany a 4.71-position improvement, not stable-rank demand growth or junk-position bloat. Readability queries have one owner; preserve `/blog/enhance-text-in-image` for generic enhancer intent. The old meta promised perfect results; the existing article instead teaches source preparation and letter-shape review. Google returned an enable-JavaScript shell, so no verified top-three SERP/depth comparison or body expansion is claimed.
**Changes:** Only `seo_description` → `Make text in images easier to read: crop, straighten, adjust contrast, and check letter shapes before OCR. Follow steps for screenshots, labels, and scans.` (155 chars). Fresh `backups/backup_2026-10-29_09-17-39.{schema,data}.sql.gz` passed `yarn db:backup` extraction/byte comparison, `yarn db:backups` and `gzip -t` before PATCH 200 at `2026-10-29T16:20:24.414992+00:00`. API GET proves only seo_description/updated_at changed; body hash remains `4c5bcb10e5f190b569636b57f2e3ef9019e58a01c0ae30e9bee6fca150fbe09a`. Normal public meta matches SHA256 `78521227d940e3f82b5bee461ee305503fa85a30c754c7003d61403accff6bcb`, 200 / one self-canonical / index-follow. Ledger records exact prior description, backup and verified exposure. Reopened the existing indexing row without duplication; current Oct 28 crawl predates this write, no manual request confirmed. Measure Oct 30–Nov 12; earliest final-data review Nov 16. No rollback, title/H1/body edit, deployment or cache purge.

## 2026-10-26

### Internal link: Print-resolution guide supports the format comparison

**Affected:** what-resolution-for-print → best-high-resolution-image-format
**Why:** Fresh GSC Sep 26–Oct 23: source 25 clicks / 7,984 impressions at position 5.88; destination 3 / 1,428 at 7.68. Both are self-canonical, indexed, topic-relevant 200s; the stronger print guide had zero contextual body links to the format comparison. Existing experiments remain HOLD/GATED/STOP; destination demand varied at stable rank, so no new snippet test or duplicate post.
**Changes:** Added one sentence under `Tips for Print-Ready Photos`, linking **high-resolution image formats for print and archiving** to the existing canonical comparison. Only `content` and `updated_at` changed; title/H1, descriptions, original paragraphs, CTAs, media and destination content unchanged. API readback exactly matches body SHA256 `eb24994a1eed700ee2e3251e7d19e3692e0fba20649266b80c91baf32724ea35`; removing the added sentence reproduces the original body SHA256 `3b8bd6bd5267d4f6e274fb990299b263a6c5eb887932f13cdb53486e68e1e06a`. Fresh backup `backup_2026-10-26_10-39-59.{schema,data}.sql.gz` passed extraction/byte comparison, listing and gzip checks before PATCH 200 at `2026-10-26T17:41:12.987734+00:00`. Normal public rendered article exposes exactly one followed link; both pages remain 200 / one self-canonical / index-follow. Reopened the existing source indexing row (no duplication or manual-submission claim). Post-write crawl check Nov 2; 14 complete days Oct 27–Nov 9, earliest conservative final-data readback Nov 13. Live via API, no code deployment needed; no traffic lift claimed.

### Rollback: Three measured Three Kings losses

**Affected:** topaz-labs-free-trial, best-ai-upscaler, how-to-upscale-youtube-thumbnails
**Why:** Final GSC through Oct 22 closes the public-exposure windows: Topaz description 5.00→3.57 clicks/day (impressions −11%, position −1.3); best-ai body 0.86→0.64 (impressions +28%, position +1.9); YouTube body 15→12 clicks/14 days (exact 0.8 LOSS threshold; impressions −13%, position −0.1). No ≤−40% stable-position demand-collapse exception. These are policy stop-losses, not proof of causation.
**Changes:**

- `topaz-labs-free-trial` — restored exact recorded pre-rung-2 `seo_description`; body and other fields unchanged.
- `best-ai-upscaler` — restored exact recorded pre-rung-3 `content`; metadata unchanged.
- `how-to-upscale-youtube-thumbnails` — bounded rung-3 rollback removed the diagnostic proof module, retaining the corrected opening, official upload guidance, factual guest/DPI/fidelity corrections and subsequent R2 image migration. Full old-body restoration would reintroduce false claims and obsolete image URLs; no prior value guessed. The API recalculated `reading_time` as expected.
- Fresh schema/data backups before EACH PATCH: `backup_2026-10-26_09-18-22`, `backup_2026-10-26_09-21-37`, `backup_2026-10-26_09-22-50` (`backups/*.{schema,data}.sql.gz`). Each passed extraction/byte comparison, `yarn db:backups` and `gzip -t`; earlier backups retained.
- All three PATCHes returned 200. Authenticated GETs exactly match replacement fields/hashes; normal rendered public HTML confirms each rollback with 200, one self-canonical and index/follow. Ledger records three diagnostic rollback rows without advancing rungs; measurement Oct 27–Nov 9, earliest conservative final-data review Nov 13. Indexing rows reopened in place; current GSC crawls predate the rollbacks, browser connection timed out, no manual request claimed. TikTok row separately API-resolved from successful Oct 23 post-edit crawl; its Nov 6 gate unchanged.

## 2026-10-19

### SEO: TikTok PFP title-only CTR test

**Affected:** tiktok-profile-picture-ideas
**Why:** Fresh GSC Sep 19–Oct 16: 22 clicks / 8,607 impressions, position 7.97. Consecutive final 14-day windows have nearly identical impressions/position (4,305 at 7.98 → 4,257 at 7.97) and weak CTR (0.14% → 0.38%); the canonical owns the PFP queries but its old title omitted `PFP`. No edit since July 6 and no overlapping experiment. Existing eleven manager rows stay HOLD/GATED/STOP.
**Changes:** Only `seo_title` → `TikTok Profile Picture Ideas: 8 PFP Styles (2026)` (49 chars). Title/H1, descriptions, body, CTAs, media, slug and status unchanged; API GET proves only `seo_title`/`updated_at` changed and body SHA256 remains `3f619d58bff5fc2f1aa1e19c7fc3385cb4823e5f271cd5eb7333b5e87067ab49`. Fresh verified backup `backup_2026-10-19_10-35-08.{schema,data}.sql.gz` preceded PATCH 200 at `2026-10-19T17:39:14.893624+00:00`; normal HTML and refreshed browser DOM expose the new title with 200/self-canonical/index-follow. Recorded reversible rung 1 and added recurring daily collection. Measurement Oct 20–Nov 2, earliest final-data verdict Nov 6; pending GSC request recorded once. No deployment required for the live API edit; repo changes stay local-only.

## 2026-10-15

### Verification: Best-image rung-3 final public copy confirmed

**Affected:** best-image-upscaler
**Changes:** No production blog edit or rollback. The normal rendered article now exposes both the evidence module and corrected closing CTA (200, self-canonical, index/follow); authenticated API body SHA256 remains `f3180ce35db4a0f7b910faa9a2bddae130d2fc66bb4a0efa74e8b84a555473a9`. Retained the final Oct 12 DB write, rung 3 and exact prior body; anchored measurement to first confirmed final-copy exposure Oct 15, not the earlier partial article. URL Inspection reports `Submitted and indexed`, indexing allowed, successful post-write crawl `2026-10-13T17:00:05Z` and matching canonicals; resolved the existing indexing row as API-resolved, not a manual request. Measure Oct 16–29; earliest final-data verdict Nov 2.

## 2026-10-13

### SEO: Best-free flagship recovery — title, description and body positioning

**Affected:** best-free-ai-image-upscaler-2026-tested-compared
**Why:** CTR fell from ~9.6% to 2.4% at a flat position of 5–6 after the 2026-09-10 title/description rewrite; the body also told readers our tool is "not the better fit".
**Changes:**

- `title`/`seo_title` → `Best Free AI Image Upscaler Online 2026: 12 Compared`; `description`/`seo_description` → factual 150-character snippet without "Published by MyImageUpscaler".
- Body: removed self-negating lines, "welcome credits" → "free credits". Account requirement, no-benchmark disclosure and competitor facts unchanged.
- Backup `backup_2026-10-13_16-09-52` verified with `gzip -t` before the write. Live HTML serves the new title/description.
  **Readback:** 2026-10-27, CTR > 5% at position ≤ 6.

## 2026-10-12

### SEO: Best-image-upscaler rung-3 workflow evidence pass — final public copy pending

**Affected:** best-image-upscaler
**Why:** Final GSC through Oct 8 closed the Sep 24 rollback cooling-off window. The manager authorized rung 3 at position 11.8 with 7 clicks / 1,985 impressions (0.35% CTR). The rollback's diagnostic LOSS is not a reason to reapply the failed description. Query/page evidence supports software-workflow and PNG-selection gaps; the canonical free-comparison owner remains unchanged.
**Changes:**

- Changed only `content`: direct workflow answer plus an above-fold reproducible equal-size evaluation, PNG/transparency explanation and computed resolution proof. Linked live ON1, Topaz and W3C primary sources; no invented tests or vendor scores. Corrected four stale ten-credit claims to region-dependent availability within the same content rung; metadata, slug, status and existing media remained unchanged.
- Fresh schema/data backup `backup_2026-10-12_09-31-36` passed test extraction/byte comparison, `yarn db:backups` and `gzip -t` before the initial write. Final audit found an additional closing-CTA ten-credit claim; after another fully verified backup `backup_2026-10-12_09-44-12`, a surgical factual completion changed that clause within the same rung/date, not a second experiment. Final PATCH `200` at `2026-10-12T16:46:09.796203+00:00`; GET content SHA256 `f3180ce35db4a0f7b910faa9a2bddae130d2fc66bb4a0efa74e8b84a555473a9`. Exact pre-rung body retained, SHA256 `fddb86f4a921147fe9fae9374967e2331873ff470077e4562e51945e9775cf94`; older backups retained.
- Normal public URL returns 200, self-canonical, index/follow and exposes the new evidence module, not script/RSC text, but three final-copy checks still show the old closing CTA. **End-to-end completion is pending:** ledger HOLD and indexing deferred until the normal article exposes the corrected final copy. No new rung, broad purge or deployment. Existing indexing row updated in place; GSC browser control timed out and no manual request is claimed. Start 14 complete GSC days from first confirmed final-copy exposure, plus exporter holdback; no fixed target verdict date yet.

## 2026-10-08

### Verification: YouTube rung-3 public exposure confirmed

**Affected:** how-to-upscale-youtube-thumbnails
**Changes:** No new blog edit. The normal public rendered article now contains the diagnostic module; authenticated API SHA256 remains `1e8e067b7bc53313c50e9802a16bcd92e9e3f825213d353c2f736b1a785f7fc9`. Retained the Oct 5 DB write and exact prior body; anchored the measurement date to first confirmed public exposure Oct 8. URL Inspection reports `Submitted and indexed`, successful Oct 7 post-write crawl and matching canonicals; existing indexing row API-resolved, not manually requested. Earliest final-data verdict: Oct 26.

## 2026-10-05

### SEO: YouTube thumbnail rung-3 diagnostic proof pass — public exposure pending

**Affected:** how-to-upscale-youtube-thumbnails
**Why:** Final GSC through 2026-10-01 judged rung 2 FLAT (1.00→0.93 clicks/day, impressions +4%, position −0.2), with the current page still at position 6.5 and 13 clicks / 3,854 impressions. The blur/low-quality query cluster remains owned by this URL; fragment sitelinks are not competing canonical pages.
**Changes:**

- Changed only production `content`: direct diagnostic answer, reproducible original/export/YouTube comparison, pixel-count proof, and linked current official upload requirements; corrected contradictory DPI, upload and guest-access claims within that same body field. No title, meta, slug, canonical, media or publishing-status changes.
- Fresh schema/data backup passed the full backup/list/gzip gate. API readback exactly matches SHA256 `1e8e067b7bc53313c50e9802a16bcd92e9e3f825213d353c2f736b1a785f7fc9` at `2026-10-05T16:33:09.439607+00:00`.
- Public HTML verification remains **pending**: the normal URL returns 200/self-canonical/indexable/cache HIT but still renders the prior body. The ledger retains the exact prior body and explicitly HOLDs measurement until public exposure is verified. No GSC request was confirmed.

## 2026-09-24

### SEO: Three Kings rung-3 tests and description rollback

**Affected:** best-ai-upscaler, topaz-video-upscaler, best-image-upscaler
**Why:** Final GSC data through 2026-09-20 judged the 2026-09-04 best-ai and Topaz description rungs as wins and eligible for rung 3. The best-image description rung was a LOSS with impressions up and position improved, ruling out a demand-collapse excuse for the click decline.
**Changes:**

- `best-ai-upscaler` — added an above-fold evidence module covering the four image jobs, fidelity/artifact/workflow checks, and a preserve-versus-invent decision rule.
- `topaz-video-upscaler` — added an above-fold direct answer and evidence table distinguishing Topaz Video, the Pro tier, and legacy Video Enhance AI terminology.
- `best-image-upscaler` — restored the exact pre-rung-2 `seo_description`; title, body, slug, and canonical were unchanged.

## 2026-09-21

### SEO: Three Kings Topaz rung-2 and poster rung-3 tests

**Affected:** topaz-labs-free-trial, poster-size-dimensions-pixels
**Why:** Final GSC data through 2026-09-17 closed both prior windows. Topaz's rung 1 was a WIN but remained below the rank-band CTR threshold at position 7.3; the poster refresh was FLAT at position 6.1 with a persistent zero-click head query and an above-fold proof gap around effective PPI.
**Changes:**

- `topaz-labs-free-trial` — changed only `seo_description` to answer the current no-trial policy, two-day refund window, and legacy/web/desktop term differences directly.
- `poster-size-dimensions-pixels` — tightened the above-fold 24×36 answer, standardized pixel-density guidance as PPI, corrected the 4000×3000 print example, and added an effective-PPI calculation showing that DPI metadata alone does not create pixels.

## 2026-09-14

### SEO: YouTube thumbnail rung-2 description test

**Affected:** how-to-upscale-youtube-thumbnails
**Why:** Final GSC data through 2026-09-10 closed the prior title window with the page at position 6.9 and 0.53% CTR, leaving a qualified snippet gap. Search results emphasized direct fixes and concrete thumbnail dimensions.
**Changes:**

- `how-to-upscale-youtube-thumbnails` — changed only `seo_description` to an action-led 1280×720/2560×1440 size, export, and compression checklist; title, H1, body, slug, and canonical stayed unchanged.

## 2026-09-10

### SEO: Three Kings regression rollbacks

**Affected:** best-free-ai-image-upscaler-2026-tested-compared, fixing-pixelated-photos, photo-restoration-program
**Why:** Final GSC evidence kept all three proof-led body experiments classified as regressions. Exact anchors allowed bounded reversal without guessing full prior bodies or restoring stale credit claims.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — restored the prior meta description and H1; removed the failed proof module.
- `fixing-pixelated-photos` — restored the prior meta description and opening; removed the failed proof module.
- `photo-restoration-program` — removed only the failed comparison expansion; retained truthful metadata and five-credit copy.

## 2026-09-07

### SEO: Blog index parameter noindex signal

**Affected:** blog index route
**Why:** Fresh GSC through 2026-09-04 showed parameterized blog index URLs such as `/en/blog?page=7&q=guides` and `/blog?page=2&q=4k` receiving impressions while live HTML canonicalized them to `/blog` but still allowed indexing.
**Changes:**

- `app/[locale]/blog/page.tsx` — kept clean `/blog` indexable, but switched non-empty search filters and page values other than `1` to `noindex, follow` while preserving the clean canonical.

## 2026-09-04

### SEO: Three Kings rung-2 description tests

**Affected:** best-ai-upscaler, topaz-video-upscaler, best-image-upscaler
**Why:** Final GSC data through 2026-08-31 closed each page's prior ladder window. The manager marked all three eligible for one-variable rung-2 tests; the replacements clarify the tested scope and decision factors without changing titles, H1s, body copy, slugs, or canonicals.
**Changes:**

- `best-ai-upscaler` — changed only `seo_description` to state the 12-test scope, image use cases, quality/artifact criteria, free limits, speed, and privacy.
- `topaz-video-upscaler` — changed only `seo_description` to surface price, restoration, stabilization, frame interpolation, hardware, and free/cloud alternatives.
- `best-image-upscaler` — changed only `seo_description` to compare 12 free/paid tools across quality, pricing, privacy, batch support, and print workflow.

## 2026-09-03

### SEO: Three Kings striking-distance refresh

**Affected:** poster-size-dimensions-pixels, photoshop-upscale-image
**Why:** The 2026-08-04→2026-08-31 query/page GSC audit found both pages at positions 5–15 with weak above-fold phrase alignment.
**Changes:**

- `poster-size-dimensions-pixels` — changed the production title, SEO title, description, and SEO description to lead with generic `poster size in pixels` intent while retaining the 24×36 answer.
- `photoshop-upscale-image` — changed only the production hero description so sentence one directly answers how to upscale an image in Photoshop; retained the existing H1, SEO title, SEO description, slug, and body.

## 2026-08-31

### Edit: Topaz free-trial alternative-led snippet

**Affected:** topaz-labs-free-trial
**Why:** Fresh 28-day GSC through 2026-08-28 and the governing Phase 6 PRD showed the mature Topaz free-trial cluster still click-constrained (`topaz free`: 1,197 impressions / 13 clicks / avg position 9.03; `topaz photo free trial`: 284 / 0 / avg position 5.03). The title/H1/body facts already passed, so the safe action was a narrow SEO description/body-support edit rather than a duplicate post or factual Topaz rewrite.
**Changes:**

- `topaz-labs-free-trial` — changed production `seo_description` from negation-first to alternative-led, kept Topaz trial facts intact, and added above-fold body support for MyImageUpscaler as a browser-based alternative with five welcome credits after signup.

## 2026-08-17

### Edit: Best-free upscaler proof-led CTR support pass

**Affected:** best-free-ai-image-upscaler-2026-tested-compared
**Why:** Fresh 28-day GSC through 2026-08-14 showed the 2026-07-20 title test matured but the exact 2026 best-free-upscaler cluster still had 2,295 impressions / 0 clicks / avg position 6.51 in the audit subset; broad page CTR was healthy, so the safe move was body/snippet support rather than another title test or a duplicate post.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — updated production description/SEO description, aligned the H1 with the winning SERP title, added a "What Our 2026 Test Actually Found" proof module, and corrected the stale `10 free credits` body claim to `5 welcome credits`.

## 2026-08-13

### SEO: Bulk roundup evidence repair

**Affected:** best-bulk-image-upscalers-2026
**Why:** The local roundup needed to satisfy the comparison checklist without presenting unrun tools, versions, or quality claims as tested evidence.
**Changes:**

- `best-bulk-image-upscalers-2026` — narrowed the comparison to a reproducible local Sharp 0.34.5 four-input record, added provenance-backed visuals, explicit limitations, a verdict table, and updated publication boundaries.

## 2026-08-10

### Edit: Pixelated photos proof-led CTR support pass

**Affected:** fixing-pixelated-photos
**Why:** Fresh 14-day GSC through 2026-08-07 showed the 2026-07-27 title-only test did not clear the recorded trigger: `/blog/fixing-pixelated-photos` had 33,152 impressions / 7 clicks / 0.021% CTR / avg position 9.22, and `how to fix pixelated photos` had 32,210 impressions / 0 clicks / avg position 8.83 on the same canonical URL.
**Changes:**

- `fixing-pixelated-photos` — changed production description/SEO description to a tested 2x/4x AI workflow snippet; rewrote the opening to answer the query directly; added a "What Actually Works on Pixelated Photos" proof/limitation module; corrected remaining stale `10 free credits` body claims to `5 welcome credits`.

## 2026-07-20

### SEO: Best-Free Upscaler SERP Title Test

**Affected:** best-free-ai-image-upscaler-2026-tested-compared
**Why:** Fresh GSC data through 2026-07-17 showed the exact `best free ai image upscaler 2026` cluster still at page-one positions with zero clicks after the 2026-06-29 description test: 2,189 impressions / 0 clicks / avg position 5.95 in the latest 28 days, and 7,048 impressions / 0 clicks in the 90-day view.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — changed `title` and `seo_title` to `Best Free AI Image Upscaler 2026: Only 3 Worked`; left description, H1/body, canonical, and indexability unchanged for a narrow title-only CTR test.

## 2026-07-03

### SEO: CTR / Ranking Lift Pass

**Affected:** fixing-pixelated-photos, best-ai-upscaler, topaz-video-upscaler
**Why:** Fresh 90-day GSC/GA4 data showed high impressions with weak CTR/rank capture: `/blog/fixing-pixelated-photos` had 61,183 impressions and 3 clicks, `/blog/best-ai-upscaler` had 13,287 impressions and 14 clicks, and `/blog/topaz-video-upscaler` had 18,280 impressions and 7 clicks.
**Changes:**

- `fixing-pixelated-photos` — updated SEO title/description for the `fix pixelated photos` / `stop pixelated photos` query cluster and tightened the above-fold direct answer.
- `best-ai-upscaler` — changed title/SEO title/descriptions to `Best AI Image Upscaler Websites 2026: 12 Tested`, rewrote the opening, and added a quick-answer comparison table.
- `topaz-video-upscaler` — changed title/SEO title/descriptions to `Topaz Video AI vs Alternatives 2026: Price & Features` and aligned the first H2/intro with `Topaz Video AI vs alternatives 2026` demand.

## 2026-06-29

### SEO: Blog Growth Maintenance CTR Description Test

**Affected:** best-free-ai-image-upscaler-2026-tested-compared
**Why:** `blog-performance-monitor` found persistent zero-click exact-query rows in the current 14-day GSC window: `best free ai image upscaler 2026` had 1,316 impressions at position 5.0 and `best ai image upscaling tools 2026` had 458 impressions at position 5.9.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — updated `description` and `seo_description` only; title/H1/content stayed unchanged because page-level CTR improved after the 2026-06-07 refresh.

## 2026-06-20

### SEO: Blog Thin Content Scan — Video Upscaling Software

**Affected:** video-upscaling-software
**Why:** Fresh 90-day GSC+GA scan found 1,989 impressions, 0 clicks, avg position 13.6, no recent-edit/indexing blocker, and clear SERP demand for `best video upscaling software 2026` / `video upscaling software`.
**Changes:**

- `video-upscaling-software` — retitled around best video upscaling software 2026, tightened SEO description, added an above-fold direct answer/use-case matrix, and linked to the Topaz Video AI support guide.

Track all blog changes made via skills. **Read the last 30 lines before starting. Append an entry when done.**

```bash
# Read recent changes
tail -60 .claude/skills/blog-changelog.md

# Append entry (adjust date/content as needed)
cat >> .claude/skills/blog-changelog.md << 'EOF'

## YYYY-MM-DD

### [Type]: [Short title]
**Affected:** [slug(s) or "N posts"]
**Why:** [1-2 sentences on the reasoning]
**Changes:**
- `slug` — what was done
EOF
```

## 2026-05-31

### SEO: Best-Free Upscaler CTR Title Test

**Affected:** best-free-ai-image-upscaler-2026-tested-compared
**Why:** 2026-05-31 GSC follow-up showed the page ranking around positions 5–6 for `best free ai image upscaler 2026` variants with 0% CTR, making it the strongest narrow title-test candidate.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — changed `seo_title` to `Best Free AI Image Upscaler 2026: 12 Tested` and tightened `seo_description` around no signup, no watermark, 4K output, speed, limits, and realistic detail.

---

## 2026-04-06

### SEO: CTR Fixes — Meta Descriptions Rewritten

**Affected:** 6 posts
**Why:** GSC showed 19k impressions/90d but near-zero CTR on top blog posts. Root causes: featured snippet trap (description answered the question directly) and descriptions lacking any hook or reason to click.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — Added "One Clear Winner" hook + "try it free" CTA
- `ai-image-upscaling-vs-sharpening-explained` — Broke featured snippet trap: old desc directly answered the question causing 0 clicks at pos 3.2; new desc creates curiosity instead
- `best-ai-upscaler` — Added "which ones to avoid" curiosity framing
- `upscale-image-for-print-300-dpi-guide` — Reframed around "blurry prints?" pain point
- `photo-enhancement-upscaling-vs-quality` — "Wrong choice makes it worse" framing
- `free-ai-upscaler-no-watermark` — Added "outperforms paid tools" differentiation claim

### SEO: Internal Links Added — Topical Cluster

**Affected:** 5 posts (13 links added)
**Why:** Top impression posts had zero cross-links despite covering tightly related topics. Created an upscaling topical cluster to distribute link equity and reduce bounce.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — 4 links added: → photo-enhancement-upscaling-vs-quality, → upscale-image-for-print-300-dpi-guide, → how-to-upscale-anime-images-with-ai, → free-ai-upscaler-no-watermark
- `ai-image-upscaling-vs-sharpening-explained` — 2 links added: → upscale-image-for-print-300-dpi-guide, → photo-enhancement-upscaling-vs-quality
- `upscale-image-for-print-300-dpi-guide` — 3 links added: → ai-image-upscaling-vs-sharpening-explained, → why-photos-blurry-when-printed, → what-resolution-for-print
- `photo-enhancement-upscaling-vs-quality` — 3 links added: → best-free-ai-image-upscaler-2026-tested-compared, → ai-image-upscaling-vs-sharpening-explained, → how-to-fix-a-grainy-photo
- `free-ai-upscaler-no-watermark` — 2 links added: → best-free-ai-image-upscaler-2026-tested-compared, → best-free-ai-image-upscaler-tools-2026

## 2026-04-06

### SEO: Cannibalization Fix — Unpublish + 301 Redirect Duplicate Posts

**Affected:** 3 posts unpublished, 6 redirect rules added (3 slugs + locale variants)
**Why:** GSC confirmed 3 pairs of posts competing for the same queries, splitting authority and preventing any from ranking well. Kept the stronger canonical in each pair; redirected duplicates.
**Changes:**

- `best-free-ai-image-upscaler-tools-2026` — unpublished → 301 to `best-free-ai-image-upscaler-2026-tested-compared`
- `best-image-upscaling-tools-2026` — unpublished → 301 to `best-free-ai-image-upscaler-2026-tested-compared`
- `photo-enhancement-upscaling-vs-quality` — unpublished → 301 to `ai-image-upscaling-vs-sharpening-explained` (pos 3.2, clearly preferred by Google)
- `next.config.js` — added 6 permanent redirect rules (slug + locale-prefixed variants)

## 2026-04-15

### SEO: SERP title truncation fixes (13 posts)

**Affected:** best-free-ai-image-upscaler-2026-tested-compared, ai-image-upscaling-vs-sharpening-explained, free-ai-upscaler-no-watermark, best-ai-image-quality-enhancer-free, upscale-image-for-print-300-dpi-guide, best-ai-upscaler, how-to-upscale-images-without-losing-quality, how-to-make-low-resolution-photo-high-resolution, noise-reduction-for-photos, ai-vs-traditional-image-upscaling, how-to-upscale-images, how-to-fix-blurry-photos-with-ai, how-to-upscale-images-for-ecommerce
**Why:** GSC audit (blog-ctr-audit-2026-04-15.md) revealed 36,000+ monthly impressions with near-zero CTR driven by SERP title truncation. Top posts had titles 60-70 chars (Google truncates at ~60). Also fixed 5 intent mismatches (titles not matching dominant query intent) and 2 over-length descriptions.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — seo_title 68→49 chars, seo_description 161→151 chars
- `ai-image-upscaling-vs-sharpening-explained` — seo_title 67→56 chars (intent: opinion→explainer), seo_description 169→138 chars
- `free-ai-upscaler-no-watermark` — seo_title: added "No Signup" qualifier (55 chars)
- `best-ai-image-quality-enhancer-free` — seo_title 66→53 chars, fixed "enhancer"→"sharpener" keyword mismatch
- `upscale-image-for-print-300-dpi-guide` — seo_title 70→49 chars, seo_description 165→138 chars
- `best-ai-upscaler` — seo_title 67→52 chars
- `how-to-upscale-images-without-losing-quality` — seo_title 66→51 chars
- `how-to-make-low-resolution-photo-high-resolution` — seo_title: added "How to" signal for 61% how-to intent
- `noise-reduction-for-photos` — seo_title: added "How to" signal for 55% how-to intent
- `ai-vs-traditional-image-upscaling` — seo_title 70→51 chars
- `how-to-upscale-images` — seo_title: added "Free" for 100% free-tool intent
- `how-to-fix-blurry-photos-with-ai` — seo_description 165→152 chars
- `how-to-upscale-images-for-ecommerce` — seo_description 163→157 chars

## 2026-04-23

### SEO: CTR Quick Wins — Title/Meta Rewrites for 9 Posts (GSC+GA4 Data-Driven)

**Affected:** best-free-ai-image-upscaler-2026-tested-compared, ai-image-upscaling-vs-sharpening-explained, free-ai-upscaler-no-watermark, upscale-image-for-print-300-dpi-guide, best-ai-image-quality-enhancer-free, ai-vs-traditional-image-upscaling, noise-reduction-in-image, gif-upscaler, how-to-enhance-image-quality-with-ai
**Why:** GSC+GA4 analysis revealed top 5 blog posts at positions 3-10 with 0.00-0.29% CTR (expected 2-12%). Combined 47K impressions generating only 26 clicks. AI Overviews confirmed on 3 of 4 key queries. Applied contrarian/proof/curiosity title strategies to differentiate from AI Overview answers. Also fixed 4 intent mismatches flagged by blog audit.
**Changes:**

CTR deficit fixes (seo_title + seo_description):

- `best-free-ai-image-upscaler-2026-tested-compared` — "12 Free AI Upscalers Tested — Only 3 Are Worth Using" + contrarian description (30,908 impr → target 2% CTR)
- `ai-image-upscaling-vs-sharpening-explained` — "AI Upscaling vs Sharpening: Which Fixes Blurry Photos?" + practical decision guide description (3,195 impr, 0 clicks at pos 3.7)
- `free-ai-upscaler-no-watermark` — "Free AI Image Upscaler — No Watermark, No Signup, Instant" + action-oriented description (4,635 impr)
- `upscale-image-for-print-300-dpi-guide` — "Upscale Any Photo to 300 DPI for Print — Free AI Tool" + use-case description (3,052 impr)
- `best-ai-image-quality-enhancer-free` — "Best Free AI Image Quality Enhancer (Tested May 2026)" + social proof description (5,607 impr)

Intent mismatch fixes (seo_title only):

- `ai-vs-traditional-image-upscaling` — "AI vs Traditional Upscaling Explained — Which Works Better?" (explainer intent 38%)
- `noise-reduction-in-image` — "What Is Noise Reduction in Images? How to Fix Grainy Photos" (explainer intent 100%)
- `gif-upscaler` — "Free GIF Upscaler: Enhance Animated GIFs with AI" (free-tool intent 100%)
- `how-to-enhance-image-quality-with-ai` — "AI Image Enhancers Compared: Which Improves Quality?" (comparison intent 100%)

### Tools Enhancement

- `ga-fetch.cjs` — Fixed (not set) landing pages: switched from `landingPagePlusQueryString` to `pagePath` with auto-fallback. Result: 0% (not set), 216 pages with 4,436 sessions (was 89% not set)
- `audit-blog-seo.cjs` — Added `--suggest` flag generating title/meta candidates per flagged post
- `ctr-tracker.cjs` — New script for before/after CTR measurement with snapshot tracking
- Baseline snapshot captured: 26 clicks / 47,397 impressions / 1,740 missed clicks (top 5 posts)

## 2026-04-23

### SEO: Phase 3B — pSEO Meta Description Audit (160 descriptions fixed)

**Affected:** 23 pSEO data files, ~160 meta descriptions
**Why:** PRD Phase 3B flagged that AI tool pages claimed "free" unconditionally without mentioning the credit/signup model. Users hitting a credit wall after clicking "free tool" links drives high bounce and trust loss.
**Changes:**

- Replaced "Free online tool." → "Free for your first images." across all AI-powered tool pages
- Replaced "Try free!" / "Try it free!" → "Free for your first images." where used as an unconditional free claim
- Intentionally skipped genuinely free browser-based tools: social-media-resize.json (resizers), bulk-tools.json (bulk resizer with "no upload"), free.json (background remover with "no signup"), interactive-tools.json format converters (PNG→JPG etc.)
- Files updated: ai-features, alternatives, bulk-tools, camera-raw, comparison, comparisons-expanded, competitor-comparisons, content, device-specific, device-use, format-conversion, format-scale, formats, free, guides, industry-insights, personas-expanded, photo-restoration, platform-format, platforms, scale, technical-guides, tools, use-cases, use-cases-expanded

## 2026-04-26

### SEO: CTR Fix — GSC Keyword Gap Resolution for 32K Impression Post

**Affected:** best-free-ai-image-upscaler-2026-tested-compared
**Why:** 32,377 impressions with only 9 clicks (0.03% CTR) at position 7.5. Only 20% keyword overlap with top GSC queries. Missing keywords: best, image, upscaler, 2026, online, tools, signup, myimageupscaler. CTR at positions 8-10 was 0.0% vs expected 2-3%.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — seo_title 47→59 chars, seo_description 141→136 chars
- New seo_title: "Best Free AI Image Upscaler 2026: Tested, No Signup, Online" (includes all top GSC query keywords)

## 2026-04-27

### SEO: Content Gap Fixes — Feature Synonyms + 4K/8K + Modifier Coverage

**Affected:** best-free-ai-image-upscaler-2026-tested-compared
**Why:** /content-gap analysis (90-day GSC pull) identified 3 content-level gaps in the high-impression post: "denoiser/sharpener/deblurrer/enlarger" feature synonyms absent from page (124 impressions), no "4K/8K" resolution mentions despite 262 impressions for those queries, and no explicit "no registration" language (39 impressions). Snippet/seo_title already updated on 04-26.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — intro: "upscaler websites in 2026 let you upscale images to 4K or 8K resolution" (adds websites + 4K/8K)
- `best-free-ai-image-upscaler-2026-tested-compared` — "When You Need More" section: "AI denoising, deblurring, sharpening, image enlargement" replacing "noise reduction, sharpening" (adds denoiser/deblurrer/enlarger synonyms)
- `best-free-ai-image-upscaler-2026-tested-compared` — How to Use: "No account. No registration. No credit card." (adds registration)
- New seo_description: "We tested the best free AI image upscalers online in 2026. No signup, no watermarks. See which tools actually work for upscaling images." (strong CTA with missing keywords)
- H1 unchanged — already matches query intent

## 2026-05-06

### SEO: Next Steps Batch 1 Three Kings Refresh

**Affected:** best-free-ai-image-upscaler-2026-tested-compared, ai-image-upscaling-vs-sharpening-explained, best-ai-image-quality-enhancer-free, free-ai-upscaler-no-watermark, upscale-image-for-print-300-dpi-guide
**Why:** GSC showed strong positions and impressions but weak CTR for the top Batch 1 pages in `docs/SEO/reports/seo-next-steps-2026-05-05.md`.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — title, seo_title, H1, and first paragraph now front-load "Best Free AI Image Upscaler 2026".
- `ai-image-upscaling-vs-sharpening-explained` — title, seo_title, H1, first paragraph, answer block, comparison table, FAQ, and tool links updated for explainer/snippet intent.
- `best-ai-image-quality-enhancer-free` — title, seo_title, H1, and first paragraph shifted to "Best Free AI Image Sharpener Online 2026".
- `free-ai-upscaler-no-watermark` — title, seo_title, H1, and first paragraph aligned to "Best Free AI Image Upscaler ... No Watermark".
- `upscale-image-for-print-300-dpi-guide` — title, seo_title, H1, and first paragraph aligned to "Upscale Image to 300 DPI for Print".

## 2026-05-12

### Publish: 16x-upscaling-does-it-work

**Why:** `blog-opportunities-publisher` found a distinct 16x upscaling opportunity in 90-day GSC data: 312 impressions, 36 clicks, and existing demand landing mostly on `/scale/upscale-16x`, with no dedicated blog guide in topic tracking.
**Changes:**

- Published `16x-upscaling-does-it-work` — guide explaining when 16x upscaling works, when it creates artifacts, and how to choose 4x, 8x, or 16x.
- Generated and uploaded a unique featured image via Replicate because the blog API requires unique featured images.
- Reused existing inline workflow/comparison images and added contextual links to `/scale/upscale-16x`, `/scale/upscale-8x`, `/scale/ai-upscaler-4x`, and `/tools/ai-image-upscaler`.

### SEO: May Traffic Growth Plan Refresh

**Affected:** best-free-ai-image-upscaler-2026-tested-compared
**Why:** `docs/SEO/reports/traffic-growth-plan-2026-05-12.md` showed 25,448 impressions and 6 clicks for the canonical best-free-upscaler page, with missing snippet/modifier coverage for no signup, no watermark, online, 4K/8K, denoiser, sharpener, deblurrer, and enlarger queries.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — updated Supabase post via `/api/blog/posts/[slug]` with May 12 first sentence, short-answer block, expanded comparison table, modifier FAQs, and canonical sharpening guide link.
- `best-free-ai-image-upscaler-2026-tested-compared` — updated description and SEO description to include no-signup, no-watermark, 4K/8K, speed, free limits, and realistic detail.

### SEO: Metadata Backlog Cleanup

**Affected:** sample-article-title-for-testing, ai-upscaler-muryou-osusume, old-damaged-photos, photo-noise-reduce, fixing-pixelated-photos, how-to-enlarge-photo-without-losing-quality, free-photo-restoration-app
**Why:** `docs/SEO/reports/traffic-growth-plan-2026-05-12.md` Priority 8 flagged one test article and six short metadata records.
**Changes:**

- `sample-article-title-for-testing` — unpublished to draft because it is test/webhook content.
- `ai-upscaler-muryou-osusume`, `old-damaged-photos`, `photo-noise-reduce`, `fixing-pixelated-photos`, `how-to-enlarge-photo-without-losing-quality`, `free-photo-restoration-app` — expanded Supabase SEO descriptions; `fixing-pixelated-photos` also received a fuller public description.

## 2026-05-19

### SEO: CTR Links + Static Blog Sitemap Recovery

**Affected:** best-free-ai-image-upscaler-2026-tested-compared, best-ai-image-quality-enhancer-free, free-ai-upscaler-no-watermark, static blog sitemap set
**Why:** Fresh GSC showed click loss concentrated in high-impression blog clusters, plus live 200 static posts excluded from the sitemap by a stale blocklist.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — updated SEO title/description and changed homepage CTAs to `/tools/ai-image-upscaler`.
- `best-ai-image-quality-enhancer-free` — updated SEO title/description and changed generic homepage CTAs to `/tools/ai-photo-enhancer`.
- `free-ai-upscaler-no-watermark` — updated SEO title/description, changed the final CTA to `/tools/ai-image-upscaler`, and added a canonical support link to the complete 2026 comparison.
- Static blog posts that now return 200 were removed from the sitemap blocklist; intentional cannibalization redirect slugs remain blocked.

## 2026-05-24

### SEO: CTR Recovery Metadata Pass

**Affected:** best-free-ai-image-upscaler-2026-tested-compared, ai-image-upscaling-vs-sharpening-explained, best-ai-upscaler, free-ai-upscaler-no-watermark, how-to-upscale-anime-images-with-ai
**Why:** Fresh GSC showed the latest click loss concentrated in blog SERP CTR: 2026-05-07 to 2026-05-20 clicks -40.89%, impressions -1.35%, CTR -40.08%, with blog pages at 0.48% CTR.
**Changes:**

- `best-free-ai-image-upscaler-2026-tested-compared` — SEO title/description changed to a tighter real-test SERP promise.
- `ai-image-upscaling-vs-sharpening-explained` — SEO title/description changed to match the exact "what is the difference" query.
- `best-ai-upscaler` — SEO title/description changed from tested-sites language to comparison intent.
- `free-ai-upscaler-no-watermark` — SEO title/description changed to emphasize no watermark and no signup.
- `how-to-upscale-anime-images-with-ai` — SEO title/description changed to lead with anime-specific best-free/tool-test intent.

## 2026-06-05

### SEO: Blog Thin Content Refresh

**Affected:** poster-size-dimensions-pixels, what-resolution-for-print, best-image-upscaler, best-free-ai-photo-enhancer-online, how-to-upscale-midjourney-images-for-print, photoshop-upscaler-vs-ai-tools, how-to-upscale-youtube-thumbnails
**Why:** `docs/SEO/reports/blog-thin-content-scan-2026-06-05.md` found P2/P3 pages with GSC demand, weak CTR or weak engagement, and clearer query intent than the current content served.
**Changes:**

- `poster-size-dimensions-pixels` — retitled around 24x36 poster pixels, added first-screen 150/200/300 DPI table, and strengthened print-readiness/upscaler CTA.
- `what-resolution-for-print` — retitled around 8x10 print resolution, added above-fold 2400 x 3000 answer block, and linked to the poster chart plus 300 DPI print guide.
- `best-image-upscaler` — retargeted as a free-vs-pro support comparison and added one-way support links to the canonical 2026 free-upscaler comparison.
- `best-free-ai-photo-enhancer-online` — added enhancer-vs-upscaler-vs-sharpener clarification, proof/test modules, and CTA alignment to `/tools/ai-photo-enhancer`.
- `how-to-upscale-midjourney-images-for-print` — retitled around Midjourney max resolution, refreshed the answer block for June 2026 Midjourney V7/V8.1 dimensions, and updated print-size upscale mapping.
- `photoshop-upscaler-vs-ai-tools` — retitled around Photoshop Super Resolution vs AI upscalers and added direct-answer plus RAW/JPEG/product/AI-art test matrix.
- `how-to-upscale-youtube-thumbnails` — retitled around blurry thumbnail fixes and added low-quality-thumbnail troubleshooting.

## 2026-06-21

### SEO: High-Impression Low-CTR Body CTA Pass

**Affected:** fixing-pixelated-photos, poster-size-dimensions-pixels, topaz-video-upscaler, best-ai-upscaler, topaz-denoise-ai, best-ai-image-enhancer, video-upscaling-software, photo-restoration-program, image-resolution-guide-everything-you-need-to-know
**Why:** GSC CTR export showed blog pages with 1,000+ impressions and 0% or near-0% CTR, including `/blog/fixing-pixelated-photos` and `/blog/topaz-video-upscaler`.
**Changes:**

- Added mid-body `[!CTA_TRY]` and `[!CTA_DEMO]` blocks to API-backed candidate posts that lacked the pattern.
- Verified static legacy candidates already had both CTA markers in `content/blog-data.json`.
- Added `.agents/skills/blog-ctr-body-cta/` so the GSC-to-body-CTA workflow can be repeated.

### SEO: Fixing Pixelated Photos Featured Image Refresh

**Affected:** fixing-pixelated-photos
**Why:** The existing featured image was generic and did not strongly communicate the pixelated-photo repair outcome.
**Changes:**

- Generated a new Replicate image showing a printed photo with a pixelated half and restored AI-upscaled half.
- Uploaded the compressed WebP to Supabase Storage and updated the post `featured_image_url` plus alt text through the blog API.

### SEO: Trending Down Blog CTR Recovery

**Affected:** best-free-ai-photo-enhancer-online, how-to-upscale-images-for-instagram, free-photo-restoration-app, best-app-to-restore-old-photos, fix-pixelated-image, image-upscaler-8x, sharpen-a-video
**Why:** GSC trending-down review showed a real drop on the free photo enhancer page, zero-click/weak-query rows on Instagram and restoration posts, and missing body CTA paths on several older URLs.
**Changes:**

- `best-free-ai-photo-enhancer-online` — tightened title/SEO title around `Free AI Photo Enhancer Online`, refreshed description fields, and added a first-screen quick answer.
- `how-to-upscale-images-for-instagram` — retargeted title/SEO title and opening answer around `2160x2700`, refreshed description fields, and added CTA markers.
- `free-photo-restoration-app` — retargeted title/SEO title and opening answer around free photo restoration app intent, refreshed description fields, and added CTA markers.
- `best-app-to-restore-old-photos`, `fix-pixelated-image`, `image-upscaler-8x`, `sharpen-a-video` — added missing `[!CTA_TRY]` and `[!CTA_DEMO]` body markers.

## 2026-07-10

### SEO: Growth Plan Topaz and Pixelcut Refresh

**Affected:** topaz-labs-free-trial, topaz-video-upscaler, topaz-denoise-ai, best-ai-image-enhancer, pixelcut-ai-photo-editor
**Why:** The July 10 growth plan identified `/blog/topaz-labs-free-trial` as a strong striking-distance opportunity and `/blog/pixelcut-ai-photo-editor` as an intent/engagement problem.
**Changes:**

- `topaz-labs-free-trial` — replaced outdated legacy trial claims with current 2026 Topaz Photo subscription and two-day refund terms, distinguished desktop, legacy, and web offers, and refreshed metadata.
- `topaz-video-upscaler`, `topaz-denoise-ai`, `best-ai-image-enhancer` — added relevant inbound links to the refreshed trial guide.
- `pixelcut-ai-photo-editor` — replaced the narrative opening with a direct official-tool link, comparison disclosure, current plan summary, and quick verdict.

## 2026-07-14

### SEO: Trending-Down CTR Recovery

**Affected:** best-image-upscaler, how-to-upscale-youtube-thumbnails
**Why:** Fresh GSC showed persistent weak CTR for the image-upscaling software cluster and rising impressions with falling page-one CTR for blurry/low-quality YouTube thumbnail queries.
**Changes:**

- `best-image-upscaler` — refreshed title and description fields around 12 free/pro image upscaling tools for 2026 and replaced the generic opening with a direct workflow answer.
- `how-to-upscale-youtube-thumbnails` — refreshed title and description fields around blurry/low-quality intent and replaced the opening H1/intro with a direct cause-and-fix answer.

## 2026-07-22

### SEO: GSC Opportunity Recovery

**Affected:** text-image-enhancer, poster-size-dimensions-pixels, photo-restoration-program
**Why:** Fresh GSC data showed a ranking loss for text-image readability, a page-one poster CTR leak, and a striking-distance restoration comparison with zero clicks.
**Changes:**

- `text-image-enhancer` — aligned the H1 and SEO title to clarity/readability intent, added a direct-answer opening and five-problem table, separated human reading from OCR preparation, and linked the AI photo enhancer tool.
- `poster-size-dimensions-pixels` — applied the approved 24×36/150–300 DPI snippet while preserving the existing first-screen table; corrected stale welcome-credit copy.
- `photo-restoration-program` — added a four-option comparison by task, limits, pricing, privacy, and use case; removed an unsupported testing claim; aligned the visible year and welcome-credit copy.

## 2026-07-27

### Edit: Pixelated photos SERP CTR escalation

**Affected:** fixing-pixelated-photos
**Why:** Fresh 28-day GSC showed `/blog/fixing-pixelated-photos` at 56,994 impressions, 9 clicks, avg position 9.69, with `how to fix pixelated photos` at 55,669 impressions, 1 click, avg position 9.34 after the 2026-07-03 edit matured past the 2026-07-20 guardrail.
**Changes:**

- `fixing-pixelated-photos` — changed production `seo_title` to `How to Fix Pixelated Photos Online: 3 Fast AI Fixes` and `seo_description` to a 3-step online fix snippet; slug, H1/title, canonical, robots, and body content unchanged.

## 2026-12-03

### Marketing turnaround: Outrank revert, Wave 0/1 prune, Wave A revamps

**Affected:** how-to-clear-up-a-photo, sample-article-title-for-testing, 49 Wave 0/1 slugs (see `shared/constants/blog-turnaround-waves.json`), topaz-denoise-ai, best-batch-photo-editing-software, how-to-enlarge-photo-without-losing-quality, jpg-vs-png-quality, image-size-for-web, how-to-digitize-photos, how-to-fix-blurry-photos-on-android, how-to-enlarge-photos-for-printing
**Why:** `docs/PRDs/seo/marketing-turnaround-2026-12-outrank-and-growth.md` (Outrank shutdown, protect 41 winners, net-gain revamps).
**Changes:**

- `how-to-clear-up-a-photo` — Dec 3 Outrank injection reverted to the Nov 23 body/meta; "10 free credits" → "free starter credits".
- `sample-article-title-for-testing` — draft deleted.
- Wave 0/1 — 26 slugs 301 to owners, 23 slugs noindex (code config, not DB).
- 8 Wave A posts — rewritten to 1,073–1,360 words with Muse Image heroes, real MIU before/after crops on public-domain inputs, categories Comparisons/Technical/Guides, competitor/spam links and all cdnimg/YouTube media removed. Pre-edit JSON: `backups/turnaround-2026-12-03/`.

### Marketing turnaround: Wave B revamps (7 unlocked posts)

**Affected:** 4-k-picture-resolution, image-out-of-focus, upscale-logo, pictures-with-300-dpi, lightroom-super-resolution, increase-dpi-in-photoshop, etsy-pictures-size
**Why:** PRD Section 5.2 Wave B; `best-high-resolution-image-format` stays locked until Dec 18.
**Changes:**

- All 7 — rewritten to 1,119–1,388 words, answer-first tables + FAQ, sourced facts (CTA/ITU, Library of Congress, Adobe Help, Etsy Help), real bicubic-vs-MIU panels on PD/CC0 inputs, new heroes/alt, categories Technical/Comparisons/Guides; cdnimg/YouTube/competitor/spam links removed. Note: the blog API caps `seo_title` at 60 chars.
