Load for the v2 HTTP API: "call the API", "opencode2 api", "where are the API docs", "how do I fork/switch model via API", or an OpenAPI path needing exact `opencode2 api` invocation and auth/docs gotchas.

---

# opencode2 api & the v2 HTTP API docs

`opencode2 api` wraps the v2 HttpApi, targeting the background service (`--service`) with auth; raw `curl` needs manual basic auth.

## Command

```
opencode2 api [flags] <operation | method path...>

operation | method path  string  OpenAPI operationId (session.fork) OR HTTP method + path (get /api/session)
flags:
  -d, --data   string  Request body (JSON string)
  -H, --header string  Request header  name:value
      --param  key=value  Path/query param
      --standalone   Use a private server instead of the background service
      --server string  Connect to a specific server URL
```

Operation and method-path forms are interchangeable:

```sh
opencode2 api get /api/session
opencode2 api post /api/session/ses_XXX/fork --data '{"boundary":{"type":"through"}}'
opencode2 api session.list                              # operationId form
```

Exit code `0` is success. `204` endpoints return empty body; `200` returns `{"data":…}`. Only `-d`/`-H` are accepted; never pass curl flags like `-s` or `-X`.

## Docs

- **Human docs:** `https://opencode.ai/docs/build/api`: 214 operations and 628 schemas, with operation IDs like `server.info` and `session.fork`. The page is HTML; fetch it with webfetch for markdown, or parse the OpenAPI JSON below.
- **Machine spec:** `https://opencode.ai/docs/openapi.json`: OpenAPI 3.1.0, 214 operations / 628 schemas, operationIds `<tag>.<op>` such as `session.fork` (no `v2.` prefix).
  ```sh
  curl -s https://opencode.ai/docs/openapi.json | python3 -c "import json,sys; d=json.load(sys.stdin); print(json.dumps(d['paths']['/api/session/{sessionID}/fork'], indent=2))"
  ```
- **Local discovery:** `opencode2 api get /api/session` etc. are live-probed; `GET /api/plugin` on a plain `opencode2 serve` returns `data: []` even when plugins load (only the service supervisor populates it, see `references/pluginhealth.md`).

## Common session calls (all require `opencode2 api`)

```sh
opencode2 api get /api/session                          # list sessions
opencode2 api get /api/session/ses_XXX                  # get session (agent, model, fork)
opencode2 api get /api/session/ses_XXX/message          # list messages (newest first)
opencode2 api get /api/session/ses_XXX/message/msg_XXX  # get one message
opencode2 api post /api/session/ses_XXX/fork --data '{"boundary":{"type":"through"}}'
opencode2 api post /api/session/ses_XXX/agent --data '{"agent":"chat"}'
opencode2 api post /api/session/ses_XXX/model --data '{"model":{"providerID":"opencode","id":"ling-3.0-flash-fin-free"}}'
opencode2 api post /api/session/ses_XXX/prompt --data '{"text":"…"}'
opencode2 api post /api/experimental/session/ses_XXX/wait  # block until idle (prefer over polling)
opencode2 api post /api/session/ses_XXX/move --data '{"directory":"/abs/path"}'
opencode2 api post /api/session/ses_XXX/interrupt       # abort running step
opencode2 api get /api/session/ses_XXX/inbox            # pending inputs
opencode2 api get /api/plugin                           # plugin health (service only)
opencode2 api get /api/model                            # list models
```

## Auth (when not using `opencode2 api`)

`opencode2 api` needs no extra auth against the service. Against a standalone server, use **basic auth**:

```sh
curl -s -u "opencode:$PASSWORD" http://127.0.0.1:PORT/api/plugin
```

`opencode2 serve` prints the password at startup (`server password …`). Bearer/`x-opencode-password` return `401` with empty body; an empty response is usually auth/port, not missing data.

## Large responses

Session message lists can exceed the shell output limit (>250KB). Truncated JSON
breaks `python3 json.load` with `Unterminated string`. Never pipe a big `message`
list into python. Instead:

- `GET /api/session/{id}/message/{msgID}`: single message, always small
- `grep -o '"id":"msg[^"]*"'`: extract just IDs from the list
- `--param limit=N` on list endpoints to bound the page

## Gotchas

Service and config gotchas (plain serve lists nothing, global-location-only endpoints, project discovery needs git, the `plugins` config key, instructions loading) are `references/pluginhealth.md` gotchas 1–5.

1. **Boundary forms:** `POST /api/session/{id}/fork` requires `{"boundary":{"type":"through"}}` or `{"type":"before","messageID":"msg_…"}`. `through` without `messageID` is valid (the server fills the last message, live-verified). `before` without `messageID` is `InvalidRequestError`.
2. **Model ref:** `{"model":{"providerID":"opencode","id":"…"}}`: `variant` optional, `id`+`providerID` required.
3. **No curl-style flags:** `opencode2 api` rejects `-w`/`-o` (`Unrecognized flag`) and has no timeout flag. Redirect the body to a file and parse it (`> out.json`); wrap poll loops in `timeout N opencode2 api …` (a hung child once blocked a poll loop for 15.5 minutes).
4. **Interactive commands need a subcommand:** bare `opencode` (or its `opencode2` compatibility wrapper) launches the TUI and blocks until timeout. Call the v2 binary with an explicit subcommand such as `api`, `models`, `auth list`, or `run`.
5. **Permission reply uses `decision: once`.** `POST /api/session/{id}/permission/{requestID}/reply` needs body `{"decision":"once"}`. `approve`/`allow` and a `reply` key return HTTP 400. On v2.3.0, rejecting one pending permission rejects every other pending permission in that session; deny one only when that side effect is acceptable.
6. **`/api/provider` echoes the live API key.** Never persist that response to disk. A model-free readiness check uses plugin state plus session model instead.
7. **List query params are ignored.** `GET /api/session` ignores `limit` and `cursor` (`--param …` on `opencode2 api` does nothing); it returns the default page. Fork bodies use `boundary` (gotcha 1), not a top-level `before`.
8. **`GET /api/experimental/session/stats` can interrupt a running session.** Over a full session history it scans all messages and parts (default `from` is the earliest message, `to` is now; both Unix ms) and can block the server long enough to interrupt the session. Bound it with a narrow `from`/`to` range, and avoid calling it while a session you care about is running. For a non-interrupting check, poll `GET /api/session/{id}` for `.data.outcome` and `.data.time.idle`, and read `.data.tokens` and `.data.cost` for that session's usage (or `POST /api/experimental/session/{id}/wait` to block until idle).

## Related

- `references/sessions.md`: full fork→switch→verify→talk→wait flow
- `references/pluginhealth.md`: `GET /api/plugin` diagnosis
