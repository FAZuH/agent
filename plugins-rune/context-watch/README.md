# Context Watch

Settings page and **Idle Compact** side panel for the Context Watch server
plugin. The settings page appears in Settings as **Context Watch** and the
command `Context Watch settings` opens it; both the settings page and panel
use the eye icon.

## Context Watch panel

The side panel is **Context Watch** with two pages, switched by the **Session**
and **All sessions** buttons in its header. Both pages read the server's
`snapshot` RPC and reload when the server emits `activityChanged`,
`idleChanged`, `changed`, or `settingsChanged`. Session settings also listen to
`overridesChanged`. Timers live in the server's memory, so a reload drops them.
Refresh reloads the current page; **Global settings** opens the Context Watch
settings page.

- **Session**: the routed session from the snapshot: title or short session
  id; state, agent, and model; one status block with context fill
  (`63% · 250k / 400k`, a progress ring, `Over warn band`) and the Idle Compact
  line under it (`Idle Compact in 41:20`, `Idle Compact due`, or the server's
  `idle.reason`: `Idle Compact is off`, `Off for subagents`,
  `Below the 200k minimum`, `Session is busy`, `No timer. The next turn can
  start one.`); compaction while it runs or is starting; running subagents; and
  **Settings for this session**. With no routed session the page shows **No
  session open** and one line of help; a snapshot without the session shows
  **No context reading yet** and still edits its settings.
- **Settings for this session**: eight per-session overrides, grouped **When
  idle** (`Compact after` → `idleCompactMinutes`, `Minimum context` →
  `idleCompactMinTokens`, `Compact idle subagents` →
  `idleCompactSubagents`), **At the threshold** (`Warn and compact` →
  `thresholdCompact`, `Include subagents` → `compactSubagents`, `Warn at
  tokens` → `warnTokens`, `Warn at percent` → `warnPercent`), and **Both**
  (`Compact model` → `compactModel`). An override belongs to one session ID and
  applies to that session and its subagents. Inherited rows read
  `Global: <value>` in weak text; overridden rows show the value,
  `This session · Global: <value>`, and **Reset**. The global Compact after
  value is the session model's by-model minutes when set, otherwise the general
  minutes. Picks save at once through `setSessionOverride`; **Custom…** opens a
  field with **Set** and **Cancel** (Enter also sets). **Use global** or
  **Reset** removes an override with `resetSessionOverride`; **Reset all** calls
  `resetSessionAllOverrides` at once without confirmation. Choosing the value
  global already has still creates an override. Controls are disabled while a
  save is in flight, and a failed save keeps the old value with the error under
  the row. Overrides for keys outside the eight appear under **Other** with
  their value and **Reset**. With no override the section shows **Uses global
  settings.** and **Change**; with some overrides it shows the count line
  (`1 override. It applies to this session and its subagents.` / `2 overrides.
  They apply to this session and its subagents.`), the overridden rows, **Reset
  all**, and **Show all settings**; all rows stay in fixed group order with
  **Show less**. The section reads `getSessionSettings` (loading text lives in
  the section only; a failed request shows the error and **Retry** while status
  stays visible). A subagent shows **Settings from the parent session**, the
  parent's title and override count, and **Show parent**, with no editing.
- **All sessions**: one 28 px row per session and per running subagent on this
  OpenCode server. Listed: active sessions and subagents, idle ones with an
  armed Idle Compact timer, and idle sessions with overrides (loaded folders
  only). A running subagent's parent stays as its header row. A row is context
  fill or state (active rows only; a loader while compacting, an icon after a
  failure), title, override count (`2 set` before the folder, with tooltip and
  accessible label `2 overrides`), folder (top-level rows; `parent/name` when
  two folders share a name), and time: a plain time counts down to Idle Compact,
  `+` counts up (running or compacting), then `due`, `starting`, `now`,
  `failed`, or `–`. Subagents are indented, longest running first. A parent and
  its subagents rank by their most urgent row: failed, over the warn band,
  compacting, soonest countdown, then the server's session order. The tooltip
  holds the title, override count, full path, and, for active rows, token
  counts. Pressing a row shows the Session page's content and settings for it,
  with `← All sessions` and **Open session**.
- **Loading**: the panel lists sessions with `Sessions.List` and reads the
  loaded locations from `GET /api/debug/location`. It calls `snapshot` once
  per loaded directory that has listed sessions, plus the routed directory,
  and merges sessions by `sessionID`; historical directories are never queried,
  so their locations are not booted. If the location request fails, only the
  routed directory is queried. Snapshot fans out at most 6 directories at a
  time. Event refreshes are debounced, single-flight, and throttled (All
  sessions 5 s, Session 1 s), with at most one coalesced follow-up. **1 folder
  could not be loaded** marks a partial failure; when every directory fails the
  page shows the error and **Retry**.
- **Ticking**: one redraw per second while the panel is active and the visible
  page has a positive idle countdown, compaction elapsed time, or running
  subagent elapsed time. A hidden panel schedules none.
- **States**: **No active sessions** is the All sessions empty state. On the
  Session page, **No data** means the snapshot RPC failed, **No context reading
  yet** that it answered without an entry for the routed session, and **No
  session open** that no session is routed.
- **Cannot be read** (not shown): true per-step compaction progress
  percentage, queued inbox items, background shell/goal timers, and host
  warming timers.

Commands in the View group: `Context Watch countdown` opens the panel on the
Session page, and `Context Watch global timers` opens it on the All sessions
page.

## Settings page

The page reads the current settings with `getSettings` and writes each change
through `setSetting`, scoped to the routed session's directory. With no routed
session the controls are disabled.

- **General**: `sidebar` (show the Idle Compact Rune side panel and the TUI
  sidebar section) and `verbose` (log every context warning).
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
    model request to Idle Compact; `auto` follows the model's prompt
    cache lifetime and `0` disables Idle Compact. Blank and negative
    values are rejected.
  - `idleCompactMinTokens` (default `200000`), the minimum context token count
    above which a turn ending arms Idle Compact. Blank and negative
    values are rejected.
  - `idleCompactSubagents` (**Compact idle subagents**), a switch (default
    off) that allows Idle Compact on subagent sessions; when off,
    subagent sessions are skipped.
  - `idleCompactByModel`, per-model overrides in minutes keyed by
    `providerID/id`. Each row pairs a provider-grouped model picker with a
    minutes field; `0` disables Idle Compact for that model and a model
    missing from the map falls back to `idleCompactMinutes`. Rows can be added
    or removed, a stored key missing from the catalog stays as a fallback leaf,
    and Save sends the whole map as one `setSetting`. An empty model, duplicate
    model, or blank/negative minutes blocks Save with an inline error inside
    its column or a section error.
  - Numeric fields, the compact model picker, and each idle row's Minutes field
    use a 220 pt column to match built-in Settings inputs; each idle row's model
    picker column grows with the row and left-aligns the picker, and its Remove
    column is 88 pt. The Message editor stays full-width multiline.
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
Compact compacts an idle session without sending a continue message.
Switches and the compact model picker save immediately. `idleCompactMinutes`,
`idleCompactMinTokens`, and `idleCompactByModel` save with the Save button,
which sends only the fields that changed.
