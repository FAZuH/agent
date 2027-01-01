# Rune UI (settings page and side panel)

## Sub-features

- `settings-page`: the native Context Watch Settings page draws its rows,
  switches, fields, and model picker with loaded values, in the wide rail and
  narrow menu layouts.
- `side-panel`: the Context Watch side panel draws the Session and All
  sessions pages, the Session and All sessions header buttons, Settings for
  this session, and the empty and error states.

## How to get to it (user POV)

- Settings page: Settings (`mod+,`), pick **Context Watch**, or run the
  command `Context Watch settings`.
- Side panel: run the command `Context Watch countdown` (Session page) or
  `Context Watch global timers` (All sessions page).

## Decision gate

Never drive the live desktop and never use cua-driver for this. Use:

1. `node --test plugins-rune/context-watch/` for panel logic, state, handlers,
   and prop values. Its fake `ui` accepts any prop, so a pass does not prove
   pixels.
2. `skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh` for
   pixels: the real Rune binary offscreen (`--snap`), a fresh temp root, and
   an isolated profile and server. No window, no live profile.

Full runbook: `skills/ocv2/rune-ui-verify/SKILL.md`.

## Driving it with isolated capture

Run from the repo root. The script defaults the Rune binary to
`$HOME/Apps/opencode-dev/OpenCode-Dev.AppImage`, then `opencode-dev` on PATH;
if Rune is installed elsewhere, pass `--app PATH` or set `RUNE_APP`. Pass
`--opencode PATH` or set `OPENCODE_BIN` when `opencode` is not on PATH.

```sh
REPO=$(git rev-parse --show-toplevel)
S=$REPO/skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh
OUT=${EVIDENCE:-/tmp/opencode}/context-watch
```

### Settings page

```sh
"$S" --plugin-dir "$REPO/plugins-rune/context-watch" \
  --page fazuh-context-watch.fazuh-context-watch \
  --server-plugin "$REPO/plugins/opencode-context-watch" \
  --warm-rpc context-watch/getSettings \
  --width 1920 --height 1400 \
  --out "$OUT/settings-wide.png"
"$S" --plugin-dir "$REPO/plugins-rune/context-watch" \
  --page fazuh-context-watch.fazuh-context-watch \
  --server-plugin "$REPO/plugins/opencode-context-watch" \
  --warm-rpc context-watch/getSettings \
  --width 640 --height 1600 \
  --out "$OUT/settings-narrow.png"
```

Check: the title **Context Watch** with its description; the Settings rail
with the page selected in the wide capture, the page menu in the narrow one;
rows with loaded values (Sidebar on, Idle Compact minutes `auto`, Idle Compact
min tokens `200000`, Warn tokens `150000`, Compact at tokens blank, Compact
model **Same as session model**); controls enabled, not placeholders or error
text.

### Side panel, Session and All sessions pages

Against a `control-context-watch` run, so the session has a snapshot and
overrides:

```sh
C=.agents/skills/verify-context-watch/scripts/control-context-watch
$C launch
S=$($C new)
$C prompt $S "panel tokens=250000"
$C rpc setSetting '{"key":"idleCompactMinutes","value":5}'
$C rpc setSessionOverride "{\"sessionID\":\"$S\",\"key\":\"idleCompactMinutes\",\"value\":10}"
$C panel                 # Session page -> <evidence>/panel.png
$C panel --view global   # All sessions page -> <evidence>/panel-global.png
$C stop
```

Check the Session page: the panel title **Context Watch**, the **Session** and
**All sessions** buttons with Session selected, the routed session title and
state, the context fill and Idle Compact line, **Settings for this session**
with **1 override. It applies to this session and its subagents.**, **Compact
after** showing `10 min` and `This session · Global: 5 min`, **Reset**, **Show
all settings**, **Reset all**, **Refresh**, and **Global settings**. A working
session past warning and with compaction allowed says **Compacts at N tokens**
using the snapshot's `compactAt` (falling back to `window` on older servers);
percent and warnings use the model `window`. Without
the override it shows **Uses global settings.** and **Change** instead. Check
the All sessions page: All sessions selected, one row per active session or
armed timer, **No active sessions.** when none.

### Side panel empty states, standalone

The panel also renders from a script-owned isolated server (one session, no
turns), which shows the empty states without a `control-context-watch` run:

