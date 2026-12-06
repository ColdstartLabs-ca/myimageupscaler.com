# Phase 1 production inventory

Read-only observations for MyImageUpscaler from December 3, 2026 Pacific time. The [disposition matrix](phase-1-disposition.md) maps catalog and source objects to migration owners and target behavior.

## PostgreSQL and storage

PostgreSQL 17.6 reported **378,023,059 database bytes** at 2026-12-04 01:18 UTC. Sizes below come from `pg_total_relation_size` and include indexes and associated TOAST. They do not measure the SQLite footprint. The production migration ledger records 129 versions through `20261011114412`. The server reports `wal_level=logical` and `max_replication_slots=5`. Publication and slot access for the staging reconciler remain to be verified.

| Schema                             | Tables | Total relation bytes | Index bytes |
| ---------------------------------- | -----: | -------------------: | ----------: |
| `public`                           |     43 |          244,097,024 | 106,414,080 |
| `auth`                             |     27 |          107,364,352 |  39,444,480 |
| `storage`                          |     10 |           12,189,696 |   7,520,256 |
| `private.free_credit_grant_config` |      1 |               32,768 |      16,384 |

The catalog has 56 public RLS policies, 112 public function entries, and 32 noninternal triggers across the three surveyed schemas. Of these triggers, 20 are in `public`, 1 is in `auth`, and 11 are managed Storage triggers. The direct TLS connection used `BEGIN READ ONLY` and a 15-second statement timeout. A separate Supabase SQL lookup confirmed the database size, public table count, policy count and trigger count.

The production catalog lacks `clawback_from_transaction_v2`, which has two Stripe payment handler call sites. It also lacks the `credit_expiration_events` table referenced by `expire_subscription_credits`. Treat both as existing source/production drift when building financial parity fixtures. The absent `provider_usage` table and its two RPCs belong to the AI provider adapter path. The email provider usage table and RPCs exist.

Production `subscriptions` has `scheduled_price_id` (text) and `scheduled_change_date` (timestamp with time zone). The checked-in migration chain omits both. Preserve the optional values when present and include them in the target schema.

The only Supabase Storage bucket with object rows was `upscale-inputs`. It held **405 objects** and **326,616,949 bytes** according to the object size metadata. All 405 had size metadata. The object timestamp range was October 5 through October 11 UTC. There were 1,833 `saved_images` rows, all marked `r2`, and zero `gallery_legacy_deletions` rows. Of 1,249 reservations with old bucket references, 1,199 were completed and 50 were refunded. These references were in historical result context. Phase 2 still needs a verified object manifest, checksum reconciliation and a disposition for every object. The known missing blog image remains the PRD baseline exception.

## Auth and OAuth

Production GoTrue `/settings` returned HTTP 200 with email and Google enabled and Facebook and Azure disabled. The identity catalog contained 3,941 email and 27,461 Google identities. The 31,333 Auth users all had matching profiles. The catalog showed zero unconfirmed accounts, currently banned accounts, profiles without an Auth user, and case-normalized email collision groups. Password format counts were 3,943 bcrypt `$2a$` cost-10 records and 27,390 accounts without a password hash.

| Flow               | Production secret provenance and migration owner                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Google             | The nonempty `NEXT_PUBLIC_GOOGLE_CLIENT_ID` from the production client bundle has the number prefix of Google Cloud project `myimageupscaler-auth`. The Auth owner needs the existing Google Auth Platform Web client for the new callback and client secret. The production GCloud API bundle contains no Google OAuth client secret. The service account could access the GCloud bundles but could not inspect the OAuth client console. |
| Facebook and Azure | GoTrue reports both disabled and the identity catalog returned zero identities for both. Present client-side configuration names do not establish live usage. The Auth owner must keep production flags consistent with this inventory and use the upstream provider consoles for any requested staging OAuth validation.                                                                                                                  |
| Email              | Auth owner moves verification and recovery delivery to `EmailProviderManager` in Phase 4. The preserved account UUID is the join key.                                                                                                                                                                                                                                                                                                      |

