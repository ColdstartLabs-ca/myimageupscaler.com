#!/bin/bash

# ============================================================================
# MyImageUpscaler Setup Orchestrator
# ============================================================================
# This script orchestrates the complete development setup by running
# modular setup scripts in sequence.
#
# Usage:
#   yarn setup              # Full interactive setup
#   yarn setup --skip-env   # Skip environment prompts (use existing .env.client/.env.api)
#   yarn setup --help       # Show help
#
# Individual modules can also be run directly:
#   ./scripts/setup/01-dependencies.sh
#   ./scripts/setup/02-environment.sh
#
# ============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SETUP_DIR="$SCRIPT_DIR/setup"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

# Source common utilities
source "$SETUP_DIR/common.sh"

# Flags
SKIP_ENV=false

# ============================================================================
# Help
# ============================================================================

show_help() {
    cat << EOF
${BOLD}PixelPerfect Setup Orchestrator${NC}

Usage: ./scripts/setup.sh [options]

Options:
  --skip-env          Skip environment file setup (use existing .env.client/.env.api)
  --help, -h          Show this help message

Examples:
  ./scripts/setup.sh                    # Full interactive setup
  ./scripts/setup.sh --skip-env         # Use existing .env.client/.env.api
  yarn setup                            # Via package.json script

What this script does:
  1. Checks dependencies (Node.js, Yarn, optional CLIs)
  2. Creates/configures .env.client and .env.api files

Individual modules:
  ./scripts/setup/01-dependencies.sh    Check system dependencies
  ./scripts/setup/02-environment.sh     Configure environment files

EOF
    exit 0
}

# ============================================================================
# Parse Arguments
# ============================================================================

while [[ $# -gt 0 ]]; do
    case $1 in
        --skip-env) SKIP_ENV=true; shift ;;
        --help|-h) show_help ;;
        *) log_error "Unknown option: $1"; show_help ;;
    esac
done

# ============================================================================
# Banner
# ============================================================================

echo ""
echo -e "${CYAN}╔════════════════════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║${NC}          ${BOLD}PixelPerfect Development Setup${NC}                   ${CYAN}║${NC}"
echo -e "${CYAN}╚════════════════════════════════════════════════════════════╝${NC}"
echo ""

# ============================================================================
# Make all setup scripts executable
# ============================================================================

chmod +x "$SETUP_DIR"/*.sh 2>/dev/null || true

# ============================================================================
# Step 1: Dependencies
# ============================================================================

source "$SETUP_DIR/01-dependencies.sh"
check_dependencies || exit 1

# ============================================================================
# Step 2: Environment
# ============================================================================

source "$SETUP_DIR/02-environment.sh"

if [[ "$SKIP_ENV" == "true" ]]; then
    if [[ ! -f "$PROJECT_ROOT/.env.client" || ! -f "$PROJECT_ROOT/.env.api" ]]; then
        log_error "Cannot skip env setup - .env.client or .env.api missing"
        exit 1
    fi
    log_info "Using existing environment files"
else
    setup_environment true

    echo ""
    read -p "Configure Stripe keys now? [y/N] " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        configure_stripe_credentials
    fi
fi

# ============================================================================
# Summary
# ============================================================================

echo ""
echo -e "${CYAN}╔════════════════════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║${NC}                  ${GREEN}${BOLD}Setup Complete!${NC}                          ${CYAN}║${NC}"
echo -e "${CYAN}╚════════════════════════════════════════════════════════════╝${NC}"
echo ""

echo -e "${BOLD}Next steps:${NC}"
echo ""
echo "  1. Start development server:"
echo -e "     ${CYAN}yarn dev${NC}"
echo ""
echo "  2. Open the app:"
echo -e "     ${CYAN}http://localhost:3000${NC}"
echo ""
echo "  3. Verify setup by signing up a test user"
echo ""

echo -e "${BOLD}Useful commands:${NC}"
echo ""
echo "  yarn dev          Start dev server with Stripe webhooks"
echo "  yarn verify       Run type checks, lint, and tests"
echo "  yarn test:e2e     Run end-to-end tests"
echo ""

echo -e "${BOLD}Dashboard links:${NC}"
echo ""
echo "  Stripe:    https://dashboard.stripe.com/test"
echo ""
