# GSC Request Indexing Backlog

Created: 2026-05-06
Deduplicated: 2026-07-22
API-inspected: 2026-08-03

## When To Use

After a production SEO change, open Google Search Console URL Inspection for each pending URL below and click **Request indexing**. Keep one row per URL. Resolve a pending row only when either (a) the request is visibly accepted in the GSC UI, or (b) the URL Inspection API proves Google successfully crawled the URL after the recorded production change and currently reports `Submitted and indexed`; annotate API-resolved rows explicitly so they are not misreported as manual requests.

Note: On 2026-06-12, `https://myimageupscaler.com/sitemap.xml` and `https://myimageupscaler.com/sitemap-static.xml` were resubmitted through the Search Console Sitemaps API and both returned `204 No Content`. This does not replace manual URL Inspection request indexing.

## Pending

**Blog-growth update 2026-12-07 17:37Z:** The resolution guide's existing completed row is reopened below after its new contextual print-owner link was verified in ordinary public HTML. The earlier queue summary immediately below predates this additional pending source; no destination request is duplicated. Crawl/UI follow-up **2026-12-10**. GSC browser is unauthenticated; no new manual Request indexing claimed.

**Quota hit 2026-12-03:** GSC returned "Quota Exceeded" on the 12th request of the day. 10 requests accepted (rows below flipped to `[x]`). **Reconciled 2026-12-07:** `best-batch-photo-editing-software` is API-resolved from its successful post-write crawl, not a confirmed UI request. Still open: `how-to-enlarge-photos-for-printing`, `jpg-vs-png-quality`, `image-out-of-focus`, `topaz-denoise-ai`; `best-high-resolution-image-format` stays with its own Three Kings lane. All five inspected Dec 7: indexed/allowed/successful/matching canonicals, but their crawls predate the respective writes; retain pending. Native browser preflight timed out twice; no new manual request. Current queue **5 pending / 159 unique URLs**, no duplicate rows; next crawl/browser follow-up **2026-12-10**.

### Marketing turnaround Wave B revamps — live verified 2026-12-03

- [x] `https://myimageupscaler.com/blog/4-k-picture-resolution` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave B revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body.
- [x] `https://myimageupscaler.com/blog/upscale-logo` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave B revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body.
- [x] `https://myimageupscaler.com/blog/pictures-with-300-dpi` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave B revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body.
- [x] `https://myimageupscaler.com/blog/lightroom-super-resolution` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave B revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body.
- [x] `https://myimageupscaler.com/blog/increase-dpi-in-photoshop` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave B revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body.
- [x] `https://myimageupscaler.com/blog/etsy-pictures-size` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave B revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body.

Also reopened in place below: `image-out-of-focus` (same Wave B revamp).

### Marketing turnaround Wave A revamps — live verified 2026-12-03

- [x] `https://myimageupscaler.com/blog/best-batch-photo-editing-software` — **API-resolved 2026-12-07, not a manual request:** URL Inspection reports Submitted and indexed, indexing allowed, page fetch successful, matching Google/user canonicals, successful post-revamp crawl `2026-12-03T21:43:10Z` after authenticated API updated_at `2026-12-03T20:10:54.285732Z`. Ordinary public GET reverified 200/self-canonical/index-follow and matching API title/meta/rendered opening. Prior Dec 3 UI attempt lacked visible confirmation and is not retroactively counted as accepted. Wave A revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body. Measure from Dec 4; KPI target ≥1.5% CTR on the 16-slug revamp cohort.
- [x] `https://myimageupscaler.com/blog/how-to-enlarge-photo-without-losing-quality` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave A revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body. Measure from Dec 4; KPI target ≥1.5% CTR on the 16-slug revamp cohort.
- [x] `https://myimageupscaler.com/blog/image-size-for-web` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave A revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body. Measure from Dec 4; KPI target ≥1.5% CTR on the 16-slug revamp cohort.
- [x] `https://myimageupscaler.com/blog/how-to-digitize-photos` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave A revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body. Measure from Dec 4; KPI target ≥1.5% CTR on the 16-slug revamp cohort.
- [x] `https://myimageupscaler.com/blog/how-to-fix-blurry-photos-on-android` — **Manual request 2026-12-03:** Request indexing accepted in the GSC UI (priority crawl queue). Wave A revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body. Measure from Dec 4; KPI target ≥1.5% CTR on the 16-slug revamp cohort.
- [ ] `https://myimageupscaler.com/blog/how-to-enlarge-photos-for-printing` — **Request indexing; not a manual request yet.** Wave A revamp (marketing turnaround PRD) PATCHed via prod API 2026-12-03; ordinary public GET verified 200/self-canonical/index-follow with the new H1, 0 `cdnimg.co`/YouTube in the body. Measure from Dec 4; KPI target ≥1.5% CTR on the 16-slug revamp cohort.

Also reopened in place below: `topaz-denoise-ai`, `jpg-vs-png-quality` (same Wave A revamp). `how-to-clear-up-a-photo` stays completed: the Dec 3 restore returns it to the Nov 23 body requested on Nov 28 (see its row).

### Format guide → canonical print workflow — live verified 2026-11-30

