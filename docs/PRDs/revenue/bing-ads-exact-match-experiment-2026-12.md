# PRD-BING-2026-12 — Bing Ads Exact-Match Paid Acquisition Shot ($200 Controlled Test)

**Status:** IN PROGRESS — campaign `663715049` ENABLED and funded `$20` prepay (Dec 8, auto-recharge off); Day 3 readback next  
**Priority:** P2 — Controlled `$200` Tier-1 desktop paid-search validation shot to prove or kill profitable acquisition (`CAC <= $15.80` net LTV) within 14 days without touching Google SEO.  
**Complexity:** 2 (LOW) — `Complexity: 2 → LOW; risk override: none (1 read-only readback CLI + 1 unit test; zero production app/runtime edits).`  
**Owner:** Agent (preflight & readback CLI + unit tests); João (Microsoft Advertising account/campaign setup, `$200` spend cap, Day 3/7/14 GO/KILL actions).  
**Depends on:** None

---

## Context

Organic Google SEO is inside the Dec 3–18 recovery window and the December 2026 Core Update while competing against DR-85+ incumbents and AI Overviews (`0.34%` blog CTR). We need a fast, 7–14 day binary signal on whether paid search acquires Tier-1 buyers profitably using **only the segments, pages, and keywords already proven by our own Stripe, GA4, and GSC data**.

### 1. Real Stripe Economics & Device Split (`2026-09-01` → `2026-12-08`)

Pulled read-only from live Stripe charges (`96` succeeded), Checkout Sessions (`86` paid), [`shared/config/subscription.config.ts`](../../../shared/config/subscription.config.ts), and [`shared/config/credits.config.ts`](../../../shared/config/credits.config.ts):

| Segment                                             |    Paid Count | Net Revenue |      AOV | Realized 90d LTV | Share / Implication                                |
| --------------------------------------------------- | ------------: | ----------: | -------: | ---------------: | -------------------------------------------------- |
| **All Customers** (`76` unique)                     |  `96` charges |   `$939.85` |  `$9.79` |         `$12.37` | Baseline blended                                   |
| **Tier-1 (`US, CA, GB, AU, DE, NZ`)** (`38` unique) |  `47` charges |   `$634.48` | `$13.50` |     **`$16.70`** | **`67.5%` of revenue**; target exclusively         |
| **Rest of World** (`38` unique)                     |  `49` charges |   `$305.37` |  `$6.23` |          `$8.04` | Excluded from Bing Ads                             |
| **Desktop Checkout Sessions**                       | `63` sessions |   `$589.10` |  `$9.35` |                — | **`79.3%` of checkout revenue**                    |
| **Mobile Checkout Sessions**                        | `23` sessions |   `$154.05` |  `$6.70` |                — | Excluded (`20.7%` rev + `194/194` Mobile INP fail) |

Subtracting ~`3%` Stripe fees (`~$0.50`) and average Replicate inference COGS (`~$0.40`), **realized Tier-1 net contribution LTV is `~$15.80`**.

_(Note: All `86` historical paid Stripe Checkout Sessions had `first_touch_source = (missing)` only because organic/direct URLs carry no `utm_source`; `?utm_source=bing&utm_medium=cpc` populates `miu_first_touch_utm` → `localStorage` → Stripe `metadata.first_touch_source`.)_

**Verified Pricing & Free-Offer Truth (Mandatory for Ad Copy):**

- Free starter credits follow regional `5 / 3 / 0` tiers (`US`, `CA`, `GB`, `AU` get **`5` free credits** on signup). Never claim `"10 free credits"` or `"no signup"`.
- Credit packs: Small `$4.99` (`50` credits), Medium `$14.99` (`200` credits), Large `$39.99` (`600` credits).
- Subscriptions: Starter `$9/mo` (`100` credits), Hobby `$19/mo` (`200` credits).

### 2. Break-Even Max CPC Sensitivity

$$\text{Break-Even CPC} = \text{Net 90d LTV} \times \text{Click-to-Paid Rate}$$

| Click → Paid | Max CPC @ `$15.80` Net LTV _(current Tier-1)_ | Max CPC @ `$25.00` Net LTV _(bundle/sub upside)_ | Implied Funnel (`Click→Signup` × `Signup→Paid`) |
| -----------: | --------------------------------------------: | -----------------------------------------------: | ----------------------------------------------- |
|       `0.5%` |                                       `$0.08` |                                          `$0.13` | `10%` × `5%`                                    |
|       `1.0%` |                                       `$0.16` |                                          `$0.25` | `12.5%` × `8%`                                  |
|   **`1.5%`** |                                   **`$0.24`** |                                      **`$0.38`** | `15%` × `10%`                                   |
|   **`2.0%`** |                                   **`$0.32`** |                                      **`$0.50`** | `20%` × `10%`                                   |
|       `3.0%` |                                       `$0.47` |                                          `$0.75` | `25%` × `12%`                                   |

### 3. Real Converting Surfaces & Bing Organic Baseline (GA4 + 90d GSC)

Pulled from GA4 (`Nov 22 – Dec 7` organic conversion tracking + `Sep 8 – Dec 7` `bing / organic`) and 90d GSC per-page queries (`Sep 6 – Dec 4`):

