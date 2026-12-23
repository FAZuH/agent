# Rune settings GUI

A Rune plugin's native Settings page: its rows, controls, and values drawn
inside the Rune Settings window.

## Sub-features

- `settings-render`: a plugin Settings page renders with real layout pixels.
- `settings-layout`: the page renders in the wide rail or narrow menu layout.
- `settings-rpc`: the page shows values loaded from its server plugin.

## How to get to it (user POV)

- Open Rune Settings (`mod+,`) and pick the plugin page, or run its settings
  command.

## Driving it with isolated capture

No `control-agent` server. The capture script renders the real Rune binary
offscreen in an isolated profile (`RUNE_DIRS_ROOT` and own XDG dirs) and,
only for RPC pages, starts its own local `opencode serve`. It touches neither
the live desktop nor the live profile. Script path relative to the repo root:
`skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh`.

```sh
REPO=$(git rev-parse --show-toplevel)
SCRIPT=$REPO/skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh
OUT=${EVIDENCE:-/tmp/opencode}/rune-settings
"$SCRIPT" --plugin-dir "$REPO/plugins-rune/prompt" \
  --page fazuh-prompts.fazuh-prompts \
  --server-plugin "$REPO/plugins/prompt" \
  --warm-rpc prompt/getSettings \
  --width 1920 --height 1400 \
  --out "$OUT/wide.png"
"$SCRIPT" --plugin-dir "$REPO/plugins-rune/prompt" \
  --page fazuh-prompts.fazuh-prompts \
  --server-plugin "$REPO/plugins/prompt" \
  --warm-rpc prompt/getSettings \
  --width 640 --height 1600 \
  --out "$OUT/narrow.png"
```

`--page` is the Settings page contribution key `<plugin>.<page>` from the
plugin's `AddSettingsPage` id. A page that reads server RPC data needs
`--server-plugin` (repeatable) or `--server-config`, plus `--warm-rpc
<rpc-id>/<method>`; a static page needs neither and the script starts no
server. `--layout auto` picks rail at window width 816 px and wider (view width
800+), menu below 816 px window width; override with `--layout rail|menu`.
Outputs are full-frame PNGs; add
`--extra-script FILE` with a Rune scroll event if the page is taller than one
frame.

Pass: each run exits 0 and prints `wrote <path>`; `file <path>` reports the
requested size (1920x1400 and 640x1600); viewed, the wide capture shows the
Settings rail with the page selected and the narrow capture the page menu, and
the page shows its rows with loaded RPC values (enabled, not error text; an
unset field can still show a placeholder or a loaded "Not set" state). An
error or disabled control means the RPC reply missed the frame: when the script
starts its own server it passes `--realtime`, so raise `--at`.

The temp profile defaults to `/tmp/opencode/rune-ui-verify-<pid>`, removed at
exit (`--keep` retains it). If the Rune app or `opencode` binary is not at the
default path, pass `--app`/`--opencode` or set `RUNE_APP`/`OPENCODE_BIN`. Full
runbook: `skills/ocv2/rune-ui-verify/SKILL.md`.

## Proves and does not prove

Proves: real Rune binary pixels, native layout at the chosen viewport, and
loaded page props/RPC values in an isolated profile and server.

Does not prove: typed input, saving, focus, or interaction beyond the scripted
page-navigation key and tap events; the OS compositor or window chrome; or
real server latency (a local isolated server waited with `--realtime`).

## Gotchas

- Never send input to or write the live profile; this script does neither.
- Without `--warm-rpc`, an RPC page's first load can get a 400
  plugin-loading reply.
- A narrow page taller than the frame needs a taller `--height` or a scroll
  event; outputs are never cropped.
