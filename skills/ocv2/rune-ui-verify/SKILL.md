---
name: rune-ui-verify
description: >-
  Verify Rune plugin UI changes without taking over the running desktop. Covers
  the headless host harness that renders a panel or dialog into a testable tree,
  simulating typing through the host editor, read-only live checks, and evidence
  hand-off. Triggers: verify Rune UI, Rune plugin panel, @opencode/ui, cannot
  drive desktop, headless plugin test, stale render bug.
---

# Verify Rune plugin UI

Rune panels are a `@opencode/ui` tree rendered natively: no DOM, no CSS, and no
web route. Never send input to the running app. Verify headlessly first; a live
check is read-only and only when the question is visual.

## Decision gate

1. Tree, state, handlers, load/retry, prop values: use the headless host
   harness below.
2. Pixels, native editor paint, real server timing: cannot be driven from
   here. Ask the user to open the surface, then capture read-only or ask for a
   screenshot, and say what stayed unverified.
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

## Read-only live check

Rune hot-reloads plugin files; never restart the app. Read
`~/.local/share/opencode/log/opencode.log` for plugin errors after an edit.
If the surface must be seen: ask the user to open it, then capture the window
only while they are not using it (`hyprctl clients -j` for geometry,
`grim -g <geometry> <out.png>`), or just ask for a screenshot. Never focus,
click, or type into the app.

## Evidence hand-off

Report the test counts, the harness file, and what was simulated. Say
explicitly what was not verified: pixel layout, native editor paint, real
server latency. Keep "verified headlessly" apart from "seen in the app".

## Hygiene gate

Run the residue scan before a capture or the skill leaves the machine:

```sh
rg -n --hidden -g '!*.lock' -g '!vendor/**' -g '!node_modules/**' \
  -e '/home/[^/ ]+' -e '\bses_[A-Za-z0-9]{16,}\b' \
  -e '(?i)(in|on) this (client|machine|host|laptop|desktop|device)' \
  -e '(?i)my (machine|setup|host|laptop|desktop|device)' \
  -e '(?i)the user (asked|said|wants|requested|told)' "$TARGET"
```

Use `$REPO` and `$HOME`, crop captures, and describe credentials by role only.
