# PRD: Marketing & SEO Turnaround Plan (Outrank Shutdown, Winner Protection & Net-Gain Growth)

**Date:** `2026-12-03`  
**Status:** In Execution — Week 1 shipped 2026-12-03 (see Section 8)  
**Owner:** Growth / SEO  
**Supersedes / Consolidates:**

- [`docs/SEO/reports/2026-12-03-outrank-blog-audit-and-content-strategy-revamp.md`](../../SEO/reports/2026-12-03-outrank-blog-audit-and-content-strategy-revamp.md)
- [`docs/SEO/BLOG_CONTENT_STRATEGY.md`](../../SEO/BLOG_CONTENT_STRATEGY.md) (legacy Jan 2025 volume-blogging playbook)  
  **Aligned With:**
- [`docs/product-strategy/2026-11-28-growth-and-channel-strategy.md`](../../product-strategy/2026-11-28-growth-and-channel-strategy.md)
- [`docs/SEO/reports/2026-11-21-traffic-recovery-report.md`](../../SEO/reports/2026-11-21-traffic-recovery-report.md)
- [`docs/SEO/reports/2026-11-21-index-bloat-manifest.json`](../../SEO/reports/2026-11-21-index-bloat-manifest.json)
- [`docs/SEO/maintenance/three-kings-ledger.json`](../../SEO/maintenance/three-kings-ledger.json)
- [`docs/seo/reddit-post-log.md`](../../seo/reddit-post-log.md)
- [`docs/seo/blog-content-gaps-2026-04.md`](../../seo/blog-content-gaps-2026-04.md)
- [`docs/seo/traffic-growth-opportunities-2026-q1.md`](../../seo/traffic-growth-opportunities-2026-q1.md)

---

## 1. Turnaround Philosophy & Hard "No-Downfall" Guardrails

**Objective:** Reverse MyImageUpscaler's `-65%` organic traffic slide (`10,192` clicks in July 2026 → `~3,348–3,628`/mo in Nov 2026) into a **net positive trend in non-brand clicks, organic signups, and paid credit-pack/subscription purchases within 90 days** — without self-inflicting another drop.

Cleanup alone only cuts crawl drag; **offensive growth levers** create the net gain. Every step in this PRD obeys five strict guardrails:

1. **DO NOT TOUCH WINNERS (`41` protected posts = `91.3%` of Outrank clicks & `94.9%` of Outrank conversions):**
   - ZERO title, H1, prose, slug, or image changes on the `41` winners/guarded posts during the turnaround window.
   - **Single surgical exception:** Revert _today's_ `2026-12-03 00:39:58 UTC` Outrank sabotage on `/blog/how-to-clear-up-a-photo` back to its `backup_2026-11-30_10-34-11` body (stripping `https://www.veo3ai.io/photo-restoration` and the fabricated `"How I Tested"` section while keeping the Nov 23 canonical `/blog/best-app-for-unblurring-photos` internal link).
2. **Do NOT wipe out all Outrank exchange links (Surgical Link Policy):**
   - **Safe to remove immediately (zero Outrank exchange retaliation):**
     - **AI-generated direct SERP competitor listicle links** (`topazlabs.com`, `letsenhance.io`, `vanceai.com`, `pixelcut.ai`, `clipdrop.co`, `upscale.media`, `bigjpg.com`, `fotor.com`, `on1.com`, `icons8.com`, `canva.com`, `remove.bg`, `photoroom.com`, `picsart.com`, `pixlr.com`, `imglarger.com`, `hitpaw.com`, `upscayl.org`, `aiarty.com`, `cutout.pro`, `slazzer.com` — e.g., `15` on `best-image-upscaler` and `17` on `free-online-image-enlarger`). These are NOT Outrank exchange customers; Outrank's AI writer linked to your direct SERP rivals for free.
     - **Direct competitor exchange injection** (`https://www.veo3ai.io/photo-restoration` on `how-to-clear-up-a-photo`).
     - **Obvious trash SEO market-report spam** (`dataintelo.com`, `datainsightsmarket.com`, `wiseguyreports.com`, `360iresearch.com`, `market.us`).
   - **Leave benign non-competitor Outrank exchange links untouched on non-revamp posts** (especially posts `<90` days old) so Outrank's 90-day verification bot doesn't needlessly revoke inbound links and trigger a vanity DR wobble mid-turnaround.
   - **Keep 1–3 primary authority citations** where genuinely helpful (`arxiv.org`, `helpx.adobe.com`, `docs.topazlabs.com` on `topaz-labs-free-trial`, `w3.org`, `developers.google.com`).
3. **Respect all active SEO experiment locks:**
   - `/blog/topaz-labs-free-trial` — **LOCKED until Dec 7** Three Kings verdict.
   - `/blog/tiktok-profile-picture-ideas` — **LOCKED until Dec 11** diagnostic review.
   - `/` (Homepage) — **LOCKED until Dec 11–14** crawl/readback window.
   - `/blog/best-high-resolution-image-format` — **LOCKED until Dec 18** format-link effect review.
4. **Wave-gated pruning with a hard Stop-Loss:**
   - Execute `301`s and `noindex`es strictly on dead/tiny-click non-winners in waves of `20–30` URLs spaced `14` days apart.
   - **Hard Stop-Loss:** If the protected `41`-winner cohort OR sitewide non-brand clicks drop **`>10%` over 14 complete days** (after checking demand seasonality), pause all pruning waves immediately and audit GSC before proceeding.
5. **Offense runs IN PARALLEL with cleanup:**
   - Do not wait for cleanup to finish before shipping the 5-image benchmark asset, Wave A revamps, editorial link outreach, lifecycle email conversion, Reddit, Shorts, micro-creators, and controlled Bing Ads.

---

## 2. Master Executive Scorecard (`258` Outrank `category = 'blog'` DB Rows)

Source: `backups/backup_2026-12-02_22-13-16.data.sql.gz` joined with [`docs/SEO/reports/2026-11-21-index-bloat-manifest.json`](../../SEO/reports/2026-11-21-index-bloat-manifest.json) and [`shared/constants/blocked-blog-slugs.ts`](../../../shared/constants/blocked-blog-slugs.ts).

| Bucket                                              |   DB Rows | 180d GSC Clicks | Share of Live Clicks |      180d Imp | 90d GA4 Conv | Share of Live Conv | Turnaround Action                                                                      |
| --------------------------------------------------- | --------: | --------------: | -------------------: | ------------: | -----------: | -----------------: | -------------------------------------------------------------------------------------- |
| **Bucket 1: `DO NOT TOUCH` Winners & Guarded**      |  **`41`** |         `3,548` |          **`91.3%`** |     `849,940` |        `203` |        **`94.9%`** | **Protected.** Zero edits (except Phase 0 Dec-3 revert on `how-to-clear-up-a-photo`).  |
| **Bucket 2: `SAFE TO REVAMP` (Core Upside)**        |  **`16`** |            `69` |               `1.8%` |      `41,633` |          `5` |             `2.3%` | Rewrite in Wave A (`8`) & Wave B (`8`) to `1,100–1,400w` visual guides.                |
| **Bucket 3: `SAFE 301` Cannibal Duplicates**        |  **`76`** |           `130` |               `3.3%` |      `45,674` |          `6` |             `2.8%` | Consolidate (`301`) to stronger live owners across Waves 1 (`26`), 2 (`32`), 3 (`18`). |
| **Bucket 4: `SAFE NOINDEX` Off-Topic / Video**      |  **`51`** |           `140` |               `3.6%` |      `48,566` |          `0` |             `0.0%` | Prune (`noindex`/unpublish) across Wave 0 (`3`), Wave 1 (`20`), Wave 2 (`28`).         |
| **Subtotal — Currently Live Outrank**               | **`184`** |     **`3,887`** |         **`100.0%`** | **`985,813`** |    **`214`** |       **`100.0%`** | **100% accounted for in Section 5.**                                                   |
| **Already Blocked (`58` `301` + `15` `noindex`)**   |      `73` |               — |                    — |             — |            — |                  — | Keep active in `blocked-blog-slugs.ts`; clean up internal links pointing to them.      |
| **Draft Stub (`sample-article-title-for-testing`)** |       `1` |               — |                    — |             — |            — |                  — | Delete draft row in Phase 0.                                                           |
| **Total Outrank `category = 'blog'` Rows**          | **`258`** |               — |                    — |             — |            — |                  — | _(Plus `60` published + `5` draft Claude/Manual DB posts = `323` total DB rows)_       |

---

## 3. Phase 0 — Stop Active Sabotage (Day 1 / Zero Traffic Risk)

Execute immediately before any Wave A revamp or Wave 1 prune:

- [ ] **P0-1. Cancel Outrank.so subscription** in billing (`~$99/mo` / `~$1,188/yr` freed for high-ROI channels).
- [x] **P0-2. Disable live webhook ingestion permanently:**
  - Remove/rotate `OUTRANK_WEBHOOK_SECRET` in Google Cloud Secret Manager (using the read-then-edit `gcloud-secrets` workflow) and Cloudflare Workers.
  - Decommission [`workers/outrank-proxy/index.ts`](../../../workers/outrank-proxy/index.ts) and disable [`app/api/webhooks/outrank/route.ts`](../../../app/api/webhooks/outrank/route.ts) (return `410 Gone` or remove route + update [`tests/unit/outrank-webhook.unit.spec.ts`](../../../tests/unit/outrank-webhook.unit.spec.ts)).
- [x] **P0-3. Create verified DB backup & restore `/blog/how-to-clear-up-a-photo`:**
  - Run `yarn db:backup`, confirm via `yarn db:backups` and `gzip -t`.
  - Restore `/blog/how-to-clear-up-a-photo` from `backups/backup_2026-11-30_10-34-11.data.sql.gz` (preserving the Nov 23 `/blog/best-app-for-unblurring-photos` internal link), and remove `https://www.veo3ai.io/photo-restoration`, the Dec 3 fabricated `"## How I Tested These Photo Enhancement Steps"` copy, and the false `"10 free credits"` line.
- [x] **P0-4. Execute Wave 0 off-topic containment & draft cleanup:**
  - Unpublish/noindex the `3` blatantly off-topic post-freeze posts (`business-photo-ideas`, `anime-wallpapers-high-quality`, `credit-based-pricing`).
  - Delete draft `sample-article-title-for-testing` (`via.placeholder.com`).
- [x] **P0-5. Monitor `cdnimg.co` uptime passively for 30 days:**
  - **Do NOT touch winner images** while `cdnimg.co` serves `200 OK`. Set a weekly automated HTTP head check across `cdnimg.co` URLs; if `cdnimg.co` ever returns `403`/`404`/`5xx` after cancellation, run an automated mirror script to upload identical assets to `assets.myimageupscaler.com` without altering any post's prose, title, or URL.

---

## 4. Offensive Net-Gain Growth Tracks (Where Net Growth Comes From)

