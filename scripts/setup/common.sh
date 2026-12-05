#!/bin/bash

# ============================================================================
# Common utilities for setup scripts
# ============================================================================

# Colors for output
export RED='\033[0;31m'
export GREEN='\033[0;32m'
export YELLOW='\033[1;33m'
export BLUE='\033[0;34m'
export CYAN='\033[0;36m'
export BOLD='\033[1m'
export NC='\033[0m' # No Color

# Logging functions
log_info() { echo -e "${BLUE}[INFO]${NC} $1"; }
log_success() { echo -e "${GREEN}[OK]${NC} $1"; }
log_warning() { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }
log_step() { echo -e "\n${CYAN}${BOLD}▸ $1${NC}"; }

# Project paths
get_project_root() {
    local script_dir="$(cd "$(dirname "${BASH_SOURCE[1]}")" && pwd)"
    # Go up from scripts/setup/ to project root
    echo "$(dirname "$(dirname "$script_dir")")"
}

# Prompt for value with optional default
prompt_value() {
    local prompt="$1"
    local default="${2:-}"
    local var_name="$3"
    local is_secret="${4:-false}"

    if [[ -n "$default" && "$default" != "XXX" && "$default" != *"your-"* ]]; then
        prompt="$prompt [${default:0:20}...]"
    fi

    if [[ "$is_secret" == "true" ]]; then
        read -sp "$prompt: " value
        echo ""
    else
        read -p "$prompt: " value
    fi

    if [[ -z "$value" && -n "$default" ]]; then
        value="$default"
    fi

    eval "$var_name=\"$value\""
}

# Check if a command exists
command_exists() {
    command -v "$1" &> /dev/null
}

# Load environment files
load_env() {
    local project_root="$1"

    if [[ -f "$project_root/.env.client" ]]; then
        set -a
        # shellcheck source=/dev/null
        source "$project_root/.env.client"
        set +a
    fi

    if [[ -f "$project_root/.env.api" ]]; then
        set -a
        # shellcheck source=/dev/null
        source "$project_root/.env.api"
        set +a
    fi
}

# Open URL in browser (cross-platform)
open_url() {
    local url="$1"

    if command_exists xdg-open; then
        xdg-open "$url" 2>/dev/null &
    elif command_exists open; then
        open "$url" 2>/dev/null &
    else
        echo "Open: $url"
    fi
}
