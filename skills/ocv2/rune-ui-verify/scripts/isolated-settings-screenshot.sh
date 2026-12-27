#!/usr/bin/env bash
# Render a Rune settings page or named scene offscreen, in an isolated profile and server, to a full-frame PNG.
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: isolated-settings-screenshot.sh --plugin-dir DIR --out FILE [--page PAGE_ID | --scene NAME] [options]

Render a Rune settings page or a named Rune scene from a plugin directory with
Rune's built-in offscreen capture (--snap), never touching the live desktop or
profile.

Required:
  --plugin-dir DIR        Rune plugin folder (with plugin.toml) or folder of plugins
  --out FILE              Output PNG path

Route (give --page or --scene; a server implies --scene settings):
  --page ID               Settings page contribution key, e.g. <plugin>.<page>
                          Opens Settings (mod+,) and selects the page.
  --scene NAME            Rune scene to open, e.g. session (default settings
                          with a server). Without --page the script runs only
                          --extra-script events.

Layout:
  --width N               Viewport width in points (default 1920)
  --height N              Viewport height in points (default 1200)
  --layout auto|rail|menu Page navigation (default auto by window width)
  --at SECONDS            Virtual capture time (default 4.0)
  --scale N               Device scale factor (default 1)
  --theme dark|light      Optional appearance
  --extra-script FILE     Extra Rune --script events (JSON array or {"events": [...]})
  --app PATH              Rune binary (default RUNE_APP, then $HOME/Apps/opencode-dev/OpenCode-Dev.AppImage, then opencode-dev on PATH)

Server (only for pages that read data over server RPC):
  --server-plugin PKG    Server plugin package path; repeatable (starts an isolated server)
  --server-config FILE   opencode.json for the isolated server (instead of --server-plugin)
  --warm-rpc ID/METHOD   Warm an RPC on the script's own server; repeatable (not with --server)
  --server URL           Use an already-running isolated server instead of starting one
  --password PW          Password for --server (only with --server)
  --opencode PATH        opencode server binary (default OPENCODE_BIN or opencode on PATH)

Other:
  --timeout N             Rune run timeout in seconds (default 60)
  --keep                  Keep the temp root after the run (includes tree.json)
  --verbose               Print the Rune run log on success
  --help                  Show this help

Environment:
  RUNE_UI_VERIFY_ROOT     Temp root (default /tmp/opencode/rune-ui-verify-<pid>, removed on exit)
  RUNE_APP                Default Rune binary
  OPENCODE_BIN            Default opencode server binary
USAGE
}

die() { echo "isolated-settings-screenshot: $*" >&2; exit 1; }
need_arg() { [[ $# -ge 2 && "$2" != --* ]] || die "$1 needs a value"; }

PLUGIN_DIR=""
PAGE=""
OUT=""
WIDTH=1920
HEIGHT=1200
LAYOUT=auto
AT=4.0
SCALE=1
THEME=""
SCENE=""
RUNE_TIMEOUT=60
EXTRA_SCRIPT=""
APP="${RUNE_APP:-}"
OPENCODE_BIN="${OPENCODE_BIN:-opencode}"
SERVER_PLUGINS=()
WARM_RPCS=()
SERVER_CONFIG=""
SERVER_URL=""
SERVER_PASSWORD=""
KEEP=0
VERBOSE=0

args=()
for arg in "$@"; do
  if [[ "$arg" == --*=* ]]; then
    args+=("${arg%%=*}" "${arg#*=}")
  else
    args+=("$arg")
  fi
done
set -- "${args[@]}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --plugin-dir) need_arg "$@"; PLUGIN_DIR=$2; shift 2 ;;
    --page) need_arg "$@"; PAGE=$2; shift 2 ;;
    --out) need_arg "$@"; OUT=$2; shift 2 ;;
    --width) need_arg "$@"; WIDTH=$2; shift 2 ;;
    --height) need_arg "$@"; HEIGHT=$2; shift 2 ;;
    --layout) need_arg "$@"; LAYOUT=$2; shift 2 ;;
    --at) need_arg "$@"; AT=$2; shift 2 ;;
    --scale) need_arg "$@"; SCALE=$2; shift 2 ;;
    --theme) need_arg "$@"; THEME=$2; shift 2 ;;
    --scene) need_arg "$@"; SCENE=$2; shift 2 ;;
    --extra-script) need_arg "$@"; EXTRA_SCRIPT=$2; shift 2 ;;
    --app) need_arg "$@"; APP=$2; shift 2 ;;
    --server-plugin) need_arg "$@"; SERVER_PLUGINS+=("$2"); shift 2 ;;
    --server-config) need_arg "$@"; SERVER_CONFIG=$2; shift 2 ;;
    --warm-rpc) need_arg "$@"; WARM_RPCS+=("$2"); shift 2 ;;
    --server) need_arg "$@"; SERVER_URL=$2; shift 2 ;;
    --password) need_arg "$@"; SERVER_PASSWORD=$2; shift 2 ;;
    --opencode) need_arg "$@"; OPENCODE_BIN=$2; shift 2 ;;
    --timeout) need_arg "$@"; RUNE_TIMEOUT=$2; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --verbose) VERBOSE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

