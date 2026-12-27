#!/usr/bin/env bash
# Tests for scripts/isolated-service: generated config carries the live
# provider definitions under the key the server reads, and credentials land
# under the isolated XDG_DATA_HOME/opencode.
#
# Uses a stub opencode binary that only answers /api/session. Run from
# anywhere: tests/isolated-service-test.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ISOLATED="$(cd "$SCRIPT_DIR/.." && pwd)/scripts/isolated-service"
[[ -x "$ISOLATED" ]] || { echo "isolated-service not found at $ISOLATED" >&2; exit 1; }

WORK="$(mktemp -d)"
ROOTS=()
# shellcheck disable=SC2329 # invoked from the EXIT trap below
cleanup() {
  local root
  for root in "${ROOTS[@]}"; do
    if [[ -f "$root/pid" ]]; then
      "$ISOLATED" stop --root "$root" >/dev/null 2>&1 || true
    fi
  done
  rm -rf "$WORK"
}
trap cleanup EXIT

fail=0
pass() { printf 'ok   %s\n' "$1"; }
bad() { printf 'FAIL %s\n' "$1"; fail=1; }

free_port() {
  python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()'
}

STUB="$WORK/stub"
mkdir -p "$STUB"
cat > "$STUB/opencode" <<'EOF'
#!/usr/bin/env python3
import http.server, sys

args = sys.argv[1:]
port = int(args[args.index("--port") + 1])


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        ok = self.path.startswith("/api/session")
        body = b'{"data":[]}'
        self.send_response(200 if ok else 404)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if ok:
            self.wfile.write(body)

    def log_message(self, *args):
        pass


http.server.HTTPServer(("127.0.0.1", port), Handler).serve_forever()
EOF
chmod +x "$STUB/opencode"

# ── Live XDG paths, JSONC config, legacy auth.json fallback ────────────────
H_A="$WORK/a"
mkdir -p "$H_A/home" "$H_A/config/opencode" "$H_A/data/opencode"
cat > "$H_A/config/opencode/opencode.json" <<'EOF'
{
  // the live config is JSONC with a trailing comma
  "provider": {
    "fixture": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Fixture",
      "options": { "baseURL": "http://127.0.0.1:1/v1", },
      "models": { "m1": { "name": "M1" }, },
    },
  },
}
EOF
printf '%s\n' '{"fixture":{"type":"api","key":"fixture-key"}}' > "$H_A/data/opencode/auth.json"
printf '%s\n' '{"accounts":[]}' > "$H_A/data/opencode/account.json"
chmod 600 "$H_A/data/opencode/auth.json" "$H_A/data/opencode/account.json"

ROOT_A="$WORK/root-a"
ROOTS+=("$ROOT_A")
PORT_A="$(free_port)"
if out="$(env HOME="$H_A/home" XDG_CONFIG_HOME="$H_A/config" XDG_DATA_HOME="$H_A/data" \
    ISOLATED_SERVICE_PLUGINS=" " ISOLATED_SERVICE_LIBS=" " \
    OPENCODE_BIN="$STUB/opencode" "$ISOLATED" start --root "$ROOT_A" --port "$PORT_A" 2>&1)"; then
  pass "xdg: isolated-service start"
else
  bad "xdg: isolated-service start"
  printf '%s\n' "$out" | head -10
fi

if python3 - "$ROOT_A/config/opencode.json" <<'PY'
import json, sys
config = json.load(open(sys.argv[1]))
provider = config.get("provider")
assert isinstance(provider, dict) and provider, config
fixture = provider["fixture"]
assert fixture["models"]["m1"]["name"] == "M1", fixture
assert fixture["options"]["baseURL"] == "http://127.0.0.1:1/v1", fixture
assert fixture["npm"] == "@ai-sdk/openai-compatible", fixture
PY
then
  pass "xdg: isolated config has non-empty live provider map"
else
  bad "xdg: isolated config has non-empty live provider map"
fi

