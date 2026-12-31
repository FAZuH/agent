#!/usr/bin/env bash
# End-to-end proof: launch a private verify-agent sandbox with the offline
# fake provider, run the no-fork checker proof (including one real bot review
# on a disposable draft PR closed and deleted after), then stop everything.
# Never touches the live service or a real model.
set -euo pipefail

OUT="${1:-/tmp/opencode/checker-sandbox}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
C="$REPO/.opencode/skills/verify-agent/scripts/control-agent"
F="$REPO/scripts/fake-provider"
FIXTURE="$REPO/plugins/checker/test/fixtures/review-verdict-approve.json"
RUN="$OUT/run"

cleanup() {
  VERIFY_AGENT_RUN="$RUN" "$C" stop >/dev/null 2>&1 || true
  "$F" stop --root "$OUT/fake-root" >/dev/null 2>&1 || true
}
trap cleanup EXIT

for tool in gh git bun zubot-token; do
  command -v "$tool" >/dev/null 2>&1 || { echo "sandbox-proof: missing $tool" >&2; exit 1; }
done

if [ -z "${CHECKER_E2E_REPO:-}" ]; then
  echo "sandbox-proof: set CHECKER_E2E_REPO=<owner>/<repo> to a disposable test repository" >&2
  exit 1
fi
export CHECKER_E2E_REPO

rm -rf "$OUT"
mkdir -p "$OUT/cfg" "$OUT/data"
OUTP=$("$F" start --root "$OUT/fake-root" --fixture "$FIXTURE")
BASE=$(printf '%s\n' "$OUTP" | sed -n 's/^baseURL=//p')
KEY=$(printf '%s\n' "$OUTP" | sed -n 's/^key=//p')

cat > "$OUT/cfg/opencode.json" <<EOF
{
  "providers": {
    "fixture": {
      "name": "Fixture",
      "package": "@ai-sdk/openai-compatible",
      "settings": { "baseURL": "$BASE" },
      "models": { "fake-model": { "name": "Fake model" } }
    }
  }
}
EOF
printf '{"fixture":{"type":"api","key":"%s"}}\n' "$KEY" > "$OUT/data/auth.json"
chmod 600 "$OUT/data/auth.json"

export OPENCODE_LIVE_CONFIG_DIR="$OUT/cfg"
export OPENCODE_LIVE_DATA_DIR="$OUT/data"
export VERIFY_AGENT_RUN="$RUN"
export CHECKER_SANDBOX_OUT="$OUT"
export CHECKER_REVIEW_WORKTREE="$REPO/skills/orchestration/worktree/scripts/review-worktree.sh"
export CHECKER_GITHUB_BOT_REVIEW="$REPO/scripts/github-bot-review"
export REVIEW_WORKTREE_DIR="$OUT/work/worktrees"
export OPENCODE_CHECKER_STATE_HOME="$OUT/checker-state"

"$C" launch --model fixture/fake-model --plugins checker
"$C" doctor
(cd "$REPO" && bun plugins/checker/test/sandbox-e2e.ts)
echo "evidence: $OUT/sandbox-e2e.json"
