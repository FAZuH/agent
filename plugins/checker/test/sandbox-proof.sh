#!/usr/bin/env bash
# Step 1 and 2 proof: launch a private verify-agent sandbox with the offline
# fake provider, run the fork helper proof and the mock review round, then
# stop everything. Never touches the live service or a real model.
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

"$C" launch --model fixture/fake-model --plugins checker
"$C" doctor
(cd "$REPO" && bun plugins/checker/test/fork-proof.ts)
(cd "$REPO" && bun plugins/checker/test/sandbox-e2e.ts)
echo "evidence: $OUT/fork-proof.json $OUT/sandbox-e2e.json"