Removing `~127` dead/duplicate Outrank URLs fixes crawl drag (`939` `Crawled - currently not indexed`), but **these four offensive tracks generate the actual click, signup, and revenue lift**:

### Track G1 — Break the `/` Authority Ceiling (`image upscaler` pos `10.7 → 5–6`)

Moving head terms (`image upscaler` `17K` imp/28d, `image upscaler 4k`, `upscaler`) into the top 5 unlocks **+1,000–2,000 high-intent clicks/month (~100–200 signups/month)**.

- [ ] **G1-1. Ship the Real 5-Image, 100%-Crop Competitor Benchmark:** Publish genuine side-by-side 100%-crop comparisons (`MyImageUpscaler` vs. `Topaz`, `Upscale.media`, `Upscayl`, `Pixelcut`, `Bigjpg`, `Adobe Firefly`) across portrait, anime, noisy low-light, small text, and e-commerce product shots on MIU's #1 existing Claude post [`/blog/best-free-ai-image-upscaler-2026-tested-compared`](https://myimageupscaler.com/blog/best-free-ai-image-upscaler-2026-tested-compared) (`4,569` clicks, `181` conversions). AI Overviews cannot replicate primary visual crops, and bloggers link to real test proofs.
- [ ] **G1-2. Disavow Confirmed Toxic Referring Domains Only:** Export GSC external links + Ahrefs referring domains and submit a surgical Google Disavow file exclusively for the **`27/51` spam-flagged RDs** (`buybacklinks.agency` + paid launch blasts). Never disavow borderline/editorial domains.
- [ ] **G1-3. Earn `10–20` Real Editorial Links Directly to `/` & Benchmark:** Pitch photography blogs, Etsy/Printify/Printful POD guides, print labs, and AI-art newsletters using the 5-image benchmark + Print DPI math.

### Track G2 — Double Revenue Extraction From Current Organic Traffic (`~130` Organic Sessions/Day)

- [x] **G2-1. Launch a 3-Email Lifecycle Sequence for Free Organic Signups (`~500–750`/mo):**
  - _Email 1 (Day 0):_ Model guide + before/after examples (Portrait vs. Anime vs. Print 4×/8×).
  - _Email 2 (Day 2):_ High-converting vertical use cases (300 DPI Etsy print prep, batch upscaling).
  - _Email 3 (Day 5):_ Time-limited first credit-pack upgrade nudge.
- [x] **G2-2. Monitor `/tools/*` Upsell Conversion Gate:** Verify `PostToolUpsell` (shipped Nov 28) reaches **`>= 3–5%` `post_tool_upsell_clicked / interactive_tool_processed`** and measurable `/tools/*` `sign_up`s in GA4 before building any new tools.
- [ ] **G2-3. Dec 14+ Guest Preview Gate on `/`:** After Dec 14 homepage readback closes, if `/` remains stuck outside top-6 on `image upscaler`, test the gated **1-image 2× guest preview** (`$0.0017`/run via `real-esrgan` = `$1.70`/1,000 runs, Turnstile + `1/IP/day` + global cap) to match page-1 competitor zero-signup friction and lift SERP dwell/engagement signals.

### Track G3 — Revamp the `16` High-Impression / Low-CTR Articles (Wave A + Wave B)

- Turn **`41,633` wasted 180d impressions (`69` clicks = `0.17%` CTR)** into `500–1,000+` incremental clicks/mo across MIU's 4 paid-converting verticals (Print/300 DPI, 4K/8K AI Art, Restoration/Unblur, Pro Formats/Batch) using real MIU before/after crops and `1,100–1,400w` scannable structure (full article list in **Section 5.2**).
- Apply `tests/unit/seo/` validation and append every batch to [`docs/SEO/maintenance/seo-changes-backlog.md`](../../SEO/maintenance/seo-changes-backlog.md).

### Track G4 — Non-Google Acquisition Channels (Immediate Cashflow Diversification)

Reallocate the saved `~$99/mo` Outrank budget (`$100–$300/mo` total):

- [ ] **G4-1. Reddit Distribution (`308` sess/28d, `+66.5%` growing):** Maintain weekly `9:1` non-promotional/link cadence across the proven communities in [`docs/seo/reddit-post-log.md`](../../seo/reddit-post-log.md) — led by `r/AskPhotography` (`144×`), `r/upscaling` (`136×`), `r/Printing` (`63×`), `r/StableDiffusion` (`43×`), `r/photoshop` (`23×`), `r/comfyui` (`22×`), `r/TopazLabs` (`20×`), `r/graphic_design` (`16×`), `r/PhotoshopRequest` (`16×`), `r/CommercialPrinting` (`11×`), `r/printondemand` (`11×`), and `r/AnalogCommunity` (`9×`), plus `r/EtsySellers`, `r/Printify`, and `r/estoration`. Reddit threads rank on Google Page 1 and feed ChatGPT/Perplexity/Gemini citations (`gemini.google.com` converts at `84.3%–92.2%` engagement).
- [ ] **G4-2. Before/After Short-Form Visual Clips (YouTube Shorts, TikTok, Reels, Pinterest):** Publish `2–3` 15–30s visual clips/week showing real blurry AI/vintage input → crisp 4K/8K output.
- [ ] **G4-3. Micro-Creator Affiliates & Sponsorships (`5K–50K` Sub YouTubers):** Pitch Etsy POD, Midjourney, and Topaz-alternative creators with `30%` recurring affiliate commissions or `$150–$400` flat tests — driving buyers, branded search (`myimageupscaler`), and natural editorial links.
- [ ] **G4-4. Controlled `$200–$300` Exact-Match Bing Ads Test:** Bing organic converts at **`82.9%–85.7%` engagement** with low CPCs. Bid **exact match only** on proven money intent (`upscale image to 8k`, `upscale image to 300 dpi for print`, `upscale tiff image`, `topaz alternative online`) and measure GA4 `purchase` CAC vs. LTV before scaling.

### 4.5 `docs/seo/` Intelligence Alignment (Reddit Log, Image Search & Content Gaps)

Cross-referencing [`docs/seo/`](../../seo/) sharpens prioritization without adding unindexed bloat:

1. **Reddit Campaign Protection & Prioritization ([`reddit-post-log.md`](../../seo/reddit-post-log.md)):**
   - The active Reddit log links heavily to **8 Bucket 1 Protected Winners**: `topaz-video-upscaler` (`50×`), `best-image-upscaler` (`39×`), `best-ai-upscaler` (`34×`), `free-photo-restoration-app` (`22×`), `fixing-pixelated-photos` (`13×`), `poster-size-dimensions-pixels` (`8×`), `photoshop-upscale-image` (`6×`), and `text-image-enhancer` (`4×`) — reinforcing why those stay **100% untouched**.
   - It also directly supports **3 Bucket 2 Rewrite targets**, making **`topaz-denoise-ai` (`19×` in Reddit log + `6,472` GSC imp)** the #1 immediate Wave A rewrite, alongside `best-high-resolution-image-format` (`2×`, post-Dec 18) and `how-to-enlarge-photo-without-losing-quality` (`1×`).
2. **Untapped Image Search & Adobe Comparison Signals ([`traffic-growth-opportunities-2026-q1.md`](../../seo/traffic-growth-opportunities-2026-q1.md)):**
   - **Priority 6 (Image Search):** GSC shows MIU surfacing for `"ai image upscaling before after comparison"` queries while Outrank left `183/184` featured images with `alt = MISSING` and generic filenames. Every revamped article's real MIU 100%-crop images on `assets.myimageupscaler.com` **must** use Image-Search-friendly filenames (`{slug}-before-after-4x.webp`) and descriptive `alt` text (`"AI image upscaling before and after comparison — ..."`).
   - **Priority 8 (`"adobe super resolution vs competitors 2026"` at pos `2.9`):** Elevates `lightroom-super-resolution` (`1,003` imp) as a high-leverage comparison rewrite targeting Adobe desktop limits vs. MIU browser 4×/8× speed.
3. **Covering April Content Gaps Without Breaking the Publishing Freeze ([`blog-content-gaps-2026-04.md`](../../seo/blog-content-gaps-2026-04.md)):**
   - Rewriting existing Bucket 2 URLs fills `5` April content gaps **without adding net-new URLs during the `939`-URL index-bloat freeze**: `4-k-picture-resolution` (4K/8K gap), `how-to-enlarge-photo-without-losing-quality` (Resolution Increase gap), `jpg-vs-png-quality` & `best-high-resolution-image-format` (PNG/JPEG/TIFF format gaps), and `how-to-enlarge-photos-for-printing` & `pictures-with-300-dpi` (Print/DPI gap).
   - **Post-Freeze New-Post Queue (Unlock ONLY once `Crawled - currently not indexed` drops materially below `939`):**
     - `como-quitar-fondo-imagen-gratis-online` (Spanish BG removal: `2,012` imp, `86%` bounce on `/es/tools/remove-bg`)
     - `adobe-express-image-upscaler-vs-ai-tools` (`pos 8–22` comparison gap)
     - `image-upscaler-16x-guide` (`20` clicks on `/scale/upscale-16x`)
     - `how-to-upscale-tiff-images` (high-intent print pros)

---

## 5. Complete 100%-Accounted Article-by-Article Inventory (`184` Live Outrank Posts)

Every single one of the **`184` live & indexable Outrank posts** (`category = 'blog'`, `status = 'published'`, not in [`blocked-blog-slugs.ts`](../../../shared/constants/blocked-blog-slugs.ts)) appears once below.

### 5.1 BUCKET 1 — `DO NOT TOUCH`: `41` Protected Winners & Guarded Posts

These `41` posts generate **`3,548 / 3,887` (`91.3%`)** of live Outrank clicks and **`203 / 214` (`94.9%`)** of conversions, or hold active Three Kings / manifest locks. **Zero edits** during turnaround (except Phase 0 surgical revert of `how-to-clear-up-a-photo` back to its Nov 30 version).

