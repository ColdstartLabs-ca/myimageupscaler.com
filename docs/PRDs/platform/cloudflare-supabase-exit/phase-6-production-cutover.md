# Phase 6: Production Cutover Tooling and Run

Owner go: João, 2026-12-05 ("validate the preview … then if all good, proceed with the production migration to CF. Once done, also validate again."). Supabase stays running as the rollback path. Retirement (AC-10) needs a separate go.

## Facts (verified 2026-12-05)

- Production Supabase: PostgreSQL 17.6, `wal_level=logical`, `max_replication_slots=5`, 0 slots in use, role `postgres` has `rolreplication`.
- Supabase signs user JWTs with the legacy HS256 secret (JWKS is empty). `SUPABASE_JWT_SECRET` is not in Secret Manager; João copies it at cutover.
- Backup: `backups/backup_2026-12-04_18-08-37.{data,schema}.sql.gz` (main checkout), `gzip -t` passes.
- The production Worker (`wrangler.json`) has the `CUTOVER_CONTROL` and `CREDIT_AUTHORITY` Durable Objects but no `APP_DB` D1 binding and no import endpoints. All import routes exist only as `/__preview/*` in `scripts/cloudflare-exit/preview/worker.mjs`.
- Native Google secret: Secret Manager `miu-native-google-client-secret`.

## Gaps and lanes

| Lane                             | Deliverable                                                                                                                                                                                                                                                                                                                  | Proof                                                                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Operator import               | Authenticated `POST /__operator/import` and `GET /__operator/import?source=` in `server/cloudflare/cutover-operator.mjs` (Bearer `CUTOVER_OPERATOR_TOKEN`, 404 unless set), applying every replication source and the auth snapshot to `APP_DB` and `CREDIT_AUTHORITY`. The preview routes delegate to the same handlers.    | Miniflare tests: auth 401/404, apply/replay per source, checkpoint read.                                                                           |
| B. Production handoff driver     | `scripts/cloudflare-exit/production-handoff.mjs`: one wal2json slot with an exported snapshot, snapshot read of all sources, chunked batches posted to lane A's endpoint with retry and resume from stored checkpoints, delta drain until `--until-lsn`/fence, reconciliation report (counts and balances, aggregates only). | Full local rehearsal: the real backup restored into an isolated container, the production Worker under `wrangler dev` with local D1, 0 mismatches. |
| C. Production config and runbook | `wrangler.json` D1 binding and vars (flags), Tail Worker config, `scripts/deploy/steps/05-secrets.sh` and `06-verify.sh` for the new secrets and D1/DO checks, and the step-by-step runbook below.                                                                                                                           | `yarn verify`, deploy-script unit tests.                                                                                                           |

Interface between A and B: `POST /__operator/import` with body `{ "source": "<source>", "batch": { "previousPosition", "position", "changes", "chunk", "chunks" } }` returns `{ "result": "applied" | "replayed" }`; mismatch returns 409. `GET /__operator/import?source=<source>` returns `{ "position": "<checkpoint or null>" }`. Sources: `public.account_state`, `public.credit_balances`, `public.credit_state`, `public.webhook_events`, `auth.sessions.revocations`, `auth.refresh_tokens`, `auth.users.blocks`, plus `auth.snapshot` (users and identities, one-shot).

## Runbook (filled in by lane C, executed by the lead)

1. Verified backup (done above).
2. Create production D1, apply all `d1/migrations` with `wrangler d1 execute --file`.
3. Set secrets on `myimageupscaler`: `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_SECRET`, `CUTOVER_OPERATOR_TOKEN`, `SUPABASE_JWT_SECRET`.
4. Deploy the branch with `WRITE_AUTHORITY=supabase` (AC-3). Verify health and zero regression.
5. Create the slot, import the snapshot, drain deltas (lane B).
6. Fence, final drain, reconcile 0 mismatches, promote to Cloudflare.
7. Post-cutover validation (sign-in, upscale, checkout webhook, gallery, crons). Rollback: `cutover-rollback.mjs --origin https://myimageupscaler.com`.