- [ ] `https://myimageupscaler.com/blog/best-high-resolution-image-format` — **Request indexing; not a manual request yet.** Content-only repair replaces the single `/blog/best-file-type-for-printing-photos` (308) link with `/blog/upscale-image-for-print-300-dpi-guide`, updating just its sentence/anchor to match the destination's pixel-dimension workflow. PATCH/authenticated GET at `2026-11-30T17:37:01.552252+00:00`, body SHA256 `51f89430a0fc96c983df0f67d8536ee97b82d3dd4c77edfd192531959dd6c25c`. First ordinary public GET verified `2026-11-30T17:37:23.992933+00:00`: 200 / one self-canonical / index-follow; old body href 0 / direct followed owner link 1. Pre-write inspection: Submitted and indexed, allowed/successful/matching canonicals, crawl `2026-11-26T10:14:36Z` does not resolve this new write. Owner already indexed, crawl `2026-11-24T14:31:32Z`; do not duplicate its completed request. Browser redirected to the unauthenticated GSC about page; no UI request claimed. Inspect for a successful post-write crawl **2026-12-03**, resolve in place only with qualifying crawl or accepted UI evidence. Measure Dec 1–14, earliest conservative final-data readback **2026-12-18**; escalate only a ≥30% click loss with stable demand/rank, not a raw low-volume fluctuation. Source helper/tests commit `b7f1a613`. Queue: **1 pending / 147 unique URLs**; older checked rows and Topaz Dec 7 / TikTok Dec 11 gates unchanged. **Inspection follow-up 2026-12-03:** authenticated API body/hash/timestamp unchanged; normal rendered article still has old body href 0 / direct followed owner link 1, HTTP 200/self-canonical/index-follow. URL Inspection at `2026-12-03T16:15:40.247Z` reports Submitted and indexed, successful fetch, indexing allowed and matching Google/user canonicals, but last crawl remains `2026-11-26T10:14:36Z`: crawl still predates the Nov 30 write, so leave unchecked. Native browser preflight timed out twice despite a successful CLI connectivity test; no new manual request or API-resolution claimed. Next crawl follow-up **2026-12-07**; Dec 18 final-data review unchanged. **Inspection follow-up 2026-12-07:** API content SHA256 `51f89430a0fc96c983df0f67d8536ee97b82d3dd4c77edfd192531959dd6c25c` and Nov 30 timestamp unchanged; ordinary rendered article still 200/self-canonical/index-follow, old body href 0 / direct followed owner link 1. GSC again reports Submitted and indexed / indexing allowed / successful fetch / matching Google/user canonicals, but last crawl remains `2026-11-26T10:14:36Z`, before this write: remain unchecked, not API-resolved. Native browser preflight timed out twice, no new manual request. Next crawl follow-up **2026-12-10**; Dec 18 effect review unchanged.

> **2026-11-13:** daily Request-indexing quota reached after 11 accepted; continue with the unchecked rows on the next day.

### Sitemap/noindex submission cleanup — live reconciled and resubmitted 2026-11-16