```sh
cat > /tmp/opencode/cw-panel-session.json <<'JSON'
{"events": [
  {"t": 3.0, "type": "key", "name": "Escape"},
  {"t": 3.6, "type": "key", "name": "k", "cmd": true},
  {"t": 4.3, "type": "type", "text": "Context Watch countdown"},
  {"t": 5.2, "type": "key", "name": "Enter"}
]}
JSON
"$S" --plugin-dir "$REPO/plugins-rune/context-watch" \
  --page fazuh-context-watch.fazuh-context-watch \
  --server-plugin "$REPO/plugins/opencode-context-watch" \
  --warm-rpc context-watch/getSettings \
  --extra-script /tmp/opencode/cw-panel-session.json \
  --width 1600 --height 900 --at 12 \
  --out "$OUT/panel-empty.png"
```

Change the typed command to `Context Watch global timers` for the All
sessions page.

Check: the Session page shows **No context reading yet** with the routed
session, **Settings for this session**, and **Uses global settings.**; the
All sessions page shows **No active sessions.**.

### Hidden synthetic continue after compaction

Against a `control-context-watch` run whose session called `compact_context`,
capture the session scene offscreen and check the transcript:

```sh
$C launch --plugin /path/to/opencode-context-watch
SES=$($C new)
$C prompt $SES "Rune hidden check call=compact_context"
$C prompt $SES "Visible prompt after compaction."
PORT=$($C doctor | sed -n 's/^server   up on //p')
PW=$(jq -r .password "${XDG_RUNTIME_DIR:-/tmp}/verify-context-watch/server/service.json")
"$S" --plugin-dir "$REPO/plugins-rune/context-watch" --scene session \
  --server "http://127.0.0.1:$PORT" --password "$PW" --width 1400 --height 1000 \
  --out "$OUT/hidden-continue-session.png" --keep
$C stop
```

Check the PNG: the visible prompt, `Used compact_context`, the `Compacted`
divider, the assistant reply to the synthetic `continue`, and the visible
prompt after compaction appear; no `continue` user bubble appears. In the kept
`tree.json`, `continue` does not appear as a rendered text node. The model still
receives `continue` as a user turn (`model.jsonl`). Never drive the live
desktop; this uses the isolated server and offscreen Rune capture only.

## States to check

| State | Page | Means |
| --- | --- | --- |
| **No active sessions** | All sessions | no session is active, has an armed timer, or has overrides |
| **No data** | Session | the snapshot RPC failed |
| **No context reading yet** | Session | the snapshot answered without an entry for the routed session |
| **No session open** | Session | no session is routed |

## Proves and does not prove

Proves: real Rune binary pixels at the chosen viewport, native layout, loaded
RPC values, panel page navigation through its command, and the empty states.

Does not prove: typed input, saving, focus, clicks beyond the scripted key and
tap events, the OS compositor, or live timers (the script-owned server has no
turns; use a `control-context-watch` run for data).

## Gotchas

- Never use cua-driver or the live desktop: the capture renders the real Rune
  binary offscreen in an isolated temp root, with no window and no live
  profile.
- `--page` opens Settings first; the panel commands need `--extra-script` to
  press Escape and run `Context Watch countdown` or `Context Watch global
  timers`.
- An RPC page needs `--server-plugin` and `--warm-rpc context-watch/getSettings`;
  without them the first load can get the plugin-loading 400 and show
  placeholders.
- If fields show placeholders or stay disabled, the reply missed the frame:
  raise `--at`.
- A `control-context-watch` run's `panel` capture routes to the server's first
  session, so make only one.
- Mark snapshot metadata/cache entries done only after success; marking before
  the fetch leaves sessions permanently uncached after a transient failure.
- Snapshot gate PRs: check `ownerID` fallback, complete-walk caching,
  additive+required RPC schema, and tests pin override and reset for parent and
  child; probe with `setSessionOverride`.
- Rune panel PRs calling new plugin RPCs: compare the PR's pinned submodule
  with current main's pin; a pinned server lacking the RPCs is a merge-order
  must-fix.
- Context Watch panel PRs reading new snapshot fields: check the pinned
  submodule sends them; an unmerged companion server PR means undefined fields
  and wrong next-step text.
- Narrow Rune panel PRs: check title wrap maxLines, suffix budget inside the
  char cap, nested inset wrapper width, and README vs code; support with node
  --check, node --test, and revert-only-init falsifiability.
- `windowTokens` is labelled **Compact at tokens** and is the auto-compaction
  threshold only; `window` in the snapshot is the model context window. The
  panel's **Full** state and **Compacts at** line read `compactAt`, falling back
  to `window` when an older server omits it.
- The panel's "What happens next" sentences are quoted verbatim in
  `plugins-rune/context-watch/README.md`; a server compaction-timing change
  must update `init.js`, the README, and `settings.test.js` together.
