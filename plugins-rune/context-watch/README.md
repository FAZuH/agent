# Context Watch

Settings page and **Auto Compact** side panel for the Context Watch server
plugin. The settings page appears in Settings as **Context Watch** and the
command `Context Watch settings` opens it; both the settings page and panel
use the eye icon.

## Auto Compact panel

The side panel is **Auto Compact** with two pages, switched by the Session and
Global buttons in its header. Both pages read the server's `snapshot` RPC and
reload when the server emits `activityChanged`, `idleChanged`, `changed`, or
`settingsChanged`. Timers live in the server's memory, so a reload drops them.
Refresh reloads the current page; Settings opens the Context Watch settings
page.

- **Session**: the routed session from the snapshot. It shows identity (title
  or short session id, state, agent, model), context usage (tokens, window,
  percent, a progress ring, warn threshold and band, over-band state, last
  step), compaction state (compacting now with elapsed time and reason,
  compaction starting, pending model override, or not compacting), the idle
  auto-compaction timer (countdown, deadline/armed/last request times, timeout
  minutes, minimum token floor and context tokens vs floor, or why no timer is
  armed), and running subagents (title/agent, elapsed time, child idle
  countdown when armed).
- **Global**: every active session on this OpenCode server. It lists sessions
  with `Sessions.List`, collects their directories plus the routed directory,
  calls `snapshot` once per unique directory, and merges sessions by
  `sessionID` preferring an armed idle timer and richer title, metadata,
  context, compaction, and subagents. A directory error is ignored while
  another directory answered; when every directory fails the page shows the
  error. A session is active when it has an armed idle timer, active/starting
  compaction or a pending model override, running subagents, context over the
  warn band, or state `compacting`. An active child renders nested under its
  active parent; a subagent summary is replaced by the child's full card when
  both exist so it appears once; a child with no active parent appears as its
  own card. Active cards keep the server's session order, then session id.
- **Ticking**: one redraw per second while the panel is active and the visible
  page has a positive idle countdown, compaction elapsed time, or running
  subagent elapsed time. A hidden panel schedules none.
- **States**: **No data** means the snapshot RPC failed. **No snapshot for
  this session yet** means the snapshot answered without an entry for the
  routed session. **No active timers on this server** is the Global empty
  state. **No idle auto-compaction timer** names the floor and when Auto
  Compact arms.
- **Cannot be read** (not shown): true per-step compaction progress
  percentage, queued inbox items, background shell/goal timers, and host
  warming timers.

Commands in the View group: `Context Watch countdown` opens the panel on the
Session page, and `Context Watch global timers` opens it on the Global page.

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
