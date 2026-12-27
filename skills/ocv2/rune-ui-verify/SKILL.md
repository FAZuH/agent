---
name: rune-ui-verify
description: >-
  Verify Rune plugin UI changes without taking over the running desktop. Covers
  the headless host harness that renders a panel or dialog into a testable tree,
  isolated offscreen pixel capture of settings pages and named scenes,
  simulating typing through the host editor, read-only live checks, and evidence
  hand-off. Triggers: verify Rune UI, Rune plugin panel, @opencode/ui, cannot
  drive desktop, headless plugin test, stale render bug, Rune settings
  screenshot, Rune session dialog screenshot.
---

# Verify Rune plugin UI

Rune panels are a `@opencode/ui` tree rendered natively: no DOM, no CSS, and no
web route. Never send input to the running app or write its profile.

## Decision gate

1. Tree, state, handlers, load/retry, prop values: use the headless host
   harness below.
2. Pixels, native editor paint, real server timing: use the isolated offscreen
   capture below. It renders the real app without a window or live profile.
   Fall back to a read-only live window capture only for real interactive
   behaviour the isolated render cannot show; say what stayed unverified.
3. A DOM/HTML plugin GUI (not Rune): use @opencode-plugin-gui-verify.

## Headless host harness

Load the plugin with fake modules and run its setup against a fake ctx:

- Intercept `require` with `Module._load` for `@opencode/plugin` and
  `@opencode/ui`.
- `ui` is a Proxy returning `{ kind, args }` nodes for every builder.
- Fake ctx provides `GetService`, `CreateSignal`, `CreateEditor`, and the
  `AddPanel`/`AddDialog`/`AddCommand` registrations the plugin uses.
- `view.Memo` caches per key by version string. A fake that ignores the
  version lets stale-render bugs pass.
- The editor fake moves `Version()` on every `SetText`/`Insert`, as typing
  does. Simulate input that way, not by rewriting props.
- `task.spawn` collects promises; `task.delay` is a no-op. Flush with
  `setImmediate`.
- RPC fakes return the host envelope `{ ok: true, json: { output } }`.
- Walk the tree, find nodes by kind and prop, call their handlers, render
  again, and assert what the user sees (`disabled`, `text`, counts).

Example: `plugins-rune/prompt/report-dialog.test.js`.

## Checks

```sh
node --check plugins-rune/<plugin>/init.js
node --test plugins-rune/<plugin>/
bun test plugins/prompt   # the server-side half, when touched
```

## Isolated offscreen pixel capture

Run from the repo root; the example defines `REPO=$(git rev-parse
--show-toplevel)`. `$REPO/skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh`
renders a Settings page or a named scene with the real Rune binary via its
offscreen `--snap` path: no window, no live desktop.
It wraps the same app flags (see `--help` on the binary): `--snap OUT.png`,
`--tree OUT.json`, `--size WxH`, `--scale 1`, `--at SECONDS`, `--theme
dark|light`, `--script FILE.json`, `--plugin-dir DIR`, `--scene NAME`,
and `--live --server URL` for pages that read server RPC. `--tree` is written
under the temp root for diagnostics.

Isolation: fresh temp root default `/tmp/opencode/rune-ui-verify-<pid>`
(mode 0700, removed at exit; `--keep` retains it). `RUNE_DIRS_ROOT`, `HOME`,
and `XDG_{DATA,CONFIG,CACHE,STATE,RUNTIME}_HOME` all point under the root;
`env -i` drops the live display and compositor variables. With
`--server-plugin` or `--server-config` the script starts its own `opencode
serve` on an ephemeral loopback port, creates a session, warms the RPC, and
kills the server on exit; `--server URL --password PW` uses an existing
isolated server and leaves it running, and takes no `--warm-rpc`.
`--server-config` cannot be combined with `--server-plugin`. It never writes
`~/.local/share/rune-opencode`, `~/.local/share/opencode`, or
`~/.config/opencode`.

Context Watch example (plugin page + server RPC):

```sh
REPO=$(git rev-parse --show-toplevel)
CONTEXT_WATCH_SERVER_PLUGIN=${CONTEXT_WATCH_SERVER_PLUGIN:?set to the opencode-context-watch checkout}
"$REPO/skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh" \
  --plugin-dir "$REPO/plugins-rune/context-watch" \
  --page fazuh-context-watch.fazuh-context-watch \
  --server-plugin "$CONTEXT_WATCH_SERVER_PLUGIN" \
  --warm-rpc context-watch/getSettings \
  --width 1920 --height 1400 \
  --out /tmp/opencode/rune-ui-verify-wide.png
```

