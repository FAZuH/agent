---
name: verify-context-watch
description: "Prove Context Watch end to end: a private OpenCode server, a mock model that reports any context size, recorded events, and the Rune settings page and side panel rendered offscreen in an isolated profile. Use before calling a change to plugins/opencode-context-watch or plugins-rune/context-watch (warnings, compact_context, idle auto-compaction, idle RPC, settings page, side panel) done, or to reproduce a bug in it, without spending model quota."
---

# Verify Context Watch

The server plugin only shows its behavior inside OpenCode: it watches step
events, injects messages into model requests and compacts sessions. This drives
exactly that, against a mock model. No real model is called, no credential is
copied, and the live service is not touched.

Run from the repo root:

```sh
C=.agents/skills/verify-context-watch/scripts/control-context-watch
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
exits 1 on any failure. The expected continuation mode is inferred from the
plugin source (`hidden-synthetic` when it calls `postContinue`/`session.synthetic`,
otherwise `visible-prompt`), or set with `--expect hidden-synthetic|visible-prompt`;
compaction scenarios fail on any mismatch. Run `self-test` to check classification
and mismatch failures without a server. The plugin under test is the **working tree** of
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
| `panel [--out F] [--app RUNE] [--view session\|global]` | Screenshot the Rune Context Watch panel (Session or All sessions page) offscreen against this run. |
| `stop` | Stop everything, keep the evidence. |

The mock reads directives in the latest user message:

| Text | Effect |
| --- | --- |
| `tokens=250000` | The reply reports that context size (default 1000). |
| `call=compact_context` | The reply calls that tool. |
| `loop=8` | The reply keeps calling a harmless `shell` tool until 8 tool results exist, so one execution has several steps; `tokens=` applies to every step. |
| `sleep=7` | With `loop`, the first tool call runs `sleep 7` instead of `true`, so one step outlasts a short idle timeout. |
| `wait=4` | The reply arrives after 4 seconds. |
| `background=shell`, `background=subagent` | The reply starts that background work. |

Title and compaction requests are recognised and answered on their own.

## Rune UI

Rune pixels are checked with the isolated offscreen capture, never the live
desktop and never cua-driver. Read [features/rune-ui.md](features/rune-ui.md)
for the settings page and side panel commands, what to check, and the states.

The path is the `rune-ui-verify` harness:
`skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh` renders
the real Rune binary offscreen in a fresh temp root and isolated profile and
server, with no window. `node --test plugins-rune/context-watch/` covers the
panel logic, but its fake `ui` accepts any prop: always look at the capture
after touching the panel.

Settings page, wide capture (`--width 640 --height 1600` for the narrow layout):

```sh
REPO=$(git rev-parse --show-toplevel)
S=$REPO/skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh
"$S" --plugin-dir "$REPO/plugins-rune/context-watch" \
  --page fazuh-context-watch.fazuh-context-watch \
  --server-plugin "$REPO/plugins/opencode-context-watch" \
  --warm-rpc context-watch/getSettings \
  --width 1920 --height 1400 --out /tmp/opencode/context-watch-settings.png
```

Side panel, Session and All sessions pages, against a `$C` run:

```sh
$C panel                 # Session page -> <evidence>/panel.png
$C panel --view global   # All sessions page -> <evidence>/panel-global.png
```

## Idle Compact panel

```sh
$C launch
S=$($C new)
$C rpc setSetting '{"key":"idleCompactMinutes","value":5}'
$C prompt $S "panel tokens=250000"
$C panel            # open the PNG and look at it
$C panel --view global
$C stop
```

The capture routes to the server's first session and opens the panel through
`Context Watch countdown`, so make only one. `--view global` runs `Context
Watch global timers` for the All sessions page. Rune is not found by default
when installed elsewhere: pass `--app` or set `RUNE_APP`.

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

- `check` does not cover Rune pixels. Use [features/rune-ui.md](features/rune-ui.md)
  and look at the isolated offscreen captures after touching the panel; never
  drive the live desktop or use cua-driver.
- The mock speaks OpenAI chat completions only, so provider-specific token
  mapping is not covered.
- Real idle periods are minutes; the harness sets 6 s, so long-timer behavior
  is left to the plugin's fake-clock tests.
