# PRD — Replicate image model refresh (Dec 2026)

**Status:** DONE (2026-12-09) — Phases 1–4 implemented and verified locally; see Evidence
**Priority:** P2 — planned model upgrade and 2 new tools: Phases 1–4 are open; no runtime blocker.
**Complexity:** 4 (MEDIUM) — 11+ files, external API; risk: credit prices (billing) and serving SVG output.
**Owner:** João
**Depends on:** None

## Context

Google released Nano Banana 3 on Replicate on 2026-12-08. A full Replicate sweep the same day (collections `super-resolution`, `image-editing`, `ai-image-restoration`, `remove-backgrounds`, `official`, `text-to-image`, plus 18 search queries, 808 models) found newer or cheaper models for most of our tiers. Prices are taken from the replicate.com model pages on 2026-12-08. Schemas come from the Replicate models API.

**Real volume (our Replicate account, succeeded runs, 2026-11-08 → 2026-12-08):** real-esrgan 1,652 · cjwbw/real-esrgan 262 · clarity-pro 12 · nano-banana-pro 9 · flux-2-pro 5 · clarity 4 · qwen-edit 4 · gfpgan 4 · recraft-crisp 3 · seedream 1 · p-image-edit 1 · nano-banana-2 1. The account also shows trellis runs, so treat these numbers as upper limits.

**Result:** premium volume is about 45 runs each month. A model swap saves only a few dollars. The value is better quality, lower credit prices for users, and a real 8K output. It is not provider-cost savings.

**Smoke test (2026-12-08):** one `google/nano-banana-3` 2K run on `public/before-after/girl-before.webp` succeeded in 25 s ($0.05). Output: `~/Downloads/replicate-nb3-check/side-by-side.jpg`. Observations: (1) `match_input_image` changed the aspect ratio from 0.735 to 0.75, which reframes the image by about 2%; (2) it sharpened the intentionally blurred foreground, so it is generative and changes the depth of field.

**Credit formula (unchanged):** `credits = ceil(provider cost × 2.5 / $0.03)` for per-resolution models, with no floor at the tier base (`shared/config/subscription.utils.ts:271-272`, `:541`). Lowest revenue per credit is Business at $0.0298, so the formula keeps at least a 2.5× margin on every plan.

### Tier map: current model → candidate

| Tier (credits 2x/4x/8x now)                         | Current model · cost                               | Candidate · cost                                                                                                                                   | Credits after | Verdict                                                   |
| --------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------- |
| `ultra` (13/25/25)                                  | google/nano-banana-pro · 2K $0.15, 4K $0.30, no 8K | **google/nano-banana-3** · 2K $0.0504, 4K $0.1134, **8K $0.3402**                                                                                  | 5/10/29       | ✅ Approved (João, 2026-12-08). Phase 1                   |
| `nano-banana-2` (9/13/13)                           | google/nano-banana-2 · 2K $0.101, 4K $0.151        | **google/nano-banana-2.1** · 2K $0.0504, 4K $0.1134, same schema                                                                                   | 5/10/10       | ✅ Approved (João, 2026-12-08). Phase 1                   |
| `face-pro` (12)                                     | black-forest-labs/flux-2-pro · worst case $0.135   | black-forest-labs/flux-3.1-image (2026-12-07) · quality mode 2MP $0.042, 4MP $0.06, 8MP $0.13; exact `width`/`height` up to 16384, so no reframing | about 5–11    | ⚠️ Bake-off. Phase 2/3                                    |
| `budget-edit`, `photo-repair` (3/4)                 | qwen/qwen-image-edit-2511 · $0.03                  | alibaba/qwen-image-3 · $0.03 (2026-11-10); pro variant $0.04                                                                                       | unchanged     | ⚠️ Bake-off. Phase 2/3                                    |
| `seedream-edit`, `lighting-fix`, `resume-photo` (4) | bytedance/seedream-4.5 · $0.04                     | bytedance/seedream-5-lite · $0.035, reasoning, 2K/3K                                                                                               | unchanged     | ⚠️ Bake-off. Phase 2/3                                    |
| `hd-upscale` (4/8/4)                                | philz1337x/clarity-upscaler · p50 $0.012           | prunaai/p-image-upscale · under 1 s, $0.005 at ≤4MP, $0.01 at ≤8MP, $0.02 at ≤16MP, up to 128MP                                                    | unchanged     | ❌ Rejected 2026-12-08: head-to-head lost (see Decisions) |