|   # | Slug                                      | 180d Clicks | 180d Imp | 90d Conv | Published  | Ext Links | Protection Status                    |
| --: | ----------------------------------------- | ----------: | -------: | -------: | ---------- | --------: | ------------------------------------ |
|   1 | `topaz-labs-free-trial`                   |         815 |  103,415 |       27 | 2026-05-19 |         6 | 3K Ledger, Guarded, Locked -> Dec 7  |
|   2 | `poster-size-dimensions-pixels`           |         382 |  204,297 |       10 | 2026-03-31 |         3 | 3K Ledger, Guarded                   |
|   3 | `animation-maker-for-minecraft`           |         288 |   21,990 |        8 | 2026-06-02 |         8 | Protected Winner                     |
|   4 | `best-app-for-unblurring-photos`          |         249 |   23,169 |       34 | 2026-05-29 |         5 | Guarded                              |
|   5 | `best-image-upscaler`                     |         188 |   42,650 |       14 | 2026-04-01 |        15 | 3K Ledger, Guarded                   |
|   6 | `ai-frame-interpolation`                  |         171 |   10,663 |        3 | 2026-04-11 |         6 | Protected Winner                     |
|   7 | `best-ai-photo-enhancer-reddit`           |         155 |   17,684 |       16 | 2026-06-22 |         8 | Protected Winner                     |
|   8 | `cartoon-to-realistic-ai`                 |         143 |    3,424 |        4 | 2026-04-25 |         6 | Protected Winner                     |
|   9 | `best-ai-upscaler`                        |         132 |   28,261 |       10 | 2026-03-05 |        11 | 3K Ledger                            |
|  10 | `photoshop-upscale-image`                 |         130 |   32,227 |        2 | 2026-03-06 |         0 | Protected Winner                     |
|  11 | `enhance-text-in-image`                   |         110 |    4,906 |       20 | 2026-06-11 |         5 | Protected Winner                     |
|  12 | `text-image-enhancer`                     |          71 |    8,304 |        8 | 2026-04-26 |         6 | 3K Ledger                            |
|  13 | `tiktok-profile-picture-ideas`            |          69 |   28,399 |        0 | 2026-07-06 |        10 | 3K Ledger, Guarded, Locked -> Dec 11 |
|  14 | `how-to-clear-up-a-photo`                 |          58 |    8,975 |       10 | 2026-03-11 |         5 | PHASE 0 DEC-3 REVERT ONLY            |
|  15 | `convert-video-to-hd-1080-p-online-free`  |          51 |    1,166 |        4 | 2026-08-12 |        12 | Protected Winner                     |
|  16 | `ai-photo-editor-for-free`                |          47 |    3,171 |        4 | 2026-08-05 |        13 | Protected Winner                     |
|  17 | `batch-photo-editor-online-free`          |          46 |    3,716 |        1 | 2026-08-18 |        10 | Protected Winner                     |
|  18 | `free-online-image-enlarger`              |          43 |    9,880 |        0 | 2026-05-31 |        17 | Protected Winner                     |
|  19 | `topaz-video-upscaler`                    |          37 |   33,892 |        1 | 2026-04-15 |         9 | 3K Ledger                            |
|  20 | `fixing-pixelated-photos`                 |          35 |  177,678 |        2 | 2026-03-19 |         6 | 3K Ledger                            |
|  21 | `image-to-line-art`                       |          28 |    2,345 |        0 | 2026-05-07 |         7 | Protected Winner                     |
|  22 | `free-photo-restoration-app`              |          27 |    2,622 |        2 | 2026-04-19 |         4 | Protected Winner                     |
|  23 | `image-is-too-large`                      |          23 |    2,819 |        1 | 2026-07-19 |         7 | Protected Winner                     |
|  24 | `pixelcut-ai-photo-editor`                |          23 |    7,356 |        0 | 2026-05-03 |         7 | Protected Winner                     |
|  25 | `combining-png-files`                     |          21 |    2,118 |        0 | 2026-05-18 |         6 | Protected Winner                     |
|  26 | `4-k-video-upscaler`                      |          20 |    3,014 |        0 | 2026-05-15 |         6 | Protected Winner                     |
|  27 | `how-to-change-the-resolution-of-a-video` |          20 |    4,991 |        0 | 2026-04-06 |         7 | Protected Winner                     |
|  28 | `best-ai-photo-enhancer`                  |          19 |    6,913 |        0 | 2026-04-27 |         7 | Protected Winner                     |
|  29 | `frame-rate-increaser`                    |          18 |    1,475 |        1 | 2026-07-31 |         3 | Protected Winner                     |
|  30 | `unpixelate-image-free`                   |          16 |    1,228 |        4 | 2026-08-13 |         4 | Protected Winner                     |
|  31 | `best-ai-image-enhancer`                  |          16 |    7,092 |        0 | 2026-04-23 |         7 | Protected Winner                     |
|  32 | `convert-picture-to-outline`              |          15 |    2,074 |        0 | 2026-05-25 |         5 | Protected Winner                     |
|  33 | `noise-reduction-in-photos`               |          14 |    5,766 |        1 | 2026-02-28 |         7 | Guarded                              |
|  34 | `zoom-in-on-video`                        |          13 |      520 |        3 | 2026-08-18 |         3 | Protected Winner                     |
|  35 | `improve-scan-quality`                    |          13 |    1,891 |        2 | 2026-06-26 |         7 | Protected Winner                     |
|  36 | `lens-distortion-correction`              |          12 |    3,365 |        2 | 2026-07-13 |         6 | Protected Winner                     |
|  37 | `high-resolution-gif`                     |          10 |      942 |        1 | 2026-08-18 |         6 | Protected Winner                     |
|  38 | `photo-restoration-program`               |          10 |   19,057 |        0 | 2026-03-24 |         7 | 3K Ledger                            |
|  39 | `remove-blur-from-image`                  |           4 |      487 |        4 | 2026-08-21 |         9 | Protected Winner                     |
|  40 | `old-photo-face-restoration`              |           4 |      551 |        2 | 2026-08-25 |        10 | Protected Winner                     |
|  41 | `ai-enhance-photo`                        |           2 |    5,447 |        2 | 2026-05-01 |         5 | Protected Winner                     |

> **Optional Post-Turnaround Phase 4 (Only After 30+ Days of Net Growth & All Locks Cleared):** If non-brand traffic is climbing steadily after Weeks 6–10, you may run a link-only cleanup on unlocked high-leak winners (e.g., `best-image-upscaler` `15` ext, `free-online-image-enlarger` `17` ext, `ai-photo-editor-for-free` `13` ext, `best-ai-upscaler` `11` ext) stripping **only** direct SERP competitor links and trash market-report links — with zero title/H1/prose/URL changes.

### 5.2 BUCKET 2 — `SAFE TO REVAMP`: `16` High-Impression, Low-Click Core Vertical Articles

Total upside pool: **`41,633` 180d impressions** generating only **`69` clicks (`0.17%` CTR)** and `5` conversions. Rewriting these into tight, first-party visual guides (`1,100–1,400` words) with real MIU before/after crops and descriptive `featured_image_alt` carries near-zero downside and immediate upside.

|   # | Slug                                          | Wave                 | Target Cat    | 180d Clicks | 180d Imp | 90d Conv | Words | Ext | `10 Cred` | Exact Revamp Brief                                                                                                                                                                                              |
| --: | --------------------------------------------- | -------------------- | ------------- | ----------: | -------: | -------: | ----: | --: | :-------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | `topaz-denoise-ai`                            | Wave A               | `Comparisons` |           9 |    6,472 |        0 | 3,834 |   6 |    No     | **#1 Wave A (`19×` in Reddit log).** Cut `3,834w` → `~1,400w`; add real MIU denoise 100%-crop vs Topaz Denoise AI; strip competitor/trash links; regenerate images per Section 5.2B.                            |
|   2 | `best-batch-photo-editing-software`           | Wave A               | `Comparisons` |           5 |    5,846 |        0 | 3,706 |   6 |    No     | Cut `3,706w` → `~1,400w`; center on MIU bulk upscaling & e-commerce batch workflows; strip direct competitor `dofollow` links; regenerate images per Section 5.2B.                                              |
|   3 | `how-to-enlarge-photo-without-losing-quality` | Wave A               | `Guides`      |           5 |    5,019 |        1 | 3,602 |   5 |    Yes    | **`1×` in Reddit log + April Resolution gap.** Fix `"10 free credits"` error; cut `3,602w` → `~1,300w`; add 2×/4×/8× MIU crops + CTA to `/scale/4k-image-upscaler`; strip trash/competitor links.               |
|   4 | `jpg-vs-png-quality`                          | Wave A               | `Technical`   |           2 |    4,072 |        0 | 3,200 |   6 |    No     | **April PNG/JPEG format gap.** Cut `3,200w` → `~1,200w`; crisp compression artifact vs lossless visual crops; route to `/formats/upscale-png-images` & `/tools/convert/png-to-jpg`; strip trash links.          |
|   5 | `image-size-for-web`                          | Wave A               | `Technical`   |           5 |    3,596 |        0 | 3,384 |   6 |    No     | Cut `3,384w` → `~1,200w`; Shopify/WordPress/CWV dimension chart + MIU web-prep workflow; route to `/tools/resize/image-resizer`; strip trash links.                                                             |
|   6 | `how-to-digitize-photos`                      | Wave A               | `Guides`      |           3 |    3,274 |        0 | 3,365 |   8 |    Yes    | Fix `"10 free credits"` error; cut `3,365w` → `~1,300w`; add real scanned-print → MIU restored 100%-crop; strip competitor/trash links.                                                                         |
|   7 | `how-to-fix-blurry-photos-on-android`         | Wave A               | `Guides`      |           4 |    2,216 |        1 | 2,550 |   1 |    Yes    | Fix `"10 free credits"` error; cut `2,550w` → `~1,100w`; browser-first Android workflow (no app install needed) + mobile UI capture.                                                                            |
|   8 | `how-to-enlarge-photos-for-printing`          | Wave A               | `Guides`      |           1 |    1,520 |        1 | 3,075 |  11 |    No     | **Print/DPI money vertical.** Cut `3,075w` → `~1,300w`; strip competitor/trash links; add 300 DPI size table + real print crop; link to `/blog/upscale-image-for-print-300-dpi-guide` & `/scale/upscale-to-8k`. |
|   9 | `best-high-resolution-image-format`           | Wave B (Post-Dec 18) | `Technical`   |           6 |    3,277 |        0 | 3,581 |   6 |    No     | **LOCKED until Dec 18 readback (`2×` in Reddit log).** After Dec 18: replace `cdnimg` + add `alt`, cut `3,581w` → `~1,400w`, keep Nov 30 print link intact.                                                     |
|  10 | `4-k-picture-resolution`                      | Wave B               | `Technical`   |           3 |    1,393 |        0 | 2,984 |   4 |    No     | **April 4K/8K gap.** Cut `2,984w` → `~1,100w`; exact 4K pixel dimensions table + print/screen guide; route to `/scale/4k-image-upscaler`; strip competitor/trash links.                                         |
|  11 | `image-out-of-focus`                          | Wave B               | `Guides`      |          11 |    1,296 |        1 | 2,879 |   4 |    Yes    | Fix `"10 free credits"` error; cut `2,879w` → `~1,200w`; focus-blur vs motion-blur visual check + MIU before/after crop; route to `/blog/best-app-for-unblurring-photos`.                                       |
|  12 | `upscale-logo`                                | Wave B               | `Guides`      |           8 |    1,140 |        1 | 3,106 |   6 |    No     | Cut `3,106w` → `~1,200w`; replace `cdnimg` with blurry-logo → crisp-PNG MIU crop; route to `/` & `/tools/ai-image-upscaler`; strip competitor/trash links.                                                      |
|  13 | `pictures-with-300-dpi`                       | Wave B               | `Guides`      |           1 |    1,037 |        0 | 3,523 |   8 |    No     | **Print/DPI vertical.** Cut `3,523w` → `~1,200w`; 300 DPI lookup table + MIU print workflow; strip competitor/trash links & repair blocked internal links.                                                      |
|  14 | `lightroom-super-resolution`                  | Wave B               | `Comparisons` |           3 |    1,003 |        0 | 3,250 |   5 |    No     | **Q1 Adobe Super Resolution pos `2.9` overlap.** Cut `3,250w` → `~1,300w`; honest Lightroom 2× DNG desktop vs MIU 4×/8× browser comparison with real output crops; strip non-Adobe competitor links.            |
|  15 | `increase-dpi-in-photoshop`                   | Wave B               | `Guides`      |           3 |      472 |        0 | 3,308 |   3 |    No     | Cut `3,308w` → `~1,200w`; Photoshop steps vs 1-click MIU cloud upscale; replace `cdnimg` screenshots; keep `helpx.adobe.com` ref only.                                                                          |
|  16 | `etsy-pictures-size`                          | Wave B               | `Guides`      |         New |      New |      New | 4,326 |  10 |    No     | Cut `4,326w` → `~1,300w`; 2026 Etsy listing & digital-download 300 DPI cheat sheet + MIU upscale CTA; strip spam/competitor links.                                                                              |

