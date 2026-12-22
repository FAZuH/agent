# Context Watch

Settings page and idle countdown panel for the Context Watch server plugin.
The page appears in Settings as **Context Watch** and the command
`Context Watch settings` opens it.

## Idle compaction panel

The command `Context Watch countdown` opens a side panel showing the time left
before the routed session is compacted for being idle. It reads `idleStatus`
and follows the `idleChanged` and `changed` events, so it needs a server plugin
that has them.

![Countdown panel](../../docs/images/context-watch-idle-panel.png)

- **Countdown**: a timer is armed. Timers live in the server's memory, so a
  reload drops them.
- **No countdown**: the server answered and no timer is armed.
- **No data**: the server did not answer, for example an older plugin.

## Settings page

The page reads the current settings with `getSettings` and writes each change
through `setSetting`, scoped to the routed session's directory. With no routed
session the controls are disabled.

- **General**: `sidebar` (show Context Watch in the TUI sidebar) and
  `verbose` (log every context warning).
- **Compaction**:
  - `compactModel`, a nested model picker menu of the enabled models from the
    Rune `Models` service: the menu shows provider submenus in built-in
    provider order with model leaf titles, and only the trigger shows
    `Provider · Model`. The default **Same as session model** stores `null`
    (no override), and picking the current value writes nothing. Selecting a
    different model stores `{ providerID, id }` without a `variant`;
    re-picking the current model keeps its existing `variant`. A configured
    model missing from the catalog stays as a fallback leaf, and the menu
    refreshes when the model catalog changes.
  - `idleCompactMinutes`, `auto` (default) or a number of minutes from the last
    model request to idle auto-compaction; `auto` follows the model's prompt
    cache lifetime and `0` disables idle auto-compaction. Blank and negative
    values are rejected.
  - `idleCompactMinTokens` (default `200000`), the minimum context token count
    above which a turn ending arms idle auto-compaction. Blank and negative
    values are rejected.
  - `idleCompactSubagents` (**Compact idle subagents**), a switch (default
    off) that allows idle auto-compaction on subagent sessions; when off,
    subagent sessions are skipped.
  - `idleCompactByModel`, per-model overrides in minutes keyed by
    `providerID/id`. Each row pairs a provider-grouped model picker with a
    minutes field; `0` disables idle compaction for that model and a model
    missing from the map falls back to `idleCompactMinutes`. Rows can be added
    or removed, a stored key missing from the catalog stays as a fallback leaf,
    and Save sends the whole map as one `setSetting`. An empty model, duplicate
    model, or blank/negative minutes blocks Save with an inline error inside
    its column or a section error.
  - Numeric fields and model pickers use a 220 pt column to match built-in
    Settings inputs; the Message editor stays full-width multiline.
- **Thresholds**: `warnPercent`, `warnTokens`, `windowTokens`,
  `rearmPercent`, and `rearmTokens`. Blank `warnPercent`, `warnTokens`,
  or `windowTokens` stores `null` (disabled band or model window); rearm
  fields require positive numbers.
  - `compactSubagents` (**Compact subagents at threshold**), a switch
    (default off). Off: subagent sessions get no threshold warnings and
    `compact_context` is disabled for them; on: subagent sessions behave like
    root sessions. Host OpenCode auto-compaction is outside plugin control.
- **Message**: the warning template, with `{usage}`, `{percent}`,
  `{tokens}`, and `{window}` placeholders.

`compactModel` applies only to the manual `compact_context` flow; host
threshold auto-compaction keeps the session's normal model. Idle
auto-compaction compacts an idle session without sending a continue message.
Switches and the compact model picker save immediately. `idleCompactMinutes`,
`idleCompactMinTokens`, and `idleCompactByModel` save with the Save button,
which sends only the fields that changed.
