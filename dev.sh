#!/usr/bin/env bash

# Development helper script
# Usage: ./dev.sh [command1] [command2] ...
#   commands: docs | ci | help
#   plus any commands provided by modules (scripts/dev-*.sh, dev/*.sh, dev-*.sh)
#   Multiple commands can be specified and will execute left to right

set -e

# Resolve script directory so module discovery works from any CWD
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
inf() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

scs() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

err() {
    echo -e "${RED}[ERROR]${NC} $1"
}

wrn() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

# --- Module registry ---
# Modules define cmd_<name>() functions (hyphens in the command name map to
# underscores) and register a one-line help description via dev_desc.

declare -A CMD_DESCS
declare -a CMD_ORDER

dev_desc() {
    local cmd="$1"
    local desc="$2"
    if [[ -z "${CMD_DESCS[$cmd]+x}" ]]; then
        CMD_ORDER+=("$cmd")
    fi
    CMD_DESCS[$cmd]="$desc"
}

# --- Core commands ---

cmd_docs() {
    inf "Rendering Mermaid diagrams..."

    mkdir -p "$SCRIPT_DIR/docs/diagrams"

    shopt -s nullglob
    local file
    for file in "$SCRIPT_DIR"/docs/diagrams/*.mmd; do
        inf "Rendering $(basename "$file")..."
        "$SCRIPT_DIR/scripts/opencode-diagram.sh" "$file"
    done
    shopt -u nullglob

    scs "Mermaid diagrams rendered to docs/diagrams/"
}
dev_desc docs "Render Mermaid diagrams to PNG"

# --- CI commands (the same checks as .github/workflows/ci.yml) ---

cmd_ci_plugin() {
    cd "$SCRIPT_DIR"
    (cd plugins && bun install --frozen-lockfile && bun run typecheck)

    local status=0 tested=0 dirpath dir count
    for dirpath in plugins/*/; do
        case "$dirpath" in
            */node_modules/) continue ;;
        esac
        dir="${dirpath%/}"
        count="$(find "$dir" -path '*/node_modules/*' -prune -o -name '*.test.ts' -print -o -name '*.test.js' -print | wc -l)"
        count="${count//[[:space:]]/}"
        if [[ "$count" -eq 0 ]]; then
            echo "== skipping $dir: no test files =="
            continue
        fi
        tested=$((tested + 1))
        echo "== bun test $dir ($count test files) =="
        if ! bun test "$dir"; then
            status=1
        fi
    done
    if [[ "$tested" -eq 0 ]]; then
        err "no plugin test directories found" >&2
        return 1
    fi
    echo "tested $tested plugin directories"
    if [[ "$status" -ne 0 ]]; then
        return "$status"
    fi
}