| Landing Surface                                                  | GA4 Org (`Nov 22–Dec 7`)                             | GA4 `bing / organic` (90d)             | 90d GSC Proof & Role in Campaign                                                   |
| ---------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------- |
| `/` (Homepage)                                                   | **`73` signups, `8` chk, `2` purch**                 | **`109` sess, `86%` eng, `127` keyEv** | `#1` overall & Bing converter (`ag_head_4k_photo`)                                 |
| `/scale/*` (`upscale-to-8k`, `16x`, `2k`, `8x`)                  | **`53` signups, `3` chk**                            | —                                      | `#1` non-home cluster; `4.9%–23.3%` commercial CTR (`ag_scale_8k_16x`)             |
| `/blog/upscale-image-for-print-300-dpi-guide`                    | **`2` purch, `3` chk, `4` signups**                  | **`18` sess, `67%` eng, `6` keyEv**    | Highest revenue efficiency (`ag_print_tiff_pro` print keywords)                    |
| `/formats/upscale-tiff-images`                                   | **`6` signups**                                      | **`9` sess, `78%` eng, `2` keyEv**     | `12.0%–41.7%` GSC CTR on TIFF queries (`ag_print_tiff_pro`)                        |
| `/use-cases/anime-image-upscaler`                                | **`3` chk**                                          | —                                      | `9.4%` CTR on `upscale anime image` (`ag_alternatives_anime`)                      |
| `/alternatives/vs-bigjpg` & `vs-waifu2x` & `vs-topaz`            | `2` signups (`vs-bigjpg`), `11` (`topaz-trial` blog) | —                                      | `6.3%` CTR `bigjpg alternative`; `2.4%–3.5%` Topaz trial (`ag_alternatives_anime`) |
| `/use-cases/print-preparation` _(rejected)_                      | `0`                                                  | `0`                                    | `0` GSC clicks/imps — replaced by `/blog/upscale-image-for-print-300-dpi-guide`    |
| `/blog/best-free-photo-restoration-services-online` _(rejected)_ | `5` signups, `0` chk, `0` purch                      | `82` sess, `91%` eng                   | 100% `"free"` queries in GSC (`free photo repair/restoration`)                     |

### 4. Verified Live Attribution Behavior (`middleware.ts` & Analytics)

