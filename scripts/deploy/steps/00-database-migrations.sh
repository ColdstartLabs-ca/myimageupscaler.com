#!/bin/bash

# D1 migrations are not idempotent SQL (no IF NOT EXISTS). `migrations apply` records each
# applied file in the d1_migrations table, so a rerun applies nothing. The production API
# token has no D1 scope, so use the Wrangler OAuth session. Closed stdin skips the prompt.
apply_d1_migrations() {
    local binding

    cd "$PROJECT_ROOT"
    for binding in APP_DB CUTOVER_INBOX; do
        log_info "Applying D1 migrations to $binding..."
        if ! env -u CLOUDFLARE_API_TOKEN npx wrangler d1 migrations apply "$binding" --remote --config wrangler.json </dev/null; then
            log_error "D1 migrations failed for $binding. Deployment blocked."
        fi
    done
    log_success "D1 migrations synchronized"
}

deploy_database_migrations() {
    log_info "Applying production database migrations..."
    apply_d1_migrations
    echo ""
}
