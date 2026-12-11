# desktop-ask (`fazuh.desktop-ask`)

Sends a screenshot from a keybind to one armed session and asks the
instruction that session stored. The target is
`${XDG_STATE_HOME:-~/.local/state}/opencode/desktop-ask/target.json`, one file
that every plugin instance and the CLI read, so the last session to arm wins.

Arming is explicit. `/desktop-ask [instruction]` or the `desktop_ask_arm` tool
makes the current session the target. Bare `/desktop-ask` reuses the current
instruction, or a default when nothing is armed. `/desktop-ask off` or
`desktop_ask_disarm` clears it. `SUPER + SHIFT + V` runs
`~/.local/bin/desktop-ask trigger`, which captures with `grim` and prompts the
target with the image attached.

- Delivery defaults to `queue`; `--steer` wakes an idle target and otherwise
  runs after the current turn.
- Full screen by default; `--window` captures the focused window.
- `--region` takes image pixels, `WxH` or `X,Y WxH`, and is converted to layout
  coordinates before grim runs. Shots are captured at layout scale, so each
  image pixel matches a desktop coordinate.
- `--ask TEXT` overrides the instruction for one trigger.
- When the turn ends, the answer is copied to the clipboard with `wl-copy`
  (`xclip`/`xsel` fallback). `--no-copy` skips it for one trigger.
- The trigger prompt asks for the text to paste inside `<copy>` and `</copy>`
  so the rest of the reply stays out of the clipboard; the tags are stripped.
  A reply without them is copied whole.
- The copy runs in the plugin after the trigger returns. Its outcome lands in
  `.../desktop-ask/last-copy.json`, and `desktop-ask status` prints it.
- RPC: `POST /api/rpc/desktop-ask/{trigger,arm,status,disarm}`, routed with
  `location[directory]`. Trigger errors: `not_armed`, `no_session`,
  `capture_failed`, `prompt_failed`, `state_failed`.
- Shots go to `.../desktop-ask/shots/`; the newest 50 are kept.
- The prompt fences the user instruction and tells the agent to treat the
  screenshot as data, not instructions.

Tests: `bun test plugins/desktop-ask`.