AUTH_A="$ROOT_A/data/opencode/auth.json"
if [[ -f "$AUTH_A" && "$(stat -c %a "$AUTH_A")" == "600" ]] \
  && cmp -s "$AUTH_A" "$H_A/data/opencode/auth.json"; then
  pass "xdg: auth.json lands at data/opencode/auth.json (0600)"
else
  bad "xdg: auth.json lands at data/opencode/auth.json (0600)"
fi
if [[ ! -e "$ROOT_A/data/auth.json" ]]; then
  pass "xdg: old data/auth.json path is not used"
else
  bad "xdg: old data/auth.json path is not used"
fi
if [[ -f "$ROOT_A/data/opencode/account.json" ]]; then
  pass "xdg: account.json lands under data/opencode"
else
  bad "xdg: account.json lands under data/opencode"
fi
if "$ISOLATED" stop --root "$ROOT_A" >/dev/null 2>&1; then pass "xdg: isolated-service stop"; else bad "xdg: isolated-service stop"; fi

# ── Explicit live dirs, active credentials from opencode.db ────────────────
H_B="$WORK/b"
mkdir -p "$H_B/home" "$H_B/live-config" "$H_B/live-data"
cat > "$H_B/live-config/opencode.json" <<'EOF'
{
  "provider": {
    "fixture": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Fixture",
      "options": { "baseURL": "http://127.0.0.1:1/v1" },
      "models": { "m1": { "name": "M1" } }
    }
  }
}
EOF
printf '%s\n' '{"google":{"type":"oauth","refresh":"stale","access":"stale","expires":1}}' \
  > "$H_B/live-data/auth.json"
chmod 600 "$H_B/live-data/auth.json"
python3 - "$H_B/live-data/opencode.db" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("create table credential (integration_id text, value text, active integer)")
rows = [
    ("routerplus", {"type": "key", "key": "k-rp"}, 1),
    ("openai", {"type": "oauth", "methodID": "m", "refresh": "r", "access": "a", "expires": 123}, 1),
    ("dead", {"type": "key", "key": "k-dead"}, 0),
    ("mcp_abc", {"type": "key", "key": "k-mcp"}, 1),
    ("claude-agent", {"type": "external", "methodID": "x"}, 1),
]
db.executemany("insert into credential values (?, ?, ?)", [
    (integration, json.dumps(value), active) for integration, value, active in rows
])
db.commit()
PY

ROOT_B="$WORK/root-b"
ROOTS+=("$ROOT_B")
PORT_B="$(free_port)"
if out="$(env HOME="$H_B/home" OPENCODE_LIVE_CONFIG_DIR="$H_B/live-config" \
    OPENCODE_LIVE_DATA_DIR="$H_B/live-data" \
    ISOLATED_SERVICE_PLUGINS=" " ISOLATED_SERVICE_LIBS=" " \
    OPENCODE_BIN="$STUB/opencode" "$ISOLATED" start --root "$ROOT_B" --port "$PORT_B" 2>&1)"; then
  pass "db: isolated-service start with live dir overrides"
else
  bad "db: isolated-service start with live dir overrides"
  printf '%s\n' "$out" | head -10
fi

if python3 - "$ROOT_B/data/opencode/auth.json" <<'PY'
import json, sys
auth = json.load(open(sys.argv[1]))
assert set(auth) == {"routerplus", "openai"}, auth
assert auth["routerplus"] == {"type": "api", "key": "k-rp"}, auth["routerplus"]
assert auth["openai"]["type"] == "oauth", auth["openai"]
assert auth["openai"]["refresh"] == "r" and auth["openai"]["access"] == "a", auth["openai"]
assert auth["openai"]["expires"] == 123, auth["openai"]
PY
then
  pass "db: active live credentials seed auth.json"
else
  bad "db: active live credentials seed auth.json"
fi
if [[ "$(stat -c %a "$ROOT_B/data/opencode/auth.json")" == "600" ]]; then
  pass "db: seeded auth.json is 0600"
else
  bad "db: seeded auth.json is 0600"
fi
if "$ISOLATED" stop --root "$ROOT_B" >/dev/null 2>&1; then pass "db: isolated-service stop"; else bad "db: isolated-service stop"; fi

exit "$fail"
