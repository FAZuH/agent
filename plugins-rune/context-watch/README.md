# Context Watch

Settings page and **Idle Compact** side panel for the Context Watch server
plugin. The settings page appears in Settings as **Context Watch** and the
command `Context Watch settings` opens it; both the settings page and panel
use the eye icon.

## Context Watch panel

The side panel is **Context Watch** with two pages, switched by the **Session**
and **All sessions** buttons in its header; a row's detail page is a third view
with **← All sessions** and **Open session**. Every view keeps the header and
footer. Both pages read the server's `snapshot` RPC and reload when the server
emits `activityChanged`, `idleChanged`, `changed`, or `settingsChanged`. Session
settings also listen to `overridesChanged`. Timers live in the server's memory,
so a reload drops them. Refresh reloads the current page; **Global settings**
opens the Context Watch settings page.

- **All sessions**: sessions are grouped into cards, each with a heading count
  and, when there is more than one row, its stated order. Empty groups are
  hidden. **Needs attention** holds failed sessions, full sessions that are not
  compacting, working sessions past their warning, and parents with a running
  subagent in one of those (all rows). **Idle, will compact** holds idle sessions
  with an Idle Compact timer running or due (soonest first, 5 rows). **Working**
  holds the other active sessions, including compacting ones (fullest first, 5
  rows). **Idle, nothing scheduled** holds other idle sessions with a token count
  or own settings (own settings first, then latest reply, 3 rows). Each capped
  group has **Show N more**. With no attention rows the page says **Nothing needs
  attention**, and it always explains that the percent is the share of the
  context window used and sizes are in tokens. An idle session past its warning
  stays out of Needs attention; its detail page still says so.
- **Row**: a ring and percent on every row (ring and percent amber or red only
  in Needs attention; the ring caps at 100 while the percent does not; `–` with
  a 0% ring when the window or token count is missing). A failed row shows the
  red `circle-x` icon and a normal-colour percent; a compacting row shows the
  loader. The title is cut on the string past 64 characters (110 from 800 px),
  keeping the start and last words, and wraps to at most two lines at narrow
  widths. The next line carries separate wrapping
  pieces with no separator: the amount (`264k of 300k`,
  `212k tokens, window size unknown`, `No token count yet`), project, agent,
  `Own settings (N)` in accent text, and for duplicate rows the last reply
  (`last reply 2 min ago`, `no reply yet`). Rows that share title, project and
  agent each get the session ID's last four characters appended after the cut,
  `(ID …7Kqd)`, shortened to fit on the same two lines, and the detail page
  shows the suffix too. What happens next
  is a sentence or two in words; below 800 px it sits under the title, from 800
  px it is a 280 px column on the right, and content stops growing at 880 px.
  Pressing a row opens its detail page. The tooltip keeps the full title, folder
  and amount.