#### 5.2B Image-by-Image Regeneration Manifest (`16` Rewrites: `76` `cdnimg.co` Images + `16` YouTube Embeds)

Every `cdnimg.co` image across all `16` rewrite articles (`16` featured with `alt = MISSING` + `60` inline images) and all `16` third-party YouTube embeds are mapped below to one of four actions:

- **`MUSE_IMAGE_REGEN`** _(OpenRouter — Meta **Muse Image**, `~$0.01/image`)_: Generate clean `1200×630` `.webp` featured hero banners (`16`) and native-text flowcharts, DPI charts, and comparison infographics (`21`) where Muse Image's reasoning step produces crisp, legible labels. Upload to `assets.myimageupscaler.com`.
- **`REAL_MIU_BEFORE_AFTER`** _(Authentic MIU 100%-crop proof — NEVER AI-faked)_: Run real noisy/blurry/low-res inputs through actual MyImageUpscaler models, export 100%-crop side-by-side comparisons to `assets.myimageupscaler.com` using Google Image Search filenames (`{slug}-before-after-4x.webp`) and descriptive `alt` text (`"AI image upscaling before and after comparison — ..."`).
- **`REAL_UI_SCREENSHOT`** _(First-party MIU product UI capture)_: Replace scraped/stale `cdnimg.co/.../screenshots/...` captures with fresh desktop/mobile screenshots of `myimageupscaler.com`.
- **`DELETE_BLOAT`**: Remove irrelevant Outrank AI stock slop (cat-painting conservator, ceramic coffee mug, folded white sweatshirt, photographer on grass, culinary analogy, Aurora Aviation monitor, hexagonal ribbon logo, scraped competitor UI) and remove all **`16` third-party YouTube embeds** (hurts mobile INP and leaks traffic).

|   # | Slug (YT Embeds Removed)                                       | Featured Image (`cdnimg.co`, `alt = MISSING`)                             | Inline #1                                                                                                        | Inline #2                                                                        | Inline #3                                                                                                                                               | Inline #4 / Companion                                                                                                  |
| --: | -------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
|   1 | `topaz-denoise-ai` (`2` YT deleted)                            | **`MUSE_IMAGE_REGEN`** → `topaz-denoise-ai-vs-miu-hero.webp`              | **Replace w/ `REAL_MIU_BEFORE_AFTER`** _(delete mountain sunrise; insert noisy portrait MIU vs Topaz 100%-crop)_ | **`DELETE_BLOAT`** _(scraped `topazlabs.com` UI)_                                | **`MUSE_IMAGE_REGEN`** → Topaz vs Lightroom vs MIU feature comparison graphic                                                                           | **`MUSE_IMAGE_REGEN`** → One-time license vs cloud credit pricing graphic                                              |
|   2 | `best-batch-photo-editing-software` (`1` YT deleted)           | **`MUSE_IMAGE_REGEN`** → `batch-photo-editing-hero.webp`                  | **`DELETE_BLOAT`** _(culinary analogy slop)_                                                                     | **`MUSE_IMAGE_REGEN`** → 5-criteria batch workflow checklist graphic             | **`DELETE_BLOAT`** _(generic desk editor)_                                                                                                              | **`REAL_UI_SCREENSHOT`** → fresh MIU batch upload/upscale UI capture                                                   |
|   3 | `how-to-enlarge-photo-without-losing-quality` (`1` YT deleted) | **`MUSE_IMAGE_REGEN`** → `enlarge-photo-without-losing-quality-hero.webp` | **`REAL_MIU_BEFORE_AFTER`** → bicubic vs MIU 4×/8× `before-after-4x.webp`                                        | **`MUSE_IMAGE_REGEN`** → 3-step upload → scale → export workflow diagram         | **`REAL_MIU_BEFORE_AFTER`** → real portrait eye/hair 100%-crop in MIU                                                                                   | _(3 inline only)_                                                                                                      |
|   4 | `jpg-vs-png-quality` (`1` YT deleted)                          | **`MUSE_IMAGE_REGEN`** → `jpg-vs-png-quality-hero.webp`                   | **`REAL_MIU_BEFORE_AFTER`** → JPG compression blocking vs lossless PNG crisp edge crop                           | **`DELETE_BLOAT`** _(polaroid green leaf photos)_                                | **`MUSE_IMAGE_REGEN`** → clean native-text JPG vs PNG decision flowchart                                                                                | **`DELETE_BLOAT`** _(printed photos w/ coffee)_                                                                        |
|   5 | `image-size-for-web` (`1` YT deleted)                          | **`MUSE_IMAGE_REGEN`** → `image-size-for-web-hero.webp`                   | **`MUSE_IMAGE_REGEN`** → pixels vs file weight vs aspect ratio diagram                                           | **`MUSE_IMAGE_REGEN`** → WebP vs AVIF vs JPG vs PNG format comparison graphic    | **`DELETE_BLOAT`** _(replace 5-step slop w/ Markdown CWV table)_                                                                                        | **`REAL_UI_SCREENSHOT`** → fresh MIU resize/upscale UI capture                                                         |
|   6 | `how-to-digitize-photos` (`1` YT deleted)                      | **`MUSE_IMAGE_REGEN`** → `how-to-digitize-photos-hero.webp`               | **`REAL_MIU_BEFORE_AFTER`** → real vintage scan → MIU restored 100%-crop                                         | **`MUSE_IMAGE_REGEN`** → 4-step physical scan → clean → upscale → archive chart  | **`DELETE_BLOAT`** _(redundant cracked B&W AI mockup)_                                                                                                  | _(3 inline only)_                                                                                                      |
|   7 | `how-to-fix-blurry-photos-on-android` (`0` YT)                 | **`MUSE_IMAGE_REGEN`** → `fix-blurry-photos-android-hero.webp`            | **`MUSE_IMAGE_REGEN`** → 7 mobile blur causes visual breakdown                                                   | **`DELETE_BLOAT`** _(cluttered 10-tip graphic → Markdown bullets)_               | **Replace w/ `REAL_MIU_BEFORE_AFTER` + Companion `REAL_UI_SCREENSHOT`** _(Android Chrome MIU capture + real blurry phone shot → MIU crop)_              | _(3 inline + 1 companion)_                                                                                             |
|   8 | `how-to-enlarge-photos-for-printing` (`1` YT deleted)          | **`MUSE_IMAGE_REGEN`** → `enlarge-photos-for-printing-hero.webp`          | **`MUSE_IMAGE_REGEN`** → 300 DPI print-size pixel chart (8×10, 16×20, 24×36)                                     | **`REAL_UI_SCREENSHOT`** → fresh MIU 4×/8× export UI                             | **`REAL_MIU_BEFORE_AFTER`** → low-res print input → MIU 300 DPI crop                                                                                    | **`DELETE_BLOAT`** _(convert checklist slop to Markdown)_                                                              |
|   9 | `best-high-resolution-image-format` (**Post-Dec 18**, `0` YT)  | **`MUSE_IMAGE_REGEN`** → `best-high-res-image-format-hero.webp`           | **`DELETE_BLOAT`** _(camera + mountain print)_                                                                   | **`DELETE_BLOAT`** _(glossy blue leaf icon)_                                     | **`MUSE_IMAGE_REGEN`** → TIFF vs PNG vs WebP vs JPG print & web decision matrix                                                                         | **`DELETE_BLOAT`** _(hexagonal ribbon logo)_                                                                           |
|  10 | `4-k-picture-resolution` (`1` YT deleted)                      | **`MUSE_IMAGE_REGEN`** → `4k-picture-resolution-hero.webp`                | **`MUSE_IMAGE_REGEN`** → 720p vs 1080p vs 4K (`3840×2160`) vs 8K scaled box diagram                              | **`REAL_MIU_BEFORE_AFTER`** → real 1080p → MIU 4K 100%-crop detail proof         | **`DELETE_BLOAT`** _(5 use cases graphic)_                                                                                                              | **`MUSE_IMAGE_REGEN`** → compact 3-step upscale-to-4K diagram                                                          |
|  11 | `image-out-of-focus` (`1` YT deleted)                          | **`MUSE_IMAGE_REGEN`** → `fix-out-of-focus-image-hero.webp`               | **`MUSE_IMAGE_REGEN`** → motion vs focus vs lens-softness decision tree                                          | **`DELETE_BLOAT`** _(3 instant photos on table)_                                 | **`REAL_MIU_BEFORE_AFTER`** → real soft-focus portrait → MIU sharpened 100%-crop                                                                        | **`DELETE_BLOAT`** _(photographer lying on grass)_                                                                     |
|  12 | `upscale-logo` (`1` YT deleted)                                | **`MUSE_IMAGE_REGEN`** → `upscale-logo-hero.webp`                         | **`MUSE_IMAGE_REGEN`** → SVG vectorize vs AI PNG upscale decision chart                                          | **`DELETE_BLOAT`** _(Aurora Aviation office monitor)_                            | **`REAL_UI_SCREENSHOT`** → fresh MIU transparent-PNG logo upscale UI                                                                                    | **`REAL_MIU_BEFORE_AFTER`** → real pixelated 200px logo → crisp 4× MIU PNG                                             |
|  13 | `pictures-with-300-dpi` (`1` YT deleted)                       | **`MUSE_IMAGE_REGEN`** → `pictures-with-300-dpi-hero.webp`                | **`MUSE_IMAGE_REGEN`** → fixed `1200×1800` px at 72 vs 150 vs 300 DPI print size diagram                         | **`MUSE_IMAGE_REGEN`** → 3-step check pixels → AI upscale → print chart          | **`REAL_MIU_BEFORE_AFTER`** → 72 DPI web graphic → MIU 300 DPI print-ready crop                                                                         | **`DELETE_BLOAT`** _(camera + folded white sweatshirt)_                                                                |
|  14 | `lightroom-super-resolution` (`0` YT)                          | **`MUSE_IMAGE_REGEN`** → `lightroom-super-resolution-vs-miu-hero.webp`    | **`REAL_MIU_BEFORE_AFTER`** → real 2× Lightroom Super Resolution vs 4× MIU 100%-crop                             | **`DELETE_BLOAT`** _(person pointing at menu)_                                   | **`DELETE_BLOAT`** _(instant print against wall)_                                                                                                       | **`MUSE_IMAGE_REGEN`** → Lightroom 2× DNG desktop vs MIU 4×/8× browser feature card                                    |
|  15 | `increase-dpi-in-photoshop` (`3` YT deleted)                   | **`MUSE_IMAGE_REGEN`** → `increase-dpi-photoshop-hero.webp`               | **`MUSE_IMAGE_REGEN`** _(replace `alt=Infographic`)_ → Photoshop Resample ON vs OFF DPI diagram                  | **`DELETE_BLOAT`** _(person at keyboard)_                                        | **`DELETE_BLOAT`** _(hand pointing at error)_                                                                                                           | **Replace w/ `REAL_MIU_BEFORE_AFTER`** _(delete cat-painting conservator; insert Photoshop bicubic vs MIU AI 4× crop)_ |
|  16 | `etsy-pictures-size` (`1` YT deleted)                          | **`MUSE_IMAGE_REGEN`** → `etsy-pictures-size-2026-hero.webp`              | **`DELETE_BLOAT`** _(ceramic mug on napkin)_                                                                     | **`MUSE_IMAGE_REGEN`** → 2026 Etsy `2000px+` & 300 DPI digital-print cheat sheet | **`MUSE_IMAGE_REGEN`** → 4:3 / 1:1 / shop-banner aspect ratio guide + **Companion `REAL_MIU_BEFORE_AFTER`** _(low-res Etsy mockup → sharp MIU 4× crop)_ | _(3 inline + 1 companion)_                                                                                             |

