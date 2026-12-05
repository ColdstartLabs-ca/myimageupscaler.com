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

## Production configuration (lane C, verified 2026-12-05)

**Pre-cutover state, committed in `wrangler.json`.** Supabase stays the write authority (AC-3). The new code ships with every D1/DO writer off:

| Setting                                                 | Pre-cutover                           | After promotion                                            |
| ------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------- |
| `WRITE_AUTHORITY`                                       | `supabase`                            | `cloudflare` (version var)                                 |
| `CUTOVER_WRITE_LEASES`                                  | `1` (needed so the fence can drain)   | `1`                                                        |
| every `*_ON_D1` / `*_ON_DO` (42 flags, preview file)    | absent (a flag on writes to empty D1) | `1` (version vars from `preview/wrangler.json`)            |
| `CREDIT_AUTHORITY_NAME`                                 | absent (it moves 7 writer groups)     | `production-billing`                                       |
| `CUTOVER_IMPORT_AUTHORITY_NAME`                         | `production-billing` (import only)    | unchanged, same DO instance name                           |
| build `NEXT_PUBLIC_ENABLE_NATIVE_SESSION_BRIDGE/_OAUTH` | unset                                 | `true` (second build, `scripts/deploy/cutover-version.sh`) |
| `CutoverControl` DO state `application`                 | `supabase`, epoch 1, open             | `cloudflare`, epoch 2, open (set by `recover-forward`)     |

`CREDIT_AUTHORITY_NAME` is set only by the cutover version, so it takes effect when that version is deployed in step 11 (writes are still fenced) and the control reopens in step 12. Before that, the import reads `CUTOVER_IMPORT_AUTHORITY_NAME` (lane A, `cutover-import.mjs`) and no writer touches the CreditAuthority.

Why a second version and a second build: the flags are Worker vars, so one `wrangler versions upload` carries them without touching the live version. The two `NEXT_PUBLIC_*` flags are inlined at build time, so the Cloudflare version needs its own build. `cutover-version.sh` builds it and uploads it with no traffic. Promotion fences, drains, reconciles, deploys that version at 100% and then activates the control state.

After promotion, commit the same flag set into `wrangler.json` and the two build flags into the `myimageupscaler-client-prod` secret (step 12). A later `yarn deploy` would otherwise restore the Supabase flags. `01-preflight.sh` (`_check_cutover_config`) blocks a config that mixes the two states, and blocks a placeholder D1 id.

**Other bindings.**

