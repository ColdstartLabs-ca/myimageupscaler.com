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

GoTrue's authorization endpoint returned a Google authorization-code redirect. The exact Web client matched the production public client ID, and the callback matched the project's Supabase OAuth callback. This verifies which Web client is active without exchanging a code or exposing the redirect state. Google Cloud console access is still needed to confirm secret provenance and register the additional callback.

The GoTrue JWKS endpoint responded HTTP 200 with zero public keys. This supports the legacy symmetric HS256 configuration. Active signing-key status from the Management API or the algorithm of a real authenticated session JWT is still needed as direct confirmation. The probe neither minted a token nor exposed credentials. [Supabase signing-key discovery](https://supabase.com/docs/guides/auth/signing-keys)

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

The initial 12-month planning estimate is **1.53 GB in the target** and **7.63 billion rows read and 16.59 million rows written per month across the account**. The December 4 PostgreSQL counters covered about 384 days and averaged 1.715 billion returned plus fetched tuples and 344,553 inserted, updated or deleted tuples per 30 days. The estimate applies 2× workload growth, 2× read amplification, and 19 writes per changed row (one row plus the highest observed PostgreSQL index count of 18). It adds existing D1 account usage. The space estimate applies 2× growth and 2× storage overhead to the full PostgreSQL database and adds the separate rehashed Auth estimate. PostgreSQL tuple counts and index definitions are proxies. A converted schema and target-runtime usage are needed to verify query-specific amplification and capacity.

Cloudflare account GraphQL reported 80,315 invocations, 69 errors, p95 CPU of 816.226 ms and p95 wall time of 2,097.015 ms for `myimageupscaler` between December 1 and December 4 at 01:19 UTC. This covers the whole Worker. Cloudflare CLI OAuth also grants access to route-level Workers Observability telemetry. [Workers analytics query](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/)

Workers Observability exact-method/path filters returned these production invocation samples for the three days ending December 4 around 01:47 UTC. The full routes include dependencies outside the qualification fixture. The refund sample is a single invocation.

| Production route                     | Invocations |  Wall p95 |  CPU p95 |
| ------------------------------------ | ----------: | --------: | -------: |
| `POST /api/upscale`                  |         204 | 12,256 ms | 1,397 ms |
| `POST /api/webhooks/stripe`          |          16 |  4,761 ms | 1,222 ms |
| `POST /api/cron/upscale-tail-refund` |           1 |    731 ms |   377 ms |

The 30 days ending December 4 at 01:20 UTC had a peak of **4 persisted transitions in one second** and **69 in one aligned 30-minute bucket** across reservation creations, reservation refunds, credit ledger inserts and webhook receipts. This conservative sum includes overlapping effects of a single request. Failed, rejected and read-only invocations are outside the measure. It sets the initial qualification load at eight offered financial operations per second.

| Persisted event             | 30-day count | Highest aligned 30-minute count | Highest one-second count |
| --------------------------- | -----------: | ------------------------------: | -----------------------: |
| Reservation creation        |        1,971 |                              34 |                        1 |
| Reservation refund          |           73 |                               3 |                        2 |
| Credit transaction creation |        2,862 |                              35 |                        2 |
| Webhook receipt             |           84 |                               6 |                        3 |
| Combined                    |        4,990 |                              69 |                        4 |