> **Image Regeneration Budget & Totals (`16` Rewrites):**
>
> - **OpenRouter Meta Muse Image (`MUSE_IMAGE_REGEN`):** **`37` images** (`16` featured `1200×630` hero banners + `21` native-text charts/diagrams) ≈ **`$0.37` total** at `~$0.01/image`
> - **Authentic MIU 100%-Crop Proofs (`REAL_MIU_BEFORE_AFTER`):** **`14` images** (never AI-generated; real MIU model outputs exported to `assets.myimageupscaler.com`)
> - **First-Party UI Captures (`REAL_UI_SCREENSHOT`):** **`5` images**
> - **Removed Outright / Replaced Garbage:** **`22` inline stock/competitor slots deleted outright** (`25` total `cdnimg.co` garbage images removed including `3` swapped for real proofs) + **all `16` third-party YouTube embeds deleted** + **all `16` missing `featured_image_alt` fields fixed**

### 5.3 BUCKET 3 — `SAFE 301 CONSOLIDATION`: `76` On-Topic Cannibal Duplicates

Combined footprint: **`76` overlapping posts** generating only **`130` clicks (`1.7/post` in 6 months)** and `6` conversions across `45,674` impressions. Executed in 3 risk-tiered waves (`Wave 1: 26` zero-click/new → `Wave 2: 32` `1–2`-click → `Wave 3: 18` `3–11`-click only if Waves 1–2 hold/grow and owner-strength pre-check passes).

|   # | Wave            | Source Slug                                | Canonical `301` Destination                         | 180d Clicks | 180d Imp | 90d Conv | Published  |
| --: | --------------- | ------------------------------------------ | --------------------------------------------------- | ----------: | -------: | -------: | ---------- |
|   1 | Wave 1 (0c/New) | `fix-blurry-photos-ai`                     | `/blog/best-app-for-unblurring-photos`              |           0 |       12 |        0 | 2026-10-21 |
|   2 | Wave 1 (0c/New) | `removing-motion-blur`                     | `/blog/best-app-for-unblurring-photos`              |           0 |        0 |        0 | 2026-11-20 |
|   3 | Wave 1 (0c/New) | `ai-improve-picture-quality`               | `/blog/best-free-ai-photo-enhancer-online`          |           0 |        0 |        0 | 2026-11-18 |
|   4 | Wave 1 (0c/New) | `photo-enhancement-software`               | `/blog/best-free-ai-photo-enhancer-online`          |           0 |      137 |        0 | 2026-10-19 |
|   5 | Wave 1 (0c/New) | `digital-photo-enhancement`                | `/blog/best-free-ai-photo-enhancer-online`          |         New |      New |      New | 2026-12-02 |
|   6 | Wave 1 (0c/New) | `ai-photo-restoration-online-free`         | `/blog/best-free-photo-restoration-services-online` |           0 |        0 |        0 | 2026-11-02 |
|   7 | Wave 1 (0c/New) | `face-reconstruction-before-and-after`     | `/blog/best-free-photo-restoration-services-online` |           0 |        0 |        0 | 2026-11-04 |
|   8 | Wave 1 (0c/New) | `photo-restoration-examples`               | `/blog/best-free-photo-restoration-services-online` |           0 |        0 |        0 | 2026-11-03 |
|   9 | Wave 1 (0c/New) | `restoration-of-old-pictures`              | `/blog/best-free-photo-restoration-services-online` |           0 |        9 |        0 | 2026-10-23 |
|  10 | Wave 1 (0c/New) | `restore-old-photos-software`              | `/blog/best-free-photo-restoration-services-online` |           0 |      205 |        0 | 2026-11-09 |
|  11 | Wave 1 (0c/New) | `low-to-high-resolution-photo`             | `/blog/best-image-upscaler`                         |           0 |       81 |        0 | 2026-10-30 |
|  12 | Wave 1 (0c/New) | `photo-upscaling-online`                   | `/blog/best-image-upscaler`                         |           0 |       22 |        0 | 2026-11-07 |
|  13 | Wave 1 (0c/New) | `what-is-hd-upscaling`                     | `/blog/best-image-upscaler`                         |           0 |       77 |        0 | 2026-11-11 |
|  14 | Wave 1 (0c/New) | `4k-upscaling-ai`                          | `/blog/best-image-upscaler`                         |         New |      New |      New | 2026-11-30 |
|  15 | Wave 1 (0c/New) | `picture-noise-reduction-software`         | `/blog/noise-reduction-in-photos`                   |           0 |        0 |        0 | 2026-11-21 |
|  16 | Wave 1 (0c/New) | `best-image-format-for-printing`           | `/blog/upscale-image-for-print-300-dpi-guide`       |           0 |        0 |        0 | 2026-11-16 |
|  17 | Wave 1 (0c/New) | `how-to-prepare-images-for-printing`       | `/blog/upscale-image-for-print-300-dpi-guide`       |           0 |       34 |        0 | 2026-11-06 |
|  18 | Wave 1 (0c/New) | `png-for-printing`                         | `/blog/upscale-image-for-print-300-dpi-guide`       |         New |      New |      New | 2026-11-25 |
|  19 | Wave 1 (0c/New) | `background-removal-ai`                    | `/tools/remove-bg`                                  |           0 |      107 |        0 | 2026-10-07 |
|  20 | Wave 1 (0c/New) | `background-removal-tool`                  | `/tools/remove-bg`                                  |           0 |       50 |        0 | 2026-10-28 |
|  21 | Wave 1 (0c/New) | `best-background-removal-software`         | `/tools/remove-bg`                                  |           0 |      748 |        0 | 2026-11-10 |
|  22 | Wave 1 (0c/New) | `remove-background-of-image`               | `/tools/remove-bg`                                  |           0 |        0 |        0 | 2026-10-17 |
|  23 | Wave 1 (0c/New) | `remove-image-background-ai`               | `/tools/remove-bg`                                  |           0 |        8 |        0 | 2026-11-13 |
|  24 | Wave 1 (0c/New) | `remove-image-background-online`           | `/tools/remove-bg`                                  |           0 |        0 |        0 | 2026-10-20 |
|  25 | Wave 1 (0c/New) | `remove-photo-background-for-free`         | `/tools/remove-bg`                                  |           0 |        0 |        0 | 2026-10-09 |
|  26 | Wave 1 (0c/New) | `remove-person-from-background-online`     | `/tools/remove-bg`                                  |         New |      New |      New | 2026-11-28 |
|  27 | Wave 2 (1-2c)   | `how-to-fix-blurry-photos-in-lightroom`    | `/blog/best-app-for-unblurring-photos`              |           2 |      601 |        0 | 2026-08-01 |
|  28 | Wave 2 (1-2c)   | `blur-remover-online`                      | `/blog/best-app-for-unblurring-photos`              |           1 |       88 |        0 | 2026-10-03 |
|  29 | Wave 2 (1-2c)   | `fix-blurry-photos-online`                 | `/blog/best-app-for-unblurring-photos`              |           1 |      192 |        0 | 2026-03-12 |
|  30 | Wave 2 (1-2c)   | `ai-quality-enhancer`                      | `/blog/best-free-ai-photo-enhancer-online`          |           2 |    1,820 |        1 | 2026-04-30 |
|  31 | Wave 2 (1-2c)   | `ai-resolution-enhancer`                   | `/blog/best-free-ai-photo-enhancer-online`          |           2 |      440 |        1 | 2026-04-29 |
|  32 | Wave 2 (1-2c)   | `does-upscaling-improve-picture-quality`   | `/blog/best-free-ai-photo-enhancer-online`          |           1 |      650 |        0 | 2026-08-19 |
|  33 | Wave 2 (1-2c)   | `enhance-pictures-in-photoshop`            | `/blog/best-free-ai-photo-enhancer-online`          |           1 |      250 |        0 | 2026-04-16 |
|  34 | Wave 2 (1-2c)   | `how-to-enhance-a-picture-in-photoshop`    | `/blog/best-free-ai-photo-enhancer-online`          |           1 |      181 |        0 | 2026-04-17 |
|  35 | Wave 2 (1-2c)   | `how-to-enhance-photo-quality-online`      | `/blog/best-free-ai-photo-enhancer-online`          |           1 |      905 |        0 | 2026-09-29 |
|  36 | Wave 2 (1-2c)   | `improve-image-quality-ai`                 | `/blog/best-free-ai-photo-enhancer-online`          |           1 |    2,062 |        0 | 2026-03-14 |
|  37 | Wave 2 (1-2c)   | `photo-enhancement-website`                | `/blog/best-free-ai-photo-enhancer-online`          |           1 |    1,095 |        0 | 2026-10-12 |
|  38 | Wave 2 (1-2c)   | `photo-enhancements-photoshop`             | `/blog/best-free-ai-photo-enhancer-online`          |           1 |      116 |        0 | 2026-08-18 |
|  39 | Wave 2 (1-2c)   | `how-to-restore-old-photos-on-iphone`      | `/blog/best-free-photo-restoration-services-online` |           2 |      269 |        0 | 2026-06-17 |
|  40 | Wave 2 (1-2c)   | `improve-old-photo-quality`                | `/blog/best-free-photo-restoration-services-online` |           2 |      407 |        0 | 2026-05-17 |
|  41 | Wave 2 (1-2c)   | `black-and-white-photo-restoration`        | `/blog/best-free-photo-restoration-services-online` |           1 |       41 |        0 | 2026-07-08 |
|  42 | Wave 2 (1-2c)   | `how-to-enlarge-old-photographs`           | `/blog/best-free-photo-restoration-services-online` |           1 |      626 |        0 | 2026-07-21 |
|  43 | Wave 2 (1-2c)   | `online-photo-restoration`                 | `/blog/best-free-photo-restoration-services-online` |           1 |      119 |        0 | 2026-03-08 |
|  44 | Wave 2 (1-2c)   | `restore-old-photos-service`               | `/blog/best-free-photo-restoration-services-online` |           1 |       70 |        0 | 2026-05-30 |
|  45 | Wave 2 (1-2c)   | `free-ai-image-enlarger`                   | `/blog/best-image-upscaler`                         |           2 |      145 |        0 | 2026-06-27 |
|  46 | Wave 2 (1-2c)   | `low-resolution-photos-to-high-resolution` | `/blog/best-image-upscaler`                         |           2 |      606 |        1 | 2026-09-10 |
|  47 | Wave 2 (1-2c)   | `ai-increase-photo-resolution`             | `/blog/best-image-upscaler`                         |           1 |      888 |        0 | 2026-05-24 |
|  48 | Wave 2 (1-2c)   | `how-to-fix-resolution`                    | `/blog/best-image-upscaler`                         |           1 |      189 |        0 | 2026-05-02 |
|  49 | Wave 2 (1-2c)   | `image-noise-reduction-software`           | `/blog/noise-reduction-in-photos`                   |           2 |      224 |        0 | 2026-10-31 |
|  50 | Wave 2 (1-2c)   | `noise-reduction-in-images`                | `/blog/noise-reduction-in-photos`                   |           2 |    2,222 |        0 | 2026-03-16 |
|  51 | Wave 2 (1-2c)   | `photo-noise-reduce`                       | `/blog/noise-reduction-in-photos`                   |           1 |      540 |        0 | 2026-03-21 |
|  52 | Wave 2 (1-2c)   | `high-resolution-image-for-printing`       | `/blog/upscale-image-for-print-300-dpi-guide`       |           2 |      683 |        0 | 2026-08-06 |
|  53 | Wave 2 (1-2c)   | `large-format-printing`                    | `/blog/upscale-image-for-print-300-dpi-guide`       |           1 |      378 |        0 | 2026-07-20 |
|  54 | Wave 2 (1-2c)   | `best-app-to-remove-photo-background`      | `/tools/remove-bg`                                  |           2 |    3,815 |        0 | 2026-06-29 |
|  55 | Wave 2 (1-2c)   | `remove-background-svg-online-free`        | `/tools/remove-bg`                                  |           2 |      144 |        0 | 2026-05-27 |
|  56 | Wave 2 (1-2c)   | `background-removal-website`               | `/tools/remove-bg`                                  |           1 |    2,772 |        0 | 2026-08-31 |
|  57 | Wave 2 (1-2c)   | `free-background-removal-tool`             | `/tools/remove-bg`                                  |           1 |    1,346 |        0 | 2026-03-13 |
|  58 | Wave 2 (1-2c)   | `remove-background-from-logo`              | `/tools/remove-bg`                                  |           1 |       92 |        0 | 2026-04-04 |
|  59 | Wave 3 (3-11c)  | `unblur-image-ai`                          | `/blog/best-app-for-unblurring-photos`              |           4 |      222 |        0 | 2026-06-28 |
|  60 | Wave 3 (3-11c)  | `blurry-photo-fix-online-free`             | `/blog/best-app-for-unblurring-photos`              |           3 |      612 |        0 | 2026-10-14 |
|  61 | Wave 3 (3-11c)  | `ai-photo-enhancer-reddit`                 | `/blog/best-free-ai-photo-enhancer-online`          |           3 |      466 |        0 | 2026-08-18 |
|  62 | Wave 3 (3-11c)  | `best-app-to-restore-old-photos`           | `/blog/best-free-photo-restoration-services-online` |          11 |    3,256 |        0 | 2026-04-09 |
|  63 | Wave 3 (3-11c)  | `restore-old-damaged-photos-online-free`   | `/blog/best-free-photo-restoration-services-online` |           6 |      134 |        0 | 2026-06-30 |
|  64 | Wave 3 (3-11c)  | `restore-old-photos-for-free`              | `/blog/best-free-photo-restoration-services-online` |           6 |      172 |        0 | 2026-05-26 |
|  65 | Wave 3 (3-11c)  | `old-damaged-photos`                       | `/blog/best-free-photo-restoration-services-online` |           4 |    1,873 |        0 | 2026-03-30 |
|  66 | Wave 3 (3-11c)  | `photo-restoration-software`               | `/blog/best-free-photo-restoration-services-online` |           4 |    2,521 |        0 | 2026-03-07 |
|  67 | Wave 3 (3-11c)  | `restore-old-photos-in-photoshop`          | `/blog/best-free-photo-restoration-services-online` |           3 |      978 |        0 | 2026-04-14 |
|  68 | Wave 3 (3-11c)  | `upscaling-methods`                        | `/blog/best-image-upscaler`                         |           4 |      550 |        0 | 2026-09-12 |
|  69 | Wave 3 (3-11c)  | `lossless-image-enlargement`               | `/blog/best-image-upscaler`                         |           3 |       77 |        0 | 2026-07-28 |
|  70 | Wave 3 (3-11c)  | `fix-pixelated-image`                      | `/blog/fixing-pixelated-photos`                     |           5 |    1,437 |        0 | 2026-02-27 |
|  71 | Wave 3 (3-11c)  | `noise-reducer-photoshop`                  | `/blog/noise-reduction-in-photos`                   |           7 |      880 |        0 | 2026-07-12 |
|  72 | Wave 3 (3-11c)  | `photo-noise-removal-software`             | `/blog/noise-reduction-in-photos`                   |           7 |    1,375 |        1 | 2026-10-05 |
|  73 | Wave 3 (3-11c)  | `reduce-image-noise`                       | `/blog/noise-reduction-in-photos`                   |           5 |      740 |        1 | 2026-03-15 |
|  74 | Wave 3 (3-11c)  | `ai-noise-reduction`                       | `/blog/noise-reduction-in-photos`                   |           4 |      650 |        1 | 2026-07-10 |
|  75 | Wave 3 (3-11c)  | `noise-reduction-in-image`                 | `/blog/noise-reduction-in-photos`                   |           4 |    3,382 |        0 | 2026-03-17 |
|  76 | Wave 3 (3-11c)  | `remove-noise-in-photoshop`                | `/blog/noise-reduction-in-photos`                   |           3 |      883 |        0 | 2026-05-11 |