GoTrue's authorization endpoint returned a Google authorization-code redirect. The exact Web client matched the production public client ID, and the callback matched the project's Supabase OAuth callback. The Auth logs recorded five Google and six email logins in the 24-hour sample ending December 4 at 02:03 UTC. This identifies the existing Google Cloud Web client as the credential source for Phase 4. Google Cloud console access is still needed to check secret availability and register the additional callback.

Production uses **HS256** for the observed GoTrue user sessions. In the 24-hour sample ending December 4 at 02:03 UTC, the API Gateway reported 147 successful authenticated REST requests with an HS256 authorization token, all issued during the sample window. The JWKS endpoint returned HTTP 200 with zero public keys. The aggregate query read algorithm and issuance metadata, leaving token and secret values out of the response. [Supabase log fields](https://supabase.com/docs/guides/observability/log-field-reference) · [Supabase signing-key discovery](https://supabase.com/docs/guides/auth/signing-keys)

Session activity uses the latest available refresh/update timestamp (falling back to creation) when a session row has an unrevoked persisted refresh token and no lapsed `not_after`. Users are distinct within each band and can appear in multiple bands. This measures retained database state. Browser possession, provider inactivity policies and successful bridge exchange require separate proofs.

| Session activity age | Sessions with unrevoked refresh | Distinct users |
| -------------------- | ------------------------------: | -------------: |
| Up to 1 hour         |                               1 |              1 |
| 1 hour to 1 day      |                              50 |             46 |
| 1 to 7 days          |                             259 |            239 |
| 7 to 30 days         |                             906 |            860 |
| 30 days or more      |                          29,998 |         28,375 |

Five additional sessions, all 30 days or older, had no known live refresh. The query found zero sessions past an explicit `not_after` or using the counter-only refresh classification. Refresh-token records had these issuance ages.

| Token issuance age | Unrevoked tokens | Revoked tokens |
| ------------------ | ---------------: | -------------: |
| Up to 1 hour       |                1 |              0 |
| 1 hour to 1 day    |               49 |              8 |
| 1 to 7 days        |              258 |            138 |
| 7 to 30 days       |              904 |            735 |
| 30 days or more    |           30,019 |         24,501 |

## Cloudflare plan and workload

The Cloudflare account subscriptions endpoint returned active `workers_paid` at $5/month via Cloudflare CLI OAuth. The live production Worker settings list `myimageupscaler-refund-tail` as a tail consumer and the Cron Worker schedules endpoint returned 11 triggers. [Subscriptions API](https://developers.cloudflare.com/api/resources/accounts/subresources/subscriptions/methods/get/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

Wrangler OAuth listed seven existing D1 databases before qualification, with no MIU database present. Workers Paid permits 10 GB per D1 database and 30 days of Time Travel, and includes 25 billion rows read and 50 million rows written per month before usage charges. The PRD's 70% planning thresholds are 7 GB, 17.5 billion monthly reads, and 35 million monthly writes. Calculate 12-month target storage from converted SQLite data and indexes, and apply read/write projections across the full retained workload. [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)

D1 account analytics reported 768,099,138 rows read and 3,499,403 rows written from November 4 through December 3 UTC. The seven existing databases occupied 154,251,264 bytes at measurement. These counts include existing account usage.

The [Auth sizing fixture](../../../../scripts/cloudflare-exit/qualification/auth-capacity.mjs) imported synthetic cohorts of 31,333 UUID users, 3,943 bcrypt credentials and 27,461 Google identities into local SQLite. User and account tables plus indexes occupied 16,793,600 bytes with zero foreign-key violations. Rehashing every legacy credential increased allocated space by 557,056 bytes, to 17,350,656 bytes. Hosted D1 overhead, sessions and verification records require separate measurements.

The same fixture, generated with `--emit-d1`, imported into an isolated Workers Paid D1 database with 31,333 users, 31,404 provider accounts and zero foreign-key violations. D1 measured 16,822,272 bytes across user and account tables and indexes. Replacing 3,943 synthetic bcrypt strings with scrypt-sized values increased that to 17,379,328 bytes. A Time Travel restore to the import bookmark returned the database to 16,822,272 bytes, all 3,943 bcrypt credentials, 27,461 Google accounts and zero foreign-key violations. Every restored user UUID and provider account ID matched the deterministic fixture. A restored bcrypt credential upgraded on the deployed Worker and authenticated again with scrypt under the same UUID. Sessions, verification records and the Phase 3 application schema still require capacity and restore checks. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

The initial 12-month planning estimate is **1.53 GB in the target** and **7.63 billion rows read and 16.59 million rows written per month across the account**. The December 4 PostgreSQL counters covered about 384 days and averaged 1.715 billion returned plus fetched tuples and 344,553 inserted, updated or deleted tuples per 30 days. The estimate applies 2× workload growth, 2× read amplification, and 19 writes per changed row (one row plus the highest observed PostgreSQL index count of 18). It adds existing D1 account usage. The space estimate applies 2× growth and 2× storage overhead to the full PostgreSQL database and adds the separate rehashed Auth estimate. PostgreSQL tuple counts and index definitions are proxies. A converted schema and target-runtime usage are needed to verify query-specific amplification and capacity.

Cloudflare account GraphQL reported 80,315 invocations, 69 errors, p95 CPU of 816.226 ms and p95 wall time of 2,097.015 ms for `myimageupscaler` between December 1 and December 4 at 01:19 UTC. This covers the whole Worker. Cloudflare CLI OAuth also grants access to route-level Workers Observability telemetry. [Workers analytics query](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/)

Workers Observability exact-method/path filters returned these production invocation samples for the three days ending December 4 around 01:47 UTC. The full routes include dependencies outside the qualification fixture. The refund sample is a single invocation.

| Production route                     | Invocations |  Wall p95 |  CPU p95 |
| ------------------------------------ | ----------: | --------: | -------: |
| `POST /api/upscale`                  |         204 | 12,256 ms | 1,397 ms |
| `POST /api/webhooks/stripe`          |          16 |  4,761 ms | 1,222 ms |
| `POST /api/cron/upscale-tail-refund` |           1 |    731 ms |   377 ms |

The Supabase gateway recorded an origin-time p95 of 599 over 58 successful admission RPC requests in the December 3 to December 4, 02:03 UTC sample. On November 29 it recorded 271 over two purchased-credit grants and 302 for one subscription-credit grant. The grant samples are too small for a release percentile. No refund or clawback RPC timing samples were present in the selected windows. The historical PostgreSQL statement aggregates reported 995 refund calls at 26.973 ms mean, which does not supply a p95. [Supabase log fields](https://supabase.com/docs/guides/observability/log-field-reference)

The 30 days ending December 4 at 01:20 UTC had a peak of **4 persisted transitions in one second** and **69 in one aligned 30-minute bucket** across reservation creations, reservation refunds, credit ledger inserts and webhook receipts. This conservative sum includes overlapping effects of a single request. Failed, rejected and read-only invocations are outside the measure. It sets the initial qualification load at eight offered financial operations per second.

| Persisted event             | 30-day count | Highest aligned 30-minute count | Highest one-second count |
| --------------------------- | -----------: | ------------------------------: | -----------------------: |
| Reservation creation        |        1,971 |                              34 |                        1 |
| Reservation refund          |           73 |                               3 |                        2 |
| Credit transaction creation |        2,862 |                              35 |                        2 |
| Webhook receipt             |           84 |                               6 |                        3 |
| Combined                    |        4,990 |                              69 |                        4 |

## Deployed qualification

The isolated Workers Paid build ran from 2026-12-04 01:39:52 to 02:09:52 UTC. The runner offered and completed **14,400 financial calls over 1,800.001 seconds**, eight per second, against 64 synthetic accounts. Duplicate requests exercised the same admission, grant, refund and clawback identifiers. The authoritative ledger matched the D1 projection for all 7,264 entries with zero missing or repeated effects, ID drift, credit loss or pending outbox entries. A separate D1 query counted 1,800 entries per financial operation and 64 seeds. All 64 final profiles matched their original balances, 192 subscription credits and 1,536 purchased credits in aggregate. Every one of the 12 cost-10 bcrypt logins upgraded the stored credential to scrypt, and 12 subsequent logins verified that encoding with the original UUID.

| Operation | Runner requests |                       Client wall p95 |  Logged CPU p95 | Logged CPU maximum |
| --------- | --------------: | ------------------------------------: | --------------: | -----------------: |
| Admit     |           3,600 |                            109.663 ms |            2 ms |              27 ms |
| Grant     |           3,600 |                            109.099 ms |            2 ms |              14 ms |
| Refund    |           3,600 |                            113.683 ms |            2 ms |             115 ms |
| Clawback  |           3,600 |                            114.278 ms |            2 ms |              15 ms |
| Auth      |              24 | 350.166 ms bcrypt / 189.681 ms scrypt | 184 ms combined |             219 ms |

Workers Observability returned 6,737 financial request samples and all 24 auth requests for the exact load window. Of the sampled financial requests, 32 (0.47%) used 10 ms of CPU or more. The 5,624 DO fetch samples had 2 ms CPU p95 and 27 ms maximum. The 1,268 DO alarm samples had 3 ms CPU p95 and 22 ms maximum. Auth retained headroom under the Workers Paid default 30-second CPU limit. Production Supabase admission and grant samples provide provisional comparison points. The matched staging comparison below covers the missing finance timings. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

The run measured 14,400 D1 projection writes, 2,777,088 added D1 bytes and 3,616,768 bytes of DO SQLite. The finance-only projection at 9,980 monthly requests adds about 9,980 D1 writes per month and 23 MB after 12 months. It excludes other routes and auth churn. At the account-wide planning estimate above, D1 rows and capacity fit the existing $5/month plan with no modeled D1 overage. DO duration, alarms and the final namespace layout need a separate account-wide cost check. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)

Two disposable PostgreSQL and PostgREST controls verified admission and refund replay on synthetic accounts. Each run covered 32 cycles and preserved every job ID and refund balance. The grant endpoint hit a stale profile guard in the local migration fixture. The historical clawback SQL could not run against that fixture's ledger columns. The isolated results establish admission and refund behavior. The latency from loopback transport and the incomplete billing fixture cannot serve as a hosted release baseline.

### Matched staging control

João approved a matched staging comparison for the missing production measurements. The comparison runs the qualified DO+D1 Worker in Miniflare and PostgreSQL 17.6 on the same host, with both measured from HTTP request submission through response parsing. Each lane runs the same workload against 16 synthetic accounts, with 16 warm-up cycles and 64 measured cycles at eight requests per second. The second round reverses lane order. Each cycle races two identical requests per operation for admission, grant, refund and clawback.

The PostgreSQL control restores only the public schema from a verified archive into a network-disabled disposable container. It verifies the Auth, profiles, ledger and reservation tables are empty before seeding synthetic accounts. Admission, purchased-credit grants and refund observation use the restored routines. The adapter models Stripe duplicate receipts with a transaction-scoped reference claim. For clawback, it pins the original synthetic grant and wraps the restored purchased-first routine with the trusted-credit flag scoped to that transaction. The restored routine failed the profile guard without that flag, and the production catalog lacks the transaction-derived RPC. Loopback HTTP measures the synthetic finance handlers, including their database requests. The deployed measurements above cover the hosted Worker and production gateway.

Reproduce the current three-way comparison with `node --import tsx scripts/cloudflare-exit/qualification/staging-comparison.mjs <verified-dump.gz>` from the repository root with the pinned PostgreSQL image already available locally.

The two rounds completed 2,048 measured requests across both lanes, with 128 samples per operation, lane and round, and a maximum cycle launch delay under 3.2 ms. The DO SQLite ledger and its D1 projection matched exactly. PostgreSQL counts confirmed 80 grants, admissions, refunds and clawbacks per round including warm-up, with 80 distinct refunded reservations. Every synthetic account finished at its initial balance and no batch slots were left in use.

| Operation | Round 1 DO+D1 | Round 1 PostgreSQL | Round 2 DO+D1 | Round 2 PostgreSQL |
| --------- | ------------: | -----------------: | ------------: | -----------------: |
| Admit     |      6.222 ms |           5.487 ms |      4.708 ms |           4.873 ms |
| Grant     |      6.093 ms |           6.618 ms |      4.547 ms |           5.465 ms |
| Refund    |      6.057 ms |           4.568 ms |      4.085 ms |           3.872 ms |
| Clawback  |      5.920 ms |           5.239 ms |      4.466 ms |           4.323 ms |

Admission, grants and clawbacks met the 20% p95 threshold in both rounds. Refund p95 was **32.6% above** PostgreSQL in round 1 and **5.5% above** in round 2. The architecture gate remains open because the first refund round exceeded the limit. The separate hosted qualification remains evidence for load, CPU, data integrity and password migration.

A local candidate used direct Durable Object RPC to avoid duplicate HTTP body parsing. It passed six Workerd tests and all ledger assertions in the same two-round staging workload. Its refund p95 was 4.947 ms against 6.302 ms in round 1, and 28.632 ms against 5.178 ms in round 2. All four operations exceeded their limits in round 2. The result did not establish a repeatable latency improvement. The first hosted run used the HTTP forwarding path. [Cloudflare Durable Object RPC](https://developers.cloudflare.com/durable-objects/api/stub/)

### Hosted D1-only qualification

Worker version `6a7ff8e7-354d-48ce-b650-ff1f113d26c1` ran the same fixture on 2026-12-04 from 02:46:08.941 to 03:16:08.941 UTC. It completed 14,400 financial calls at eight per second against 64 synthetic accounts. All 7,264 expected ledger entries and final balances matched. All 12 legacy logins upgraded to scrypt, and all 12 scrypt logins preserved the imported UUID.

| Operation | Client p95 | Sampled CPU p95 | Sampled CPU maximum |
| --------- | ---------: | --------------: | ------------------: |
| Admit     |  80.479 ms |            2 ms |                6 ms |
| Grant     |  80.014 ms |            2 ms |                4 ms |
| Refund    |  80.315 ms |            2 ms |                4 ms |
| Clawback  |   82.07 ms |            2 ms |                5 ms |

Workers Observability returned 2,816 financial invocation samples for the run window and zero at or above 10 ms. D1 reported 131,186 reads, 32,400 writes and 2,179,072 added bytes. The finance-only forecast at 9,980 calls per month is 90,920 reads, 22,455 writes and 18,122,616 added bytes after 12 months. Hosted wall times from the separate DO+D1 run are context. The staggered matched staging control below supplies the baseline for the latency gate.

### Hosted D1-only rollback check

An isolated D1 database containing the 31,333-user synthetic Auth fixture ran the D1-only finance adapter with a trigger that aborted batch allocation for one test user. Eight concurrent admissions for that user failed and left the balance, batch count and ledger unchanged. Eight competing admissions for a second user produced one accepted job and seven insufficient-credit responses. Eight refund requests produced one credit refund and seven replays, restoring the original balance and clearing the batch counter. An independent D1 query confirmed exactly two seeds, one admission and one settlement, with both users at their starting balances.

### Three-way staging comparison

The comparison on commit `256c2373` ran DO+D1, D1-only and restored PostgreSQL in rotating order. All 4,608 measured requests, plus warm-up, passed the exact ledger, replay, final balance and batch slot assertions. Each operation had 128 measured calls per lane and round. The largest launch delay was 8.447 ms. Values below are candidate p95 divided by matched PostgreSQL p95. The gate allows up to 1.20×.

| Operation | DO+D1 round 1 / 2 / 3 | D1-only round 1 / 2 / 3 |
| --------- | --------------------: | ----------------------: |
| Admit     | 0.392 / 1.240 / 1.038 |   2.227 / 1.305 / 1.118 |
| Grant     | 0.324 / 1.002 / 0.875 |   1.951 / 1.114 / 0.953 |
| Refund    | 0.436 / 1.404 / 0.901 |   2.150 / 1.484 / 1.078 |
| Clawback  | 0.419 / 1.198 / 0.826 |   2.046 / 1.321 / 1.164 |

DO+D1 missed admission and refund p95 in round 2. D1-only missed every operation in round 1 and three operations in round 2. Both passed round 3. The run verified financial behavior for the workload and did not clear the architecture gate.

A settlement candidate combined the reservation and owner-balance lookups. It passed the Workerd race tests and the three-way ledger checks, but its refund p95 ratios were 0.237×, 4.881× and 1.242×. The candidate was kept out of the branch.

The staggered follow-up ran all three backends in the same 64-second measurement windows. Each local lane offered eight calls per second, with cycle starts separated by 300 ms. No measured cycle exceeded 27 ms. All 4,608 measured calls passed the same parity assertions. DO+D1 exceeded the threshold for admission in round 2 (1.275×) and refund and clawback in round 3 (1.296× and 1.211×). D1-only exceeded it for admission in every round and for grants, refunds and clawbacks in rounds 2 and 3. These matched windows reduce drift between backends, and the latency gate remains open.

The same staggered test with direct Durable Object RPC passed the 1.20× threshold for all four operations in all three rounds. All 4,608 requests passed the exact ledger and replay checks. The largest cycle took 14.993 ms. The change passes validated request data to the Durable Object without a second HTTP body parse.

| Operation | Direct RPC round 1 / 2 / 3 | D1-only round 1 / 2 / 3 |
| --------- | -------------------------: | ----------------------: |
| Admit     |      1.017 / 0.932 / 1.134 |   1.344 / 1.214 / 1.517 |
| Grant     |      0.838 / 0.854 / 0.943 |   1.086 / 1.138 / 1.281 |
| Refund    |      0.864 / 0.964 / 0.979 |   1.314 / 1.319 / 1.219 |
| Clawback  |      0.782 / 0.876 / 1.180 |   1.163 / 1.282 / 1.171 |

### Hosted direct Durable Object RPC qualification

Worker version `9bb23c77-0683-4fe0-8fa9-6111ea260884` completed 14,400 financial calls in 1,800.003 seconds at eight per second, from 03:17:03.274 to 03:47:03.277 UTC on December 4. Every expected operation, ID and balance matched the authoritative ledger and D1 projection. An independent D1 query confirmed 1,800 entries per operation, 64 seeds and final balances of 192 subscription credits and 1,536 purchased credits across the 64 users. The outbox drained with zero pending entries. Twelve bcrypt logins upgraded to scrypt and all twelve follow-up logins preserved their imported UUIDs.

| Operation | Client p95 | CPU log samples | Sampled CPU p95 | Sampled CPU maximum |
| --------- | ---------: | --------------: | --------------: | ------------------: |
| Admit     |  66.498 ms |              30 |            3 ms |                4 ms |
| Grant     |  65.933 ms |              30 |            2 ms |                5 ms |
| Refund    |   65.91 ms |              18 |            3 ms |                3 ms |
| Clawback  |  65.385 ms |              28 |            1 ms |                2 ms |

Workers GraphQL Analytics reported zero errors across an estimated 14,423 Worker invocations for the exact window, with 0.703 ms CPU p95 and 0.964 ms p99 across the Worker. Workers Observability also recorded 107 Durable Object RPC samples at 2 ms CPU p95 and 658 alarm samples at 3 ms p95. Both groups peaked at 6 ms. All 24 Auth logins had 191 ms combined CPU p95 and 246 ms maximum, within the default 30-second Workers Paid limit. [Workers Analytics query](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

The repeat measured 14,400 D1 projection writes, 2,789,376 bytes of D1 growth, and 3,600,384 bytes of DO SQLite. The 12-month finance-only projection adds 9,980 D1 writes per month and roughly 23 MB to the starting database. The broader 12-month model above uses 15.3% of the target database limit and 30.5% and 33.2% of the account's included reads and writes, respectively. Phase 3 must verify amplification on the converted schema.

**Architecture sign-off (migration engineering): Option A, SQLite Durable Objects with direct RPC for branching financial writes and D1 for relational projections.** The matched local staging runs establish latency parity for the four fixture operations. The hosted run establishes throughput, ordinary CPU headroom and correctness for the qualification slice. The Phase 3 release work still needs production contract parity, full provider circuit behavior, and staged deployment and recovery.
