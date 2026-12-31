# Offline provider

Proves the provider map, auth path, routing, and prompt flow without a network
or a real key. It does not prove the real provider's auth, quota, or model name;
the real-model prompt stays the manual end-to-end step.

## Driving it with control-agent

```sh
F=scripts/fake-provider
OUT=$($F start)
BASE=$(printf '%s\n' "$OUT" | sed -n 's/^baseURL=//p')
KEY=$(printf '%s\n' "$OUT" | sed -n 's/^key=//p')
CFG=$(mktemp -d); DATA=$(mktemp -d)
cat > "$CFG/opencode.json" <<EOF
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
printf '{"fixture":{"type":"api","key":"%s"}}\n' "$KEY" > "$DATA/auth.json"
chmod 600 "$DATA/auth.json"
export OPENCODE_LIVE_CONFIG_DIR="$CFG"
export OPENCODE_LIVE_DATA_DIR="$DATA"
$C launch --model fixture/fake-model && $C doctor
LOC=$(mktemp -d); S=$($C new --dir "$LOC")
$C prompt $S 'Reply with one word: pong.'
$C wait $S
$C messages $S
$C stop
$F stop
```

Pass: `doctor` lists `fixture/fake-model` available, and `messages` holds an
assistant message with the fixture content (`pong`).

## Record and replay

`$F start` serves the default fixture,
`tests/fixtures/fake-provider-chat-completion.json`, and prints only
`baseURL` and `key`. `$F start --fixture PATH` serves another fixture.

Record one real response into the fixture. The key comes from
`FAKE_PROVIDER_UPSTREAM_KEY`, never argv; the saved fixture keeps only the
response payload (no headers, keys, account IDs, or cookies):

```sh
FAKE_PROVIDER_UPSTREAM_KEY=... $F record --upstream URL --model MODEL
```

## Gotchas

- The dummy key exercises the auth path only; the fake provider accepts any
  `Authorization` header.
- Streaming and non-streaming chat completion requests both replay the fixture.
- `--no-model` is not needed with `fixture/fake-model`; it calls the local fake
  provider, not a real one.
- Redact secrets by pattern on every error path, not just the configured key:
  upstream errors can still carry sk-/Bearer tokens.