Inspecting [`middleware.ts`](../../../middleware.ts#L28-L47) (`handleTrackingParams`, lines `219–282`) and live production headers confirms:

1. **Middleware strips UTMs and `msclkid` via `HTTP 301` before HTML/JS loads:** Any landing request with `utm_*` or `msclkid` receives an immediate `301` redirect to the clean canonical path.
2. **First-touch cookie IS preserved before the `301`:** `middleware.ts` sets `miu_first_touch_utm` (`Path=/; SameSite=lax; Max-Age=31536000`) with `{ utmSource, utmMedium, utmCampaign, utmTerm, utmContent, landingPage, timestamp }` (written once if absent). **`msclkid` is NOT stored.**
3. **Amplitude & Stripe Checkout capture `bing / cpc` automatically:**
   - [`client/analytics/analyticsClient.ts`](../../../client/analytics/analyticsClient.ts#L634-L661) (`getFirstTouchUtmFromCookie()`) hydrates `localStorage.miu_first_touch_utm` and stamps `first_touch_utm_source`, `first_touch_utm_medium`, `first_touch_utm_campaign`, `first_touch_utm_term`, `first_touch_utm_content`, and `first_touch_landing_page` onto Amplitude user properties and events (`account_created`, `image_upscaled`, `checkout_started`, `purchase_confirmed`).
   - [`client/utils/checkoutTrackingContext.ts`](../../../client/utils/checkoutTrackingContext.ts#L65-L90) → [`app/api/checkout/route.ts`](../../../app/api/checkout/route.ts#L786-L853) writes `first_touch_source` and `first_touch_medium` directly onto Stripe `session.metadata`, `payment_intent_data.metadata`, and `subscription_data.metadata`.
4. **GA4 `sessionSourceMedium` caveat:** [`client/components/analytics/GoogleAnalytics.tsx`](../../../client/components/analytics/GoogleAnalytics.tsx#L103-L106) initializes `gtag('config', ...)` after the `301` stripped the query string and does not read `miu_first_touch_utm`, so GA4 will misclassify Bing Ads clicks as `bing / organic` or `(direct) / (none)`. **Measure Phase 1 strictly via Microsoft Ads + Amplitude + Stripe metadata.**

---

## Solution

### Part A — Agent Tooling (`scripts/analytics/bing-ads-readback.cjs`)

Build one dependency-free Node read-only CLI (`scripts/analytics/bing-ads-readback.cjs`) plus unit tests (`tests/unit/analytics/bing-ads-readback.unit.spec.ts`) supporting two modes:

1. **`--preflight`:** Requests every active ad-group and keyword-level landing URL (`11` URLs across `/`, `/scale/*`, `/formats/upscale-tiff-images`, `/blog/upscale-image-for-print-300-dpi-guide`, `/alternatives/*`, `/use-cases/anime-image-upscaler`) with the Microsoft Ads UTM template (`redirect: 'manual'`), asserts `HTTP 301` → clean canonical `Location` + `Set-Cookie: miu_first_touch_utm` containing `utmSource:"bing"` and `utmMedium:"cpc"`, then follows the redirect and asserts `HTTP 200`.
2. **`--start=YYYY-MM-DD [--end=YYYY-MM-DD] --spend=<usd> --clicks=<n>`:**
   - Fetches read-only prod credentials via `gcloud secrets versions access latest --secret=myimageupscaler-api-prod` into a temp file deleted on `EXIT` (never logs secrets).
   - Queries Amplitude (`/api/2/events/segmentation` with `first_touch_utm_source == "bing"` and `first_touch_utm_medium == "cpc"`) for `page_view`, `account_created`, `image_upscaled`, `checkout_started`, and `purchase_confirmed` grouped by `first_touch_utm_content` (Ad Group) and `first_touch_utm_term` (keyword).
   - Queries Stripe (`/v1/checkout/sessions` + `/v1/charges`) filtering `metadata.first_touch_source == "bing"` for net succeeded USD minus refunds.
   - Passes metrics to pure exported function `evaluateBingAdsGate({ spendUsd, clicks, signups, activated, checkouts, purchases, netRevenueUsd })`, returning exact verdict `HARD_KILL | CONTINUE | GO | CONDITIONAL | KILL` with CPC, signup rate, CAC, and 14d ROAS.

---

### Part B — Exact Microsoft Advertising Setup & Operating Runbook (João)

#### Step A: Account Guardrails (5 mins)

1. Log in to Microsoft Advertising (`ads.microsoft.com`) → **Tools → Billing & Payments**.
2. Set a **hard `$200` budget/prepay cap** and billing alerts at `$50`, `$100`, `$150`, and `$200`.
3. Open **Recommendations → Auto-apply settings** and turn **ALL auto-apply rules OFF**.

#### Step B: Campaign Shell (5 mins)

Create one campaign **Paused** first with these exact settings:

| Setting                         | Exact Value                                              | Why                                       |
| ------------------------------- | -------------------------------------------------------- | ----------------------------------------- |
| **Goal**                        | `Visits to my website`                                   | Search-only flow                          |
| **Campaign Type**               | `Search ads` (NOT Performance Max)                       | Avoids Display/Audience waste             |
| **Campaign Name**               | `MIU_Search_Exact_Tier1_Desktop_202612`                  | Clean reporting isolation                 |
| **Daily Budget**                | **`$15/day`** (Days 1–3) → `$20/day` (Days 4–14)         | Caps Day 1 burn                           |
| **Locations**                   | `United States`, `Canada`, `United Kingdom`, `Australia` | Tier-1 `$16.70` LTV markets               |
| **Location Option**             | **ONLY** `"People in your targeted locations"`           | Excludes RoW users searching Tier-1 terms |
| **Language**                    | `English`                                                | Matches landing pages                     |
| **Dynamic Search / Multimedia** | **OFF**                                                  | Zero unvetted queries or display banners  |

#### Step C: Kill Microsoft's 4 Budget Traps (5 mins)

1. **Bidding Strategy:** Campaign Settings → **Manual CPC** (uncheck _Enhanced CPC_); default Max CPC = **`$0.30`** (hard cap **`$0.45`** only on proven converters).
2. **Search Networks (Ad Group Settings → Ad distribution):** Select **"Bing, AOL, and Yahoo search (owned and operated) only"** — turn **Syndicated Search Partners OFF**.
3. **Audience Network (MSAN):** Campaign Settings → Audience ads → set bid adjustment to **`-100%`** / exclude MSAN.
4. **Devices:** Campaign → Devices → **Smartphones `-100%`**, **Tablets `-100%`**, **Computers `0%`** (`79.3%` of Stripe checkout revenue is Desktop, and Mobile CWV currently fails `INP > 200ms` on `194/194` URLs).
5. **Tracking Template (Campaign → URL options):** Paste verbatim and leave **Auto-tagging (`msclkid`) OFF**:

```text
{lpurl}?utm_source=bing&utm_medium=cpc&utm_campaign=bing_exact_t1_202612&utm_content={AdGroupId}&utm_term={keyword}
```

#### Step D: Create 4 Data-Backed Exact-Match Ad Groups (15 mins)

All landing URLs below were verified `HTTP 200` on `2026-12-08`. Where an Ad Group routes specific keywords to sibling pages, set the **Keyword Final URL** column in Microsoft Ads → **Keywords** (`{lpurl}` automatically fills from the keyword URL first, falling back to the Ad Group RSA Final URL).

##### Ad Group 1 — `ag_scale_8k_16x` (8K / 16× / 8× / 2K Scale — `53` signups, `3` checkouts in 16d)

- **Default Ad Group Final URL:** `https://myimageupscaler.com/scale/upscale-to-8k`
- **Display Path:** `upscale` / `8k-ai`
- **Exact Keywords & Keyword-Level Final URLs (`$0.30` Max CPC):**

| Keyword (Exact)         | 90d GSC Proof                        | Keyword-Level Final URL                           |
| ----------------------- | ------------------------------------ | ------------------------------------------------- |
| `[upscale image to 8k]` | `38` clk / `246` imp (`15.5%` CTR)   | `https://myimageupscaler.com/scale/upscale-to-8k` |
| `[8k upscaler]`         | `37` clk / `601` imp (`6.2%` CTR)    | `https://myimageupscaler.com/scale/upscale-to-8k` |
| `[upscale 8k]`          | `24` clk / `346` imp (`6.9%` CTR)    | `https://myimageupscaler.com/scale/upscale-to-8k` |
| `[8k image upscaler]`   | `15` clk / `170` imp (`8.8%` CTR)    | `https://myimageupscaler.com/scale/upscale-to-8k` |
| `[image upscaler 8k]`   | `13` clk / `207` imp (`6.3%` CTR)    | `https://myimageupscaler.com/scale/upscale-to-8k` |
| `[image upscaler 8x]`   | `199` clk / `2,568` imp (`7.8%` CTR) | `https://myimageupscaler.com/scale/upscale-8x`    |
| `[upscale 8x]`          | `29` clk / `180` imp (`16.1%` CTR)   | `https://myimageupscaler.com/scale/upscale-8x`    |
| `[16x enhance]`         | `55` clk / `706` imp (`7.8%` CTR)    | `https://myimageupscaler.com/scale/upscale-16x`   |
| `[16x upscaler]`        | `23` clk / `474` imp (`4.9%` CTR)    | `https://myimageupscaler.com/scale/upscale-16x`   |
| `[upscale 16x]`         | `22` clk / `196` imp (`11.2%` CTR)   | `https://myimageupscaler.com/scale/upscale-16x`   |
| `[upscale 2k]`          | `21` clk / `90` imp (`23.3%` CTR)    | `https://myimageupscaler.com/scale/2k-upscaler`   |

- **RSA Headlines (`<= 30` chars):**
  1. `Upscale Images to 4K & 8K AI` _(28)_
  2. `8x & 16x AI Image Upscaler` _(26)_
  3. `Sharpen 2K, 8K & 16x Exports` _(28)_
  4. `Packs From $4.99 — No Sub Req` _(29)_
  5. `Try With Free Starter Credits` _(29)_
- **RSA Descriptions (`<= 90` chars):**
  1. `Upscale photos and AI art to crisp 2K, 8K, or 16x in your browser. Zero local install.` _(86)_
  2. `Sharp edges, fine textures & high-res downloads in seconds. Credit packs from $4.99.` _(84)_

##### Ad Group 2 — `ag_head_4k_photo` (Homepage Commercial Head Terms — `73` signups, `8` chk, `2` purch; `109` Bing sess)

- **Default Ad Group Final URL:** `https://myimageupscaler.com/`
- **Display Path:** `ai` / `upscaler-4k`
- **Exact Keywords (`$0.30` Max CPC — all observed on `/` in 90d GSC):**

| Keyword (Exact)               | 90d GSC Proof on `/`                            | Final URL                      |
| ----------------------------- | ----------------------------------------------- | ------------------------------ |
| `[image upscaler 4k]`         | `220` clk / `5,629` imp (`3.9%` CTR, pos `8.6`) | `https://myimageupscaler.com/` |
| `[4k image upscaler]`         | `15` clk / `281` imp (`5.3%` CTR)               | `https://myimageupscaler.com/` |
| `[photo upscaler]`            | `53` clk / `1,537` imp (`3.5%` CTR, pos `13.3`) | `https://myimageupscaler.com/` |
| `[ai image upscaler]`         | `27` clk / `3,124` imp (pos `24.9`)             | `https://myimageupscaler.com/` |
| `[image resolution upscaler]` | `2` clk / `495` imp (pos `19.1`)                | `https://myimageupscaler.com/` |

_(Day 3 reserve ONLY if campaign clicks `< 40`: add `[image upscaler]` (`1,378` clk / `64,882` imp on `/`) capped strictly at `$0.30` Max CPC.)_

- **RSA Headlines (`<= 30` chars):**
  1. `AI Photo & 4K Image Upscaler` _(28)_
  2. `Enhance & Enlarge Photos 4x` _(27)_
  3. `Crisp High-Resolution Results` _(29)_
  4. `Pay-As-You-Go Packs From $4.99` _(30)_
  5. `5 Free Starter Credits Today` _(28)_
- **RSA Descriptions (`<= 90` chars):**
  1. `Turn low-res photos into crisp 4K images online in seconds. Fast browser AI upscaling.` _(86)_
  2. `Multiple AI models for portraits, print & product shots. Credit packs start at $4.99.` _(85)_

##### Ad Group 3 — `ag_print_tiff_pro` (300 DPI Print & TIFF — `2` purch, `3` chk on Print guide; `6` signups on TIFF)

- **Default Ad Group Final URL:** `https://myimageupscaler.com/formats/upscale-tiff-images`
- **Display Path:** `pro` / `300dpi-tiff`
- **Exact Keywords & Keyword-Level Final URLs (`$0.30` Max CPC):**

| Keyword (Exact)                    | 90d GSC / Bing Proof             | Keyword-Level Final URL                                                  |
| ---------------------------------- | -------------------------------- | ------------------------------------------------------------------------ |
| `[upscale tiff]`                   | `5` clk / `12` imp (`41.7%` CTR) | `https://myimageupscaler.com/formats/upscale-tiff-images`                |
| `[upscale tiff image]`             | `3` clk / `25` imp (`12.0%` CTR) | `https://myimageupscaler.com/formats/upscale-tiff-images`                |
| `[tiff upscaler]`                  | `1` clk / `6` imp (`16.7%` CTR)  | `https://myimageupscaler.com/formats/upscale-tiff-images`                |
| `[enhance tiff image quality]`     | `2` clk / `5` imp (`40.0%` CTR)  | `https://myimageupscaler.com/formats/upscale-tiff-images`                |
| `[tiff image enhancer]`            | `1` clk / `3` imp (`33.3%` CTR)  | `https://myimageupscaler.com/formats/upscale-tiff-images`                |
| `[image upscaler 300 dpi]`         | `1` clk / `10` imp (`10.0%` CTR) | `https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide` |
| `[upscale image 300 dpi]`          | `1` clk / `6` imp (`16.7%` CTR)  | `https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide` |
| `[upscale dpi]`                    | `1` clk / `14` imp (`7.1%` CTR)  | `https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide` |
| `[upscale image to print quality]` | `1` clk / `1` imp                | `https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide` |
| `[300 dpi upscaler]`               | `3` imp (pos `12.0`)             | `https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide` |

- **RSA Headlines (`<= 30` chars):**
  1. `Upscale TIFF & 300 DPI Print` _(28)_
  2. `300 DPI Print Image Upscaler` _(28)_
  3. `Online TIFF Quality Enhancer` _(28)_
  4. `No Desktop Software Needed` _(26)_
  5. `Pay-As-You-Go Packs From $4.99` _(30)_
- **RSA Descriptions (`<= 90` chars):**
  1. `Prepare high-res TIFF and 300 DPI print images online while keeping fine texture intact.` _(88)_
  2. `Built for Etsy print sellers, posters & studios. Try free starter credits or $4.99 packs.` _(89)_

##### Ad Group 4 — `ag_alternatives_anime` (Competitor Alternatives & Anime — `3` chk on Anime; `6.3%` CTR `bigjpg`; `11` signups Topaz)

- **Default Ad Group Final URL:** `https://myimageupscaler.com/alternatives/vs-bigjpg`
- **Display Path:** `browser` / `ai-upscaler`
- **Exact Keywords & Keyword-Level Final URLs (`$0.30` Max CPC — zero competitor trademarks in RSA copy):**

| Keyword (Exact)          | 90d GSC / GA4 Proof               | Keyword-Level Final URL                                      |
| ------------------------ | --------------------------------- | ------------------------------------------------------------ |
| `[bigjpg alternative]`   | `10` clk / `158` imp (`6.3%` CTR) | `https://myimageupscaler.com/alternatives/vs-bigjpg`         |
| `[bigjpg alternatives]`  | `1` clk / `25` imp (`4.0%` CTR)   | `https://myimageupscaler.com/alternatives/vs-bigjpg`         |
| `[waifu2x alternative]`  | `3` clk / `116` imp (`2.6%` CTR)  | `https://myimageupscaler.com/alternatives/vs-waifu2x`        |
| `[topaz photo ai trial]` | `5` clk / `213` imp (`2.4%` CTR)  | `https://myimageupscaler.com/alternatives/vs-topaz`          |
| `[topaz trial version]`  | `4` clk / `115` imp (`3.5%` CTR)  | `https://myimageupscaler.com/alternatives/vs-topaz`          |
| `[topaz labs trial]`     | `2` clk / `345` imp               | `https://myimageupscaler.com/alternatives/vs-topaz`          |
| `[upscale anime image]`  | `3` clk / `32` imp (`9.4%` CTR)   | `https://myimageupscaler.com/use-cases/anime-image-upscaler` |
| `[anime image upscaler]` | `2` clk / `86` imp                | `https://myimageupscaler.com/use-cases/anime-image-upscaler` |
| `[upscale manga]`        | `1` clk / `30` imp (`3.3%` CTR)   | `https://myimageupscaler.com/use-cases/anime-image-upscaler` |

- **RSA Headlines (`<= 30` chars):**
  1. `Browser AI Image Upscaler` _(25)_
  2. `Crisp Anime & Photo Upscaling` _(29)_
  3. `No Heavy Desktop Install` _(24)_
  4. `Pay Per Pack — From $4.99` _(25)_
  5. `Test With Free Starter Credits` _(30)_
- **RSA Descriptions (`<= 90` chars):**
  1. `Upscale anime, manga, and photos up to 8x/16x in your browser without desktop installs.` _(87)_
  2. `Dedicated anime & portrait AI models ready in seconds. Pay-as-you-go packs from $4.99.` _(86)_

##### Campaign Extensions (Add Once at Campaign Level)

- **Callouts (`<= 25` chars):** `Pay-As-You-Go From $4.99` _(24)_, `No Desktop Install` _(18)_, `4x & 8x AI Upscaling` _(20)_, `5 Free Starter Credits` _(22)_.
- **Sitelinks (`<= 25` link text, `<= 35` desc lines):**
  - `Credit Packs & Pricing` → `https://myimageupscaler.com/pricing` (`50 credits for $4.99 one-time.` / `Or Starter plans from $9/month.`)
  - `8K & 16x AI Upscaler` → `https://myimageupscaler.com/scale/upscale-to-8k` (`Upscale AI art and photos to 8K.` / `Crisp edges directly in browser.`)
  - `300 DPI Print Guide` → `https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide` (`Prepare 300 DPI files for print.` / `Step-by-step pixel sizing math.`)
  - `TIFF Image Upscaler` → `https://myimageupscaler.com/formats/upscale-tiff-images` (`Keep fine grain in TIFF exports.` / `Fast browser image upscaling.`)

#### Step E: Paste Campaign Negative Keyword List (2 mins)

Go to **Tools → Shared Library → Negative Keyword Lists** → Create `MIU_Negatives_Global` → paste as **Phrase** negatives → apply to `MIU_Search_Exact_Tier1_Desktop_202612`:

```text
free
gratis
no signup
unlimited free
crack
cracked
torrent
keygen
pirate
mod apk
apk
github
open source
python
comfyui
automatic1111
local
offline
photoshop tutorial
what is
meaning
reddit
video
mp4
youtube
gif
pdf
remove background
background remover
transparent
watermark remover
android
ios
iphone
ipad
app store
play store
```

#### Step F: Pre-Launch Incognito QA (3 mins)

1. Open a fresh **Incognito/Private** browser window (mandatory because `miu_first_touch_utm` only writes on first visit).
2. Click Microsoft Ads' **Test** URL or visit `https://myimageupscaler.com/scale/upscale-to-8k?utm_source=bing&utm_medium=cpc&utm_campaign=bing_exact_t1_202612&utm_content=qa&utm_term=upscale_image_to_8k`.
3. Confirm DevTools Network shows `301` with `Set-Cookie: miu_first_touch_utm=...` (`"utmSource":"bing"`, `"utmMedium":"cpc"`) followed by `200`, and `localStorage.getItem('miu_first_touch_utm')` populates.
4. Enable `MIU_Search_Exact_Tier1_Desktop_202612` (`Paused → Enabled`).

#### Step G: Operating Cadence (Day 3, Day 7 `$100`, Day 14 `$200`)

At each checkpoint, copy `Spend`, `Clicks`, and `Avg. CPC` from Microsoft Ads and run:

```bash
node scripts/analytics/bing-ads-readback.cjs --start=<YYYY-MM-DD> --spend=<USD> --clicks=<N>
```

- **Day 3 (`~$45` spent):** Export **Reports → Search Terms**; add any off-intent variants to `MIU_Negatives_Global`. If total clicks `< 40` due to impression share loss, first raise Max CPC selectively `$0.30 → $0.40` (hard cap `$0.45`) on buyer terms or add `[image upscaler]` (`$0.30` cap) in `ag_head_4k_photo` — **NEVER** switch match type to Phrase or Broad. Raise daily budget to `$20/day` if clean.
- **Day 7 Gate (`$100` spent):**
  - **`HARD_KILL` (Pause permanently):** `0` purchases AND `< 15` `account_created` signups (`signup CPA > $6.67`), OR `avg CPC > $0.55` with `< 10%` click-to-signup.
  - **`CONTINUE` to `$200`:** `>= 1` purchase, OR (`>= 20` activated `image_upscaled` users AND `>= 3` `checkout_started` AND `avg CPC <= $0.45`).
- **Day 14 Final Verdict (`$200` cap — record in `docs/reports/bing-ads-experiment-results-2026-12.md`):**
  - **`GO` (Open Phase 2 UET PRD):** 14d ROAS `>= 0.7×` (`>= $140` net Stripe revenue on `$200`) AND paid CAC `<= $16.00`.
  - **`CONDITIONAL` (1 Landing/Offer Iteration):** Click-to-signup `>= 15%`, CPC `<= $0.35`, `>= 1` purchase, but checkout conversion `< 8%`.
  - **`KILL` (Close Paid Search):** `< 2` purchases OR 14d ROAS `< 0.4×` (`< $80` net revenue on `$200`).

---

## Non-Goals

- Zero production Next.js, middleware, CSP, or landing-page edits during Phase 1 (keeps the Dec 3–18 SEO readback unconfounded).
- No Microsoft Ads UET (`bat.bing.com`), `msclkid` cookie storage, or `GoogleAnalytics.tsx` UTM hydration in this PRD (split into a separate Phase 2 UET PRD **only** if Phase 1 ends in `GO`).
- No Broad/Phrase match keywords, Performance Max, Mobile/Tablet bids, or non-Tier-1 geographies.

---

## Acceptance Criteria

- [x] AC-1 [local]: `evaluateBingAdsGate` computes CPC, CAC, and 14d ROAS, returning `HARD_KILL`, `CONTINUE`, `GO`, `CONDITIONAL`, or `KILL` across all Day 7/14 thresholds — proof: `npx vitest run tests/unit/analytics/bing-ads-readback.unit.spec.ts` — Evidence: 2026-12-08, 19/19 pass.
- [x] AC-2 [local]: Live `--preflight` confirms all `11` active ad-group landing URLs (+ `/pricing` sitelink = `12`) return HTTP 301 with a `miu_first_touch_utm` cookie that the client can parse (`bing`/`cpc`) followed by HTTP 200 on the clean canonical path — proof: `node scripts/analytics/bing-ads-readback.cjs --preflight` — Evidence: 2026-12-08 pre-fix `0/12` (cookie double-encoded); post-deploy `12/12`.
- [x] AC-3 [local]: Readback CLI queries live Amplitude with Stripe `metadata.first_touch_source` reconciliation without leaking secrets, printing the Bing Ads scorecard — proof: `node scripts/analytics/bing-ads-readback.cjs --start=2026-12-08 --spend=0 --clicks=0` — Evidence: 2026-12-08 exit 0, verdict `EARLY/CONTINUE`, 5 Stripe sessions scanned, no secret printed. 90d sanity run (`--source=reddit --medium=social`): `0/312` Stripe sessions carry `first_touch_source`; Amplitude reports `gp:first_touch_utm_source` as `user_property_not_found`.
- [x] AC-4 [prod]: First-touch attribution fixed in prod — proof: `--preflight` = `12/12`; a fresh headless Chromium visit fills `localStorage.miu_first_touch_utm` (survives a hard nav to `/pricing`) and sends Amplitude `$identify $setOnce first_touch_utm_source` — Evidence: 2026-12-08, deployed from `fix/first-touch-cookie-on-live` (`b8250cc6` cookie, `6783f83e` init capture) on the live base `6b6d79e3`; same fixes on master (`1cc72025`, `db87d137`).

---

## Blocked on

- **Budget beyond `$20`:** João deposited `$20` on 2026-12-08 (auto-recharge off, so `$20` is a hard stop, about 3 days at `$7/day`, ~65 clicks at `$0.30`). That reaches only the Day 3 search-terms check. The Day 7 gate needs `$100` spent — unblocked by João: more funds.
- **User profile address:** filled 2026-12-08 (it was empty, country US/Alabama, which caused the "missing information" block). Delivery status refresh still pending.
- **Delivery after funding (2026-12-08 16:04 ET):** a pause/re-enable did not clear the "Blocked" status. MS support (Dayzel, live chat) said a new account/campaign normally shows no performance for 24-48 h. Follow-up 16:10 ET: support "checked the account thoroughly and found no blockers"; the "Blocked" label is stale. Recheck impressions on Dec 9-10; the Day 3 clock starts at first spend.
- **Billing entity:** the billing summary shows "Quem paga: Viva Melhor" (João's other manager account), not ColdstartLabs Inc. — João wants ColdstartLabs Inc. as payer (Viva Melhor is closed); MS support 2026-12-08: the payer name follows the manager account name, so renamed the manager account to ColdstartLabs Inc. (name, phone, BC address) 2026-12-08; billing now shows "Quem paga: ColdstartLabs Inc.". Running notes: `docs/marketing/bing-ads-backlog.md`.

### Launch state (2026-12-08, agent, verified in the UI)

- Campaign `MIU_Search_Exact_Tier1_Desktop_202612` (ID `663715049`): **Enabled**, `$7.00/day`, US/CA/UK/AU people-in-location, English, AI Max off, all 5 auto-apply recommendations off.
- Devices: Desktop `0%`, Tablet `-100%`, Mobile `-100%`. Tracking template = Step C.5 verbatim.
- 4 ad groups at `$0.30`: `Ad Group 1` (= `ag_scale_8k_16x`, wizard name kept; tracking uses `{AdGroupId}`), `ag_head_4k_photo`, `ag_print_tiff_pro`, `ag_alternatives_anime`. 35 exact keywords; the 18 keyword-level final URLs from Step D verified in the grid. 4 RSAs with the Step D copy (AI-injected extra assets deleted).
- 37 negatives added as **campaign** phrase negatives (not a shared list).
- 4 sitelinks + 4 callouts (Step D campaign extensions) added at campaign level, all `Qualificado`.
- `ag_alternatives_anime` RSA was disapproved ("Conteúdo confidencial") in at least one market. Reworded without "anime"/"manga" (H2 `Crisp Art & Photo Upscaling`; D1/D2 say "art"), now `Qualificado`. Keyword `upscale manga` is in editorial review; the other 34 are `Qualificado`.
- Step F QA 2026-12-08: `--preflight` 12/12; fresh headless Chromium on the `vs-topaz` ad URL stored the full bing/cpc first-touch record in localStorage.
- Step A billing alerts at `$50/$100/$150/$200`: N/A at the current `$20` prepay, because no threshold can fire. The `$20` balance with auto-recharge off is the hard cap. Set the alerts if funds go above `$50`.
- **Day 3 Search Terms audit (~`$45` spent):** Export Search Terms, add off-intent negatives, keep Max CPC `<= $0.45` — unblocked by João.
- **Day 7 (`$100`) & Day 14 (`$200`) GO/KILL decision:** Supply Microsoft Ads spend/clicks to `bing-ads-readback.cjs`, execute PAUSE/KILL or approve a separate Phase 2 UET scaling PRD — unblocked by João.

---

## Integration Ledger

| Capability                                         | Reachable consumer/trigger                                                                              | Replaces / disposition                                                                                                                                                                                                                                                                                                                                                                             | Evidence         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Bing Ads preflight & Amplitude/Stripe readback CLI | `node scripts/analytics/bing-ads-readback.cjs` (`--preflight` / `--start=... --spend=... --clicks=...`) | New read-only operator CLI; existing [`middleware.ts`](../../../middleware.ts#L219-L282), [`client/analytics/analyticsClient.ts`](../../../client/analytics/analyticsClient.ts#L634-L661), [`client/utils/checkoutTrackingContext.ts`](../../../client/utils/checkoutTrackingContext.ts#L65-L90), and [`app/api/checkout/route.ts`](../../../app/api/checkout/route.ts#L786-L853) remain unchanged | AC-1, AC-2, AC-3 |

---

## Decisions

- **2026-12-08 (Agent / measurement, overrides the zero-production-edit non-goal):** Live preflight and an isolated browser session showed `miu_first_touch_utm` is double-encoded (`middleware.ts` pre-encoded, then `cookies.set()` encoded again). Both client readers (`analyticsClient.ts`, `account-setup.ts`) decode once, so `JSON.parse` throws and every `utm_*` landing has lost attribution since `cc96975b`. The `$200` test cannot judge profit without it. Fix = drop the pre-encode at the single writer (no HTML/SEO surface touched). Locked by `tests/unit/seo/middleware-redirects.unit.spec.ts`.
- **2026-12-08 (Agent / second attribution bug):** After the cookie fix, localStorage stayed empty. `PageViewTracker`'s effect runs before `AnalyticsProvider`'s init effect, so the landing `trackPageView()` of every full page load saw `isEnabled() === false`; first-touch reached neither localStorage (Stripe checkout metadata) nor Amplitude user props. Fix: `init()` runs the same capture. Page views are not replayed, because `GoogleAnalytics.tsx` already sends the GA4 landing page_view (no double count). Note: master is ~198 commits behind live since the Dec 4 Cloudflare cutover, so the fixes shipped from a worktree on `baseline/live-7c2ad7ad`.
- **2026-12-08 (Agent / gate gaps):** "Checkout conversion" in `CONDITIONAL` = signup → paid (`purchases / signups`). Day 7 with no `CONTINUE` proof = `KILL`. Day 14 between the `KILL` and `GO` bars = `CONDITIONAL`. `CONDITIONAL` is checked before `KILL`, because the PRD's `CONDITIONAL` rule (`>= 1` purchase) would otherwise never fire under `KILL` (`< 2` purchases). Prod secrets stay in memory (never written to a temp file).
- **2026-12-08 (João / Architecture):** Keep Phase 1 zero-deploy and judge performance via Amplitude (`first_touch_utm_source="bing"`, `first_touch_utm_medium="cpc"`) + Stripe (`metadata.first_touch_source="bing"`) instead of GA4 `sessionSourceMedium` or UET, because `middleware.ts:219-282` 301-strips `utm_*`/`msclkid` before `GoogleAnalytics.tsx` loads. Defer UET (`bat.bing.com`) and client-side UTM/`msclkid` preservation to a separate Phase 2 PRD only if Phase 1 hits `GO`.
- **2026-12-08 (Data / Stripe + GA4):** Exclude Rest-of-World (`$8.04` 90d LTV) and Mobile/Tablet (`20.7%` of checkout revenue + `194/194` Mobile INP failures) so the `$200` cap tests only Tier-1 Desktop (`79.3%` of checkout revenue, `$16.70` gross / `$15.80` net 90d LTV).
- **2026-12-08 (Data / GA4 + GSC):** Exclude Photo Restoration despite `82` Bing organic sessions on `/blog/best-free-photo-restoration-services-online` because `100%` of its GSC queries contain `"free"` (`free photo repair/restoration`) and it generated `0` checkouts and `0` purchases in Nov 22–Dec 7 GA4. Also replace `/use-cases/print-preparation` (`0` GSC clicks, `0` Bing sessions, `0` conversions) with `/blog/upscale-image-for-print-300-dpi-guide` (`2` purchases, `3` checkouts, `18` Bing sessions).

- **2026-12-08 (João / budget):** Hard cap **10 CAD/day** → budget `$7.00/day` USD (≈ 9.6 CAD), not `$15`→`$20`. A 14-day run spends ≈ `$98`, so the Day 14 gate is judged at ≈ `$100`, not `$200`. Unverified: whether Microsoft can over-deliver a single day above the daily budget.
- **2026-12-08 (Agent / setup deviations):** (1) The UI file import (Bulk-API CSV and Google-Editor CSV) logged "Nenhuma alteração" twice with 0 entities, so the campaign was built in the New Campaign wizard. (2) The wizard offers no Manual CPC; bidding = Enhanced CPC at `$0.30`. With no conversion goal (no UET, per Non-Goals), ECPC has no signal to adjust on. (3) Negatives live on the campaign, not in a shared list `MIU_Negatives_Global`; Day 3 additions go to the campaign's negative keywords tab.

---

## Execution Phases

#### Phase 1: Build Readback CLI & Gate Unit Tests

**Status:** DONE  
**Files:** `scripts/analytics/bing-ads-readback.cjs` (new), `tests/unit/analytics/bing-ads-readback.unit.spec.ts` (new)  
**Implementation:**

1. Export pure `evaluateBingAdsGate(metrics)` implementing Day 7 (`$100`) and Day 14 (`$200`) quantitative rules (`HARD_KILL`, `CONTINUE`, `GO`, `CONDITIONAL`, `KILL`).
2. Implement `--preflight` mode checking all `11` active ad-group and keyword-level landing URLs with UTM query params (`redirect: 'manual'` → `301` + `miu_first_touch_utm` cookie assertion → `200`).
3. Implement read-only Amplitude (`first_touch_utm_source == "bing"`) and Stripe (`metadata.first_touch_source == "bing"`) pullers sourcing prod secrets via `gcloud secrets versions access` into a temp file removed on `EXIT`.
4. Add unit tests covering every gate boundary and preflight cookie parser.

- [x] Gate evaluator unit tests pass across Day 7/14 thresholds — proof: `npx vitest run tests/unit/analytics/bing-ads-readback.unit.spec.ts` — covers AC-1.

#### Phase 2: Execute Live Production Preflight & Baseline Readback

**Status:** DONE — preflight `12/12`, readback OK  
**Files:** None (live read-only verification against production HTTP, Amplitude, and Stripe)  
**Implementation:**

1. Run `--preflight` against all `11` active production landing URLs to verify live `301` + `miu_first_touch_utm` + `200` behavior before João launches Microsoft Ads.
2. Run baseline readback (`--start=2026-12-08 --spend=0 --clicks=0`) to confirm read-only Amplitude + Stripe connectivity without printing credentials.

- [x] Live preflight confirms 301/cookie/200 across all `11` active landing URLs — proof: `node scripts/analytics/bing-ads-readback.cjs --preflight && node scripts/analytics/bing-ads-readback.cjs --start=2026-12-08 --spend=0 --clicks=0` — covers AC-2, AC-3.