[[ -n "$PLUGIN_DIR" ]] || die "--plugin-dir is required"
[[ -d "$PLUGIN_DIR" ]] || die "plugin dir not found: $PLUGIN_DIR"
if [[ -z "$PAGE" && -z "$SCENE" && -z "$SERVER_URL" && -z "$SERVER_CONFIG" && ${#SERVER_PLUGINS[@]} -eq 0 ]]; then
  die "--page or --scene is required"
fi
[[ -n "$OUT" ]] || die "--out is required"
[[ "$WIDTH" =~ ^[1-9][0-9]*$ ]] || die "--width must be a positive integer"
[[ "$HEIGHT" =~ ^[1-9][0-9]*$ ]] || die "--height must be a positive integer"
[[ "$AT" =~ ^[0-9]+([.][0-9]+)?$ && "$AT" =~ [1-9] ]] || die "--at must be a positive number"
[[ "$SCALE" =~ ^[0-9]+([.][0-9]+)?$ && "$SCALE" =~ [1-9] ]] || die "--scale must be a positive number"
[[ "$RUNE_TIMEOUT" =~ ^[1-9][0-9]*$ ]] || die "--timeout must be a positive integer"
case "$THEME" in ""|dark|light) ;; *) die "--theme must be dark or light" ;; esac
case "$LAYOUT" in auto|rail|menu) ;; *) die "--layout must be auto, rail, or menu" ;; esac
[[ "$OUT" == */ ]] && die "--out must be a file path"
[[ -d "$OUT" ]] && die "--out is a directory: $OUT"
if [[ -n "$SERVER_PASSWORD" && "$SERVER_PASSWORD" == *$'\n'* ]]; then
  die "--password must not contain newlines"
fi
if [[ "$LAYOUT" == auto ]]; then
  # Settings content gets the panel width: window width minus 8 pt inset each side.
  # Rune's settings shell narrows when that view width is < 800
  # (opencode-rune features/settings/src/shell.rs:62), i.e. window width < 816.
  if (( WIDTH - 16 < 800 )); then LAYOUT=menu; else LAYOUT=rail; fi
fi
if [[ -z "$APP" ]]; then
  if [[ -x "$HOME/Apps/opencode-dev/OpenCode-Dev.AppImage" ]]; then
    APP="$HOME/Apps/opencode-dev/OpenCode-Dev.AppImage"
  else
    APP=$(command -v opencode-dev 2>/dev/null || true)
  fi
fi
[[ -n "$APP" && -x "$APP" ]] || die "Rune binary not found; pass --app PATH or set RUNE_APP"
PLUGIN_DIR=$(cd "$PLUGIN_DIR" && pwd)
if [[ -n "$EXTRA_SCRIPT" ]]; then
  [[ -f "$EXTRA_SCRIPT" ]] || die "extra script not found: $EXTRA_SCRIPT"
  EXTRA_SCRIPT=$(cd "$(dirname "$EXTRA_SCRIPT")" && pwd)/$(basename "$EXTRA_SCRIPT")