### 5.4 BUCKET 4 — `SAFE NOINDEX / UNPUBLISH`: `51` Off-Topic, Unsupported Video & Filler Posts

Combined footprint: **`51` off-topic/unsupported posts** generating **`140` clicks** and **`0` conversions** in 90 days across `48,566` impressions. Executed in 3 waves (`Wave 0: 3` Day-1 post-freeze off-topic → `Wave 1: 20` `0–1`-click → `Wave 2: 28` `2–9`-click zero-conversion).

|   # | Wave                     | Slug                                           | Reason                                                             | 180d Clicks | 180d Imp | 90d Conv | Published  |
| --: | ------------------------ | ---------------------------------------------- | ------------------------------------------------------------------ | ----------: | -------: | -------: | ---------- |
|   1 | Wave 0 (Day 1 Unpublish) | `credit-based-pricing`                         | Completely off-topic (0 conv)                                      |           0 |        2 |        0 | 2026-11-17 |
|   2 | Wave 0 (Day 1 Unpublish) | `anime-wallpapers-high-quality`                | Completely off-topic (0 conv)                                      |         New |      New |      New | 2026-12-01 |
|   3 | Wave 0 (Day 1 Unpublish) | `business-photo-ideas`                         | Completely off-topic (0 conv)                                      |         New |      New |      New | 2026-11-27 |
|   4 | Wave 1 (0-1c)            | `what-is-photo-retouching`                     | AI-Overview informational definition (0 conv)                      |           1 |    3,318 |        0 | 2026-08-04 |
|   5 | Wave 1 (0-1c)            | `artificial-intelligence-and-image-processing` | AI-Overview informational definition (0 conv)                      |           1 |    2,236 |        0 | 2026-05-10 |
|   6 | Wave 1 (0-1c)            | `how-to-optimize-images-for-web`               | Generic photography / zero-conversion filler                       |           1 |    1,741 |        0 | 2026-07-22 |
|   7 | Wave 1 (0-1c)            | `best-image-formats-for-web`                   | Generic photography / zero-conversion filler                       |           1 |    1,591 |        0 | 2026-09-04 |
|   8 | Wave 1 (0-1c)            | `how-to-make-photos-look-professional`         | Generic photography / zero-conversion filler                       |           1 |    1,269 |        0 | 2026-05-08 |
|   9 | Wave 1 (0-1c)            | `how-to-preserve-old-photographs`              | Generic photography / zero-conversion filler                       |           1 |    1,204 |        0 | 2026-04-08 |
|  10 | Wave 1 (0-1c)            | `is-jpeg-or-png-better`                        | Generic photography / zero-conversion filler                       |           1 |      412 |        0 | 2026-06-13 |
|  11 | Wave 1 (0-1c)            | `masking-in-photography`                       | Generic photography / zero-conversion filler                       |           1 |      313 |        0 | 2026-08-25 |
|  12 | Wave 1 (0-1c)            | `noise-reduction-for-video`                    | Unsupported video/FPS topic (0 conv)                               |           1 |      289 |        0 | 2026-07-05 |
|  13 | Wave 1 (0-1c)            | `turn-my-photo-into-a-drawing`                 | Art-filter / vector tracing off-core (0 conv)                      |           1 |      207 |        0 | 2026-06-06 |
|  14 | Wave 1 (0-1c)            | `batch-edit-photos`                            | Low-demand batch duplicate (0 conv)                                |           1 |       94 |        0 | 2026-06-12 |
|  15 | Wave 1 (0-1c)            | `convert-photo-to-pencil-sketch`               | Art-filter / vector tracing off-core (0 conv)                      |           1 |       21 |        0 | 2026-08-11 |
|  16 | Wave 1 (0-1c)            | `4k-upscaling-pc`                              | Unsupported video/FPS topic (0 conv)                               |           0 |      228 |        0 | 2026-10-26 |
|  17 | Wave 1 (0-1c)            | `images-for-masking`                           | Generic photography / zero-conversion filler                       |           0 |       47 |        0 | 2026-11-15 |
|  18 | Wave 1 (0-1c)            | `ai-portrait-enhancer-online`                  | Generic photography / zero-conversion filler                       |           0 |       26 |        0 | 2026-10-24 |
|  19 | Wave 1 (0-1c)            | `landscape-photography-editing`                | Generic photography / zero-conversion filler                       |           0 |       12 |        0 | 2026-10-27 |
|  20 | Wave 1 (0-1c)            | `pictures-to-stencils`                         | Art-filter / vector tracing off-core (0 conv)                      |           0 |        3 |        0 | 2026-11-14 |
|  21 | Wave 1 (0-1c)            | `photo-editing-ai`                             | Generic photography / zero-conversion filler                       |           0 |        1 |        0 | 2026-10-16 |
|  22 | Wave 1 (0-1c)            | `blur-photo-editing-background`                | Generic photography / zero-conversion filler                       |           0 |        0 |        0 | 2026-10-13 |
|  23 | Wave 1 (0-1c)            | `convert-avif-to-jpg`                          | Off-core converter post (`/tools/convert/avif-to-jpg` owns intent) |         New |      New |      New | 2026-11-23 |
|  24 | Wave 2 (2-9c, 0 conv)    | `what-is-pixelization`                         | AI-Overview informational definition (0 conv)                      |           9 |    1,701 |        0 | 2026-07-22 |
|  25 | Wave 2 (2-9c, 0 conv)    | `video-upscaling-software`                     | Unsupported video/FPS topic (0 conv)                               |           8 |    4,298 |        0 | 2026-04-05 |
|  26 | Wave 2 (2-9c, 0 conv)    | `how-to-make-high-quality-animated-gifs`       | Unsupported animated-GIF / off-core (0 conv)                       |           8 |    2,283 |        0 | 2026-07-18 |
|  27 | Wave 2 (2-9c, 0 conv)    | `change-frame-rate-video`                      | Unsupported video/FPS topic (0 conv)                               |           8 |    1,828 |        0 | 2026-05-05 |
|  28 | Wave 2 (2-9c, 0 conv)    | `outline-image-online`                         | Art-filter / vector tracing off-core (0 conv)                      |           8 |    1,528 |        0 | 2026-06-10 |
|  29 | Wave 2 (2-9c, 0 conv)    | `ai-prompts-for-image-generation`              | Generic photography / zero-conversion filler                       |           7 |    4,143 |        0 | 2026-06-03 |
|  30 | Wave 2 (2-9c, 0 conv)    | `layer-pictures-app`                           | Generic photography / zero-conversion filler                       |           7 |    3,035 |        0 | 2026-08-02 |
|  31 | Wave 2 (2-9c, 0 conv)    | `retrieve-old-myspace-photos`                  | Completely off-topic (0 conv)                                      |           7 |      760 |        0 | 2026-08-18 |
|  32 | Wave 2 (2-9c, 0 conv)    | `denoiser-in-premiere`                         | Unsupported video/FPS topic (0 conv)                               |           6 |    3,191 |        0 | 2026-06-25 |
|  33 | Wave 2 (2-9c, 0 conv)    | `turn-image-into-illustration`                 | Art-filter / vector tracing off-core (0 conv)                      |           5 |      722 |        0 | 2026-05-16 |
|  34 | Wave 2 (2-9c, 0 conv)    | `sharpen-a-video`                              | Unsupported video/FPS topic (0 conv)                               |           5 |      607 |        0 | 2026-04-07 |
|  35 | Wave 2 (2-9c, 0 conv)    | `retouch-a-photo-online-free`                  | Generic photography / zero-conversion filler                       |           5 |      579 |        0 | 2026-07-14 |
|  36 | Wave 2 (2-9c, 0 conv)    | `video-enhancer-free`                          | Unsupported video/FPS topic (0 conv)                               |           4 |    1,119 |        0 | 2026-03-30 |
|  37 | Wave 2 (2-9c, 0 conv)    | `video-4-k-resolution`                         | Unsupported video/FPS topic (0 conv)                               |           4 |      655 |        0 | 2026-06-01 |
|  38 | Wave 2 (2-9c, 0 conv)    | `picture-to-oil-painting-convert`              | Art-filter / vector tracing off-core (0 conv)                      |           4 |      624 |        0 | 2026-05-14 |
|  39 | Wave 2 (2-9c, 0 conv)    | `videos-in-full-hd`                            | Unsupported video/FPS topic (0 conv)                               |           4 |      534 |        0 | 2026-06-18 |
|  40 | Wave 2 (2-9c, 0 conv)    | `fix-underexposed-photo`                       | Generic photography / zero-conversion filler                       |           4 |      251 |        0 | 2026-08-25 |
|  41 | Wave 2 (2-9c, 0 conv)    | `quality-control-images`                       | Generic photography / zero-conversion filler                       |           3 |      861 |        0 | 2026-06-15 |
|  42 | Wave 2 (2-9c, 0 conv)    | `ai-model-comparison`                          | Low-demand non-core                                                |           3 |      343 |        0 | 2026-09-10 |
|  43 | Wave 2 (2-9c, 0 conv)    | `convert-video-to-4-k`                         | Unsupported video/FPS topic (0 conv)                               |           3 |      141 |        0 | 2026-04-20 |
|  44 | Wave 2 (2-9c, 0 conv)    | `what-is-denoising`                            | AI-Overview informational definition (0 conv)                      |           2 |    2,982 |        0 | 2026-04-18 |
|  45 | Wave 2 (2-9c, 0 conv)    | `4-k-format-video`                             | Unsupported video/FPS topic (0 conv)                               |           2 |      892 |        0 | 2026-07-16 |
|  46 | Wave 2 (2-9c, 0 conv)    | `ai-photo-retouch`                             | Generic photography / zero-conversion filler                       |           2 |      881 |        0 | 2026-05-28 |
|  47 | Wave 2 (2-9c, 0 conv)    | `colorize-with-photoshop`                      | Generic photography / zero-conversion filler                       |           2 |      372 |        0 | 2026-07-11 |
|  48 | Wave 2 (2-9c, 0 conv)    | `ideas-for-vlogs`                              | Completely off-topic (0 conv)                                      |           2 |      357 |        0 | 2026-07-04 |
|  49 | Wave 2 (2-9c, 0 conv)    | `jpeg-artifacts-removal`                       | Generic photography / zero-conversion filler                       |           2 |      349 |        0 | 2026-07-07 |
|  50 | Wave 2 (2-9c, 0 conv)    | `best-video-upscaler`                          | Unsupported video/FPS topic (0 conv)                               |           2 |      308 |        0 | 2026-04-21 |
|  51 | Wave 2 (2-9c, 0 conv)    | `batch-image-processing-mac`                   | Low-demand batch duplicate (0 conv)                                |           2 |      208 |        0 | 2026-06-16 |