### Reviewed and not proposed

- **wan-video/wan-2.7-image-pro** ($0.03, 4K), **openai/gpt-image-2** ($0.012–0.128), **xai/grok-imagine-image-2** ($0.04–0.08), **ideogram-4.6-precise-edit** ($0.03–0.60): general generators. Nano Banana 3 covers the same jobs at the same or lower cost and also gives 8K.
- **kwaivgi/kling-v4-image**: 70% off only until 2026-12-31. A temporary price is not a stable cost base.
- **black-forest-labs/flux-3-image** (4K $0.607), **recraft-creative-upscale** ($0.30), **topazlabs/image-upscale** ($0.08 a unit), **philz1337x/crystal-upscaler** ($0.05–3.20): too expensive for our credit prices.
- **Free tier `quick`** (real-esrgan, $0.002): no candidate is as cheap. p-image-upscale costs $0.02–0.04 at Quick output sizes. With about 1,900 runs a month, that is 5–10× today's cost on the free tier.
- **gfpgan / codeformer / anime / crisp**: no newer version on Replicate since 2025. Keep them.
- **Background removal** stays in the browser (`client/utils/bg-removal.ts`) and costs nothing. Paid options exist: Nano Banana 3 `transparent_background`, recraft-remove-background $0.01, bria $0.018. They are a new feature and not part of this PRD.

### New tools (added 2026-12-09 at João's request)

Tested 2026-12-09 on site samples. Sheets are in `~/Downloads/replicate-new-tools-check/`.

| Tool                   | Model                                                                         | Cost                                              | Result                                                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Photo colorization** | `google/nano-banana-3` with a colorize prompt (internal ID `nano-banana-pro`) | 2K $0.0504 → 5 credits, 4K → 10 credits           | ✅ Natural, period-correct colors on the old family photo. ⚠️ It is generative: it also sharpens and relights, so faces can drift (blurred `women` sample). 10–12 s                                      |
| ~~piddnad/ddcolor~~    | –                                                                             | ~$0.001                                           | ❌ Rejected: garish pink/blue clothes and color bleed on both samples, though it is fast (0.06–0.4 s)                                                                                                    |
| **Image → SVG**        | `recraft-ai/recraft-vectorize`                                                | $0.01 → 1 credit (2.98× margin at $0.0298/credit) | ✅ Clean SVG (no `<script>`/handlers), 3 s, 165 KB for the 832×468 bird. Photos become flat posterized shapes, as expected. It fits logos and illustrations best. Input limit: PNG/JPG/WEBP, 5 MB, 16 MP |

**Demand (GSC, 90 days, read 2026-12-09):** colorize queries got 29 impressions and 0 clicks. We have no colorize page, so GSC cannot show the demand. External demand is unverified. SVG queries got 505 impressions and 10 clicks, mostly "svg upscaler" / "upscale svg" (127 + 76 + 36 impressions at position 6–9). Vectorizing to SVG ("infinite resolution") answers that query. Our FAQ (`lib/seo/dimensions.ts:471`) sends colorize users to "dedicated colorization tools".

## Solution

