#!/usr/bin/env bash
# Tests for scripts/isolated-service: generated config carries the live
# provider definitions under the key the server reads, and credentials land
# under the isolated XDG_DATA_HOME/opencode.
#
# Uses a stub opencode binary that only answers /api/session. Run from
# anywhere: tests/isolated-service-test.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/.." && pwd)"
ISOLATED="$REPO/scripts/isolated-service"
FAKE="$REPO/scripts/fake-provider"
[[ -x "$ISOLATED" ]] || { echo "isolated-service not found at $ISOLATED" >&2; exit 1; }
[[ -x "$FAKE" ]] || { echo "fake-provider not found at $FAKE" >&2; exit 1; }

WORK="$(mktemp -d)"
ROOTS=()
FAKE_ROOTS=()
# shellcheck disable=SC2329 # invoked from the EXIT trap below
cleanup() {
  local root
  for root in "${ROOTS[@]}"; do
    if [[ -f "$root/pid" ]]; then
      "$ISOLATED" stop --root "$root" >/dev/null 2>&1 || true
    fi
  done
  for root in "${FAKE_ROOTS[@]}"; do
    if [[ -n "$root" ]]; then
      "$FAKE" stop --root "$root" >/dev/null 2>&1 || true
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

# ── fake-provider: offline provider config with the printed dummy key ──────
H_C="$WORK/c"
mkdir -p "$H_C/home" "$H_C/live-config" "$H_C/live-data"
FAKE_ROOT="$WORK/fake-root"
FAKE_ROOTS+=("$FAKE_ROOT")
if fake_out="$(env -i PATH="$PATH" HOME="$H_C/home" \
    XDG_CONFIG_HOME="$H_C/config" XDG_DATA_HOME="$H_C/data" \
    XDG_RUNTIME_DIR="$H_C/run" "$FAKE" start --root "$FAKE_ROOT" 2>&1)"; then
  pass "fake: one-command start"
else
  bad "fake: one-command start"
  printf '%s\n' "$fake_out" | head -10
fi
if python3 - "$fake_out" <<'PY'
import re, sys
lines = sys.argv[1].splitlines()
assert len(lines) == 2, lines
assert re.fullmatch(r"baseURL=http://127\.0\.0\.1:\d+/v1", lines[0]), lines[0]
assert re.fullmatch(r"key=\S+", lines[1]), lines[1]
PY
then
  pass "fake: prints only baseURL and key"
else
  bad "fake: prints only baseURL and key"
fi
FAKE_BASE="$(printf '%s\n' "$fake_out" | sed -n 's/^baseURL=//p')"
FAKE_KEY="$(printf '%s\n' "$fake_out" | sed -n 's/^key=//p')"

python3 - "$H_C/live-config/opencode.json" "$FAKE_BASE" <<'PY'
import json, sys
path, base = sys.argv[1], sys.argv[2]
with open(path, "w") as handle:
    json.dump(
        {
            "providers": {
                "fixture": {
                    "name": "Fixture",
                    "package": "@ai-sdk/openai-compatible",
                    "settings": {"baseURL": base},
                    "models": {"fake-model": {"name": "Fake model"}},
                }
            }
        },
        handle,
        indent=2,
    )
PY
python3 - "$H_C/live-data/auth.json" "$FAKE_KEY" <<'PY'
import json, sys
path, key = sys.argv[1], sys.argv[2]
with open(path, "w") as handle:
    json.dump({"fixture": {"type": "api", "key": key}}, handle)
PY
chmod 600 "$H_C/live-data/auth.json"

ROOT_C="$WORK/root-c"
ROOTS+=("$ROOT_C")
PORT_C="$(free_port)"
if out="$(env HOME="$H_C/home" OPENCODE_LIVE_CONFIG_DIR="$H_C/live-config" \
    OPENCODE_LIVE_DATA_DIR="$H_C/live-data" \
    ISOLATED_SERVICE_PLUGINS=" " ISOLATED_SERVICE_LIBS=" " \
    OPENCODE_BIN="$STUB/opencode" "$ISOLATED" start --root "$ROOT_C" --port "$PORT_C" 2>&1)"; then
  pass "fake: isolated-service start with fake provider config"
else
  bad "fake: isolated-service start with fake provider config"
  printf '%s\n' "$out" | head -10
fi
if python3 - "$ROOT_C/config/opencode.json" "$ROOT_C/data/opencode/auth.json" "$FAKE_BASE" "$FAKE_KEY" <<'PY'
import json, sys
config = json.load(open(sys.argv[1]))
assert config["providers"]["fixture"]["settings"]["baseURL"] == sys.argv[3], config
auth = json.load(open(sys.argv[2]))
assert auth["fixture"]["key"] == sys.argv[4], auth
PY
then
  pass "fake: sandbox config points at fake-provider with dummy key"
else
  bad "fake: sandbox config points at fake-provider with dummy key"
fi
if response="$(env -i PATH="$PATH" curl -fsS -H "Authorization: Bearer $FAKE_KEY" \
    -H 'Content-Type: application/json' \
    -d '{"model":"fake-model","messages":[{"role":"user","content":"ping"}],"stream":false}' \
    "$FAKE_BASE/chat/completions" 2>&1)" \
  && python3 - "$response" <<'PY'
import json, sys
payload = json.loads(sys.argv[1])
assert payload["choices"][0]["message"]["content"] == "pong", payload
PY
then
  pass "fake: chat completion replays offline with no live credentials"
else
  bad "fake: chat completion replays offline with no live credentials"
  printf '%s\n' "$response" | head -5
fi
if "$ISOLATED" stop --root "$ROOT_C" >/dev/null 2>&1; then pass "fake: isolated-service stop"; else bad "fake: isolated-service stop"; fi
if "$FAKE" stop --root "$FAKE_ROOT" >/dev/null 2>&1; then pass "fake: stop"; else bad "fake: stop"; fi
if [[ ! -e "$FAKE_ROOT" ]]; then pass "fake: stop removes root"; else bad "fake: stop removes root"; fi

exit "$fail"
