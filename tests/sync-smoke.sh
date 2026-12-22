#!/usr/bin/env bash
# Sync smoke tests for sync.sh: fresh-home dry run, prune convergence after a
# deleted item keeps ignored files, Rune links and dry-run planning from the
# deploy ref, and redeploy idempotence for flattened skills and agents.
#
# Builds a throwaway fixture repo under a temp dir; never touches the real
# HOME or config. Run from anywhere: tests/sync-smoke.sh
# Override the script under test with SYNC_SH=/path/to/sync.sh.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SYNC_SH="${SYNC_SH:-$(cd "$SCRIPT_DIR/.." && pwd)/sync.sh}"
[[ -f "$SYNC_SH" ]] || { echo "sync.sh not found at $SYNC_SH" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/tmp"

fail=0
pass() { printf 'ok   %s\n' "$1"; }
bad()  { printf 'FAIL %s\n' "$1"; fail=1; }

run_sync() { # <home> <repo> <tmpdir> <args...>
  local home="$1" repo="$2" tmpdir="$3"
  shift 3
  ( cd "$repo" && env HOME="$home" XDG_DATA_HOME="$home/.local/share" TMPDIR="$tmpdir" ./sync.sh "$@" ) 2>&1
}

# ── fixture repo ────────────────────────────────────────────────────────────
FIX="$WORK/repo"
mkdir -p "$FIX/plugins/opencode-agent-board" "$FIX/plugins/keeper" \
         "$FIX/plugins-rune/good" "$FIX/plugins-rune/extra" \
         "$FIX/skills/cat/alpha" "$FIX/lib/tool"
cp "$SYNC_SH" "$FIX/sync.sh"
chmod +x "$FIX/sync.sh"
printf 'x\n' > "$FIX/plugins/opencode-agent-board/plugin.ts"
printf 'x\n' > "$FIX/plugins/keeper/plugin.ts"
printf 'id = "good"\n' > "$FIX/plugins-rune/good/plugin.toml"
printf 'id = "extra"\n' > "$FIX/plugins-rune/extra/plugin.toml"
printf 'x\n' > "$FIX/skills/cat/alpha/SKILL.md"
printf 'x\n' > "$FIX/lib/tool/lib.ts"
git -C "$FIX" init -q -b main
git -C "$FIX" add -A
git -C "$FIX" -c user.name=t -c user.email=t@example.invalid commit -qm fixture

# ── case 1: fresh home, TMPDIR parent absent ────────────────────────────────
H1="$WORK/h1"
mkdir -p "$H1"
out="$(run_sync "$H1" "$FIX" "$H1/missing-tmp" deploy -n main)" && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then pass "fresh-home dry run exits 0"; else bad "fresh-home dry run exits $rc"; printf '%s\n' "$out"; fi
if grep -q 'plugins/opencode-agent-board' <<<"$out"; then pass "fresh-home dry run plans the board plugin"; else bad "fresh-home dry run missing planned items"; printf '%s\n' "$out"; fi

# ── case 2: deleted plugin keeps ignored files -> must prune ────────────────
H2="$WORK/h2"
mkdir -p "$H2"
out="$(run_sync "$H2" "$FIX" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
[[ $rc -eq 0 ]] || { bad "first real deploy exits $rc"; printf '%s\n' "$out"; }
CFG="$H2/.config/opencode"
CLONE="$H2/.local/share/fazuh-agent/config"
if [[ -L "$CFG/plugins/opencode-agent-board" ]]; then pass "board plugin linked"; else bad "board plugin not linked"; fi
# Leftover ignored files in the clone, then delete the plugin upstream.
mkdir -p "$CLONE/plugins/opencode-agent-board/node_modules/dep"
printf 'x\n' > "$CLONE/plugins/opencode-agent-board/node_modules/dep/index.js"
git -C "$FIX" rm -rq plugins/opencode-agent-board
git -C "$FIX" -c user.name=t -c user.email=t@example.invalid commit -qm drop-plugin
out="$(run_sync "$H2" "$FIX" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then pass "redeploy exits 0"; else bad "redeploy exits $rc"; printf '%s\n' "$out"; fi
if grep -Eq '^  prune +plugins/opencode-agent-board' <<<"$out"; then pass "deleted plugin planned as prune"; else bad "deleted plugin not pruned (leftover dir treated as live)"; printf '%s\n' "$out"; fi
if [[ ! -e "$CFG/plugins/opencode-agent-board" && ! -L "$CFG/plugins/opencode-agent-board" ]]; then pass "stale link removed"; else bad "stale link still present"; fi
if [[ -L "$CFG/plugins/keeper" ]]; then pass "kept plugin untouched"; else bad "kept plugin lost"; fi

# ── case 3: Rune links come from the deploy clone, not a worktree ──────────
WT="$WORK/wt"
git -C "$FIX" worktree add -q "$WT" -b wt-branch
H3="$WORK/h3"
mkdir -p "$H3"
RUNE3="$H3/.local/share/rune-opencode/plugins"
CLONE3="$H3/.local/share/fazuh-agent/config"
out="$(run_sync "$H3" "$WT" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then pass "worktree deploy exits 0"; else bad "worktree deploy exits $rc"; printf '%s\n' "$out"; fi
if [[ -L "$RUNE3/good" && "$(readlink -f "$RUNE3/good")" == "$CLONE3/plugins-rune/good" ]]; then
  pass "Rune plugin linked from the deploy clone"
else
  bad "Rune plugin not linked from the deploy clone"; printf '%s\n' "$out"
fi
if [[ "$(cat "$H3/.config/opencode/.agent-repo" 2>/dev/null)" == "$FIX" ]]; then pass "repo pointer records the main checkout"; else bad "repo pointer does not record the main checkout"; fi
out="$(run_sync "$H3" "$WT" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
if grep -Eq '^  keep +rune/good ' <<<"$out"; then pass "redeploy keeps the Rune link"; else bad "redeploy does not keep the Rune link"; printf '%s\n' "$out"; fi
ln -sfn "$FIX/plugins-rune/good" "$RUNE3/good"
out="$(run_sync "$H3" "$WT" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
if grep -Eq '^  replace +rune/good +managed link points elsewhere' <<<"$out"; then
  pass "legacy worktree Rune link planned as replace"
else
  bad "legacy worktree Rune link not replaced as managed"; printf '%s\n' "$out"
fi
if [[ "$(readlink -f "$RUNE3/good")" == "$CLONE3/plugins-rune/good" ]]; then pass "legacy Rune link repointed at the clone"; else bad "legacy Rune link not repointed"; fi
git -C "$FIX" rm -rq plugins-rune/good
git -C "$FIX" -c user.name=t -c user.email=t@example.invalid commit -qm drop-rune
out="$(run_sync "$H3" "$WT" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
if grep -Eq '^  prune +rune/good ' <<<"$out" && [[ ! -L "$RUNE3/good" ]]; then
  pass "Rune plugin removed from the ref is pruned"
else
  bad "Rune plugin removed from the ref is not pruned"; printf '%s\n' "$out"
fi
git -C "$FIX" rm -rq plugins-rune/extra
git -C "$FIX" -c user.name=t -c user.email=t@example.invalid commit -qm drop-all-rune
out="$(run_sync "$H3" "$WT" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
if [[ ! -d "$CLONE3/plugins-rune" ]]; then pass "deploy clone has no plugins-rune"; else bad "plugins-rune still present in the clone"; fi
if grep -Eq '^  prune +rune/extra ' <<<"$out" && [[ ! -L "$RUNE3/extra" ]]; then
  pass "dropping all Rune plugins prunes managed links"
else
  bad "managed Rune link orphaned when plugins-rune is dropped"; printf '%s\n' "$out"
fi

# ── case 4: redeploy must keep flattened skills and agents ──────────────────
# Sources are <top>/<category>/<name>, links are <top>/<name>.
FIX4="$WORK/repo4"
mkdir -p "$FIX4/skills/cat/alpha" "$FIX4/skills/cat/beta" "$FIX4/agents/role"
cp "$SYNC_SH" "$FIX4/sync.sh"
chmod +x "$FIX4/sync.sh"
printf 'x\n' > "$FIX4/skills/cat/alpha/SKILL.md"
printf 'x\n' > "$FIX4/skills/cat/beta/SKILL.md"
printf 'x\n' > "$FIX4/agents/role/helper.md"
git -C "$FIX4" init -q -b main
git -C "$FIX4" add -A
git -C "$FIX4" -c user.name=t -c user.email=t@example.invalid commit -qm fixture
H4="$WORK/h4"
mkdir -p "$H4"
CFG4="$H4/.config/opencode"
linked() { [[ -L "$CFG4/$1" && -e "$CFG4/$1" ]]; }
for n in 1 2 3; do
  out="$(run_sync "$H4" "$FIX4" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
  [[ $rc -eq 0 ]] || { bad "deploy $n exits $rc"; printf '%s\n' "$out"; }
  if linked skills/alpha && linked skills/beta && linked agents/helper.md; then
    pass "deploy $n leaves skills and agents linked"
  else
    bad "deploy $n removed skill or agent links"; printf '%s\n' "$out"
  fi
  if grep -Eq '^  prune ' <<<"$out"; then bad "deploy $n of an unchanged ref plans a prune"; else pass "deploy $n plans no prune"; fi
done
git -C "$FIX4" rm -rq skills/cat/beta
git -C "$FIX4" -c user.name=t -c user.email=t@example.invalid commit -qm drop-beta
out="$(run_sync "$H4" "$FIX4" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
[[ $rc -eq 0 ]] || { bad "deploy after delete exits $rc"; printf '%s\n' "$out"; }
if [[ "$(grep -Ec '^  prune ' <<<"$out")" -eq 1 ]] && grep -Eq '^  prune +skills/beta ' <<<"$out"; then
  pass "only the deleted skill is pruned"
else
  bad "prune plan is not exactly skills/beta"; printf '%s\n' "$out"
fi
if [[ ! -L "$CFG4/skills/beta" ]] && linked skills/alpha && linked agents/helper.md; then
  pass "deleted skill unlinked, others kept"
else
  bad "wrong links after delete"
fi

# ── case 5: plan totals, and a warning when script and ref disagree ─────────
printf '# local edit\n' >> "$FIX4/sync.sh"
out="$(run_sync "$H4" "$FIX4" "$WORK/tmp" deploy -n main)" && rc=0 || rc=$?
[[ $rc -eq 0 ]] || { bad "dry run exits $rc"; printf '%s\n' "$out"; }
if grep -q 'plan: 2 keep' <<<"$out"; then pass "plan totals printed"; else bad "plan totals missing"; printf '%s\n' "$out"; fi
if grep -q 'differs from the one in ref' <<<"$out"; then
  pass "script differing from the ref is reported"
else
  bad "stale script not reported"; printf '%s\n' "$out"
fi
git -C "$FIX4" add sync.sh
git -C "$FIX4" -c user.name=t -c user.email=t@example.invalid commit -qm sync
out="$(run_sync "$H4" "$FIX4" "$WORK/tmp" deploy -n main)"
if grep -q 'differs from the one in ref' <<<"$out"; then bad "matching script reported as stale"; else pass "matching script not reported"; fi

# ── case 6: executables deploy from scripts/ and .github/scripts/ ─────────
FIX6="$WORK/repo6"
mkdir -p "$FIX6/scripts" "$FIX6/.github/scripts"
cp "$SYNC_SH" "$FIX6/sync.sh"
chmod +x "$FIX6/sync.sh"
printf '#!/usr/bin/env bash\n' > "$FIX6/scripts/tool-one"
printf '#!/usr/bin/env bash\n' > "$FIX6/.github/scripts/tool-two"
chmod +x "$FIX6/scripts/tool-one" "$FIX6/.github/scripts/tool-two"
git -C "$FIX6" init -q -b main
git -C "$FIX6" add -A
git -C "$FIX6" -c user.name=t -c user.email=t@example.invalid commit -qm fixture
H6="$WORK/h6"
mkdir -p "$H6"
for n in 1 2; do
  out="$(run_sync "$H6" "$FIX6" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
  [[ $rc -eq 0 ]] || { bad "bin deploy $n exits $rc"; printf '%s\n' "$out"; }
  if [[ -L "$H6/.local/bin/tool-one" && -L "$H6/.local/bin/tool-two" ]]; then
    pass "bin deploy $n links both source dirs"
  else
    bad "bin deploy $n missing a link"; printf '%s\n' "$out"
  fi
  if grep -Eq '^  binprune ' <<<"$out"; then bad "bin deploy $n prunes a live link"; else pass "bin deploy $n prunes nothing"; fi
done
printf '#!/usr/bin/env bash\necho updated\n' > "$FIX6/scripts/tool-one"
git -C "$FIX6" add scripts/tool-one
git -C "$FIX6" -c user.name=t -c user.email=t@example.invalid commit -qm update-tool-one
out="$(run_sync "$H6" "$FIX6" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
[[ $rc -eq 0 ]] || { bad "bin refresh exits $rc"; printf '%s\n' "$out"; }
if grep -q 'echo updated' "$H6/.local/share/fazuh-agent/bin/tool-one"; then
  pass "changed executable content is refreshed"
else
  bad "changed executable content left stale"; printf '%s\n' "$out"
fi
git -C "$FIX6" rm -q .github/scripts/tool-two
git -C "$FIX6" -c user.name=t -c user.email=t@example.invalid commit -qm drop-tool-two
out="$(run_sync "$H6" "$FIX6" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
[[ $rc -eq 0 ]] || { bad "bin redeploy exits $rc"; printf '%s\n' "$out"; }
if [[ ! -L "$H6/.local/bin/tool-two" && -L "$H6/.local/bin/tool-one" ]]; then
  pass "deleted common-dir executable is pruned"
else
  bad "wrong bin links after delete"; printf '%s\n' "$out"
fi

# ── case 7: plugins/ submodule is initialised in the deploy clone ───────────
FIX7="$WORK/repo7"
SUB7="$WORK/sub7"
mkdir -p "$FIX7/plugins" "$SUB7"
cp "$SYNC_SH" "$FIX7/sync.sh"
chmod +x "$FIX7/sync.sh"
printf 'export default {}\n' > "$SUB7/index.ts"
git -C "$SUB7" init -q -b main
git -C "$SUB7" add -A
git -C "$SUB7" -c user.name=t -c user.email=t@example.invalid commit -qm sub
git -C "$FIX7" init -q -b main
git -C "$FIX7" add -A
git -C "$FIX7" -c user.name=t -c user.email=t@example.invalid commit -qm fixture
git -C "$FIX7" -c protocol.file.allow=always -c user.name=t -c user.email=t@example.invalid \
  submodule add -q "$SUB7" plugins/watch
git -C "$FIX7" -c user.name=t -c user.email=t@example.invalid commit -qm add-submodule
H7="$WORK/h7"
mkdir -p "$H7"
out="$( cd "$FIX7" && env HOME="$H7" XDG_DATA_HOME="$H7/.local/share" TMPDIR="$WORK/tmp" \
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=protocol.file.allow GIT_CONFIG_VALUE_0=always \
  ./sync.sh deploy main )" && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then pass "submodule deploy exits 0"; else bad "submodule deploy exits $rc"; printf '%s\n' "$out"; fi
if [[ -L "$H7/.config/opencode/plugins/watch" && -f "$H7/.config/opencode/plugins/watch/index.ts" ]]; then
  pass "submodule plugin linked with contents"
else
  bad "submodule plugin missing or linked empty"; printf '%s\n' "$out"
fi

# ── case 8: dry run plans Rune from the ref preview, not the clone ──────────
FIX8="$WORK/repo8"
mkdir -p "$FIX8/plugins-rune/old" "$FIX8/skills/cat/alpha"
cp "$SYNC_SH" "$FIX8/sync.sh"
chmod +x "$FIX8/sync.sh"
printf 'id = "old"\n' > "$FIX8/plugins-rune/old/plugin.toml"
printf 'x\n' > "$FIX8/skills/cat/alpha/SKILL.md"
git -C "$FIX8" init -q -b main
git -C "$FIX8" add -A
git -C "$FIX8" -c user.name=t -c user.email=t@example.invalid commit -qm fixture
H8="$WORK/h8"
mkdir -p "$H8"
RUNE8="$H8/.local/share/rune-opencode/plugins"
CLONE8="$H8/.local/share/fazuh-agent/config"
out="$(run_sync "$H8" "$FIX8" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
[[ $rc -eq 0 ]] || { bad "Rune preview fixture deploy exits $rc"; printf '%s\n' "$out"; }
git -C "$FIX8" rm -rq plugins-rune/old
mkdir -p "$FIX8/plugins-rune/new"
printf 'id = "new"\n' > "$FIX8/plugins-rune/new/plugin.toml"
git -C "$FIX8" add -A
git -C "$FIX8" -c user.name=t -c user.email=t@example.invalid commit -qm swap-rune
out="$(run_sync "$H8" "$FIX8" "$WORK/tmp" deploy -n main)" && rc=0 || rc=$?
[[ $rc -eq 0 ]] || { bad "Rune preview dry run exits $rc"; printf '%s\n' "$out"; }
if grep -Eq '^  prune +rune/old ' <<<"$out"; then
  pass "dry run prunes a Rune plugin dropped from the ref"
else
  bad "dry run kept a Rune plugin dropped from the ref"; printf '%s\n' "$out"
fi
if grep -Eq '^  keep +rune/old ' <<<"$out"; then
  bad "dry run reports a stale keep for a dropped Rune plugin"
else
  pass "dry run has no stale keep for a dropped Rune plugin"
fi
if grep -Eq '^  create +rune/new ' <<<"$out" && grep -Fq -- "-> $CLONE8/plugins-rune/new" <<<"$out"; then
  pass "dry run creates a Rune plugin added to the ref"
else
  bad "dry run misses a Rune plugin added to the ref"; printf '%s\n' "$out"
fi
out="$(run_sync "$H8" "$FIX8" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
if [[ -L "$RUNE8/new" && ! -L "$RUNE8/old" ]]; then
  pass "Rune preview plan converges on deploy"
else
  bad "Rune preview plan did not converge"; printf '%s\n' "$out"
fi

# ── case 9: nested command links are listed, pruned and removed ────────────
FIX9="$WORK/repo9"
mkdir -p "$FIX9/commands/sub"
cp "$SYNC_SH" "$FIX9/sync.sh"
chmod +x "$FIX9/sync.sh"
printf 'x\n' > "$FIX9/commands/top.md"
printf 'x\n' > "$FIX9/commands/sub/keep.md"
printf 'x\n' > "$FIX9/commands/sub/drop.md"
git -C "$FIX9" init -q -b main
git -C "$FIX9" add -A
git -C "$FIX9" -c user.name=t -c user.email=t@example.invalid commit -qm fixture
H9="$WORK/h9"
mkdir -p "$H9"
CFG9="$H9/.config/opencode/commands"
out="$(run_sync "$H9" "$FIX9" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
[[ $rc -eq 0 && -L "$CFG9/sub/drop.md" ]] || { bad "nested command not deployed"; printf '%s\n' "$out"; }
out="$(run_sync "$H9" "$FIX9" "$WORK/tmp" list)"
if grep -q 'M commands/sub/keep.md' <<<"$out"; then pass "nested command listed"; else bad "nested command not listed"; printf '%s\n' "$out"; fi
git -C "$FIX9" rm -q commands/sub/drop.md
git -C "$FIX9" -c user.name=t -c user.email=t@example.invalid commit -qm drop-command
out="$(run_sync "$H9" "$FIX9" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
if [[ ! -L "$CFG9/sub/drop.md" && -L "$CFG9/sub/keep.md" && -L "$CFG9/top.md" ]]; then
  pass "deleted nested command is pruned"
else
  bad "deleted nested command not pruned"; printf '%s\n' "$out"
fi
out="$(run_sync "$H9" "$FIX9" "$WORK/tmp" remove)" && rc=0 || rc=$?
if [[ ! -L "$CFG9/sub/keep.md" && ! -L "$CFG9/top.md" ]]; then
  pass "remove unlinks nested commands"
else
  bad "remove leaves nested command links"; printf '%s\n' "$out"
fi

exit "$fail"
