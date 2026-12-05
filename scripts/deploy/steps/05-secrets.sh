#!/bin/bash

step_secrets() {
    log_step 5 "Uploading secrets"

    local worker="${WORKER_NAME:-myimageupscaler}"
    local skip_secrets="${SKIP_SECRETS:-false}"

    # Get existing secrets (only needed when skipping)
    local existing_secrets=""
    if [[ "$skip_secrets" == "true" ]]; then
        existing_secrets=$(npx wrangler secret list --name "$worker" 2>/dev/null | grep -oP '"name":\s*"\K[^"]+' || echo "")
    fi

    secret_exists() {
        echo "$existing_secrets" | grep -qx "$1"
    }

    upload_secret() {
        local name="$1"
        local value="${!name:-}"

        if [[ -z "$value" ]]; then
            return
        fi

        if [[ "$skip_secrets" == "true" ]] && secret_exists "$name"; then
            log_info "$name (skipped)"
        else
            echo "$value" | npx wrangler secret put "$name" --name "$worker" 2>/dev/null
            log_success "$name"
        fi
    }

    # Secrets from .env.api
    #
    # Server-side `process.env` is a RUNTIME lookup on the Worker: Next.js only inlines
    # NEXT_PUBLIC_* at build time, so anything server-only that is missing here resolves
    # to its zod default ('') in production and fails SILENTLY.
    # Guarded by tests/unit/deploy/worker-secret-allowlist.unit.spec.ts.
    # OpenNext cache purge (open-next.config.ts cachePurge) reads these names.
    local CACHE_PURGE_ZONE_ID="${CACHE_PURGE_ZONE_ID:-${CLOUDFLARE_ZONE_ID:-}}"
    local CACHE_PURGE_API_TOKEN="${CACHE_PURGE_API_TOKEN:-${CLOUDFLARE_API_TOKEN:-}}"
    # *_ON_D1 / *_ON_DO flags are Worker vars (wrangler.json at deploy, `--var` for the cutover
    # version). A secret with the same name makes the upload fail with "binding already in use".
    local secrets=(
        SUPABASE_SERVICE_ROLE_KEY
        BETTER_AUTH_SECRET
        CUTOVER_OPERATOR_TOKEN
        GOOGLE_CLIENT_SECRET
        FACEBOOK_CLIENT_SECRET
        AZURE_CLIENT_SECRET
        AZURE_TENANT_ID
        SUPABASE_JWT_SECRET
        FREE_CREDIT_GRANT_SALT
        STRIPE_SECRET_KEY
        STRIPE_WEBHOOK_SECRET
        STRIPE_ENGAGEMENT_DISCOUNT_COUPON_ID
        GEMINI_API_KEY
        OPENROUTER_API_KEY
        REPLICATE_API_TOKEN
        BASELIME_API_KEY
        CLOUDFLARE_ACCOUNT_ID
        CLOUDFLARE_API_TOKEN
        CLOUDFLARE_EMAIL_API_TOKEN
        R2_ACCESS_KEY_ID
        R2_SECRET_ACCESS_KEY
        GALLERY_EXPIRY_ENABLED
        EMAIL_FROM_ADDRESS
        PROVIDER_ALERT_EMAIL
        BREVO_API_KEY
        CRON_SECRET
        BLOG_API_KEY
        GA4_API_SECRET
        AMPLITUDE_SECRET_KEY
        INDEXNOW_KEY
        GSC_PRIVATE_KEY
        GSC_SERVICE_ACCOUNT_EMAIL
        GSC_SITE_URL
        OUTRANK_WEBHOOK_SECRET
        CACHE_PURGE_API_TOKEN
        CACHE_PURGE_ZONE_ID
    )

    for secret in "${secrets[@]}"; do
        upload_secret "$secret"
    done

    # Public vars needed server-side
    for var in NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY NEXT_PUBLIC_BASE_URL NEXT_PUBLIC_GOOGLE_CLIENT_ID NEXT_PUBLIC_FACEBOOK_CLIENT_ID NEXT_PUBLIC_AZURE_CLIENT_ID; do
        upload_secret "$var"
    done

    # Upload CRON_SECRET to the standalone cron Worker (separate from the Pages project)
    # Workers have their own secret store — wrangler pages secret put does NOT reach them
    local cron_toml="$PROJECT_ROOT/workers/cron/wrangler.toml"
    if [[ -f "$cron_toml" && -n "${CRON_SECRET:-}" ]]; then
        local cron_worker_name
        cron_worker_name=$(grep '^name' "$cron_toml" | head -1 | awk -F'"' '{print $2}')
        if [[ -n "$cron_worker_name" ]]; then
            echo "$CRON_SECRET" | npx wrangler secret put CRON_SECRET --name "$cron_worker_name" 2>/dev/null
            log_success "CRON_SECRET → cron worker ($cron_worker_name)"
        fi
    fi

    # The Tail Worker authenticates its recovery calls with the same server-only secret.
    local refund_tail_toml="$PROJECT_ROOT/workers/upscale-refund-tail/wrangler.toml"
    if [[ -f "$refund_tail_toml" && -n "${CRON_SECRET:-}" ]]; then
        local refund_tail_worker_name
        refund_tail_worker_name=$(grep '^name' "$refund_tail_toml" | head -1 | awk -F'"' '{print $2}')
        if [[ -n "$refund_tail_worker_name" ]]; then
            echo "$CRON_SECRET" | npx wrangler secret put CRON_SECRET --name "$refund_tail_worker_name" 2>/dev/null
            log_success "CRON_SECRET → refund tail worker ($refund_tail_worker_name)"
        fi
    fi
}