- **Subagents**: running subagents fold under their parent behind **Show N
  running subagents** / **Hide N running subagents**. If one needs attention the
  parent moves to Needs attention, says **A subagent needs attention**, and
  starts open. Open subagents sit in a tinted box inside the parent's card; each
  starts its second line with **Subagent**, then agent and amount, and has no
  project (it is the parent's). A subagent whose parent is not listed gets its
  own row, also starting with **Subagent**, with its project. A subagent never
  shows an own-settings label.
- **What happens next**: failed says **The last turn failed.**; full working says
  **Full. Compacts at the next step boundary.** when the effective gates allow
  it and **Full.** otherwise; full idle with no timer says **Full, and no compact is
  scheduled.** The snapshot's `thresholdCompact` and `compactSubagents` fields
  are preferred; when an older server omits them, the panel falls back to the
  effective settings from `getSettings`/`getSessionSettings` (global plus
  session override). A full idle timer says **Full. Compacts in 4 min unless you use
  it.**; working past warning says **Past its 150k-token warning.** and, when it
  will compact, **Compacts at 300k tokens.** (the snapshot's `compactAt`, or
  `window` when an older server omits it; percent and warnings use `window`,
  the model's context window); working below warning says **Next:
  a warning at 150k tokens.** or **Next: a warning at 77%.**, or **Warnings are
  off.**; retrying says **Retrying after an error.**; compacting says
  **Compacting now, 40 s so far.**; compact starting says **Compact is
  starting.**; idle timers say **Compacts in 11 min unless you use it.** or
  **Compacts any moment now.**; idle reasons say **Won't compact under 200k
  tokens.**, **Won't compact while idle (turned off).**, **Won't compact while
  idle (off for subagents).**, or **The next turn can start a timer.**; no token
  count says **The count appears after the first reply.**; a running subagent
  says **Running for 4 min.**. Values are each session's own; the list uses
  minutes and hours, while the detail page keeps seconds (`0:40`). Unknown
  `idle.reason` text is shown as sent. Unknown windows show the tokens and
  `window size unknown`.
- **Session** and **detail**: title or short session id; state, agent and model;
  one status block with the 36 px ring, amount (`63% · 250k of 400k tokens`),
  and the idle line (`Compacts in 0:41:20 unless you use it.`, due, or the
  server's `idle.reason`); the past-warning sentence; compaction while it runs or
  is starting (`Compacting now` with elapsed time, `Reason:`, and **Using A, then
  back to B.**); running subagents; and **Settings for this session**. Duplicate
  rows keep their ID suffix here. With no routed session the page shows **No
  session open** and one line of help; a snapshot without the routed session
  shows **No context reading yet** with the plainer help line and still edits
  its settings; a detail page whose reading is gone shows **No context reading
  for this session.**
- **Settings for this session**: eight per-session overrides in cards with
  dividers, grouped **When idle** (`Compact after` → `idleCompactMinutes`,
  `Minimum context` → `idleCompactMinTokens`, `Compact idle subagents` →
  `idleCompactSubagents`), **As it fills up** (`Warn and compact` →
  `thresholdCompact`, `Include subagents` → `compactSubagents`, `Warn at
  tokens` → `warnTokens`, `Warn at percent` → `warnPercent`), and
  **Both** (`Compact model` → `compactModel`). Labels do not wrap; a long
  value drops below its label. An override belongs to one session ID and applies
  to that session and its subagents. Inherited rows read `Global: <value>` in
  weak text; overridden rows show the value, **Own setting** in accent text,
  `Global: <value>`, and **Reset**. The global Compact after value is the session
  model's by-model minutes when set, otherwise the general minutes. The Compact
  model button says **Session model** when no model override is set, and its
  menu keeps **Same as session model**. Picks save at once through
  `setSessionOverride`; **Custom…** opens a field with **Set** and **Cancel**
  (Enter also sets). **Use global** or **Reset** removes an override with
  `resetSessionOverride`; **Reset all** calls `resetSessionAllOverrides` at once
  without confirmation. Choosing the value global already has still creates an
  override. Controls are disabled while a save is in flight, and a failed save
  keeps the old value with the error under the row. Overrides for keys outside
  the eight appear under **Other** with the Global settings page's label (unknown
  keys stay raw), their value, and **Reset**. With no override the section shows
  **Uses global settings.** and **Change**; with some overrides it shows the count
  line (`1 own setting. It applies to this session and its subagents.` / `2 own
  settings. They apply to this session and its subagents.`), the overridden rows,
  **Reset all**, and **Show all settings**; all rows stay in fixed group order
  with **Show less**. The section reads `getSessionSettings` (loading text lives
  in the section only; a failed request shows the error and **Retry** while
  status stays visible). A subagent shows **Settings from the parent session**,
  the parent's title and override count, and **Show parent**, with no editing.
- **Loading**: the panel lists sessions with `Sessions.List` and reads the
  loaded locations from `GET /api/debug/location`. It calls `snapshot` once
  per loaded directory that has listed sessions, plus the routed directory,
  and merges sessions by `sessionID`; historical directories are never queried,
  so their locations are not booted. If the location request fails, only the
  routed directory is queried. Snapshot fans out at most 6 directories at a
  time. Event refreshes are debounced, single-flight, and throttled (All
  sessions 5 s, Session 1 s), with at most one coalesced follow-up. **1 folder
  could not be loaded** marks a partial failure; when every directory fails the
  page shows the error and **Retry** replaces Refresh.
- **Ticking**: one redraw per second while the panel is active and the visible
  page has a positive idle countdown, compaction elapsed time, or running
  subagent elapsed time. A hidden panel schedules none.
- **States**: **No sessions to show** with **A session appears here when it next
  replies.** is the All sessions empty state. On the Session page, **No data**
  means the snapshot RPC failed, **No context reading for this session.** that
  the detail has no reading (settings still work), and **No session open** that
  no session is routed; the help line says **Context Watch shows this session
  after its next reply.**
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
  - `compactModel`, described as **Model used for compacting**, a nested model
    picker menu of the enabled models from the Rune `Models` service: the menu
    shows provider submenus in built-in provider order with model leaf titles,
    and only the trigger shows `Provider · Model`. The default **Same as
    session model** stores `null`
    (no override), and picking the current value writes nothing. Selecting a
    different model stores `{ providerID, id }` without a `variant`;
    re-picking the current model keeps its existing `variant`. A configured
    model missing from the catalog stays as a fallback leaf, and the menu
    refreshes when the model catalog changes.
  - `idleCompactMinutes` (**Compact after (minutes)**), `auto` (default) or a
    number of minutes from the last model request to Idle Compact; `auto`
    follows the model's prompt cache lifetime and `0` disables Idle Compact.
    Blank and negative values are rejected.
  - `idleCompactMinTokens` (**Minimum context**, default `200000`), the minimum
    context token count above which Idle Compact can run: the timer arms at a
    turn end and a step boundary checks the idle due. Blank and
    negative values are rejected.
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
- **As it fills up**: `warnPercent`, `warnTokens`, `windowTokens`,
  `rearmPercent`, and `rearmTokens`. Blank `warnPercent` or `warnTokens`
  stores `null` (that warning band off); blank `windowTokens` stores `null`
  and compacts at the model context window. `windowTokens` is the
  auto-compaction threshold only; warning percent and the status percent use
  the model's context window. Rearm fields require positive numbers.
  - `windowTokens` (**Compact at tokens**), described as **Auto-compaction
    threshold; blank uses the model context window**. It does not change the
    window used for `warnPercent` or the status percentage.
  - `thresholdCompact` (**Warn and compact**), a switch (default on). Off:
    threshold warnings and threshold compaction are skipped.
  - `compactSubagents` (**Include subagents**), a switch
    (default off). Off: subagent sessions get no threshold warnings and
    `compact_context` is disabled for them; on: subagent sessions behave like
    root sessions. Host OpenCode auto-compaction is outside plugin control.
- **Message**: the warning template, with `{usage}`, `{percent}`,
  `{tokens}`, `{window}`, and `{compactAt}` placeholders. `{window}` is the
  model's context window; `{compactAt}` is the auto-compaction threshold.

`compactModel` applies to the manual `compact_context` flow, threshold
compaction, and idle compaction; host OpenCode auto-compaction stays outside
plugin control. Idle Compact compacts an idle session without sending a continue
message.
Switches and the compact model picker save immediately. `idleCompactMinutes`,
`idleCompactMinTokens`, and `idleCompactByModel` save with the Save button,
which sends only the fields that changed.