---

## 6. Mandatory Editorial Spec for Revamps & Post-Freeze Publishing

Every Wave A / Wave B revamped post — and any future blog post published once the freeze lifts — must pass this 7-point gate:

1. **Authoring & Category Hygiene:** In-repo Claude/Codex + human verification via `blog-edit` / `blog-publish` skills only (**zero third-party auto-publish webhooks**). Reassign revamped posts from lowercase `'blog'` to `Guides`, `Comparisons`, `Technical`, or `Tips`.
2. **Tight, Answer-First Structure (`1,000–1,600` words):** Cut 3,200w AI padding; open with a direct answer/comparison table; reserve `2,000+` words strictly for genuine multi-tool visual benchmarks.
3. **First-Party Proof & Alt Text:** Replace generic `cdnimg.co` stock art and scraped competitor UI screenshots with `assets.myimageupscaler.com` `.webp` assets showing **real MIU before/after crops**, plus descriptive `featured_image_alt`. Remove third-party YouTube iframes (hurts mobile INP).
4. **Surgical Outbound Link Rule:** Strip **only** AI-generated direct SERP competitor `dofollow` links (`topazlabs.com`, `letsenhance.io`, `vanceai.com`, `pixelcut.ai`, `clipdrop.co`, `upscale.media`, `bigjpg.com`, `fotor.com`, etc.), direct competitor exchange injections (`veo3ai.io`), and obvious trash market-report spam (`dataintelo.com`, `datainsightsmarket.com`, `wiseguyreports.com`, `360iresearch.com`). Leave benign non-competitor partner links untouched on non-revamp posts during turnaround; keep `1–3` verified primary docs/research links (`arxiv.org`, `helpx.adobe.com`, `w3.org`, `developers.google.com`).
5. **Product Truth Accuracy:** Remove every `"10 free credits"` hallucination and never hardcode `"5 free credits"` globally (use region-accurate wording reflecting `5 / 3 / 0` starter credits). Never claim unsupported features (video upscaling, PDF editing, unlimited batch, or guest no-signup upscaling unless shipped).
6. **Zero Internal Link Rot:** Check all internal `<a href>` / Markdown links against [`shared/constants/blocked-blog-slugs.ts`](../../../shared/constants/blocked-blog-slugs.ts) so zero links point to `301`-redirected or `noindex` slugs; route every post to `1` primary commercial surface (`/`, `/scale/*`, `/formats/*`, `/use-cases/*`, `/tools/remove-bg`, `/pricing`).
7. **Publishing Freeze Gate:** Keep bulk new blog post creation **FROZEN** until GSC `Crawled - currently not indexed` (`939` baseline) drops materially and Waves 1–2 complete. Thereafter publish **max 2–4 high-proof posts/month** strictly in MIU's 4 paid-converting verticals (Print/300 DPI, 4K/8K AI Art & Anime, Old Photo/Text Restoration, Pro Formats & Batch).

---

## 7. 10-Week Execution Timeline, Stop-Loss Gates & Success KPIs

### 7.1 Execution Sequence

> **Mandatory DB Safety Rule:** Before **any** Supabase `blog_posts` mutation batch, run `yarn db:backup`, verify with `yarn db:backups` and `gzip -t`, and record archive paths. Cover every `next.config.js` / `blog-consolidation.json` change with Vitest assertions in `tests/unit/seo/`, run `yarn verify`, and append an entry to [`docs/SEO/maintenance/seo-changes-backlog.md`](../../SEO/maintenance/seo-changes-backlog.md).