The Nov 2 pending-deployment state is superseded by normal public readback, not by assuming all eight URLs must remain excluded. `/compare/midjourney-vs-stable-diffusion`, `/es/alternatives/vs-imgupscaler`, and `/fr/alternatives/vs-adobe-express` remain 200/noindex and are absent from submitted `<loc>` entries. The other five Adobe Express locale URLs (`es,pt,de,it,ja`) are now 200/self-canonical/**index, follow** and correctly remain submitted; do not delete these restored indexable URLs based on the old report. All seven sitemaps retain their actual category hubs; the English Adobe Express owner remains indexable. No robots directives were changed in this run.

**Completed 2026-11-16:** submitted `/sitemap-compare.xml` and `/sitemap-alternatives-{es,pt,de,fr,it,ja}.xml` through the GSC Sitemaps API, **7/7 PUT 204**, followed by exact-target **7/7 GET 200** with `lastSubmitted` `2026-11-16T17:48:04.920Z`–`17:48:06.134Z`, `isPending: true`, errors/warnings 0. Submission is accepted; Google processing/crawl/indexing is not yet proven. This is **not** a URL Inspection Request indexing. Check processing on **2026-11-19**; investigate any errors or a sitemap still pending, without automatic duplicate submissions. No new URL rows for this cleanup; the queue below governs current totals. Independent Topaz/TikTok/Photoshop gates are unchanged.

**Processing verified 2026-11-19:** exact-target read-only GSC GETs report **7/7** downloaded, `isPending: false`, errors/warnings 0; `lastDownloaded` is `2026-11-16T17:48:06.924Z`–`17:48:12.800Z`, after the original submissions. This closes the processing follow-up, not a per-URL indexing or traffic claim. No sitemap resubmission or URL Inspection request was made. Queue rows below govern current indexing totals.

### Print export format support link — live verified 2026-10-26

- [x] `https://myimageupscaler.com/blog/what-resolution-for-print` — **API-resolved 2026-11-02, not a manual request:** `Submitted and indexed`, indexing allowed, successful post-link-write crawl `2026-10-27T16:07:15Z`, matching Google/user canonicals. **Reopened 2026-10-26:** one contextual body link to `/blog/best-high-resolution-image-format`; authenticated content hash remains `eb24994a1eed700ee2e3251e7d19e3692e0fba20649266b80c91baf32724ea35`, and normal public rendered article exposes exactly one followed link (200, one self-canonical, index/follow). Prior June 5 change was API-resolved Aug 3. Native browser connection timed out twice; **no manual request claimed**. Link-effect window Oct 27–Nov 9; earliest final-data readback **2026-11-13**. Destination already indexed; no duplicate request or experiment reset.

### TikTok PFP rung-2 description — live verified 2026-11-09

- [x] `https://myimageupscaler.com/blog/tiktok-profile-picture-ideas` — **Reopened 2026-11-09:** seo_description-only rung 2 replaces the vague brand/click promise with the eight existing PFP styles and crop/clarity preparation. Authenticated GET and normal public HTML match SHA256 `e2746a9f380b3eb77c089a135a21758a702a6e6e1751954feef1c527274c35e1`, HTTP 200 / one self-canonical / index-follow; title/body unchanged. API updated_at `2026-11-09T16:19:55.531234+00:00`. Nov 9 inspection reports Submitted and indexed, indexing allowed, matching Google/user canonicals, but last crawl `2026-11-04T21:13:35Z` predates this new write and cannot resolve it. Native browser preflight timed out twice; **no manual request claimed**. Inspect for a successful post-write crawl Nov 12; measure Nov 10–23, earliest conservative final-data verdict **2026-11-27**. Prior title rung: **API-resolved 2026-10-26, not a manual request**, successful post-title-change crawl `2026-10-23T19:16:16Z`; original 2026-10-19 title test measured Oct 20–Nov 2, earliest final-data verdict **2026-11-06**, now judged FLAT without resetting its dates. Do not repeat a rung inside the open window. — **API-resolved 2026-11-13, not a manual request; reverified 2026-11-16:** Submitted and indexed, indexing allowed, page fetch successful, matching Google/user canonicals; successful post-description-write crawl `2026-11-13T18:11:19Z` after the Nov 9 write. Original exposure/measurement dates retained; no new manual request claimed. **Concurrent overwrite detected 2026-11-23:** authenticated API now reports `2026-11-22T00:12:23.939533+00:00` and a changed seo_title, seo_description, hero description and body; normal public HTML exposes the newer copy (200/self-canonical/index-follow). Current description SHA256 `83b96e6819d3e4347593db69260ab841e2b99937d70920438cb9e698931a8ba3`, body SHA256 `4b4881d625aa109ed54d60b91168b666d0d7e612f1fd7e2cac45caa7b4d91113`. Actor/source unproven. Original Nov 9 rung/date/backup and title FLAT history retained; the Nov 10–23 description experiment is confounded, so **2026-11-27 is no longer an isolated-rung verdict**. GATED: no automatic rollback or rung advance. Latest URL Inspection: Submitted and indexed, successful post-overwrite crawl `2026-11-23T10:41:38Z`, indexing allowed, matching Google/user canonicals. Existing checked row remains resolved; **no new manual request**. Observe new copy Nov 24–Dec 7; earliest diagnostic final-data review **2026-12-11**, not permission to resume the ladder automatically.

> **2026-08-13 deploy — daily quota reached.** GSC's URL Inspection "Request indexing"
> button is capped at ~10 submissions per property per day. 10 were submitted and
> 9 confirmed ("URL was added to a priority crawl queue"); the 11th returned
> **Quota Exceeded**. The remaining entries below need another pass tomorrow — the
> quota resets daily.
>
> All 38 URLs were also submitted via **IndexNow** (38/38 accepted), which covers
> Bing/Yandex immediately and is not subject to this quota. The GSC requests are a
> Google-specific nudge on top of the sitemap, not the only path to recrawl.

> **2026-08-25 browser pass — daily quota reached after 11 accepted requests.**
> The following blog URLs were visibly accepted with "URL was added to a priority
> crawl queue": `/blog/remove-noise-in-photoshop`,
> `/blog/best-free-ai-image-upscaler-2026-tested-compared`,
> `/blog/fixing-pixelated-photos`,
> `/blog/screenshot-upscaling-rescue-low-resolution-captures`, `/blog/dpi-of-image`,
> `/blog/best-video-upscaler`, `/blog/why-upscaled-text-looks-blurry-how-to-fix`,
> `/blog/ai-quality-enhancer`, `/blog/damaged-old-photographs`,
> `/blog/turn-image-into-illustration`, and `/blog/what-is-8k-image-resolution`.
> The next attempt, `/blog/photo-restoration-near-me`, returned **Quota Exceeded**;
> it remains unchecked for the next daily reset. The dashboard request was rejected
> during live testing because the deployed URL correctly exposes `noindex, follow`;
> it is recorded below as an intentional noindex cleanup, not as an accepted
> indexing request.

### Remove-background CTR metadata refresh — request after deployment

- [x] `https://myimageupscaler.com/tools/remove-bg` — 2026-09-28 pSEO title/meta/H1/intro refresh for the 27,950-impression remove-background cluster. Deployed 2026-10-15; live title and H1 expose `Remove Background Online Free`. Indexing requested 2026-10-17 in the GSC URL Inspection UI, confirmed "URL was added to a priority crawl queue".

### Three Kings refresh — live verified, ready to request

- [x] `https://myimageupscaler.com/blog/poster-size-dimensions-pixels` — **API-resolved 2026-10-05, not a manual request:** `Submitted and indexed`, successful crawl `2026-09-27T09:53:32Z` after the 2026-09-21 write, matching Google/user canonical. Normal public article now exposes the effective-PPI module; API body hash verified. Earlier public exposure is unknown: measurement conservatively starts 2026-10-05; earliest final-data verdict 2026-10-23.
- [x] `https://myimageupscaler.com/alternatives/vs-adobe-express` — indexing requested 2026-09-04, confirmed "added to a priority crawl queue" — 2026-09-03 Three Kings refresh; production HTML and sitemap `lastmod` verified after deploy. — **Requested 2026-11-28 via GSC URL Inspection UI, confirmed "URL was added to a priority crawl queue"** for the 2026-11-22 rewrite; last crawl before the request was 2026-11-21 (pre-deploy).
- [x] `https://myimageupscaler.com/blog/photoshop-upscale-image` — **API-resolved 2026-11-19, not a manual request:** Submitted and indexed, indexing allowed, successful post-repair crawl `2026-11-19T12:24:21Z`, matching Google/user canonicals. **Reopened 2026-11-16:** content-only repair at `2026-11-16T17:37:03.466358+00:00`; authenticated GET still matches SHA256 `9d9b92103fc566f838b221d065ac527a30825f0e2212a762ad88d6a0fa0132d2`. First confirmed normal public HTML exposure **2026-11-19**: all **5/5** first-screen method jump links now resolve to real unchanged heading IDs, including repaired Neural Filters/batch/print targets; old three dead targets absent. HTTP 200 / one self-canonical / index-follow. Earlier four stale GETs are superseded, not evidence of earlier exposure. No repeat PATCH, cache-buster, purge, deployment, new measurement window or manual indexing request. Earlier indexing requested **2026-09-04**, visibly accepted in the priority crawl queue, for the Sep 3 refresh; retain that history.

### Three Kings ladder actions — request after current live HTML is verified

- [x] `https://myimageupscaler.com/blog/text-image-enhancer` — **API-resolved 2026-11-05, not a manual request:** `Submitted and indexed`, indexing allowed, successful post-description-write crawl `2026-11-04T11:13:45Z`, matching Google/user canonicals. Resolves the **Reopened 2026-10-29** rung-2 seo_description-only readability test; prior July 22 refresh was API-resolved Aug 3. Authenticated API and normal public meta still match SHA256 `78521227d940e3f82b5bee461ee305503fa85a30c754c7003d61403accff6bcb` (200, one self-canonical, index/follow); API updated_at remains `2026-10-29T16:20:24.414992+00:00`, body hash unchanged. The Oct 28 crawl reported Nov 2 was pre-write; today's crawl qualifies. Native browser timed out twice; no manual request claimed. No new edit or measurement reset. Measure Oct 30–Nov 12; earliest conservative final-data verdict **2026-11-16**.

- [x] `https://myimageupscaler.com/blog/topaz-labs-free-trial` — **Requested 2026-11-22 via GSC URL Inspection ("Indexing requested").** — **Reopened 2026-11-16; public exposure verified 2026-11-19.** Rung-3 content PATCH and authenticated GET agree at `2026-11-16T16:21:29.640128+00:00`, SHA256 `a9fa46705fe9ea9c4c7c9c4301ab1b76f1bddead8b30149d6eedd685c6df199b`. Normal public rendered article now exposes the direct answer, official evidence module/links and refund guidance outside scripts/RSC, HTTP 200 / one self-canonical / index-follow. Preserve original DB date, exact prior body and rung 3; first confirmed exposure conservatively anchors 14 complete GSC days **Nov 20–Dec 3**, earliest final-data review **2026-12-07**. **Nov 19 historical inspection:** Submitted and indexed / successful fetch / indexing allowed / matching Google/user canonicals, but crawl `2026-11-07T19:47:30Z` predated the write; the then-pending state is superseded by the Nov 22 confirmed request above and this **post-write crawl follow-up 2026-11-23:** Submitted and indexed, successful crawl `2026-11-19T20:01:39Z` after the Nov 16 write, indexing allowed, matching Google/user canonicals. API timestamp/body hash and normal rendered direct answer/evidence/refund module remain unchanged. No repeat manual request. No new production write, deployment or purge. **Prior history:** **API-resolved 2026-10-29, not a manual request:** `Submitted and indexed`, indexing allowed, successful post-rollback crawl `2026-10-28T09:11:25Z`, matching Google/user canonicals. That resolved the **2026-10-26 reopening** for the rung-2 LOSS rollback, not the newer Nov 16 write; prior Sep 21 write was API-resolved Oct 5. Original cooling-off Oct 27–Nov 9 and **2026-11-13** review retained.
- [x] `https://myimageupscaler.com/blog/best-ai-upscaler` — **API-resolved 2026-11-02, not a manual request:** `Submitted and indexed`, indexing allowed, successful post-rollback crawl `2026-11-01T12:58:39Z`, matching Google/user canonicals. Resolves the **Reopened 2026-10-26** rung-3 LOSS rollback: exact prior body retained, API hash `96dbc0886be1f25a1bc7c172e964a2c13723eb5a930cebf0b801a612d85f61ee` and normal rendered article verified (200, one self-canonical, index/follow), experimental module absent. The prior Sep 24 write was API-resolved Oct 5. No new write or manual request claimed. Cooling-off Oct 27–Nov 9; earliest final-data verdict **2026-11-13**.
- [x] `https://myimageupscaler.com/blog/topaz-video-upscaler` — **API-resolved 2026-10-05, not a manual request:** `Submitted and indexed`, successful crawl `2026-09-26T02:42:58Z` after the 2026-09-24 write, matching Google/user canonical. Normal public article now exposes the Topaz Video vs Pro module; API body hash verified. Earlier public exposure is unknown: measurement conservatively starts 2026-10-05; earliest final-data verdict 2026-10-23.
- [x] `https://myimageupscaler.com/blog/best-image-upscaler` — **API-resolved 2026-10-15, not a manual request:** `Submitted and indexed`, indexing allowed, successful crawl `2026-10-13T17:00:05Z` after the final 2026-10-12 rung-3 write, matching Google/user canonicals. Normal public rendered article now exposes the software-workflow evidence module and corrected closing CTA (200, self-canonical, index/follow); authenticated API final SHA256 `f3180ce35db4a0f7b910faa9a2bddae130d2fc66bb4a0efa74e8b84a555473a9` matches. Earlier final-copy exposure is unknown: measurement conservatively starts 2026-10-15, with 14 complete days Oct 16–29 and earliest final-data verdict 2026-11-02. Original DB date, rung, prior body and 2026-09-24 description rollback retained; no new production write or manual indexing request.

### Blog index parameter deindex signal — request after deployment

- [x] `https://myimageupscaler.com/blog` — indexing requested 2026-09-11, confirmed "added to a priority crawl queue" — reopened 2026-09-07 for the blog index parameter deindex signal. **Verification done 2026-09-10 post-deploy:** `/blog?page=2&q=4k` returns `200` with `noindex, follow` and canonical `https://myimageupscaler.com/blog`; `/blog` itself is `index, follow`.

### Dashboard noindex cleanup — request after deployment

- [x] `https://myimageupscaler.com/dashboard` — **not an indexing candidate.** Live production returns `X-Robots-Tag: noindex, follow`; GSC live testing detected the indexing issue and rejected the request on 2026-08-25 as expected. The noindex signal is now verified; do not retry the indexing request.

### GSC 404 recovery — request after deployment

- [x] `https://myimageupscaler.com/de/tools/resize/resize-image-for-telegram` — **not an indexing candidate.** The route serves 200 with `noindex, follow`, which is PRD 01's deliberate rule for untranslated dedicated locale tools. GSC rejected the request ("indexing issues were detected") as expected. Removed from the queue rather than retried.
- [x] `https://myimageupscaler.com/use-cases-expanded/real-estate-photography` — indexing requested 2026-08-21, confirmed "added to a priority crawl queue" — restored page route and sitemap registration.
- [x] `https://myimageupscaler.com/guides/how-to-upscale-images` — indexing requested 2026-08-13, confirmed "added to a priority crawl queue" — owner for the retired `/guides/how-to-upsize-images` family; request indexing after deployment.
- [x] `https://myimageupscaler.com/tools/convert/jpg-to-webp` — indexing requested 2026-08-13, confirmed "added to a priority crawl queue" — canonical owner for legacy converter paths; request indexing after deployment.

### PRD 06 — crawled but not indexed blog set (2026-08-13)

Request indexing after the deployment that includes the indexation-report and internal-link fixes.
Keep all 33 requests unchecked until URL Inspection confirms the post-change crawl.

- [x] `https://myimageupscaler.com/blog/enhance-pictures-in-photoshop` — indexing requested 2026-08-13, confirmed "added to a priority crawl queue"
- [ ] `https://myimageupscaler.com/blog/jpg-vs-png-quality` — **Reopened 2026-12-03 (marketing turnaround Wave A revamp):** body rewritten (1.1–1.4k words, new title/meta/category/hero) via prod API; ordinary public GET verified 200/self-canonical/index-follow with the new H1. Request indexing once; not a manual request yet. Prior history: indexing requested 2026-08-13, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/how-to-upscale-avif-tiff-bmp-image-formats` — indexing requested 2026-08-13, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/picture-restoration-software` — indexing requested 2026-08-13, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/windows-11-snap-layouts` — indexing requested 2026-08-13, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/image-enlarger-vs-image-upscaler` — indexing requested 2026-08-13, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/how-to-fix-resolution` — indexing requested 2026-08-13, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/sunset-camera-settings` — indexing requested 2026-08-21, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/picture-to-oil-painting-convert` — indexing requested 2026-08-21, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/remove-noise-in-photoshop` — indexing requested 2026-08-25, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/screenshot-upscaling-rescue-low-resolution-captures` — indexing requested 2026-08-25, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/dpi-of-image` — indexing requested 2026-08-25, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/best-video-upscaler` — indexing requested 2026-08-25, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/why-upscaled-text-looks-blurry-how-to-fix` — indexing requested 2026-08-25, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/ai-quality-enhancer` — indexing requested 2026-08-25, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/damaged-old-photographs` — indexing requested 2026-08-25, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/turn-image-into-illustration` — indexing requested 2026-08-25, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/what-is-8k-image-resolution` — indexing requested 2026-08-25, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/photo-restoration-near-me` — indexing requested 2026-09-11, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/noise-reduction-in-images` — indexing requested 2026-08-28, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/ai-image-extender` — indexing requested 2026-08-28, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/how-to-enhance-a-picture-in-photoshop` — indexing requested 2026-09-11, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/what-is-denoising` — indexing requested 2026-09-11, confirmed "added to a priority crawl queue"
- [ ] `https://myimageupscaler.com/blog/image-out-of-focus` — **Reopened 2026-12-03 (marketing turnaround Wave B revamp):** body rewritten (new title/meta/category/hero) via prod API; public GET verified 200/self-canonical/index-follow. Request indexing once; not a manual request yet. Prior history: indexing requested 2026-09-11, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/enhance-picture-quality-ai` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-28T09:47:13Z.
- [x] `https://myimageupscaler.com/blog/how-to-preserve-old-photographs` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-12T23:19:05Z.
- [x] `https://myimageupscaler.com/blog/heic-iphone-photo-upscaling-guide` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-06T21:22:55Z.
- [x] `https://myimageupscaler.com/blog/how-to-make-png-background-transparent-free` — indexing requested 2026-08-28, confirmed "added to a priority crawl queue"
- [x] `https://myimageupscaler.com/blog/reduce-image-noise` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-12T09:55:42Z.
- [x] `https://myimageupscaler.com/blog/noise-reduction-in-image` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-15T06:49:47Z.
- [x] `https://myimageupscaler.com/blog/ai-photo-restoration` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/blog/how-to-clear-up-a-photo` — **2026-12-03 restore (marketing turnaround P0-3):** the Dec 3 00:39 Outrank injection (`veo3ai.io` link, fabricated "How I Tested" section) was reverted to this same Nov 23 body via prod API; 3 "10 free credits" lines now read "free starter credits"; public GET verified. No new request needed unless URL Inspection shows a crawl of the injected version. **Manual request 2026-11-28 after deploy `23bafca4`:** GSC URL Inspection showed "URL is on Google", and Request Indexing returned "URL was added to a priority crawl queue". **Reopened 2026-11-23; HOLD measurement and indexing until ordinary public HTML exposes the repair.** Content-only canonical-link repair replaces the single `/blog/why-are-my-photos-blurry` body href (verified 308) with its existing `/blog/best-app-for-unblurring-photos` destination (200/self-canonical/index-follow; Submitted and indexed, crawl `2026-11-21T21:21:35Z`). PATCH/authenticated GET agree at `2026-11-23T17:38:36.31237+00:00`, body SHA256 `74f48ab47d6508a2eef308d9e8b08a57479af698a1634543960449643118aafe`; inverse URL replacement reproduces prior body `ae09f72ddebfbf9ac9010fc7288164acc57ce3f9cf0b0c5a1af573e1fc81389e`. Four ordinary public GETs through `2026-11-23T17:46:02.896Z` remain 200/self-canonical/index-follow but expose the old href, not live completion. Source inspection: Submitted and indexed/allowed/successful/matching canonicals, crawl `2026-11-19T01:31:43Z` predates this write. Check ordinary HTML and post-write crawl **2026-11-26**; no repeat PATCH, no new manual request or experiment reset. Do not ask João to request indexing while public delivery is pending. **2026-11-28 post-deploy (version `23bafca4`): HOLD lifted.** Ordinary public GET is 200/self-canonical and exposes the owner link (×2) with the old href gone (×0). Ready for one manual Request Indexing. **Prior history retained:** indexing requested 2026-10-12 in the GSC URL Inspection UI, confirmed "URL was added to a priority crawl queue"; closes the 2026-08-13 PRD 06 pending request. Normal public GET: 200, self-canonical, index/follow, cache HIT. Fresh GSC Sep 12–Oct 9: 28 clicks / 4,009 impressions, position 13.8. **2026-10-19 API follow-up:** `Submitted and indexed`, successful post-request crawl `2026-10-17T23:17:27Z`, indexing allowed and matching Google/user canonicals. No repeat request; no traffic-lift claim.
- [x] `https://myimageupscaler.com/blog/best-image-upscaling-tools-2026` — **Closed 2026-11-13, not indexable:** 308 → https://myimageupscaler.com/blog/best-free-ai-image-upscaler-2026-tested-compared. Do not request indexing.

- [x] `https://myimageupscaler.com/`

- [x] `https://myimageupscaler.com/blog/best-free-ai-image-upscaler-2026-tested-compared` — indexing requested 2026-10-12 in the GSC URL Inspection UI, confirmed "URL was added to a priority crawl queue". Normal public GET: 200, self-canonical, index/follow, cache HIT; rendered article contains the corrected comparison heading and vendor facts from the 2026-09-16 factual repair. **2026-10-19 API follow-up:** `Submitted and indexed`, successful crawl `2026-10-19T07:04:00Z` after both the request and Oct 13 recovery write, indexing allowed and matching canonicals. No repeat request or ranking-recovery claim; retain the Oct 31 earliest final-data review for the Oct 13 experiment.
- [x] `https://myimageupscaler.com/blog/best-free-ai-photo-enhancer-online`

- [x] `https://myimageupscaler.com/blog/fix-blurry-photos-ai-methods-guide`
- [x] `https://myimageupscaler.com/blog/fix-pixelated-image`
- [x] `https://myimageupscaler.com/blog/fixing-pixelated-photos` — 2026-09-10 regression rollback restored the prior meta/opening and removed the failed proof module; request indexing after live HTML exposes the repair. — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-08T13:23:03Z.
- [x] `https://myimageupscaler.com/blog/free-ai-upscaler-no-watermark`
- [x] `https://myimageupscaler.com/blog/how-to-upscale-midjourney-images-for-print`
- [x] `https://myimageupscaler.com/blog/how-to-upscale-youtube-thumbnails` — **API-resolved 2026-11-05, not a manual request:** `Submitted and indexed`, indexing allowed, successful post-rollback crawl `2026-11-03T09:37:41Z`, matching Google/user canonicals. Resolves the **Reopened 2026-10-26** rung-3 LOSS rollback: normal rendered article still omits the diagnostic proof module and retains the corrected opening, official upload guidance, guest/DPI/fidelity repairs and R2 image migration (200, one self-canonical, index/follow). Authenticated API content hash remains `05d4b6fc56e336a85ac7d9e93e450c6cbf9d21f61499aaea77e25cdcbd3177fe`, updated_at `2026-10-26T16:23:25.345793+00:00`. Prior Oct 5 write was API-resolved Oct 8; the Oct 24 crawl previously reported was pre-rollback. Native browser timed out twice; no manual request claimed, new edit or experiment reset. Cooling-off Oct 27–Nov 9; earliest final-data verdict **2026-11-13**.
- [x] `https://myimageupscaler.com/blog/image-upscaler-8x`
- [x] `https://myimageupscaler.com/blog/photo-restoration-program` — 2026-09-10 regression rollback removed the failed comparison expansion while retaining truthful metadata and credit copy; request indexing after live HTML exposes the repair. — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-06T05:02:24Z.

### Nov 22 rewritten pages — GSC UI check 2026-11-28

- [x] `https://myimageupscaler.com/tools/make-image-transparent` — **Requested 2026-11-28 via GSC URL Inspection UI, confirmed "URL was added to a priority crawl queue".** Last crawl before the request: 2026-11-19 (pre-deploy).
- [x] `https://myimageupscaler.com/alternatives/vs-iloveimg` — **Requested 2026-11-28 via GSC URL Inspection UI, confirmed "URL was added to a priority crawl queue".** Last crawl before the request: 2026-11-14 (pre-deploy).
- [x] `https://myimageupscaler.com/tools/image-cutout-tool` — **UI-resolved 2026-11-28, not a manual request:** URL is on Google, page indexed, last crawl 2026-11-24 (after the 2026-11-22 deploy). No request needed.

`/sitemap-static.xml` (checked 2026-11-28): GSC shows "Sitemap processed successfully", last read 2026-11-18, 15 discovered pages, no warning.

## Completed

- [x] `https://myimageupscaler.com/formats/upscale-gif-images` — manually requested in GSC URL Inspection on 2026-08-08 after the GIF consolidation deploy was verified live (`/format-scale/gif-upscale-16x` → `301` to this owner, owner `200` + self-canonical, sitemap `lastmod` `2026-08-03`). Recovery checkpoint: 2026-08-22, see [SEO changes backlog](./seo-changes-backlog.md) open follow-ups.

- [x] `https://myimageupscaler.com/blog/photoshop-upscaler-vs-ai-tools` — API-resolved 2026-08-03: `Submitted and indexed`; last crawled 2026-07-15 after the 2026-06-05 change.
- [x] `https://myimageupscaler.com/blog/sharpen-a-video` — API-resolved 2026-08-03: `Submitted and indexed`; last crawled 2026-07-23 after the 2026-06-21 change.
- [x] `https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide` — API-resolved 2026-08-03: `Submitted and indexed`; last crawled 2026-08-02 after the 2026-05-26 change.
- [x] `https://myimageupscaler.com/comparisons-expanded/ai-models-comparison` — API-resolved 2026-08-03: `Submitted and indexed`; last crawled 2026-07-21 after the 2026-05-26 change.
- [x] `https://myimageupscaler.com/es` — API-resolved 2026-08-03: `Submitted and indexed`; last crawled 2026-08-01 after the 2026-06-29 change.
- [x] `https://myimageupscaler.com/it` — API-resolved 2026-08-03: `Submitted and indexed`; last crawled 2026-07-27 after the 2026-06-29 change.
- [x] `https://myimageupscaler.com/ja` — API-resolved 2026-08-03: `Submitted and indexed`; last crawled 2026-07-31 after the 2026-06-29 change.
- [x] `https://myimageupscaler.com/pt` — API-resolved 2026-08-03: `Submitted and indexed`; last crawled 2026-08-01 after the 2026-06-29 change.

- [x] `https://myimageupscaler.com/blog/ai-image-upscaling-vs-sharpening-explained`
- [x] `https://myimageupscaler.com/blog/ai-upscaler-muryou-osusume`
- [x] `https://myimageupscaler.com/blog/best-ai-image-enhancer`
- [x] `https://myimageupscaler.com/blog/best-app-to-restore-old-photos`
- [x] `https://myimageupscaler.com/blog/free-photo-restoration-app`
- [x] `https://myimageupscaler.com/blog/how-ai-image-upscaling-works-guide`
- [x] `https://myimageupscaler.com/blog/how-to-upscale-anime-images-with-ai`
- [x] `https://myimageupscaler.com/blog/how-to-upscale-images-for-instagram`
- [ ] `https://myimageupscaler.com/blog/image-resolution-guide-everything-you-need-to-know` — **Reopened 2026-12-07; not a manual request.** One contextual body link under the existing print-size table now points directly to `/blog/upscale-image-for-print-300-dpi-guide`; title/meta/H1/CTAs/images and destination unchanged. PATCH/authenticated GET at `2026-12-07T17:37:15.733Z`, body SHA256 `8bde34a196dd57008bf26cc4a190e154e5789b073213fb56185dcf4e64212182`; first ordinary public GET `2026-12-07T17:37:35.300Z` exposes exactly one followed contextual link inside rendered article/prose, 200/one self-canonical/index-follow. Pre-write URL Inspection: Submitted and indexed, indexing allowed, successful crawl `2026-11-30T14:34:10Z`, matching Google/user canonicals; that crawl cannot resolve this write. GSC browser redirects to the unauthenticated about page; no Request indexing claimed. Existing completed row reopened in place, prior completion preserved in history; no duplicate destination request. Crawl/UI follow-up **2026-12-10**; observe Dec 8–21, earliest conservative final-data review **2026-12-25**. Treat target traffic observationally alongside the Dec 3 turnaround, not as isolated link causation.
- [x] `https://myimageupscaler.com/blog/mejorar-calidad-imagen-ia-gratis`
- [x] `https://myimageupscaler.com/blog/pixelcut-ai-photo-editor`
- [ ] `https://myimageupscaler.com/blog/topaz-denoise-ai` — **Reopened 2026-12-03 (marketing turnaround Wave A revamp):** body rewritten (1.1–1.4k words, new title/meta/category/hero) via prod API; ordinary public GET verified 200/self-canonical/index-follow with the new H1. Request indexing once; not a manual request yet. Prior history: requested earlier.

- [x] `https://myimageupscaler.com/blog/video-upscaling-software`
- [x] `https://myimageupscaler.com/scale/upscale-16x`
- [x] `https://myimageupscaler.com/tools/ai-image-upscaler`

## Product-truth copy pass — deployed 2026-09-10

58 pSEO pages had their `metaTitle`/`metaDescription` changed by the product-truth pass: the false `no signup` claim was removed from account-backed upscaling pages, and hardcoded regional credit grants were made tier-safe. These are SERP-visible snippet changes, so they only matter once Google recrawls. Grouped rather than listed as 58 separate rows — GSC's manual URL Inspection quota makes one-by-one requests impractical.

Request these first (named in the source audit or highest traffic):

- [x] `https://myimageupscaler.com/formats/upscale-avif-images` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-06T14:25:51Z.
- [x] `https://myimageupscaler.com/formats/upscale-heic-images` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-05T21:53:57Z.
- [x] `https://myimageupscaler.com/formats/upscale-raw-images` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-28T22:01:32Z.
- [x] `https://myimageupscaler.com/formats/upscale-svg-images` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-04T21:46:16Z.
- [x] `https://myimageupscaler.com/scale/pixel-boost-upscaler` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/scale/ultra-hd-upscaler` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-20T16:54:45Z.
- [x] `https://myimageupscaler.com/scale/upscale-8x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-03T14:05:47Z.
- [x] `https://myimageupscaler.com/scale/upscale-to-4k` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-30T08:13:02Z.
- [x] `https://myimageupscaler.com/scale/upscale-to-hd` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-03T11:08:19Z.

Then the remaining 49 as quota allows — or simply let the sitemap `lastmod` carry them:

<details>
<summary>Remaining changed URLs</summary>

- [x] `https://myimageupscaler.com/camera-raw/upscale-nef-images` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-30T00:15:28Z.
- [x] `https://myimageupscaler.com/device-use/desktop-ecommerce-upscaler` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-16T20:58:01Z.
- [x] `https://myimageupscaler.com/device-use/desktop-graphic-design-upscaler` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/device-use/desktop-photo-editing-upscaler` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-13T08:40:14Z.
- [x] `https://myimageupscaler.com/device-use/desktop-presentations-upscaler` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/device-use/desktop-professional-printing-upscaler` — **Closed 2026-11-13, not indexable:** meta robots noindex, follow. Do not request indexing.
- [x] `https://myimageupscaler.com/device-use/desktop-video-thumbnails-upscaler` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/device-use/mobile-content-creation-upscaler` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/device-use/mobile-ecommerce-upscaler` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/device-use/mobile-messaging-upscaler` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/device-use/tablet-content-creation-upscaler` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-02T05:06:41Z.
- [x] `https://myimageupscaler.com/device-use/tablet-digital-art-upscaler` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-19T21:55:33Z.
- [x] `https://myimageupscaler.com/device-use/tablet-ecommerce-upscaler` — **Closed 2026-11-13, not indexable:** meta robots noindex, follow. Do not request indexing.
- [x] `https://myimageupscaler.com/device-use/tablet-photo-editing-upscaler` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/device-use/tablet-social-media-upscaler` — **Closed 2026-11-13, not indexable:** meta robots noindex, follow. Do not request indexing.
- [x] `https://myimageupscaler.com/format-scale/avif-upscale-16x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-24T21:05:28Z.
- [x] `https://myimageupscaler.com/format-scale/avif-upscale-2x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-13T20:04:47Z.
- [x] `https://myimageupscaler.com/format-scale/avif-upscale-4x` — **Closed 2026-11-13, not indexable:** meta robots noindex, follow. Do not request indexing.
- [x] `https://myimageupscaler.com/format-scale/avif-upscale-8x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-09-21T06:24:28Z.
- [x] `https://myimageupscaler.com/format-scale/bmp-upscale-16x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-09-21T02:53:37Z.
- [x] `https://myimageupscaler.com/format-scale/bmp-upscale-8x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-27T07:49:32Z.
- [x] `https://myimageupscaler.com/format-scale/gif-upscale-16x` — **Closed 2026-11-13, not indexable:** 301 → https://myimageupscaler.com/formats/upscale-gif-images. Do not request indexing.
- [x] `https://myimageupscaler.com/format-scale/gif-upscale-2x` — **Closed 2026-11-13, not indexable:** 301 → https://myimageupscaler.com/formats/upscale-gif-images. Do not request indexing.
- [x] `https://myimageupscaler.com/format-scale/gif-upscale-8x` — **Closed 2026-11-13, not indexable:** 301 → https://myimageupscaler.com/formats/upscale-gif-images. Do not request indexing.
- [x] `https://myimageupscaler.com/format-scale/heic-upscale-16x` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/format-scale/heic-upscale-2x` — **Manual request 2026-11-13:** Request indexing accepted in the GSC UI (priority crawl queue).
- [x] `https://myimageupscaler.com/format-scale/heic-upscale-8x` — **Requested 2026-11-22 via GSC URL Inspection ("Indexing requested").**
- [x] `https://myimageupscaler.com/format-scale/jpeg-upscale-16x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-04T21:44:52Z.
- [x] `https://myimageupscaler.com/format-scale/jpeg-upscale-8x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-06T17:57:59Z.
- [x] `https://myimageupscaler.com/format-scale/png-upscale-4x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-03T12:11:05Z.
- [x] `https://myimageupscaler.com/format-scale/png-upscale-8x` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-06T14:54:37Z.
- [x] `https://myimageupscaler.com/format-scale/raw-upscale-2x` — **Closed 2026-11-13, not indexable:** meta robots noindex, follow. Do not request indexing.
- [x] `https://myimageupscaler.com/format-scale/webp-upscale-16x` — **Closed 2026-11-13, not indexable:** meta robots noindex, follow. Do not request indexing.
- [x] `https://myimageupscaler.com/industry-insights/travel-tourism-enhancement` — **Requested 2026-11-22 via GSC URL Inspection ("Indexing requested").**
- [x] `https://myimageupscaler.com/interactive-tools/photo-quality-enhancer` — **Closed 2026-11-13, not indexable:** 404 not found. Do not request indexing.
- [x] `https://myimageupscaler.com/platform-format/canva-upscaler-avif` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-17T11:32:50Z.
- [x] `https://myimageupscaler.com/platform-format/canva-upscaler-bmp` — **Requested 2026-11-22 via GSC URL Inspection ("Indexing requested").**
- [x] `https://myimageupscaler.com/platform-format/canva-upscaler-heic` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-20T20:33:37Z.
- [x] `https://myimageupscaler.com/platform-format/canva-upscaler-jpg` — **Closed 2026-11-13, not indexable:** meta robots noindex, follow. Do not request indexing.
- [x] `https://myimageupscaler.com/platform-format/canva-upscaler-raw` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-29T00:45:49Z.
- [x] `https://myimageupscaler.com/platform-format/canva-upscaler-tiff` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-06T20:28:25Z.
- [x] `https://myimageupscaler.com/platform-format/canva-upscaler-webp` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-09-25T21:42:58Z.
- [x] `https://myimageupscaler.com/platform-format/midjourney-upscaler-webp` — **Closed 2026-11-22, not indexable:** `noindex: true` in `app/seo/data/platform-format.json` since the PRD-01 index-bloat pruning (`cf3a5617`); the GSC live test says "Excluded by 'noindex' tag". Do not request indexing.
- [x] `https://myimageupscaler.com/platform-format/photoshop-upscaler-png` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-09T23:23:47Z.
- [x] `https://myimageupscaler.com/platform-format/photoshop-upscaler-webp` — **Closed 2026-11-22, not indexable:** `noindex: true` in `app/seo/data/platform-format.json` since the PRD-01 index-bloat pruning (`cf3a5617`); the GSC live test says "Excluded by 'noindex' tag". Do not request indexing.
- [x] `https://myimageupscaler.com/platform-format/stable-diffusion-upscaler-png` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-10-06T02:05:06Z.
- [x] `https://myimageupscaler.com/platforms/canva-upscaler` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-04T21:22:00Z.
- [x] `https://myimageupscaler.com/use-cases/cartoon-image-upscaler` — **Requested 2026-11-22 via GSC URL Inspection ("Indexing requested").**
- [x] `https://myimageupscaler.com/use-cases/portrait-photo-upscaler` — **API-resolved 2026-11-13, not a manual request:** Submitted and indexed, last crawl 2026-11-13T15:05:11Z.

</details>
