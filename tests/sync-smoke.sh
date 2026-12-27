#!/usr/bin/env bash
# Sync smoke tests for sync.sh: fresh-home dry run, prune convergence after a
# deleted item keeps ignored files, Rune links and dry-run planning from the
# deploy ref, and redeploy idempotence for flattened skills and agents.
#
# Builds a throwaway fixture repo under a per-run dir in the user cache dir;
# never touches the real opencode config. Run from anywhere: tests/sync-smoke.sh
# Override the script under test with SYNC_SH=/path/to/sync.sh.
# Override the fixture root with SYNC_SMOKE_DIR=/path/on/a/larger/filesystem
# (default ${XDG_CACHE_HOME:-$HOME/.cache}/fazuh-agent). It needs at least
# SYNC_SMOKE_MIN_MB MB free (default 128).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELF="$SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")"
SYNC_SH="${SYNC_SH:-$(cd "$SCRIPT_DIR/.." && pwd)/sync.sh}"
[[ -f "$SYNC_SH" ]] || { echo "sync.sh not found at $SYNC_SH" >&2; exit 1; }

CACHE_DIR="$(realpath -m "${SYNC_SMOKE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/fazuh-agent}")"
MIN_FREE_MB="${SYNC_SMOKE_MIN_MB:-128}"
MIN_FREE_MAX_MB=999999999
if [[ ! "$MIN_FREE_MB" =~ ^(0|[1-9][0-9]{0,8})$ ]]; then
  printf 'sync-smoke: SYNC_SMOKE_MIN_MB must be between 0 and %s MB (whole number, no leading zeros), got %q\n' \
    "$MIN_FREE_MAX_MB" "$MIN_FREE_MB" >&2
  exit 1
fi
if ! mkdir -p "$CACHE_DIR"; then
  printf 'sync-smoke: cannot create fixture directory %s\n' "$CACHE_DIR" >&2
  printf 'sync-smoke: set SYNC_SMOKE_DIR to a writable directory on a larger filesystem\n' >&2
  exit 1