1. **Phase 1, approved swaps.** Keep the internal model IDs (`nano-banana-pro`, `nano-banana-2`) so jobs, analytics, tests and URLs keep working. Change only the Replicate slug in `DEFAULT_MODEL_VERSIONS` (`server/services/model-registry.ts:35-60`) and the price rows in `MODEL_RESOLUTION_PROVIDER_COSTS` (`shared/config/model-costs.config.ts:35-43`). The credit formula then recomputes the prices. For `ultra`, map 8x → `8K` (today 8x silently returns 4K), add `8K` to the resolution type, and send 8K as `jpg`. Nano Banana 3 defaults to jpg, and an 8K PNG can be over 100 MB, which is a risk for the Worker and for downloads. The UI label for the `nano-banana-2` tier changes from "Nano Banana 2" to "Nano Banana 2.1". The label "Ultra Upscale" stays the same.
2. **Phase 2, bake-off.** One local script runs 5 representative images (portrait, old photo, product, text/screenshot, landscape) through each current and candidate pair with our real prompts. It writes side-by-side sheets to `~/Downloads/replicate-model-bakeoff/`. Estimated cost: about $3. João picks the winners.
3. **Phase 3, winning swaps.** Each winner becomes a slug, builder and price change, following `.claude/skills/add-ai-model/SKILL.md`. A loser deletes its box under `## Decisions`.
4. **Phase 4, new tools.**
   - **Colorize** is a new tier on an existing model, so it follows `.claude/skills/add-use-case-tier/SKILL.md`: `QualityTier` + `QUALITY_TIER_CONFIG` (`modelId: 'nano-banana-pro'`, `customPrompt` colorize text, `genericPromptOverride: true`) + `QUALITY_TIER_SCALES` `[2, 4]` in `shared/types/coreflow.types.ts`, the Zod enum in `shared/validation/upscale.schema.ts` (a missing entry gives 400 `invalid_enum_value`), `PREMIUM_QUALITY_TIERS` in `shared/config/model-costs.config.ts` (a missing entry hides it from the modal), and `tests/unit/shared/quality-tier-config.unit.spec.ts`. No new provider code. Credits come from the NB3 price rows from Phase 1.
   - **Vectorize** is a new model, so it follows `.claude/skills/add-ai-model/SKILL.md` (model `recraft-vectorize`, `supportedScales: []`, capabilities `['enhance']`), plus a `vectorize` tier through `add-use-case-tier`. ⚠️ Skill drift: step 7 of `add-ai-model` still names a switch in `replicate.service.ts`. The code now uses builders: `server/services/replicate/builders/models/<id>.builder.ts`, export in `models/index.ts`, `register()` in `builders/model-input.builder.ts:56`, input type in `builders/model-input.types.ts`, and `supportedModels` in `server/services/providers/replicate.provider-adapter.ts:32`. Copy `recraft-crisp-upscale` (same provider, the newest example) and fix step 7 of the skill in the same commit.
   - **SVG output** is the first non-raster output. `detectMimeTypeFromUrl` (`server/services/replicate/utils/output-parser.ts:84`) returns `image/jpeg` for `.svg` today, so it needs an `image/svg+xml` branch. The download, gallery save and comparison view must keep the `.svg` extension. An SVG can carry script, so any response we serve from our own origin sets `Content-Security-Policy: sandbox` / `script-src 'none'` (or `Content-Disposition: attachment`). `<img>` rendering is safe.

Risks: colorize on NB3 can change faces (see the table above). The tier copy says it restores and colorizes, and does not promise pixel-exact output. A prod secret `MODEL_VERSION_NANO_BANANA_PRO` / `MODEL_VERSION_NANO_BANANA_2` would override the new default slug (`model-registry.ts:149-166`). The reframing from `match_input_image` (see the smoke test) can also affect the current models. Phase 2 measures it.

## Non-Goals

- No marketing, pSEO or hero copy changes. A "Nano Banana 3 upscaler" landing page is a separate SEO PRD (CLAUDE.md: hero/title edits ship one at a time).
- No change to the free `quick` tier, the browser background removal, or the unused `nano-banana` v1 registry entry (0 runs in 30 days).
- No new paid background-removal tier.
- No new tool landing pages, pSEO entries or FAQ edits for colorize or SVG. Those go in a separate SEO PRD with its own backlog entry. The tools ship first, inside the workspace model picker.
- No SVG input ("upscale my SVG"). Vectorize takes raster input only.
- No change to the credit formula or to plan prices.

## Acceptance Criteria

