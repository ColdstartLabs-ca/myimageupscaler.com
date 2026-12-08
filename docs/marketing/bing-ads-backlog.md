# Bing Ads Backlog

Running log of Microsoft Advertising work for MyImageUpscaler: what changed, what we learned, what is next. Newest entry first. The experiment spec is [PRD-BING-2026-12](../PRDs/revenue/bing-ads-exact-match-experiment-2026-12.md).

## Account facts

| Item                       | Value                                                                                                          |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Login                      | the Microsoft account that owns manager `B01400W2MG`                                                           |
| Manager account (customer) | `B01400W2MG`, cid `15237513`. Renamed from "Viva Melhor" (defunct) to **ColdstartLabs Inc.** on 2026-12-08     |
| Ad account                 | MyImageUpscaler `F116LZ87`, aid `147016920`, USD, prepaid, auto-recharge off                                   |
| Payer ("Quem paga")        | ColdstartLabs Inc. (follows the manager account name)                                                          |
| Campaign                   | `MIU_Search_Exact_Tier1_Desktop_202612`, ID `663715049`                                                        |
| Budget cap                 | João: **10 CAD/day** → `$7.00/day` USD                                                                         |
| Readback CLI               | `node scripts/analytics/bing-ads-readback.cjs --preflight` and `--start=YYYY-MM-DD --spend=<usd> --clicks=<n>` |

## Next

- [ ] **Dec 9–10:** set the campaign date filter to **Hoje**, confirm impressions > 0. If still 0 and still "Blocked" after 48 h, reopen the live chat (Copilot → Escolher tópico → Perguntas gerais de suporte).
- [ ] **Day 3 (~Dec 11, ~$20 spent = balance gone):** run the readback, export Search Terms, add off-intent negatives on the campaign's negative keywords tab.
- [ ] **Decide funding:** `$20` stops at ~Day 3. The Day 7 GO/KILL gate needs `$100` spent → ~`$80` more if Day 3 looks clean.
- [ ] **Billing alerts** ($50/$100/$150/$200, PRD Step A): set them only if the balance goes above `$50`.
- [ ] **Day 7 / Day 14:** readback + verdict, results in `docs/reports/bing-ads-experiment-results-2026-12.md`.

## Log

### 2026-12-08 — Campaign built, funded, unblocked

**Done**

- Attribution fixed and deployed first (double-encoded `miu_first_touch_utm` cookie; init-time first-touch capture). Without it no `utm_*` visit was ever attributed. Preflight `12/12`.
- Campaign built in the UI wizard: 4 ad groups, 35 exact keywords at `$0.30`, 18 keyword-level final URLs, 4 RSAs, 37 campaign phrase negatives, 4 sitelinks, 4 callouts, desktop only (tablet/mobile −100%), US/CA/UK/AU people-in-location, English, AI Max off, auto-apply recommendations off, tracking template `{lpurl}?utm_source=bing&utm_medium=cpc&utm_campaign=bing_exact_t1_202612&utm_content={AdGroupId}&utm_term={keyword}`.
- Step F QA: fresh headless browser on an ad URL stored the full bing/cpc first-touch record.
- Funded `$20` prepaid (receipt `298294438`).
- User profile address and the manager account (name, phone, address) moved from the old Brazilian business to ColdstartLabs Inc., New Westminster BC.

**Learned**

- **The UI file import does not work for us.** Both a Bulk-API CSV and a Google-Ads-Editor CSV logged "Nenhuma alteração" with 0 entities. Build in the New Campaign / New Ad Group wizards.
- **The wizard has no Manual CPC.** Only Enhanced CPC. With no conversion goal (no UET), ECPC has nothing to optimize on.
- **The wizard injects AI-generated RSA assets** a few seconds after the ad step loads. Wait for "Gerando" to clear, then delete the extra headlines/descriptions.
- **An autofill browser extension writes an email address into the bid field.** Set the bid last and check it.
- **The political-ads declaration checkbox** on the import page must be ticked by João.
- **"anime" / "manga" in ad text** triggered a "Conteúdo confidencial" (sensitive content) disapproval. Rewording to "art" passed. The keyword `upscale manga` went to editorial review.
- **"Blocked" after funding had two causes.** (1) The user profile had no business address (country defaulted to US/Alabama) → red banner "Há informações necessárias ausentes…" → fix in Configurações → Minhas configurações. (2) After that, the campaign diagnostics still said "sem saldo" and "campanha pausada" — a stale snapshot. A pause/re-enable did not clear it. Live support (Dayzel, 16:04–16:10 ET) confirmed **no blockers**: new accounts/campaigns show no delivery for **24–48 h**.
- **Account-level diagnostics (Overview) are current; campaign-level diagnostics lag.** Trust the Overview "Diagnóstico da conta" and the billing balance over the campaign "Blocked" pill.
- **The payer name follows the manager account name.** To change "Quem paga", edit Configurações → Configurações da conta de gerente.
- **Web research (Dec 8):** no public thread shows a fix for a funded prepay campaign stuck on "Blocked / sem fundos". Microsoft docs: card funds post in about a day (bank transfer up to 7 business days), and delivery status usually clears within 24–48 h. If it is still blocked after that, open a Customer Support Portal case under Client Finance.
- **Live chat limits:** 500 characters per message; switching windows can drop the session; an agent may answer outside business hours after a few minutes.