Session dialog example (non-settings scene, no `--page`):

```sh
REPO=$(git rev-parse --show-toplevel)
cat > /tmp/opencode/session-dialog.json <<'JSON'
{"events": [{"t": 1.5, "type": "tap", "key": "decisions-trigger"}]}
JSON
"$REPO/skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh" \
  --plugin-dir "$REPO/plugins-rune/prompt" \
  --scene session \
  --extra-script /tmp/opencode/session-dialog.json \
  --out /tmp/opencode/rune-ui-verify-session-dialog.png
```

- Give `--page` or `--scene`; a server implies `--scene settings`. Without
  `--page`, the script opens `--scene` as-is and runs only `--extra-script`
  events; it does not send `mod+,` or settings navigation. Use `--scene
  session` for the fixture session and `--extra-script` to open a dialog (for
  example tap `decisions-trigger` for the Prompts Decisions dialog). Any Rune
  scene name works with `--scene`.
- `--page` is the Settings page contribution key `<plugin>.<page>`. The script
  opens Settings (`mod+,`) and selects the page by key: rail item
  `settings-nav-<page>` in the wide layout, or mobile menu
  `settings-mobile-menu` then `popup-item-<page>` below 816 px window width
  (Rune's settings view narrows at view width < 800 after the 16 px panel
  inset; the script derives the window threshold from `shell.rs:62`).
  `--layout rail|menu` overrides the auto choice; narrow layouts use the page
  menu, so give the capture a tall enough `--height` for the whole page.
- Framing: outputs are full-frame PNGs, never `--crop`. Pick `--height` so the
  target block and its action fit in one frame (Context Watch: 1920x1400 wide,
  640x1600 narrow). If a page is taller, add `--extra-script FILE` with Rune
  script events, e.g. `{"t":2.4,"type":"scroll","x":700,"y":600,"dy":900,"dur":0.3}`,
  and report the height and scroll used.
- RPC pages need a routed session: the script passes `--live --server
  --realtime` plus `--scene settings` so Rune opens the first server session
  as the route. `--warm-rpc` (script-owned server only, not `--server`) primes
  the server plugin so the first page load does not hit its 400 plugin-loading
  reply; `--realtime` lets the RPC reply land before the frame. If fields show
  placeholders or stay disabled, the reply missed the frame: raise `--at`.
  A static page needs no server options; the script omits `--scene` then so
  `mod+,` opens Settings directly.
- Other plugins' settings pages: same script with that plugin's
  `--plugin-dir` and `--page`; supply `--server-plugin` (repeatable) or
  `--server-config FILE` for a custom isolated `opencode.json` (not both),
  plus `--warm-rpc ID/METHOD`. Use `--server URL --password PW` for an already
  isolated server (no `--warm-rpc` with `--server`), `--app PATH` / `RUNE_APP`
  for the Rune binary, and `--extra-script` for extra navigation, typing, or
  scrolling. `--help` lists all options.

## Read-only live check

Rune hot-reloads plugin files; never restart the app. Read
`~/.local/share/opencode/log/opencode.log` for plugin errors after an edit.
The live window path is a last resort for real interactive behaviour. If the
surface must be seen live: ask the user to open it, then capture the window
only while they are not using it (`hyprctl clients -j` for geometry,
`grim -g <geometry> <out.png>`), or just ask for a screenshot. Never focus,
click, or type into the app.

## Evidence hand-off

Report the test counts, the harness file, and what was simulated. For pixels,
report the capture command, viewport size, scroll framing, and PNG path, and
view the PNG before calling it done. Say explicitly what was not verified:
live interactive behaviour, OS compositor, real server latency. Keep
"verified headlessly" apart from "seen in isolated offscreen render" and
"seen in the live app".

## Hygiene gate

Run the residue scan before a capture or the skill leaves the machine:

```sh
rg -n --hidden -g '!*.lock' -g '!vendor/**' -g '!node_modules/**' \
  -e '/home/[^/ ]+' -e '\bses_[A-Za-z0-9]{16,}\b' \
  -e '(?i)(in|on) this (client|machine|host|laptop|desktop|device)' \
  -e '(?i)my (machine|setup|host|laptop|desktop|device)' \
  -e '(?i)the user (asked|said|wants|requested|told)' "$TARGET"
```

Use `$REPO` and `$HOME`. Capture outputs are full-frame by default (never
`--crop`); crop or redact only before publishing if surroundings are sensitive.
Describe credentials by role only.