- [x] AC-1 [local]: `ultra` charges 5/10/29 credits at 2x/4x/8x and builds a `google/nano-banana-3` input with `resolution` 2K/4K/8K (8K as jpg) — proof: `yarn test tests/unit/config/per-resolution-credits.unit.spec.ts tests/unit/server/replicate-builders-new-upscalers.unit.spec.ts` — Evidence: 2026-12-09, red on old code (17 fail), green after (131/131); related suite 173 files / 2582 tests pass.
- [x] AC-2 [local]: `nano-banana-2` tier charges 5/10/10 credits and calls `google/nano-banana-2.1` — proof: same command — Evidence: 2026-12-09, same run; registry slug test `model-registry-new-upscalers.unit.spec.ts`.
- [x] AC-3 [local, logged-in workspace job]: Evidence 2026-12-10 (`~/Downloads/replicate-model-refresh/workspace-jobs/`). A Playwright run drove the workspace UI with a logged-in fixture user. The built Worker ran on the release harness in D1 mode (the prod store, `PROCESSING_JOBS_ON_D1=1`). The harness Replicate fixture was temporarily swapped for real Replicate (scratch passthrough, reverted after). Results: ultra 8x → NB3 6144×8192 JPEG, reservation `completed` / 29 credits; NB2.1 4x → 3584×4800 PNG, `completed` / 10 credits. Each run has configured + result screenshots and the downloaded file. Earlier provider-leg runs (2026-12-09): ultra 4x → 3504×4672 PNG, 10 credits.

- [x] AC-4 [local, logged-in workspace job + UI]: same harness run. Colorize 2x → colorized 2496×1664, reservation `completed` / 5 credits (`colorize-2x-2-result.png`). The picker lists **Colorize 5-10 credits** (`model-picker-colorize.png`). Found by this run: Replicate serves NB3 2K output as JPEG bytes at a `.png` URL with `content-type: image/png`. `downloadSingle` now sniffs the JPEG magic bytes and names the file `.jpg` (red→green in `download-extension.unit.spec.ts`, then rerun real job → `.jpg`).
- [x] AC-5 [local, provider leg + UI + units]: vectorize prices 1 credit, recraft returned `image/svg+xml` (165 KB, no `<script>`/`on*`), `detectMimeTypeFromUrl` types it `image/svg+xml`, the output route serves it as a sandboxed attachment (`upscale-output.route.unit.spec.ts`, red→green), the client shows it via a `data:` URL, and `downloadSingle` names it `.svg` (`download-extension.unit.spec.ts`, red→green). Picker shows **Image to SVG 1 credit** (`model-picker-image-to-svg.png`). Logged-in workspace job (same harness run): SVG 125 KB, reservation `completed` / 1 credit, downloaded `.svg` without `<script>`/`on*`. ❌→✅ Found by this run: the site CSP `connect-src` blocks `fetch()` of `data:` URLs, so **Download Result failed for SVG** (shipped in worker `59ed6559`). Fix: `fetchImageBlob` decodes `data:` URLs locally (red→green, the test mock now rejects `data:` fetches like the CSP), then the real job downloaded the `.svg`. Note: the legacy Supabase-RPC store (non-D1) still rejects `image/svg+xml`. Prod does not use it.

## Blocked on

- None. Phase 3 picks were made under João's afk rule (see Decisions); João can flip any of them. Deploy was requested by the `/goal` ("ship when done").

## Integration Ledger

| Capability                  | Reachable consumer/trigger                                                                                      | Replaces / disposition                          | Evidence   |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------- |
| Ultra on Nano Banana 3      | Workspace upload → upscale job → `model-registry.ts` slug → `nano-banana-pro.builder.ts`                        | nano-banana-pro slug replaced, internal ID kept | AC-1, AC-3 |
| NB2 tier on Nano Banana 2.1 | Same flow → `nano-banana-2.builder.ts`                                                                          | nano-banana-2 slug replaced, internal ID kept   | AC-2, AC-3 |
| Colorize tier               | Model picker → upscale job → `QUALITY_TIER_CONFIG.colorize` → `nano-banana-pro.builder.ts` with the tier prompt | New, no disposition                             | AC-4       |
| Vectorize tier + SVG output | Model picker → upscale job → `recraft-vectorize.builder.ts` → `output-parser.ts` SVG mime → storage/download    | New, no disposition                             | AC-5       |

## Decisions