fi
if [[ -n "$SERVER_CONFIG" ]]; then
  [[ -f "$SERVER_CONFIG" ]] || die "server config not found: $SERVER_CONFIG"
  SERVER_CONFIG=$(cd "$(dirname "$SERVER_CONFIG")" && pwd)/$(basename "$SERVER_CONFIG")
fi
for i in "${!SERVER_PLUGINS[@]}"; do
  p="${SERVER_PLUGINS[$i]}"
  if [[ -d "$p" ]]; then SERVER_PLUGINS[i]=$(cd "$p" && pwd); fi
done
for spec in "${WARM_RPCS[@]}"; do
  [[ "$spec" =~ ^[^/]+/[^/]+$ ]] || die "--warm-rpc expects <rpc-id>/<method>"
done
if [[ -n "$SERVER_CONFIG" && ${#SERVER_PLUGINS[@]} -gt 0 ]]; then
  die "--server-config cannot be combined with --server-plugin"
fi
if [[ -n "$SERVER_URL" && ( ${#SERVER_PLUGINS[@]} -gt 0 || -n "$SERVER_CONFIG" ) ]]; then
  die "--server cannot be combined with --server-plugin or --server-config"
fi
if [[ -n "$SERVER_URL" && ${#WARM_RPCS[@]} -gt 0 ]]; then
  die "--warm-rpc cannot be used with --server; use --server-plugin or --server-config"
fi
if [[ -z "$SERVER_URL" && -z "$SERVER_CONFIG" && ${#SERVER_PLUGINS[@]} -eq 0 && ${#WARM_RPCS[@]} -gt 0 ]]; then
  die "--warm-rpc needs --server-plugin or --server-config"
fi
if [[ -n "$SERVER_URL" ]]; then
  [[ -n "$SERVER_PASSWORD" ]] || die "--server needs --password"
elif [[ -n "$SERVER_PASSWORD" ]]; then
  die "--password requires --server"
fi
OUT_DIR=$(dirname "$OUT")
mkdir -p "$OUT_DIR"
OUT="$(cd "$OUT_DIR" && pwd)/$(basename "$OUT")"

ROOT="${RUNE_UI_VERIFY_ROOT:-/tmp/opencode/rune-ui-verify-$$}"
if [[ -e "$ROOT" ]]; then die "temp root already exists: $ROOT"; fi
SERVER_PID=""
RUNE_PID=""

kill_tree() {
  local pid="$1"
  [[ -n "$pid" ]] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 40); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -KILL "$pid" 2>/dev/null || true
}

kill_rune_group() {
  local pid="$1"
  [[ -n "$pid" ]] || return 0
  if kill -0 -- "-$pid" 2>/dev/null; then
    kill -TERM -- "-$pid" 2>/dev/null || true
    for _ in $(seq 1 40); do
      kill -0 -- "-$pid" 2>/dev/null || return 0
      sleep 0.1
    done
    kill -KILL -- "-$pid" 2>/dev/null || true
  fi
  kill_tree "$pid"
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  kill_rune_group "${RUNE_PID:-}"
  kill_tree "${SERVER_PID:-}"
  if [[ "$KEEP" == 1 ]]; then
    echo "kept temp root: $ROOT" >&2
  else
    rm -rf -- "$ROOT"
  fi
  exit "$rc"
}
trap cleanup EXIT INT TERM

mkdir -p "$(dirname "$ROOT")"
mkdir "$ROOT"
chmod 700 "$ROOT"
mkdir -p "$ROOT/home" "$ROOT/rune" "$ROOT/data" "$ROOT/config" "$ROOT/cache" "$ROOT/state" "$ROOT/runtime" "$ROOT/project" "$ROOT/logs"
chmod 700 "$ROOT/runtime" "$ROOT/logs"

curl_auth() {
  local pw="${SERVER_PASSWORD//\\/\\\\}"
  pw="${pw//\"/\\\"}"
  printf 'user = "opencode:%s"\n' "$pw" | curl --config - "$@"
}

if [[ -z "$SERVER_URL" && ( -n "$SERVER_CONFIG" || ${#SERVER_PLUGINS[@]} -gt 0 ) ]]; then
  command -v "$OPENCODE_BIN" >/dev/null 2>&1 || die "opencode binary not found: $OPENCODE_BIN (pass --opencode PATH)"
  project="$ROOT/project"
  if [[ -n "$SERVER_CONFIG" ]]; then
    cp "$SERVER_CONFIG" "$project/opencode.json"
  else
    python3 - "$project/opencode.json" "${SERVER_PLUGINS[@]}" <<'PY'
import json, sys
out, *packages = sys.argv[1:]
with open(out, "w") as f:
    json.dump({"plugins": [{"package": p} for p in packages]}, f, indent=2)
    f.write("\n")
PY
  fi
  port=$(python3 - <<'PY'
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()
PY
)
  server_log="$ROOT/logs/server.log"
  server_log_tail() {
    local lines="${1:-40}"
    tail -n "$lines" "$server_log" 2>/dev/null | sed -E 's/(server password )[^[:space:]]+/\1[redacted]/g' >&2 || true
  }
  : > "$server_log"
  chmod 600 "$server_log"
  (
    cd "$project"
    exec env -i PATH="/usr/local/bin:/usr/bin:/bin" \
      HOME="$ROOT/home" \
      XDG_DATA_HOME="$ROOT/data" XDG_CONFIG_HOME="$ROOT/config" XDG_CACHE_HOME="$ROOT/cache" \
      XDG_STATE_HOME="$ROOT/state" XDG_RUNTIME_DIR="$ROOT/runtime" \
      OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_SHARE=1 \
      "$OPENCODE_BIN" serve --hostname 127.0.0.1 --port "$port" --print-logs --log-level info
  ) > "$server_log" 2>&1 < /dev/null &
  SERVER_PID=$!
  SERVER_URL="http://127.0.0.1:$port"
  SERVER_PASSWORD=""
  for _ in $(seq 1 80); do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      server_log_tail 40
      die "isolated server exited before it started"
    fi
    SERVER_PASSWORD=$(sed -n 's/^server password //p' "$server_log" | head -1)
    [[ -n "$SERVER_PASSWORD" ]] && break
    sleep 0.25
  done
  [[ -n "$SERVER_PASSWORD" ]] || { server_log_tail 40; die "isolated server printed no password"; }
  up=0
  for _ in $(seq 1 80); do
    if curl_auth -sf -m 2 "$SERVER_URL/api/info" >/dev/null 2>&1; then up=1; break; fi
    sleep 0.25
  done
  [[ "$up" == 1 ]] || { server_log_tail 40; die "isolated server did not answer"; }
  session_body=$(python3 - "$project" <<'PY'
import json, sys
print(json.dumps({"location": {"directory": sys.argv[1]}}))
PY
)
  curl_auth -sf -m 10 -H 'content-type: application/json' \
    -d "$session_body" "$SERVER_URL/api/session" >/dev/null \
    || { server_log_tail 40; die "could not create an isolated server session"; }
  encoded_dir=$(python3 - "$project" <<'PY'
import sys, urllib.parse
print(urllib.parse.quote(sys.argv[1], safe=""))
PY
)
  for spec in "${WARM_RPCS[@]}"; do
    rpc_id="${spec%%/*}"
    method="${spec#*/}"
    ok=0
    for _ in $(seq 1 60); do
      resp=$(curl_auth -s -m 5 -H 'content-type: application/json' \
        -d '{"input":{}}' -w '\n%{http_code}' \
        "$SERVER_URL/api/rpc/$rpc_id/$method?location%5Bdirectory%5D=$encoded_dir" || true)
      code="${resp##*$'\n'}"
      payload="${resp%$'\n'*}"
      if [[ "$code" == 200 && "$payload" == *'"output"'* ]]; then ok=1; break; fi
      sleep 0.25
    done
    [[ "$ok" == 1 ]] || { server_log_tail 60; die "warm RPC $spec did not succeed"; }
  done
fi

if [[ -z "$SCENE" && -n "$SERVER_URL" ]]; then SCENE=settings; fi

python3 - "$ROOT/script.json" "$PAGE" "$LAYOUT" "$EXTRA_SCRIPT" <<'PY'
import json, sys
out, page, layout, extra = sys.argv[1:5]
events = []
if page:
    events.append({"t": 0.5, "type": "key", "name": ",", "cmd": True})
    if layout == "menu":
        events.append({"t": 1.2, "type": "tap", "key": "settings-mobile-menu"})
        events.append({"t": 2.0, "type": "tap", "key": "popup-item-" + page})
    else:
        events.append({"t": 1.2, "type": "tap", "key": "settings-nav-" + page})
if extra:
    with open(extra) as f:
        data = json.load(f)
    if isinstance(data, dict):
        data = data.get("events")
    if not isinstance(data, list):
        raise SystemExit('--extra-script must be a JSON array or {"events": [...]}')
    events.extend(data)
with open(out, "w") as f:
    json.dump({"events": events}, f, indent=2)
    f.write("\n")
PY

app_args=(
  --snap "$ROOT/out.png"
  --tree "$ROOT/tree.json"
  --size "${WIDTH}x${HEIGHT}"
  --scale "$SCALE"
  --at "$AT"
  --plugin-dir "$PLUGIN_DIR"
  --script "$ROOT/script.json"
)
[[ -n "$THEME" ]] && app_args+=(--theme "$THEME")
[[ -n "$SCENE" ]] && app_args+=(--scene "$SCENE")
[[ -n "$SERVER_URL" ]] && app_args+=(--live --server "$SERVER_URL" --realtime)

run_log="$ROOT/logs/run.log"
command -v setsid >/dev/null 2>&1 || die "setsid (util-linux) not found"
timed_out=0
set +e
setsid env -i \
  PATH="/usr/local/bin:/usr/bin:/bin" \
  HOME="$ROOT/home" \
  RUNE_DIRS_ROOT="$ROOT/rune" \
  XDG_DATA_HOME="$ROOT/data" \
  XDG_CONFIG_HOME="$ROOT/config" \
  XDG_CACHE_HOME="$ROOT/cache" \
  XDG_STATE_HOME="$ROOT/state" \
  XDG_RUNTIME_DIR="$ROOT/runtime" \
  OPENCODE_SERVER_PASSWORD="$SERVER_PASSWORD" \
  OPENCODE_DISABLE_AUTOUPDATE=1 \
  OPENCODE_DISABLE_SHARE=1 \
  "$APP" "${app_args[@]}" > "$run_log" 2>&1 &
RUNE_PID=$!
deadline=$((SECONDS + RUNE_TIMEOUT))
while kill -0 "$RUNE_PID" 2>/dev/null; do
  if (( SECONDS >= deadline )); then
    timed_out=1
    kill -TERM -- "-$RUNE_PID" 2>/dev/null || kill -TERM "$RUNE_PID" 2>/dev/null || true
    sleep 0.5
    kill -KILL -- "-$RUNE_PID" 2>/dev/null || true
    break
  fi
  sleep 0.1
done
wait "$RUNE_PID" 2>/dev/null
rc=$?
[[ "$timed_out" == 1 ]] && rc=124
RUNE_PID=""
set -e
if [[ $rc -ne 0 || ! -s "$ROOT/out.png" ]]; then
  echo "capture failed (exit $rc)" >&2
  tail -40 "$run_log" >&2 || true
  exit 1
fi
mv "$ROOT/out.png" "$OUT"
if [[ "$VERBOSE" == 1 ]]; then cat "$run_log"; fi
echo "wrote $OUT"
if command -v file >/dev/null 2>&1; then file "$OUT" >&2; fi
