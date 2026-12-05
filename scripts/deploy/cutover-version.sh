#!/bin/bash
# Builds and UPLOADS (does not deploy) the Cloudflare-authority Worker version for the
# production cutover. Run it after the Supabase-authority deploy, from the same commit.
#
#   scripts/deploy/cutover-version.sh
#
# The version carries WRITE_AUTHORITY=cloudflare, CREDIT_AUTHORITY_NAME and every
# *_ON_D1 / *_ON_DO flag of the preview config (the cutover flag set, guarded by
# tests/unit/deploy/cloudflare-exit-flags.unit.spec.ts), and a build with the native session
# bridge on. It takes no traffic until `wrangler versions deploy` (runbook, phase-6 PRD).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$(dirname "$SCRIPT_DIR")")"
source "$SCRIPT_DIR/common.sh"

cleanup() {
    local exit_code=$?
    rm -f "${PROJECT_ROOT:?}/.env.api.prod" "${PROJECT_ROOT:?}/.env.client.prod" "${PROJECT_ROOT:?}/.env.local"
    exit $exit_code
}
trap cleanup EXIT

cd "$PROJECT_ROOT"
[[ -z "$(git status --porcelain)" ]] || log_error "Working tree is not clean. Commit before building the cutover version."
grep -q '"WRITE_AUTHORITY": "supabase"' wrangler.json || log_error "wrangler.json must still be the Supabase-authority config."

source "$SCRIPT_DIR/steps/00-fetch-secrets.sh" && step_fetch_secrets
source "$PROJECT_ROOT/scripts/load-env.sh" --prod
source "$SCRIPT_DIR/steps/01-preflight.sh"
_check_cutover_config

# Build-time flags: without the bridge a legacy Supabase session cannot refresh after promotion.
export NEXT_PUBLIC_ENABLE_NATIVE_SESSION_BRIDGE=true
export NEXT_PUBLIC_ENABLE_NATIVE_OAUTH=true
source "$SCRIPT_DIR/steps/02-build.sh" && step_build

log_info "Populating incremental cache..."
npx tsx scripts/deploy/populate-r2-cache.ts

vars=(--var WRITE_AUTHORITY:cloudflare --var CREDIT_AUTHORITY_NAME:production-billing)
while IFS= read -r flag; do
    vars+=(--var "$flag:1")
done < <(jq -r '.vars | keys[] | select(test("_ON_(D1|DO)$"))' scripts/cloudflare-exit/preview/wrangler.json)
[[ ${#vars[@]} -gt 40 ]] || log_error "Cutover flag set looks incomplete (${#vars[@]} vars)."

log_info "Uploading cutover version (no traffic)..."
OPEN_NEXT_DEPLOY=true npx wrangler versions upload "${vars[@]}" \
    --tag cutover --message "Cloudflare write authority ($(git rev-parse --short HEAD))"
log_success "Cutover version uploaded. Deploy it with: npx wrangler versions deploy <version-id>@100"