- 2026-12-08 (João): use Nano Banana 3 and 2.1 instead of Nano Banana Pro and 2.
- 2026-12-08 (Claude): keep the internal model IDs and swap only the slug. A rename would touch jobs, analytics, tests and SEO data for no user gain.
- 2026-12-08 (Claude, flagged for João): Nano Banana 3 and 2.1 cost the same. If the bake-off shows that 3 beats 2.1 at the same price, merging the two tiers is a candidate for a later PRD.

- 2026-12-08 (Claude, measured): keep clarity-upscaler for `hd-upscale`. Head-to-head on 3 site sample images at 2x (`~/Downloads/replicate-hd-upscale-check/`): p-image-upscale gave oil-paint/blocky artifacts on the bird and left the blurred face blurred, with or without `enhance_details`/`enhance_realism`. Clarity restored feathers and the face cleanly. p-image ran 4–10 s on Replicate (not the advertised <1 s), and clarity ran 6–16 s warm. Saving is about $0.007 a run × 4 runs a month. No independent benchmark exists, only vendor claims.

- 2026-12-09 (João): add colorization and image → SVG to this PRD.
- 2026-12-09 (Claude, flagged): this takes the PRD to 4 phases and 11 boxes, past the prd-creator cap of 3 phases / ~8 boxes. Kept because João asked for one PRD. Phase 4 depends only on Phase 1 (the NB3 price rows) and can split into its own PRD without changes.
- 2026-12-09 (Claude, measured): colorize runs on NB3 and not on ddcolor (sheet: `colorize-gray-ddcolor-nb3.jpg`).
- 2026-12-09 (Claude, measured, João can flip): bake-off sheets in `~/Downloads/replicate-model-bakeoff/` (`stack-*.jpg`, `runs.log`). **face-pro: keep flux-2-pro** — flux-3.1-image gave a softer, plastic face on the blurred portrait and rejects inputs under 250k px (2 of 5 samples failed). **budget-edit/photo-repair: keep qwen-image-edit-2511** — qwen-image-3 barely restored anything (blurred portrait stayed blurred, old photo unchanged) and ran 8–14 s vs 4–5 s. **seedream tiers: swap to seedream-5-lite** — more natural portrait, keeps composition (4.5 mirrored and reframed the parrot), $0.035 vs $0.04; ⚠️ slower (36–47 s vs 13–16 s, inside the 15-min client deadline). 5-lite has only 2K/3K presets, so targets above 2K get 3K (was 4K/custom).
- 2026-12-09 (Claude): SVG safety = the output route sends `image/svg+xml` with `Content-Disposition: attachment` and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`; the client renders SVG from a `data:` URL (opaque origin) instead of a same-origin `blob:` URL, which also hides gallery save (gallery storage is raster-only). The Durable Object output allowlist accepts `image/svg+xml`. The legacy Supabase RPC allowlist (`20260907000100_async_replicate_reservations.sql:385`) still rejects SVG; prod writes go to the Cloudflare store since the Dec 4 cutover, so no migration was added.
- 2026-12-09 (Claude): the tier credit-range badge now uses the scales a user can pick, not every price row (the API-only 1K row would have shown an unreachable "3" minimum). Ultra shows 5-29, NB2.1 5-10, Colorize 5-10.
- 2026-12-09 (Claude, default, João can flip): both new tiers are premium (`PREMIUM_QUALITY_TIERS`, `tierRestriction: 'hobby'`), the same as every other paid model. Making vectorize free costs about $0.01 a run, and it is a one-line change if wanted.

## Execution Phases

#### Phase 1: Nano Banana 3 + 2.1 swap

**Status:** DONE
**Files:** `server/services/model-registry.ts` (slugs, NB2 label), `shared/config/model-costs.config.ts` (price + scale→resolution rows), `shared/types/coreflow.types.ts:365` (`ultra` scales `[2, 4]` → `[2, 4, 8]`), `server/services/replicate/builders/model-input.types.ts` (8K), `server/services/replicate/builders/models/nano-banana-pro.builder.ts` (jpg at 8K), `shared/types/coreflow.types.ts` (tier label), tests.
**Implementation:** red tests first for the new credits and slugs, then the config. Check the prod secret read-only for `MODEL_VERSION_NANO_BANANA_*` pins (gcloud-secrets skill) before deploy.

- [x] Credits and builder inputs match AC-1/AC-2 — proof: the AC-1 command — covers AC-1, AC-2.
- [x] Local job flow returns NB3 8x and NB2.1 4x outputs — proof: logged-in workspace job run on the D1 release harness with real Replicate (AC-3 evidence) — covers AC-3, the 8K size and download path.
- [x] Prod secret has no `MODEL_VERSION_NANO_BANANA_PRO` / `_2` pin — proof: 2026-12-09 key-name check of `myimageupscaler-api-prod` (54 keys, only `REPLICATE_API_TOKEN`/`REPLICATE_MODEL_VERSION` match) and `wrangler secret list` (only `REPLICATE_API_TOKEN`).

#### Phase 2: Bake-off for the remaining tiers

**Status:** DONE
**Files:** `scripts/model-bakeoff.ts` (temporary, removed after Phase 3), reusing `buildPrompt` and the `replicate-before-after` skill flow.

- [x] Side-by-side sheets exist for face-pro, qwen and seedream pairs on 5 images, with cost and latency per run — proof: `npx tsx scripts/model-bakeoff.ts` → `~/Downloads/replicate-model-bakeoff/*.jpg`.

#### Phase 3: Apply the swaps João picks

**Status:** DONE (seedream swapped; face-pro and qwen kept — see Decisions)
**Files:** the builder, slug and price rows for each winner, per `add-ai-model`.

- [x] ~~`face-pro` runs flux-3.1-image~~ — rejected by the bake-off (Decisions); flux-2-pro stays.
- [x] ~~`budget-edit`/`photo-repair` run alibaba/qwen-image-3~~ — rejected by the bake-off (Decisions); qwen-image-edit-2511 stays.
- [x] `seedream-edit`/`lighting-fix`/`resume-photo` run bytedance/seedream-5-lite — proof: builder + registry unit tests (red→green) and a real run through the builder (1024×1536 → 2508×3762, 47 s, 4 credits).

#### Phase 4: New tools — colorize and image → SVG

**Status:** DONE
**Depends on:** Phase 1 (NB3 price rows).
**Files:** colorize: `shared/types/coreflow.types.ts`, `shared/validation/upscale.schema.ts`, `shared/config/model-costs.config.ts`. Vectorize: `server/services/model-registry.ts`, `server/services/model-registry.types.ts`, `shared/types/coreflow.types.ts` (ModelId), `shared/config/model-costs.config.ts`, `shared/config/credits.config.ts`, `shared/config/env.ts` (`MODEL_VERSION_RECRAFT_VECTORIZE`), `server/services/replicate/builders/{models/recraft-vectorize.builder.ts,models/index.ts,model-input.builder.ts,model-input.types.ts}`, `server/services/providers/replicate.provider-adapter.ts`. SVG: `server/services/replicate/utils/output-parser.ts` and the storage/download path the job flow uses for `output_mime_type`. Skill: `.claude/skills/add-ai-model/SKILL.md` step 7. Tests: `tests/unit/shared/quality-tier-config.unit.spec.ts`, builder and credit specs.
**Implementation:** red tests first (tier config, schema enum, builder input, `.svg` mime), then the code. Before/after previews come from the 2026-12-09 live runs (`public/before-after/{colorize,vectorize}/`).

- [x] `colorize` tier builds an NB3 input with the colorize prompt and charges 5/10 credits at 2x/4x — proof: `yarn test tests/unit/shared/quality-tier-config.unit.spec.ts tests/unit/config/per-resolution-credits.unit.spec.ts` — covers AC-4 config.
- [x] `vectorize` tier builds a `recraft-ai/recraft-vectorize` input (`{ image }`) and charges 1 credit — proof: builder + tier unit tests — covers AC-5 config.
- [x] `.svg` output is typed `image/svg+xml`, and every response we serve from our own origin is sandboxed (no script runs) — proof: output-parser unit test + a test on the serving route — covers the SVG security risk.
- [x] Local job flow passes AC-4 and AC-5 — proof: logged-in workspace job run on the D1 release harness with real Replicate, with screenshots (`workspace-jobs/`).
