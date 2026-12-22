---
name: verify-context-watch
description: "Prove Context Watch end to end: a private OpenCode server, a mock model that reports any context size, and recorded events. Use before calling a change to plugins/opencode-context-watch (warnings, compact_context, idle auto-compaction, idle RPC) done, or to reproduce a bug in it, without spending model quota."
---

# Verify Context Watch

The server plugin only shows its behavior inside OpenCode: it watches step
events, injects messages into model requests and compacts sessions. This drives
exactly that, against a mock model. No real model is called, no credential is
copied, and the live service is not touched.

Run from the repo root:

```sh
C=.opencode/skills/verify-context-watch/scripts/control-context-watch
```

Needs `python3`, `jq`, `curl`, and an `opencode` binary (the live service's, or
`OPENCODE_BIN`). The plugin needs no `bun install`.

## Check

```sh
$C check                          # every scenario, about 3 minutes
$C check idle-status two-locations
$C check --plugin <checkout>      # an upstream worktree instead of the submodule
```

`check` launches, runs, stops, prints one `PASS`/`FAIL` line per scenario and
exits 1 on any failure. The plugin under test is the **working tree** of
`plugins/opencode-context-watch`, uncommitted edits included.

For a fix, show the failure on the old code too: run the same scenario with
`--plugin` pointing at a checkout of the base commit.

Scenarios are functions named `scenario_*` in the script. Add one for a new
behavior; see [features/README.md](features/README.md).

## Drive by hand

| Command | Does |
| --- | --- |
| `launch [--plugin D]` | Start the server, the mock and the event recorder; idle timeout 6 s. |
| `doctor` | Server up, plugin path, effective settings, events recorded. |
| `new [--location N]` | Create a session with the mock model; a location is its own directory. |
| `prompt S TEXT` | Send a turn and wait for it. |
| `rpc METHOD [JSON] [--location N]` | Call a `context-watch` RPC method. |
| `messages S` | Session messages as JSON lines. |
| `model-log` | One line per request the mock received. |
| `panel [--out F] [--app RUNE]` | Screenshot the Rune Idle Compact panel (Session page) offscreen against this run. |
| `stop` | Stop everything, keep the evidence. |

The mock reads directives in the latest user message:

| Text | Effect |
| --- | --- |
| `tokens=250000` | The reply reports that context size (default 1000). |
| `call=compact_context` | The reply calls that tool. |
| `wait=4` | The reply arrives after 4 seconds. |
| `background=shell`, `background=subagent` | The reply starts that background work. |

Title and compaction requests are recognised and answered on their own.

## Idle Compact panel

```sh
$C launch
S=$($C new)
$C rpc setSetting '{"key":"idleCompactMinutes","value":5}'
$C prompt $S "panel tokens=250000"
$C panel            # open the PNG and look at it
$C stop
```

The capture routes to the server's first session and opens the panel through
`Context Watch countdown`, so make only one. `Context Watch global timers`
opens the Global page in the app. Rune is not found by default when installed
elsewhere: pass `--app` or set `RUNE_APP`.

## Evidence

`~/.local/state/verify-context-watch/<time>/`:

| File | Holds |
| --- | --- |
| `report.txt` | Plugin path and commit, one line per scenario (`check` only). |
| `model.jsonl` | Every request the model received, with full message text. |
| `events.jsonl` | The server's event stream, including `rpc.context-watch.*`. |
| `server.log`, `opencode.log` | Server output; plugin errors are prefixed `[context-watch]`. |

A compaction is proven by a `compaction` row in `model.jsonl` and a compaction
message in the session, not by the plugin's own events alone.

## Cleanup

`check` cleans up itself. After `launch`, run `$C stop`, also after a failure.
It stops only the processes the run started and deletes the run directory.
A second concurrent run needs `VERIFY_CW_RUN` set to another directory.

## Limits

- `check` does not cover Rune. The panel's logic has `node --test` tests in
  `plugins-rune/context-watch/`, but their fake `ui` accepts any prop: always
  look at a `panel` screenshot after touching the panel.
- The mock speaks OpenAI chat completions only, so provider-specific token
  mapping is not covered.
- Real idle periods are minutes; the harness sets 6 s, so long-timer behavior
  is left to the plugin's fake-clock tests.