- D1: `APP_DB` (`myimageupscaler-app`, `d1/migrations`) and `CUTOVER_INBOX` (`myimageupscaler-cutover-inbox`, `d1/inbox-migrations`). The inbox is required: with `CUTOVER_WRITE_LEASES=1` the Stripe webhook fails closed without it. The ids in `wrangler.json` are `REPLACE_WITH_*_ID` until step 2.
- R2: no new binding. The app reaches `miu-private` and `miu-public` through S3 presigning with `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (`server/services/r2-storage.service.ts`). Nothing reads `PREVIEW_R2` outside the preview fixture Worker.
- Crons: none on the main Worker. The 11 production schedules stay on `myimageupscaler-cron` (`workers/cron/wrangler.toml`), which already covers the three preview schedules (`provider-health`, `database-retention`, `quota-guard`). Write crons return 503 while fenced and succeed on the next tick.
- Tail Worker `myimageupscaler-refund-tail`: exists (last deployment 2026-12-03, secret `CRON_SECRET` set), `workers/upscale-refund-tail/wrangler.toml` needs no change. `03-deploy.sh` redeploys it before the main Worker: `npx wrangler deploy --config workers/upscale-refund-tail/wrangler.toml`.
- Token scope: the production API token cannot use D1. Every D1 command runs as `env -u CLOUDFLARE_API_TOKEN` (Wrangler OAuth, scope `d1:write`, verified).
- The live Worker has no `CutoverControl` or `CreditAuthority` binding yet (checked through the Workers settings API). The first branch deploy applies migrations `v3` and `v4`. This must be a `wrangler deploy` (step 5), because `versions upload` cannot apply Durable Object migrations.

## Runbook (filled in by lane C, executed by the lead)

Shell setup for every step (new terminal each time is fine):

```bash
export PATH=$HOME/.nvm/versions/node/v22.22.0/bin:$PATH
cd /home/joao/projects/myimageupscaler.com/.worktrees/cloudflare-supabase-exit
export CLOUDFLARE_ACCOUNT_ID=c5dbf25d94692c78b79a8403959f8e54
export ORIGIN=https://myimageupscaler.com
export TOKEN_FILE=$HOME/.config/miu-cutover/operator-token
d1() { env -u CLOUDFLARE_API_TOKEN npx wrangler "$@"; }     # D1 needs the OAuth session
op() { curl -fsS -X POST "$ORIGIN/__operator/cutover" -H "Authorization: Bearer $(cat "$TOKEN_FILE")" -H 'content-type: application/json' --data "$1"; }
```

### Go / no-go gates

| Gate | Before step | Must hold                                                                                                                                                                      |
| ---- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G0   | 1           | João's go. `yarn db:backup`, `yarn db:backups` and `gzip -t` pass on the new archives. Isolated restore, Auth export and R2 manifest checks pass. Paths recorded.              |
| G1   | 6           | `yarn deploy` finished with `06-verify.sh` green. `op '{"step":"status"}'` shows `authority: supabase`, `epoch: 1`, `fenced: false`. Error rate and p95 match the 24 h before. |
| G2   | 7           | Cutover version uploaded with tag `cutover`, not deployed. Preview rehearsal of the same commit is green.                                                                      |
| G3   | 9           | Slot exists, snapshot imported, deltas drain with lag under 60 s, two consecutive reconcile reports with 0 mismatches. Low-traffic window open (below).                        |
| G4   | 11          | Fenced, `unsettled == 0`, final drain at the fence LSN, async jobs adopted, reconcile 0 mismatches, cutover version uploaded. Any miss: roll back (step 13).                   |
| G5   | 12          | Post-promotion checks pass within 10 minutes. Any miss before the first Cloudflare write: roll back. After it: fix forward.                                                    |

**Low-traffic window.** Pick the quietest 2 hours of the last 4 weeks (GA4 hourly users; the zone analytics scope is missing from the production token, so unverified here). Keep the fenced period under 5 minutes: reads and sign-in keep working, writes answer 503 `WRITES_PAUSED` with `retry-after: 3`, and Stripe events queue in the inbox. Do steps 1 to 9 earlier, in any hours. Steps 10 to 12 run inside the window.

### 1. Backup (G0)

```bash
yarn db:backup && yarn db:backups && for f in $(ls -t backups/*.gz | head -2); do gzip -t "$f" && echo "ok $f"; done
```

### 2. Create both D1 databases and record the ids

```bash
d1 d1 create myimageupscaler-app
d1 d1 create myimageupscaler-cutover-inbox
APP_ID=$(d1 d1 info myimageupscaler-app --json | jq -r .uuid)
INBOX_ID=$(d1 d1 info myimageupscaler-cutover-inbox --json | jq -r .uuid)
jq --arg a "$APP_ID" --arg b "$INBOX_ID" '(.d1_databases[] | select(.binding=="APP_DB").database_id)=$a | (.d1_databases[] | select(.binding=="CUTOVER_INBOX").database_id)=$b' wrangler.json > /tmp/wrangler.json.new && mv /tmp/wrangler.json.new wrangler.json
npx prettier --write wrangler.json
git add wrangler.json && git commit -m "chore(cutover): production D1 database ids"
```

Check: `grep REPLACE_WITH wrangler.json` prints nothing.

### 3. Apply D1 migrations (idempotent)

`wrangler d1 migrations apply` records each file in `d1_migrations`, so a rerun applies nothing (verified locally: 57 + 1 files applied, rerun printed "No migrations to apply"). `yarn deploy` repeats this step.

```bash
d1 d1 migrations apply APP_DB --remote --config wrangler.json </dev/null
d1 d1 migrations apply CUTOVER_INBOX --remote --config wrangler.json </dev/null
d1 d1 migrations list APP_DB --remote --config wrangler.json </dev/null     # expect: none pending
```

### 4. Worker secrets (no value is printed)

`FREE_CREDIT_GRANT_SALT` is new and random. A salt change only affects free-grant duplicate matching for later signups. `GOOGLE_CLIENT_SECRET` is the second secret on the existing Web client (Secret Manager `miu-native-google-client-secret`). `SUPABASE_JWT_SECRET` is the legacy HS256 secret that João copies from Supabase (Project Settings, API).

```bash
umask 077; mkdir -p ~/.config/miu-cutover
[ -s "$TOKEN_FILE" ] || openssl rand -hex 32 > "$TOKEN_FILE"
put() { npx wrangler secret put "$1" --name myimageupscaler; }
openssl rand -hex 32 | put BETTER_AUTH_SECRET
openssl rand -hex 32 | put FREE_CREDIT_GRANT_SALT
put CUTOVER_OPERATOR_TOKEN < "$TOKEN_FILE"
gcloud secrets versions access latest --secret=miu-native-google-client-secret --project=myimageupscaler-auth --account=myimageupscaler@myimageupscaler-auth.iam.gserviceaccount.com | put GOOGLE_CLIENT_SECRET
read -rs "J?Paste the Supabase legacy JWT secret: " && printf %s "$J" | put SUPABASE_JWT_SECRET; unset J
npx wrangler secret list --name myimageupscaler | grep -o '"name": *"[^"]*"' | grep -E 'BETTER_AUTH|FREE_CREDIT|CUTOVER_OPERATOR|GOOGLE_CLIENT_SECRET|SUPABASE_JWT'   # 5 names
```

Each `secret put` creates a Worker version of the code that is already live (still the old master code), so it is safe. Do this before step 5. Keep a copy of `BETTER_AUTH_SECRET` and `FREE_CREDIT_GRANT_SALT` in Secret Manager only with João's go (fetch `myimageupscaler-api-prod`, append, add version).

### 5. Deploy the branch with Supabase authority (AC-3)

Record the live version first (rollback target), then deploy. `yarn deploy` runs the backup gate, Supabase migrations, D1 migrations, tests, `yarn verify`, build, the Tail Worker, the main Worker (`wrangler deploy`, which applies DO migrations `v3` and `v4`), the cron Worker, secrets, and `06-verify.sh`. The tree must be clean and committed.

```bash
npx wrangler deployments list --name myimageupscaler | grep -m1 'Version(s)'    # write the id down: PRE_VERSION
yarn deploy
```

`06-verify.sh` now checks: `/api/health` 200, both D1 bindings answer, `POST /__operator/cutover` without a token returns 401 (404 means the token secret is missing), and with `CUTOVER_OPERATOR_TOKEN` exported the control is not fenced. To run the authenticated check, `export CUTOVER_OPERATOR_TOKEN=$(cat $TOKEN_FILE)` first.

### 6. Verify zero regression (G1)

```bash
curl -s $ORIGIN/api/health | jq '{status, backend: .checks.database.backend}'   # healthy, backend null (Supabase)
op '{"step":"status"}'                                                          # supabase, epoch 1, fenced false
curl -s -o /dev/null -w '%{http_code}\n' -X POST $ORIGIN/__operator/cutover --data '{"step":"status"}'   # 401
```

Then by hand: sign in with an existing Google account, load the dashboard, run one upscale, open the gallery. Watch `npx wrangler tail myimageupscaler --status error` for 15 minutes. A Stripe test of checkout is covered by the verify smoke tests.

### 7. Build and upload the Cloudflare-authority version (G2)

Run from the same commit as step 5. Takes about 10 minutes. It uploads with no traffic.

```bash
scripts/deploy/cutover-version.sh
npx wrangler versions list --name myimageupscaler | grep -B1 -A6 'Tag:.*cutover'    # write the id down: CF_VERSION
```

### 8. Lane B: slot, snapshot, import (starts the clock on WAL retention)

The driver prints aggregates only. `--pg` names an environment variable, never the URL. Build the connection URL and an `h` wrapper without printing secrets. The wrapper drops `CLOUDFLARE_API_TOKEN` because `reconcile` reads D1 through `wrangler d1 execute APP_DB --remote --json`, which needs the OAuth session:

```bash
SM() { gcloud secrets versions access latest --secret="$1" --project=myimageupscaler-auth --account=myimageupscaler@myimageupscaler-auth.iam.gserviceaccount.com; }
API=$(SM myimageupscaler-api-prod); CLI=$(SM myimageupscaler-client-prod)
REF=$(sed -n 's#^NEXT_PUBLIC_SUPABASE_URL="\?https://\([a-z0-9]*\)\.supabase\.co.*#\1#p' <<<"$CLI")
REG=$(sed -n 's/^SUPABASE_DB_REGION=//p' <<<"$API" | tr -d '"')
PW=$(sed -n 's/^SUPABASE_DB_PASSWORD=//p' <<<"$API" | tr -d '"' | node -e 'process.stdout.write(encodeURIComponent(require("fs").readFileSync(0,"utf8").trim()))')
export MIU_PG_URL="postgresql://postgres.$REF:$PW@aws-0-$REG.pooler.supabase.com:5432/postgres?sslmode=no-verify"; unset API CLI PW
# Driver exit codes: 0 clean, 1 mismatch or pending transaction, 2 report unreadable, 3 checkpoint conflict (stop; never skip).
h() { env -u CLOUDFLARE_API_TOKEN node scripts/cloudflare-exit/production-handoff.mjs "$@" --pg MIU_PG_URL --origin $ORIGIN --token-file $TOKEN_FILE; }
```

The session pooler (port 5432) is the IPv4 route the backups use. If `slot` fails with a replication error, use the direct host `db.$REF.supabase.co:5432` (IPv6) or run from the laptop. The transaction pooler (6543) cannot work.

Terminal A creates the slot and holds the exported snapshot. Leave it running until `snapshot` reports every source complete, then press Ctrl-C. It prints `consistentPoint` and `snapshotName`: write both down.

```bash
h slot
```

Terminal B (same exports):

```bash
h snapshot --snapshot-name <snapshotName> --consistent-point <consistentPoint>
# a killed run resumes from the stored checkpoints with the same --snapshot-name
h drain --consistent-point <consistentPoint>     # then repeat every 5 minutes until the window (G3: lag under 60 s)
```

The slot holds WAL on Supabase until the drain advances it. Do not leave it idle for more than a few hours: watch Supabase disk usage.

### 9. Pre-window reconcile (G3)

All tables replicate before the window: the snapshot loads every account, finance, email, blog and experiment table through the WAL source `public.account_state` (36 tables) and `public.credit_state` (credit_transactions, processing_credit_reservations, auto_top_up_attempts). The window only drains the tail.

```bash
h drain --consistent-point <consistentPoint>
h reconcile          # exit 0 and "mismatches": 0; run it twice in a row
```

Exit code 1 means a mismatch or pending transaction, exit 2 means the report could not be read. Fix before the window. `reconcile` compares row counts per table plus the credit balance digest.

### 10. Fence (inside the window)

```bash
op '{"step":"status"}' | jq '{authority, epoch, fenced, unsettled}'      # note epoch E (1)
op '{"step":"begin"}'  | jq .                                            # fences epoch E, records the decision
until [ "$(op '{"step":"status"}' | jq .unsettled)" = 0 ]; do sleep 2; done   # abort after 60 s: step 13
```

Writes now answer 503. Do not run `recover-forward` while `unsettled > 0`: it settles open leases as committed.

### 11. Final handoff, load the version (G4)

One command runs the whole final handoff and stops at the first failing step. R2 HEAD needs `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `CLOUDFLARE_ACCOUNT_ID` in the environment (use `--skip-r2` only with João's say-so).

```bash
h final --consistent-point <consistentPoint>
```

Steps, in this order:

1. `authSnapshot`: reposts `auth.snapshot` with `refresh`. New signups, changed passwords and emails, and linked identities reach D1. A user that was deleted and re-created with the same email or identity replaces its stale row.
2. The fence LSN is read after step 1. The drain therefore covers every auth change the refresh missed.
3. `drain` to that LSN. A hard delete (`auth.users.blocks`) also removes the native `user` row.
4. `adoptJobs`: every non-terminal async upscale moves into the CreditAuthority. Free a stranded sync reservation first if it throws "Refund stranded sync reservations first".
5. `reconcile`: exit 0 needs 0 mismatches, 0 pending transactions and 0 unfinished chunks.
6. `verifyPaying`: every paying account (profile, subscriptions, saved images, credit ledger, balances) matches, and every saved R2 object answers HEAD.

The output is `{failedStep, error, steps}` on failure (exit 1; 3 for a checkpoint conflict: stop, never skip). Keep the output file: it is the `PROOF` for step 12 and holds the fence LSN (`fenceLsn`).

Deploy the Cloudflare version. Writes stay paused because the version's authority differs from the control state:

```bash
npx wrangler versions deploy "$CF_VERSION@100" --yes --message "Cutover: Cloudflare write authority"
h final --consistent-point <consistentPoint>     # catch-up pass; the window since the first run is short, so it moves only a small tail
```

Residual risk of the few fenced minutes: Supabase Auth is not behind the control. A browser can refresh its Supabase token or a person can sign up directly against `supabase.co` after the last `final` and before `recover-forward`. Such a token is not carried over: that session signs in again, and a new signup repeats on Cloudflare. Keep that window under a minute: run `recover-forward` right after the second `final` is clean.

### 12. Promote and validate (G5)

`PROOF` names the reconcile report. The command settles nothing here (no open leases), sets authority `cloudflare`, advances the epoch to E+1 and reopens writes.

```bash
E=1                                                                       # epoch printed in step 10
PROOF="Reconciled 0 mismatches at fence LSN <fenceLsn from h final>, report <file>"        # at most 200 characters
op "{\"step\":\"recover-forward\",\"epoch\":$E,\"proof\":\"$PROOF\"}" | jq '{authority, epoch, fenced}'   # cloudflare, E+1, false
curl -s -X POST $ORIGIN/api/cron/recover-webhooks -H "x-cron-secret: $(gcloud secrets versions access latest --secret=myimageupscaler-api-prod --project=myimageupscaler-auth --account=myimageupscaler@myimageupscaler-auth.iam.gserviceaccount.com | sed -n 's/^CRON_SECRET=//p' | tr -d '"')" | jq .   # replays inbox events held while fenced
```

Validation (all within 10 minutes). Health, control state and crons:

```bash
curl -s $ORIGIN/api/health | jq '{status, backend: .checks.database.backend}'    # healthy, cloudflare
op '{"step":"status"}' | jq '{authority, epoch, fenced, unsettled, firstCloudflareWrite}'
CRON_SECRET=$(gcloud secrets versions access latest --secret=myimageupscaler-api-prod --project=myimageupscaler-auth --account=myimageupscaler@myimageupscaler-auth.iam.gserviceaccount.com | sed -n 's/^CRON_SECRET=//p' | tr -d '"')
for c in provider-health reconcile check-expirations database-retention quota-guard upscale-completion-health; do
  printf '%s ' $c; curl -s -o /dev/null -w '%{http_code}\n' -X POST $ORIGIN/api/cron/$c -H "x-cron-secret: $CRON_SECRET"
done                                                                       # all 200
```

By hand: sign in with a Supabase-era session (no prompt expected: unexpired JWT verifies locally, an expired one exchanges a refresh token); Google sign-in; one upscale (async, credit debit and result); checkout with a test card through Stripe webhook (one receipt, one grant); open the gallery and a saved image; `GET /api/health` reports `backend: cloudflare`. The loop above triggers each infrequent cron once. Record the first Cloudflare write: `op '{"step":"status"}' | jq .firstCloudflareWrite`. Compare latency and error rate with the Phase 1 baselines.

Then make the commit state match the live state.

```bash
jq --slurpfile p scripts/cloudflare-exit/preview/wrangler.json '.vars += ({WRITE_AUTHORITY:"cloudflare",CREDIT_AUTHORITY_NAME:"production-billing"} + ($p[0].vars | with_entries(select(.key | test("_ON_(D1|DO)$")))))' wrangler.json > /tmp/wrangler.json.new && mv /tmp/wrangler.json.new wrangler.json && npx prettier --write wrangler.json
git add wrangler.json && git commit -m "feat(cutover): Cloudflare is the write authority in wrangler.json"
```

With João's go, add `NEXT_PUBLIC_ENABLE_NATIVE_SESSION_BRIDGE=true` and `NEXT_PUBLIC_ENABLE_NATIVE_OAUTH=true` to the `myimageupscaler-client-prod` secret (fetch, append, add version). `_check_cutover_config` blocks any later `yarn deploy` that lacks them. Update `tests/unit/deploy/production-cutover-config.unit.spec.ts` only if it fails; it already accepts the post-cutover state.

### 13. Rollback

Decision table (the control state decides, not the operator):

| State                                        | Command                                                                                                                 | Result                                       |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Fenced or promoted, no Cloudflare write yet  | `node scripts/cloudflare-exit/cutover-rollback.mjs --origin $ORIGIN $TOKEN_FILE`                                        | fences, then reopens `supabase` at epoch E+1 |
| Interrupted run                              | rerun with `--epoch E` (the epoch the first run printed)                                                                | returns the recorded decision                |
| First Cloudflare write recorded or ambiguous | the same command stays fenced and answers `recover_forward`; fix forward, then `--resume-cloudflare "<verified proof>"` | no automatic return to Supabase (needs João) |

After the command reopens Supabase, put the Supabase-authority code back. The Cloudflare version cannot write against a `supabase` control state (its gate answers 503), so this must follow immediately:

```bash
npx wrangler versions deploy "$PRE_VERSION@100" --yes --message "Cutover rollback"    # PRE_VERSION from step 5, the Supabase-authority version of the branch
```

After the first Cloudflare write the slot is no longer needed: drop it once João confirms (`h drop-slot --yes`), or Supabase keeps accumulating WAL.

Held Stripe events replay through `recover-webhooks` (15-minute cron, or call it by hand with the cron secret). Drop the replication slot only after João confirms the rollback is final.