| Window                 | Actions (Offense + Safe Cleanup)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Experiment & Risk Gates                                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Week 1 (Immediate)** | • **Phase 0:** Cancel Outrank.so; disable `OUTRANK_WEBHOOK_SECRET`, `workers/outrank-proxy`, and `/api/webhooks/outrank`.<br>• Restore `/blog/how-to-clear-up-a-photo` from Nov 30 backup (remove `veo3ai.io` + fake `"How I Tested"` + `"10 free credits"`).<br>• Unpublish `Wave 0` (`3` post-freeze off-topic posts) + delete `sample-article-title-for-testing` draft.<br>• **Offense:** Finalize 5-image benchmark crops; export & build disavow file for `27/51` spam RDs; launch Reddit weekly cadence + Shorts clips.                                                                                                                                                                                                                                                                                       | **Zero edits to the `41` Winners.** Respect `Dec 7` (`topaz-labs-free-trial`) & `Dec 11` (`tiktok-profile-picture-ideas`) locks.                                                                  |
| **Weeks 2–3**          | • **Offense:** Publish 5-image 100%-crop benchmark on `/blog/best-free-ai-image-upscaler-2026-tested-compared`; submit `27/51` spam disavow; launch 3-email onboarding sequence; start `$200–$300` exact-match Bing Ads test & `5–10` micro-creator outreach.<br>• **Revamp Wave A (`8` high-impression posts):** Rewrite `topaz-denoise-ai`, `best-batch-photo-editing-software`, `how-to-enlarge-photo-without-losing-quality`, `jpg-vs-png-quality`, `image-size-for-web`, `how-to-digitize-photos`, `how-to-fix-blurry-photos-on-android`, `how-to-enlarge-photos-for-printing`.<br>• **Prune Wave 1:** `301` the `26` zero-click/new cannibals + `noindex` the `20` `0–1`-click off-topic/video posts (`46` dead URLs total).<br>• **Dec 14+ Gate:** Evaluate `/` guest 2× preview if `/` stays outside top-6. | Check **14-day Stop-Loss** after Wave 1 (`Dec 18`+): protected `41`-winner cohort & non-brand clicks must NOT drop `>10%`. Do not touch `best-high-resolution-image-format` until after `Dec 18`. |
| **Weeks 4–6**          | • **Offense:** Editorial outreach (`10–20` pitches to `/` + 5-image benchmark); evaluate Bing Ads CAC vs LTV & `/tools/*` upsell CTR (`>=3–5%` target).<br>• **Revamp Wave B (`8` posts):** Rewrite remaining `8` Bucket 2 posts (including `best-high-resolution-image-format` post-Dec 18).<br>• **Prune Wave 2:** `301` the `32` `1–2`-click cannibals + `noindex` the `28` `2–9`-click zero-conversion off-topic/video posts (`60` tiny-click URLs). Repair all internal links pointing to consolidated slugs.                                                                                                                                                                                                                                                                                                  | **14-day Stop-Loss Gate** before proceeding to Wave 3. Check `cdnimg.co` uptime on winners.                                                                                                       |
| **Weeks 6–10**         | • **Prune Wave 3 (Conditional):** Ship final `18` `3–11`-click `301` consolidations **only if** Waves 1–2 held/grew non-brand clicks and owner-strength pre-checks pass.<br>• **Optional Phase 4:** If sitewide non-brand clicks are cleanly trending up, optionally strip direct competitor listicle links from unlocked winners (zero prose/title/URL edits).<br>• **Freeze Review:** Re-open selective `2–4`/mo publishing only once `Crawled - currently not indexed` (`939`) drops materially.                                                                                                                                                                                                                                                                                                                 | Confirm net-positive trajectory before lifting new-post freeze.                                                                                                                                   |

### 7.2 Hard Stop-Loss & Rollback Protocol

- **Trigger:** Any `>10%` drop in protected `41`-winner clicks OR sitewide non-brand GSC clicks across a complete 14-day window (after ruling out seasonal demand shifts or tracking glitches).
- **Response:**
  1. Immediately halt all subsequent `301` / `noindex` waves.
  2. Inspect GSC query-level movers and URL Inspection logs for the last batch.
  3. Revert only the affected URLs from the pre-batch `yarn db:backup` / `blog-consolidation.json` commit while keeping all **Offensive Tracks (G1–G4)** running.

### 7.3 Net-Gain Turnaround KPIs (Measure Revenue & Google Traffic — Not Vanity DR)

| Metric                                                 | Baseline (`Nov–Dec 3, 2026`)                         | 30-Day Target                            | 90-Day Turnaround Target                              | Measurement Source                        |
| ------------------------------------------------------ | ---------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------- | ----------------------------------------- |
| **Monthly Organic Clicks (Web)**                       | `~3,348–3,628` (`-65%` vs Jul)                       | Stabilized (`>= 3,600`)                  | **`>= 5,000–6,500+` (Net Gain)**                      | GSC API (`sc-domain:myimageupscaler.com`) |
| **`/` Position on `image upscaler`**                   | `pos 10.7` (`17K` imp/28d)                           | `pos 8–9`                                | **`pos <= 5–6`** (`+1,000–2,000` clicks/mo)           | GSC API (`/` landing page)                |
| **Protected `41`-Winner Cohort Clicks**                | `3,548` / 180d (`~590`/mo)                           | **Maintained (`>= 95%` retention)**      | **Growing (`>= +10–20%`)**                            | GSC API (41-slug cohort)                  |
| **Wave A + B `16` Revamp Clicks**                      | `69` / 180d (`0.17%` CTR)                            | `>= 150`/mo                              | **`>= 500–1,000`/mo (`>= 1.5%` CTR)**                 | GSC API (16-slug cohort)                  |
| **GSC `Crawled - currently not indexed`**              | `939` URLs                                           | `< 700` URLs                             | **`< 350` URLs**                                      | GSC Page Indexing UI                      |
| **Google Image Search Clicks (28d)**                   | `41` (`+32.3%` trend)                                | `>= 65`                                  | **`>= 120+`**                                         | GSC `searchType = image`                  |
| **Non-Google Organic/Referral (`Reddit + Bing + AI`)** | `Reddit 308`, `Bing 245`, `Gemini 83`                | `Reddit 450+`, Bing Ads active           | **`1,000+` combined sessions/mo**                     | GA4 Property `519826120`                  |
| **Organic Paid Purchases & Signups**                   | `~10–12%` signup rate; `~50` total purchases/mo pace | Email lifecycle + `/tools/*` upsell live | **Net higher monthly `sign_up` & `purchase` revenue** | GA4 + Stripe (`purchase` / LTV)           |
| **Ahrefs Vanity DR (`34`)**                            | `34` (`27/51` spam RDs)                              | _Ignore short-term wobble_               | **Replaced by real editorial RDs**                    | Ahrefs / GSC Links                        |

---

## 8. Execution Log

### 2026-12-03 — Week 1 shipped (commit `4a677f21`, deploy 935 s from local master)

| Item                                            | Status          | Evidence                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0-1 Cancel Outrank billing                     | ⚠️ João         | Dashboard: MyImageUpscaler product "Pausing 24.12.2026", ConvertBankToExcel "Paused"; one account subscription spans both sites. Ingestion is off, so the cancel is cost-only and João's call.                                                                                                     |
| P0-2 Ingestion off                              | ✅              | Route/schema/proxy worker/secret upload removed; live `/api/webhooks/outrank` 404; CF secret + `myimageupscaler-outrank-proxy` worker deleted; GCloud `myimageupscaler-api-prod` v35 (v34 = rollback).                                                                                             |
| P0-3 Clear-photo revert                         | ✅              | Backup `backup_2026-12-03_12-54-57`; Nov 23 body/meta restored; `veo3ai` 0, "How I Tested" 0, "10 free credits" 0 (→ "free starter credits"), owner link 1.                                                                                                                                        |
| P0-4 Wave 0 + draft                             | ✅              | 3 off-topic posts `noindex, follow`; `sample-article-title-for-testing` deleted.                                                                                                                                                                                                                   |
| P0-5 cdnimg monitor                             | ✅              | `scripts/seo/check-cdnimg-uptime.mjs` + user timer `miu-cdnimg-check.timer` (Mon 10:00, ntfy ping on failure); baseline 909 images / 0 down.                                                                                                                                                       |
| Wave 1 prune                                    | ✅              | `shared/constants/blog-turnaround-waves.json`: 26 × 308 + 20 noindex; sitemap-blog 248 → 199. Stop-loss check **Dec 18**.                                                                                                                                                                          |
| Wave A revamps (8)                              | ✅              | All 8 live, 1,073–1,360 words, own Muse hero + alt, real MIU before/after crops (Commons PD inputs), 0 cdnimg/YouTube. Indexing rows queued.                                                                                                                                                       |
| Wave B revamps (7 of 8)                         | ✅              | 7 unlocked posts live (1,119–1,388 words, sourced facts, real bicubic-vs-MIU panels, own hero + alt). `best-high-resolution-image-format` stays locked until the Dec 18 readback.                                                                                                                  |
| Wave 2 prune (owner call, Dec 3)                | ✅              | João chose to ship Wave 2 with Wave 1 instead of after the Dec 18 gate (only ~160 clicks/180d at stake, 0 conversions). 32 × 301 + 28 noindex in `blog-turnaround-waves.json`; config-only, no post edits (guardrail 4). Attribution trade-off: the Dec 18 stop-loss now reads Waves 1+2 together. |
| G2-1 Email sequence                             | ✅ no build     | Existing lifecycle already covers Day 0/1/3 (`signup-no-upload-2h/24h/3d-blog`, `first-result-followup`, `blog-education-*`) under a 1-per-7-days education cap; a parallel sequence would collide.                                                                                                |
| G2-2 Upsell gate                                | ✅              | GA4 Nov 28–Dec 3: 7 clicks / 84 tool runs = 8.3% (≥3–5% target); 2 `/tools/*` sign-ups. Recheck Dec 12.                                                                                                                                                                                            |
| G2-3 Guest preview                              | ❌ not planned  | Settled NO (guest upscaling rejected: cost-bearing API on a public route). Reopen only if João reverses that call.                                                                                                                                                                                 |
| G1-1 Competitor benchmark                       | ⚠️ João         | Needs real Topaz/Pixelcut/Firefly accounts and runs; never fake competitor crops.                                                                                                                                                                                                                  |
| G1-2 Disavow / G1-3 Outreach                    | ⚠️ João         | Needs Ahrefs export + GSC disavow UI; outreach is outward-facing.                                                                                                                                                                                                                                  |
| G4-2 Shorts                                     | ✅ assets ready | 3 vertical 12 s before/after clips (real MIU outputs) in `~/Downloads/miu-turnaround-2026-12/shorts/`; posting needs João's accounts.                                                                                                                                                              |
| G4-1 / G4-3 / G4-4 Reddit / creators / Bing Ads | ⚠️ João         | Reddit is another agent's active lane; creator outreach and ad spend are outward-facing.                                                                                                                                                                                                           |

**Scheduled (durable, headless Claude via user systemd timers, prompts in `~/.config/miu-turnaround/`, logs in `~/.local/state/miu-turnaround/`):** `miu-turnaround-dec18.timer` 2026-12-18 09:30 runs the stop-loss for Waves 1+2 → if it passes, revamps `best-high-resolution-image-format` and ships Wave 3, else halts and pings João. `miu-turnaround-jan02.timer` 2027-01-02 09:30 runs the Wave 3 stop-loss and closes the PRD if it holds. Each run pings João with the result.

**Next gates:** Dec 7 first cdnimg timer run · Dec 12 upsell recheck · **Dec 18 14-day stop-loss** (41-winner cohort + non-brand clicks, ≤10% drop, Waves 1+2) → Wave 3 + `best-high-resolution-image-format` revamp · **Jan 2** Wave 3 stop-loss.