fi
avail="$(df -Pm "$CACHE_DIR" 2>/dev/null | awk 'NR == 2 { print $4 }')" || avail=""
if [[ ! "$avail" =~ ^(0|[1-9][0-9]{0,8})$ ]] || (( 10#$avail < 10#$MIN_FREE_MB )); then
  printf 'sync-smoke: only %s MB free in %s; need at least %s MB\n' \
    "${avail:-unknown}" "$CACHE_DIR" "$MIN_FREE_MB" >&2
  printf 'sync-smoke: set SYNC_SMOKE_DIR to a directory on a larger filesystem\n' >&2
  exit 1
fi
WORK="$(mktemp -d "$CACHE_DIR/sync-smoke.XXXXXX")" || {
  printf 'sync-smoke: cannot create a run directory under %s\n' "$CACHE_DIR" >&2
  printf 'sync-smoke: set SYNC_SMOKE_DIR to a writable directory on a larger filesystem\n' >&2
  exit 1
}
trap 'rm -rf "$WORK"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -p "$WORK/tmp"

fail=0
pass() { printf 'ok   %s\n' "$1"; }
bad()  { printf 'FAIL %s\n' "$1"; fail=1; }

# ── case 0: preflight rejects bad limits and low space before fixtures ──────
PREFLIGHT_DIR="$WORK/preflight"
mkdir -p "$PREFLIGHT_DIR"
no_fixture() { [[ -z "$(find "$PREFLIGHT_DIR" -mindepth 1 -maxdepth 1 -print -quit)" ]]; }

for value in abc 08 18446744073709551616 9223372036854775808; do
  out="$(SYNC_SMOKE_DIR="$PREFLIGHT_DIR" SYNC_SMOKE_MIN_MB="$value" \
    bash "$SELF" </dev/null 2>&1)" && rc=0 || rc=$?
  if [[ $rc -ne 0 ]]; then
    pass "invalid SYNC_SMOKE_MIN_MB=$value is rejected"
  else
    bad "invalid SYNC_SMOKE_MIN_MB=$value was accepted"; printf '%s\n' "$out"
  fi
  if grep -qF 'SYNC_SMOKE_MIN_MB' <<<"$out" && grep -qF -- "$value" <<<"$out" \
    && grep -qF '999999999' <<<"$out"; then
    pass "invalid value message names $value and the limit"
  else
    bad "invalid value message misses $value or the limit"; printf '%s\n' "$out"
  fi
  if no_fixture; then
    pass "invalid SYNC_SMOKE_MIN_MB=$value leaves no fixture"
  else
    bad "invalid SYNC_SMOKE_MIN_MB=$value created a fixture"
  fi
done

# A valid limit must get past the preflight; a failing mktemp stops it before
# the rest of the suite runs.
FAKEBIN="$WORK/fakebin"
mkdir -p "$FAKEBIN"
printf '#!/bin/sh\nexit 1\n' > "$FAKEBIN/mktemp"
chmod +x "$FAKEBIN/mktemp"
out="$(PATH="$FAKEBIN:$PATH" SYNC_SMOKE_DIR="$PREFLIGHT_DIR" SYNC_SMOKE_MIN_MB=0 \
  bash "$SELF" </dev/null 2>&1)" && rc=0 || rc=$?
if [[ $rc -ne 0 ]] && grep -qF 'cannot create a run directory' <<<"$out" \
  && ! grep -qF 'SYNC_SMOKE_MIN_MB must be' <<<"$out"; then
  pass "SYNC_SMOKE_MIN_MB=0 passes preflight"
else
  bad "SYNC_SMOKE_MIN_MB=0 did not reach fixture creation"; printf '%s\n' "$out"
fi
if no_fixture; then
  pass "valid SYNC_SMOKE_MIN_MB=0 leaves no fixture"
else
  bad "valid SYNC_SMOKE_MIN_MB=0 created a fixture"
fi

out="$(SYNC_SMOKE_DIR="$PREFLIGHT_DIR" SYNC_SMOKE_MIN_MB=999999999 \
  bash "$SELF" </dev/null 2>&1)" && rc=0 || rc=$?
if [[ $rc -ne 0 ]]; then
  pass "low free space is rejected before fixtures"
else
  bad "low free space was not rejected"; printf '%s\n' "$out"
fi
if grep -qF "$PREFLIGHT_DIR" <<<"$out" && grep -qF '999999999' <<<"$out"; then
  pass "preflight message names the directory and threshold"
else
  bad "preflight message misses directory or threshold"; printf '%s\n' "$out"
fi
if grep -qF 'SYNC_SMOKE_DIR' <<<"$out"; then
  pass "preflight message names the override"
else
  bad "preflight message misses the override"; printf '%s\n' "$out"
fi
if no_fixture; then
  pass "preflight leaves no fixture behind"
else
  bad "preflight created fixtures before failing"
fi

run_sync() { # <home> <repo> <tmpdir> <args...>
  local home="$1" repo="$2" tmpdir="$3"
  shift 3
  ( cd "$repo" && env HOME="$home" XDG_DATA_HOME="$home/.local/share" TMPDIR="$tmpdir" ./sync.sh "$@" ) 2>&1
}

# ── stubs ───────────────────────────────────────────────────────────────────
# deploy calls `opencode mcp add` and looks for papercuts. Stubs keep every case
# off the real CLIs and the real config.
STUB="$WORK/stub"
mkdir -p "$STUB"
cat > "$STUB/opencode" <<'EOF'
#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
if os.environ.get("STUB_FAIL"):
    sys.exit("stub: mcp add failed")
assert args[:2] == ["mcp", "add"] and "--global" in args, args
path = os.path.join(os.environ["XDG_CONFIG_HOME"], "opencode", "opencode.json")
if "--" in args:
    entry = {"type": "local", "command": args[args.index("--") + 1:]}
else:
    entry = {"type": "remote", "url": args[args.index("--url") + 1]}
    if "--header" in args:
        key, value = args[args.index("--header") + 1].split("=", 1)
        entry["headers"] = {key: value}
data = json.load(open(path)) if os.path.exists(path) else {}
data.setdefault("mcp", {}).setdefault("servers", {})[args[2]] = entry
os.makedirs(os.path.dirname(path), exist_ok=True)
json.dump(data, open(path, "w"), indent=2)
EOF
printf '#!/bin/sh\nexit 0\n' > "$STUB/papercuts"
# Runs a command on a pseudo-terminal and answers its "[default]: " prompts.
cat > "$STUB/pty-drive.py" <<'EOF'
import os, pty, select, signal, sys
split = sys.argv.index("--")
answers, command = sys.argv[1:split], sys.argv[split + 1:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(command[0], command)
output, sent = b"", 0
while True:
    # A prompt that loops or waits fails the case instead of hanging the suite.
    if not select.select([fd], [], [], 60)[0] or sent > 20:
        os.kill(pid, signal.SIGKILL)
        sys.stdout.write(output.decode(errors="replace")[-2000:] + "\npty-drive: stuck\n")
        sys.exit(124)
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    output += chunk
    while output.count(b"]: ") > sent:
        os.write(fd, ((answers[sent] if sent < len(answers) else "") + "\n").encode())
        sent += 1
status = os.waitpid(pid, 0)[1]
sys.stdout.write(output.decode(errors="replace"))
sys.exit(os.waitstatus_to_exitcode(status))
EOF
chmod +x "$STUB/opencode" "$STUB/papercuts"
export PATH="$STUB:$PATH"
unset XDG_CONFIG_HOME OPENCODE_CONFIG_DIR OPENCODE_CONFIG

# ── fixture repo ────────────────────────────────────────────────────────────
FIX="$WORK/repo"
mkdir -p "$FIX/plugins/opencode-agent-board" "$FIX/plugins/keeper" \
         "$FIX/plugins-rune/good" "$FIX/plugins-rune/extra" \
         "$FIX/skills/cat/alpha" "$FIX/lib/tool"
cp "$SYNC_SH" "$FIX/sync.sh"
chmod +x "$FIX/sync.sh"
printf 'x\n' > "$FIX/plugins/opencode-agent-board/plugin.ts"
printf 'x\n' > "$FIX/plugins/keeper/plugin.ts"
printf '{}\n' > "$FIX/plugins/tsconfig.json"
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
if grep -q 'plugins/tsconfig.json' <<<"$out"; then bad "fresh-home dry run plans plugins/tsconfig.json"; printf '%s\n' "$out"; else pass "fresh-home dry run skips plugins/tsconfig.json"; fi

# ── case 2: deleted plugin keeps ignored files -> must prune ────────────────
H2="$WORK/h2"
mkdir -p "$H2"
out="$(run_sync "$H2" "$FIX" "$WORK/tmp" deploy main)" && rc=0 || rc=$?
[[ $rc -eq 0 ]] || { bad "first real deploy exits $rc"; printf '%s\n' "$out"; }
CFG="$H2/.config/opencode"
CLONE="$H2/.local/share/fazuh-agent/config"
if [[ -L "$CFG/plugins/opencode-agent-board" ]]; then pass "board plugin linked"; else bad "board plugin not linked"; fi
if [[ ! -e "$CFG/plugins/tsconfig.json" && ! -L "$CFG/plugins/tsconfig.json" ]]; then pass "plugins/tsconfig.json not linked"; else bad "plugins/tsconfig.json linked"; fi
out="$(run_sync "$H2" "$FIX" "$WORK/tmp" remove -n)" && rc=0 || rc=$?
if [[ $rc -eq 0 ]] && ! grep -q 'plugins/tsconfig.json' <<<"$out"; then pass "remove dry run skips plugins/tsconfig.json"; else bad "remove dry run lists plugins/tsconfig.json"; printf '%s\n' "$out"; fi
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
printf 'marker\n' > "$H7/.local/share/fazuh-agent/config/plugins/watch/untracked-marker"
out="$( cd "$FIX7" && env HOME="$H7" XDG_DATA_HOME="$H7/.local/share" TMPDIR="$WORK/tmp" \
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=protocol.file.allow GIT_CONFIG_VALUE_0=always \
  ./sync.sh deploy main )" && rc=0 || rc=$?
if [[ $rc -eq 0 && -f "$H7/.local/share/fazuh-agent/config/plugins/watch/untracked-marker" ]]; then
  pass "tracked submodule stays in the clone across redeploy"
else
  bad "tracked submodule was reinitialized"; printf '%s\n' "$out"
fi

# ── case 7b: a dropped Rune plugin submodule is removed and pruned ──────────
FIX7B="$WORK/repo7b"
SUB7B="$WORK/sub7b"
mkdir -p "$FIX7B/plugins-rune" "$FIX7B/skills/cat/alpha" "$SUB7B"
cp "$SYNC_SH" "$FIX7B/sync.sh"
chmod +x "$FIX7B/sync.sh"
printf 'id = "act"\n' > "$SUB7B/plugin.toml"
printf 'x\n' > "$SUB7B/init.js"
printf 'x\n' > "$FIX7B/skills/cat/alpha/SKILL.md"
git -C "$SUB7B" init -q -b main
git -C "$SUB7B" add -A
git -C "$SUB7B" -c user.name=t -c user.email=t@example.invalid commit -qm sub
git -C "$FIX7B" init -q -b main
git -C "$FIX7B" add -A
git -C "$FIX7B" -c user.name=t -c user.email=t@example.invalid commit -qm fixture
git -C "$FIX7B" -c protocol.file.allow=always -c user.name=t -c user.email=t@example.invalid \
  submodule add -q "$SUB7B" plugins-rune/act
git -C "$FIX7B" -c user.name=t -c user.email=t@example.invalid commit -qm add-submodule
H7B="$WORK/h7b"
mkdir -p "$H7B"
out="$( cd "$FIX7B" && env HOME="$H7B" XDG_DATA_HOME="$H7B/.local/share" TMPDIR="$WORK/tmp" \
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=protocol.file.allow GIT_CONFIG_VALUE_0=always \
  ./sync.sh deploy main )" && rc=0 || rc=$?
if [[ $rc -eq 0 && -L "$H7B/.local/share/rune-opencode/plugins/act" ]]; then
  pass "Rune submodule plugin linked"
else
  bad "Rune submodule plugin not linked"; printf '%s\n' "$out"
fi
git -C "$FIX7B" rm -q plugins-rune/act
git -C "$FIX7B" -c user.name=t -c user.email=t@example.invalid commit -qm drop-submodule
out="$( cd "$FIX7B" && env HOME="$H7B" XDG_DATA_HOME="$H7B/.local/share" TMPDIR="$WORK/tmp" \
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=protocol.file.allow GIT_CONFIG_VALUE_0=always \
  ./sync.sh deploy main )" && rc=0 || rc=$?
if [[ $rc -eq 0 ]]; then pass "Rune submodule removal deploy exits 0"; else bad "Rune submodule removal deploy exits $rc"; printf '%s\n' "$out"; fi
if [[ ! -e "$H7B/.local/share/fazuh-agent/config/plugins-rune/act" ]]; then
  pass "dropped Rune submodule is removed from the clone"
else
  bad "dropped Rune submodule stays in the clone"; printf '%s\n' "$out"
fi
if [[ ! -L "$H7B/.local/share/rune-opencode/plugins/act" ]]; then
  pass "dropped Rune submodule plugin is pruned"
else
  bad "dropped Rune submodule plugin link remains"; printf '%s\n' "$out"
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

# ── case 10: service config (papercuts MCP, Agent Board) ────────────────────
FIXS="$WORK/repo10"
mkdir -p "$FIXS/scripts" "$FIXS/skills/cat/alpha"
cp "$SYNC_SH" "$FIXS/sync.sh"
chmod +x "$FIXS/sync.sh"
cp "$(dirname "$SYNC_SH")/scripts/sync-services.py" "$FIXS/scripts/"
printf 'x\n' > "$FIXS/skills/cat/alpha/SKILL.md"
git -C "$FIXS" init -q -b main
git -C "$FIXS" add -A
git -C "$FIXS" -c user.name=t -c user.email=t@example.invalid commit -qm fixture

new_home() { mktemp -d "$WORK/svc.XXXXXX"; }
oc_json() { printf '%s/.config/opencode/opencode.json' "$1"; }
conf_of() { printf '%s/.config/fazuh-agent/sync.conf' "$1"; }
board_of() { printf '%s/.config/agent-board/plugin.json' "$1"; }
write_conf() { mkdir -p "$(dirname "$(conf_of "$1")")"; printf '%s\n' "${@:2}" > "$(conf_of "$1")"; }
svc() { # <home> <sync args...> — sets out and rc
  out="$(run_sync "$1" "$FIXS" "$WORK/tmp" "${@:2}" </dev/null)" && rc=0 || rc=$?
}
pty_run() { # <home> <answers...> -- <command...> — sets out and rc
  local home="$1" answers=()
  shift
  while [[ "$1" != "--" ]]; do answers+=("$1"); shift; done
  shift
  out="$( cd "$FIXS" && env HOME="$home" XDG_DATA_HOME="$home/.local/share" TMPDIR="$WORK/tmp" \
    python3 "$STUB/pty-drive.py" "${answers[@]}" -- "$@" )" && rc=0 || rc=$?
}
pty_sync() { # <home> <answers...> -- <sync args...>
  local head=()
  while [[ "$1" != "--" ]]; do head+=("$1"); shift; done
  shift
  pty_run "${head[@]}" -- ./sync.sh "$@"
}
said() { grep -qF -- "$1" <<<"$out"; }
unsaid() { ! grep -qF -- "$1" <<<"$out"; }
snapshot() { cp "$(oc_json "$1")" "$WORK/before.json" 2>/dev/null || printf 'missing\n' > "$WORK/before.json"; }
check() { # <label> <command...>
  if "${@:2}" >/dev/null 2>&1; then pass "$1"; else bad "$1"; printf '%s\n' "$out"; fi
}
row() { grep -Eq "^  $1 +$2 " <<<"$out"; }
has() { jq -e "$2" "$1"; }

H="$(new_home)"
svc "$H" deploy -n main
check "dry run plans the papercuts entry" row create mcp/papercuts
check "dry run writes no config" test ! -e "$(oc_json "$H")"

svc "$H" deploy main
check "deploy without a terminal exits 0" test "$rc" -eq 0
check "and never asks" unsaid 'First run'
check "and says why" said 'no terminal' 
check "no address gives a local papercuts server" \
  has "$(oc_json "$H")" ".mcp.servers.papercuts.command == [\"$STUB/papercuts\", \"mcp\"]"
check "no settings file is made without a terminal" test ! -e "$(conf_of "$H")"
snapshot "$H"
svc "$H" deploy main
check "redeploy keeps the entry" row keep mcp/papercuts
check "redeploy leaves the config byte-identical" cmp "$WORK/before.json" "$(oc_json "$H")"

H="$(new_home)"
svc "$H" deploy --no-mcp main
check "--no-mcp deploys" test "$rc" -eq 0
check "--no-mcp writes no config" test ! -e "$(oc_json "$H")"
write_conf "$H" 'mcp=off'
svc "$H" deploy main
check "mcp=off deploys" test "$rc" -eq 0
check "mcp=off writes no config" test ! -e "$(oc_json "$H")"

H="$(new_home)"
printf 'sekrit-token' > "$H/tok"
write_conf "$H" 'papercuts_url=https://one.example.com/mcp' 'papercuts_token_file=~/tok'
svc "$H" deploy main
check "address and token file give a remote server" has "$(oc_json "$H")" \
  '.mcp.servers.papercuts | .url == "https://one.example.com/mcp" and .headers.Authorization == "Bearer {file:~/tok}"'
if grep -q sekrit <<<"$out" || grep -q sekrit "$(oc_json "$H")"; then bad "token leaked"; else pass "token is never read into output or config"; fi

write_conf "$H" 'papercuts_url=https://two.example.com/mcp' 'papercuts_token_file=~/tok'
snapshot "$H"
svc "$H" deploy main
check "a different address stops the deploy" test "$rc" -ne 0
check "and is reported as a collision" row collision mcp/papercuts
check "and writes nothing" cmp "$WORK/before.json" "$(oc_json "$H")"
svc "$H" deploy -f main
check "-f replaces the address" has "$(oc_json "$H")" '.mcp.servers.papercuts.url == "https://two.example.com/mcp"'
check "-f keeps a copy of the old config" \
  grep -rq one.example.com "$H/.local/share/fazuh-agent/backups" --include=opencode.json

# Old flat form, with comments and trailing commas.
H="$(new_home)"
mkdir -p "$H/.config/opencode"
printf '%s\n' '{' '  // hand written' '  "mcp": {' \
  '    "papercuts": { "type": "remote", "url": "https://one.example.com/mcp", "enabled": false, },' \
  '  },' '}' > "$(oc_json "$H")"
snapshot "$H"
write_conf "$H" 'papercuts_url=https://one.example.com/mcp'
svc "$H" deploy main
check "a matching old-form entry is kept" row keep mcp/papercuts
check "and not duplicated" cmp "$WORK/before.json" "$(oc_json "$H")"

H="$(new_home)"
mkdir -p "$H/.config/opencode"
printf '{}\n' > "$(oc_json "$H")"
printf '{"mcp":{"servers":{"papercuts":{"type":"remote","url":"https://old.example.com/mcp"}}}}\n' > "$(oc_json "$H")c"
write_conf "$H" 'papercuts_url=https://one.example.com/mcp'
svc "$H" deploy -f main
check "an entry opencode.jsonc overrides is left for the user" row skip mcp/papercuts
check "and deploy still succeeds" test "$rc" -eq 0

H="$(new_home)"
mkdir -p "$H/.config/opencode"
printf '{ broken\n' > "$(oc_json "$H")"
svc "$H" deploy main
check "an unreadable config is skipped" row skip mcp/papercuts
check "and left alone" grep -qx '{ broken' "$(oc_json "$H")"

H="$(new_home)"
write_conf "$H" 'mcp=off' 'board_url=https://one.example.com/api/board' 'board_token_file=~/.config/agent-board/token'
svc "$H" deploy main
check "board address is written" has "$(board_of "$H")" '. == {"url": "https://one.example.com/api/board"}'
check "board settings are private" test "$(stat -c %a "$(board_of "$H")" 2>/dev/null)" = 600
svc "$H" deploy main
check "redeploy keeps the board address" row keep board/plugin.json
printf '{"url":"https://old.example.com/api/board","wake":false}\n' > "$(board_of "$H")"
svc "$H" deploy main
check "a different board address is a collision" row collision board/plugin.json
svc "$H" deploy -f main
check "-f replaces it and keeps other keys" has "$(board_of "$H")" \
  '.url == "https://one.example.com/api/board" and .wake == false'

H="$(new_home)"
svc "$H" setup
check "setup without a terminal fails" test "$rc" -ne 0
check "because there is no terminal" said 'setup needs a terminal'
check "and writes nothing" test ! -e "$(conf_of "$H")"

# Half a terminal is not a terminal: the answers or the questions would be lost.
pty_run "$H" -- bash -c 'set -o pipefail; ./sync.sh deploy main | cat'
check "deploy with piped output does not ask" unsaid 'First run'
check "and deploys" test "$rc" -eq 0
pty_run "$H" -- bash -c 'set -o pipefail; ./sync.sh setup | cat'
check "setup with piped output fails" test "$rc" -ne 0
pty_run "$H" -- bash -c './sync.sh deploy main </dev/null'
check "deploy with no input terminal does not ask" unsaid 'First run'
pty_run "$H" -- bash -c './sync.sh setup </dev/null'
check "setup with no input terminal fails" said 'setup needs a terminal'
pty_sync "$H" -- setup -n
check "setup has no dry run" said 'no dry run'
check "and setup -n writes nothing" test ! -e "$(conf_of "$H")"

H="$(new_home)"
pty_sync "$H" 'not-a-url' 'https://one.example.com/mcp' '' '' -- deploy main
check "first deploy at a terminal runs setup" grep -q 'First run' <<<"$out"
check "a bad address is asked again" grep -q 'enter an http' <<<"$out"
check "setup saves the answers" grep -qx 'papercuts_url=https://one.example.com/mcp' "$(conf_of "$H")"
check "the settings file is private" test "$(stat -c %a "$(conf_of "$H")" 2>/dev/null)" = 600
check "and deploy uses them" has "$(oc_json "$H")" \
  '.mcp.servers.papercuts.headers.Authorization == "Bearer {file:~/.config/fazuh-agent/secrets/mcp/papercuts_token}"'
pty_sync "$H" -- deploy main
if grep -q 'First run' <<<"$out"; then bad "second deploy asks again"; else pass "second deploy does not ask"; fi
check "and succeeds" test "$rc" -eq 0

pty_sync "$H" '' '' 'https://one.example.com/api/board' '' -- setup
check "setup keeps a value on Enter" grep -qx 'papercuts_url=https://one.example.com/mcp' "$(conf_of "$H")"
check "setup adds a board address" grep -qx 'board_url=https://one.example.com/api/board' "$(conf_of "$H")"
pty_sync "$H" '-' '-' -- setup
check "setup clears a value on -" grep -qx 'papercuts_url=' "$(conf_of "$H")"
check "and exits 0" test "$rc" -eq 0

# A machine that is already configured: Enter through setup keeps what it has.
H="$(new_home)"
mkdir -p "$H/.config/opencode"
printf '{"mcp":{"servers":{"papercuts":{"type":"remote","url":"https://have.example.com/mcp","headers":{"Authorization":"Bearer {file:~/have}"}}}}}\n' > "$(oc_json "$H")"
snapshot "$H"
pty_sync "$H" '' '' '' -- deploy main
check "setup offers the current address" grep -qx 'papercuts_url=https://have.example.com/mcp' "$(conf_of "$H")"
check "and the current token file" grep -qx 'papercuts_token_file=~/have' "$(conf_of "$H")"
check "so the config is unchanged" cmp "$WORK/before.json" "$(oc_json "$H")"

# Enter through setup must keep a working entry, whatever form its auth takes.
for headers in '{"Authorization":"Bearer literal-value"}' '{}' '{"Authorization":"Bearer {env:PC_TOKEN}"}' \
    '{"Authorization":"Bearer {file:relative/token}"}'; do
  H="$(new_home)"
  mkdir -p "$H/.config/opencode"
  printf '{"mcp":{"servers":{"papercuts":{"type":"remote","url":"https://have.example.com/mcp","headers":%s}}}}\n' \
    "$headers" > "$(oc_json "$H")"
  snapshot "$H"
  pty_sync "$H" '' '' '' -- deploy main
  check "Enter keeps auth $headers" cmp "$WORK/before.json" "$(oc_json "$H")"
  check "and deploy succeeds" test "$rc" -eq 0
  svc "$H" deploy main
  check "and so does the next unattended one" test "$rc" -eq 0
done

H="$(new_home)"
mkdir -p "$H/.config/opencode"
printf '{"mcp":{"servers":{"papercuts":{"type":"remote","url":"{env:PC_URL}"}}}}\n' > "$(oc_json "$H")"
snapshot "$H"
pty_sync "$H" '' '' -- deploy main
check "an address that is not http(s) does not loop" test "$rc" -eq 0
check "and is kept" cmp "$WORK/before.json" "$(oc_json "$H")"

# A blank saved without an address is not an answer about the token.
H="$(new_home)"
write_conf "$H" 'papercuts_url=' 'papercuts_token_file='
pty_sync "$H" 'https://one.example.com/mcp' '' '' -- setup
check "a new address still gets the default token file" grep -qx \
  'papercuts_token_file=~/.config/fazuh-agent/secrets/mcp/papercuts_token' "$(conf_of "$H")"

# A token pasted where a path belongs.
H="$(new_home)"
pty_sync "$H" 'https://one.example.com/mcp' 'pasted-secret-value' '' '' -- deploy main
check "a pasted token is asked again" said 'not the token'
check "it shows only as the terminal echo of the typing" \
  test "$(grep -c 'pasted-secret-value' <<<"$out")" -eq 1
if grep -rqs pasted-secret-value "$H/.config"; then bad "pasted token was stored"; else pass "pasted token is not stored"; fi

H="$(new_home)"
write_conf "$H" 'papercuts_url=https://one.example.com/mcp' 'papercuts_token_file=pasted-secret-value'
svc "$H" deploy main
check "a token in sync.conf stops the deploy" test "$rc" -ne 0
check "without printing it" unsaid 'pasted-secret-value'
check "and writes no config" test ! -e "$(oc_json "$H")"
pty_sync "$H" '' '' '' -- setup
check "setup repairs it" grep -qx \
  'papercuts_token_file=~/.config/fazuh-agent/secrets/mcp/papercuts_token' "$(conf_of "$H")"
check "without printing it either" unsaid 'pasted-secret-value'

# -f names what the replaced entry loses.
H="$(new_home)"
mkdir -p "$H/.config/opencode"
printf '{"mcp":{"papercuts":{"type":"remote","url":"https://old.example.com/mcp","enabled":false,"headers":{"Authorization":"Bearer literal-value"}}}}\n' > "$(oc_json "$H")"
write_conf "$H" 'papercuts_url=https://one.example.com/mcp'
svc "$H" deploy -f -n main
check "a dropped auth header is named" said 'the Authorization header'
check "a dropped old-form field is named" said 'drops enabled'
check "and its value is not printed" unsaid 'literal-value'

# Agent Board token files follow their server.
H="$(new_home)"
mkdir -p "$H/.config/agent-board"
printf '{"tokenFile":"~/my-board-token"}\n' > "$(board_of "$H")"
write_conf "$H" 'mcp=off' 'board_url=https://one.example.com/api/board' 'board_token_file=~/.config/agent-board/token'
svc "$H" deploy main
check "a custom tokenFile without a url is a collision" row collision board/plugin.json
check "and is kept" has "$(board_of "$H")" '.tokenFile == "~/my-board-token"'
printf '{"url":"https://old.example.com/api/board","tokenFile":"~/old-token"}\n' > "$(board_of "$H")"
write_conf "$H" 'mcp=off' 'board_url=https://one.example.com/api/board'
svc "$H" deploy -f main
check "a new address does not inherit the old token file" has "$(board_of "$H")" \
  '. == {"url": "https://one.example.com/api/board"}'
check "and the row says so" said 'drops tokenFile'

# A failed write does not leave the deploy half done.
H="$(new_home)"
write_conf "$H" 'board_url=https://one.example.com/api/board'
STUB_FAIL=1 svc "$H" deploy main
check "a failed mcp add still deploys" test "$rc" -eq 0
check "and is reported" said 'not configured: mcp/papercuts'
check "the repo pointer is written" test -f "$H/.config/opencode/.agent-repo"
check "the other service is written" test -f "$(board_of "$H")"

# A service collision refuses the deploy before the clone moves.
H="$(new_home)"
svc "$H" deploy main
clone_head() { git -C "$H/.local/share/fazuh-agent/config" rev-parse HEAD; }
head_before="$(clone_head)"
printf 'y\n' >> "$FIXS/skills/cat/alpha/SKILL.md"
git -C "$FIXS" -c user.name=t -c user.email=t@example.invalid commit -qam change
write_conf "$H" 'papercuts_url=https://one.example.com/mcp'
svc "$H" deploy main
check "a service collision stops the deploy" test "$rc" -ne 0
check "before the clone moves" test "$(clone_head)" = "$head_before"

exit "$fail"
