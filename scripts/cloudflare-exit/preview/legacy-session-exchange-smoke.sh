#!/usr/bin/env bash
# Runs legacy-session-exchange-smoke.mjs with the shortest possible SUPABASE_JWT_SECRET window on the
# preview Worker: put -> smoke -> delete, and the delete runs even when the smoke fails or is killed.
# Usage: legacy-session-exchange-smoke.sh SECRET_FILE   (SECRET_FILE: random secret, mode 0600)
set -uo pipefail
secret_file="${1:?Pass the 0600 file that holds the synthetic JWT secret}"
here="$(cd "$(dirname "$0")" && pwd)"
config="$here/wrangler.json"
: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID}"

# Prepare before the window opens, so only the secret put and the smoke itself are inside it.
npx wrangler d1 execute APP_DB --remote -c "$config" --command 'SELECT 1' >/dev/null || exit 1

started=0
cleanup() {
  npx wrangler secret delete SUPABASE_JWT_SECRET -c "$config" >/dev/null 2>&1
  echo "SUPABASE_JWT_SECRET window: $((SECONDS - started))s (deleted)"
}
trap cleanup EXIT INT TERM
started=$SECONDS
npx wrangler secret put SUPABASE_JWT_SECRET -c "$config" <"$secret_file" >/dev/null || exit 1
SUPABASE_JWT_SECRET_FILE="$secret_file" node "$here/legacy-session-exchange-smoke.mjs"