cmd_ci_rune() {
    cd "$SCRIPT_DIR"
    local -a files
    mapfile -t files < <(find plugins-rune -name '*.test.js' | sort)
    if [[ ${#files[@]} -eq 0 ]]; then
        err "no plugins-rune test files found" >&2
        return 1
    fi
    printf '%s\n' "${files[@]}"
    node --test "${files[@]}"
}

cmd_ci_python() {
    cd "$SCRIPT_DIR"
    python3 scripts/route_test.py
    python3 scripts/status-labels-test.py
    python3 scripts/issue-create-test.py
    python3 scripts/gh-agent-test.py
    python3 scripts/gh-agent-model-test.py
    python3 scripts/github-bot-mcp-test.py
    python3 scripts/opencode-instructions-test.py
    python3 scripts/reviewer-home-test.py
    python3 scripts/reviewer-home-load-test.py
    python3 scripts/pr-land-test.py
    python3 scripts/pr-watch-test.py
    python3 skills/workflow/gh-deploy/scripts/protect-main-test.py
    python3 skills/orchestration/chief-blueprint/scripts/blueprint-test.py
}

cmd_ci_shellcheck() {
    cd "$SCRIPT_DIR"
    shellcheck --severity=error dev.sh install.sh sync.sh uninstall.sh
}

cmd_ci_isolated() {
    cd "$SCRIPT_DIR"
    bash tests/isolated-service-test.sh
    python3 scripts/fake-provider-test.py
}

cmd_ci_sync() {
    cd "$SCRIPT_DIR"
    git branch -f sync-smoke-ref HEAD
    local T status=0
    T="$(mktemp -d)"
    if ! (set -o pipefail; HOME="$T" XDG_DATA_HOME="$T/.local/share" ./sync.sh deploy -n sync-smoke-ref | tee "$T/sync-plan.txt"); then
        status=1
    elif ! grep -q "opencode-agent-board" "$T/sync-plan.txt"; then
        status=1
    fi
    rm -rf "$T"
    git branch -D sync-smoke-ref >/dev/null 2>&1 || true
    if [[ "$status" -ne 0 ]]; then
        return "$status"
    fi
    bash tests/sync-smoke.sh
}

cmd_ci_skill_graph() {
    cd "$SCRIPT_DIR"
    local T status=0 f
    T="$(mktemp -d)"
    mkdir -p "$T/Projects/agent" "$T/.config/opencode/agents"
    ln -s "$SCRIPT_DIR/skills" "$T/Projects/agent/skills"
    ln -s "$SCRIPT_DIR/AGENTS.md" "$T/.config/opencode/AGENTS.md"
    for f in agents/*/*.md; do
        ln -s "$SCRIPT_DIR/$f" "$T/.config/opencode/agents/"
    done
    if ! (
        set -o pipefail
        cd skills/meta/skill-doctor
        HOME="$T" XDG_DATA_HOME="$T/.local/share" python3 scripts/build_graph.py | tee "$T/graph-out.jsonl"
        test -f "$T/.local/share/skill-doctor/graph.json"
        head -1 "$T/graph-out.jsonl" | grep -Eq '"skills":[1-9][0-9]*'
        head -1 "$T/graph-out.jsonl" | grep -Eq '"broken":0[,}]'
    ); then
        status=1
    fi
    rm -rf "$T"
    return "$status"
}

cmd_ci() {
    cd "$SCRIPT_DIR"
    inf "Running all CI checks..."
    cmd_ci_plugin
    cmd_ci_rune
    cmd_ci_python
    cmd_ci_shellcheck
    cmd_ci_isolated
    cmd_ci_sync
    cmd_ci_skill_graph
    scs "All CI checks passed"
}
dev_desc ci "Run the same checks as CI"

# --- Module discovery ---
# Source order is precedence: last-loaded wins. The synced baseline
# (scripts/dev-*.sh) loads first, so project-local modules (dev/*.sh,
# dev-*.sh) can override it.

discover_modules() {
    local pat f
    for pat in "scripts/dev-*.sh" "dev/*.sh" "dev-*.sh"; do
        shopt -s nullglob
        for f in ${SCRIPT_DIR}/${pat}; do
            [ -f "$f" ] || continue
            inf "Loading module: $(basename "$f")"
            # A module that fails to load must not take dev.sh down with it:
            # the remaining modules and every built-in command still work, and
            # the missing name is the only thing the agent has to act on.
            # A module that calls `exit` at load time still ends the script -
            # that is the shell, not this guard, so a module must not exit
            # outside its own command function.
            if ! source "$f"; then
                wrn "module failed to load, skipping: $f"
            fi
        done
        shopt -u nullglob
    done
}

discover_modules

# --- Help function ---

show_help() {
    cat << EOF
Development Helper Script

Usage: ./dev.sh [command1] [command2] ...

Commands:
EOF
    local cmd
    for cmd in "${CMD_ORDER[@]}"; do
        printf '  %-12s - %s\n' "$cmd" "${CMD_DESCS[$cmd]}"
    done
    cat << EOF

Multiple commands can be specified and will execute sequentially from left to right.

Examples:
  ./dev.sh docs                    # Render Mermaid diagrams
  ./dev.sh ci                      # Run the same checks as CI

EOF
}

# Execute a single command
execute_command() {
    local command="$1"
    local fn="cmd_${command//-/_}"

    case "$command" in
        help)
            show_help
            ;;
        *)
            if declare -F "$fn" &>/dev/null; then
                "$fn"
            else
                err "Unknown command: $command"
                show_help
                exit 1
            fi
            ;;
    esac
}

# Main execution
if [ $# -eq 0 ]; then
    show_help
    exit 0
fi

# Execute each command sequentially
for command in "$@"; do
    execute_command "$command"
done
