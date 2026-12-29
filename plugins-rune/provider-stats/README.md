# Provider Stats

Side panel for the routed session's provider stats: TTFT, tokens per second,
tokens, cost, cache hit, per-turn history charts with model-change markers, a
per-model rollup, and a bounded machine-wide Machine page. The command
`Provider Stats` (View group) opens it; `Provider Stats: Machine` opens the
Machine page. The panel icon is `provider-gauge`.

## Panel

- **Layout**: one column at every width; `tight` only picks root padding (8
  below 420 px, 12 at or wider). Groups are split by 1 px `surface-4`
  hairlines, root gap 16. Text levels: lead 20 semibold `text-strong`, heading
  13 semibold `text-strong`, body 12 `text-base` (labels `text-weak`), detail
  11 `text-weak`. Machine's three smaller numbers are 15 semibold. Missing
  values show `–` in `text-weaker`, never `0`.
- **Header**: `[Session] [Machine]` page toggle left in a growing row and
  Refresh right (`ghost-muted`, small, loading and disabled while loading).
  Refresh is hidden with no session, on first load, and in the full error
  state. Mobile placement adds a `Provider Stats` heading above the page
  buttons (desktop shows the panel title in its tab strip). Session next
  lines: model id as a heading (`truncate`), then `provider · variant` and
  `Updated HH:MM`. Machine next line: `24h 7d 30d` buttons (kept in the
  `window` store, default `7d`) and `Updated HH:MM`.
- **Recent turns**: heading with range buttons `10`, `30`, `100` on the right
  (kept in the `range` store; applies to the charts, medians, and Median by
  model; the session sums use every loaded turn). Then **First token** and
  **Speed** groups, each a `ui.col` with gap 2: row 1 is
  `First token, last turn` / `Speed, last turn` with `median X` on the right;
  row 2 is the lead number (`ui.metric`) with `peak X` on the right, the
  largest non-null value in the chart points. Rows keep fixed heights (16 and
  26) so bars never move.
- **Charts**: oldest left, newest right. Bars are `ui.box` columns (no chart
  primitive) that grow to fill the width; with fewer than 10 turns they cap at
  48 px and left-align. The y scale tops at `1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10
  × 10ⁿ`. The bar count narrows to the panel width, the start label shows the
  actual bar count, and `latest n of N` appears when it cannot fit the range.
  Missing values are a 2 px `text-weaker` stub; TTFT bars above 2× the range
  median turn `status-warning` when there are at least 5 points. Fewer than 2
  valid points omit that chart's median, peak, and bars and show
  `Chart starts after 2 turns.`; when both are missing, `Charts start after 2
  turns.` appears once below both groups. The model name strip, axis labels,
  and `latest n of N` appear once under the last drawn chart.
- **Hover and pin**: hovering or pinning a bar replaces row 1 with
  `Turn N · model` and its right side with `over 2× median` (`status-warning`),
  `no first-token time`, `no streamed time`, or `no speed`, and the lead
  number becomes that turn's value rendered with `ui.text` in the same style
  (so `ui.metric` has nothing to animate). One hovered turn updates both
  charts and fills its column with `surface-2`. Press pins a turn; a leave
  event clears only its own turn; range, session, and page changes clear it.
  Bars have no `help` tooltip. `stats.analyze` is cached so hovering does not
  recompute.
- **Model markers**: a 1 px `text-weak` divider 72 px tall sits in the new
  bar's left slot; a 14 px name strip shows short model names (`claude-` and
  date suffixes dropped) in cells sized run length × column width. Names in
  runs under 40 px are hidden, and all markers are hidden when only one model
  appears. A turn without a model continues the run. Both charts show
  dividers; the strip and axis are shared under the last drawn chart.
- **Median by model**: shown with 2 or more models. Each row has the name and
  `N turns`, then `890 ms first token · 56.3 tok/s` (missing parts omitted).
  When two rows share a label, `provider/id` is shown instead. Groups by
  `providerID/modelID` of the step that gave TTFT, else the first step;
  variants merge.
- **Last turn** and **Whole session** (`Loaded turns` when history is
  truncated, with detail `Latest N messages`): always two columns with a
  16 px gap. Last turn: duration, steps, input, output, reasoning, cache read.
  Whole session: turns, cost, cache hit, output.
- **States**: no session `Open a session to see its stats.`; first load loader
  and `Loading stats…`; no assistant steps `No responses yet. Stats appear
  after the first one.`; running turn labels end in `running turn` and speed
  stays `–` until streamed; load failure without cache shows the error in
  `status-danger` with Retry; refresh failure over cached data shows
  `Couldn't refresh. Showing the last loaded numbers.` in `status-warning`
  under the model line. Empty, loading, and error blocks are a centred
  `ui.col`.

## Machine page

- **Cost**: `Cost, last 7 days`, lead number, then `412 turns · 38 sessions`,
  or `412 turns · newest 50 of 83 sessions` when capped. While loading with
  some activity: `Cost so far, last 7 days`, turns only, no session count or
  update time.
- **Three numbers**: equal growing columns for Output, First token, and Speed
  (15 semibold), with detail `First token and speed are medians.`
- **Output chart**: `Output per day` (`Output per hour` for `24h`) with `peak
  X` on the right; hovering a bar makes the heading `Mon · 410k tokens`.
- **Cost by model**: name, cost, a 3 px share bar (`surface-2` track, `accent`
  fill, width from cost share, at least 2 px when cost is above 0), and detail
  `890 ms first token · 56.3 tok/s · 248 turns`. With a total cost of 0 the
  bars are left out and the title is `By model`. Shared labels show
  `provider/id`; missing detail parts are omitted.
- **Top sessions by cost**: top 8 sessions; each row is a pressable `ui.col`
  (`role: "button"`, pad 6, radius 6) with name and cost, then `38 turns`.
  Hover (`session:<key>`) fills it with `surface-2`; press opens the session
  with `Tabs.Open({ server, sessionId, focus: true })`.
- **Loading and states**: loading with no activity shows a loader and
  `Reading sessions…`; loading with some activity shows a 3 px progress bar
  (`done / total`) and `Read 12 of 38 sessions. Totals are still rising.`;
  some sessions failed shows `2 sessions couldn't be loaded and are not
  counted.` under the cost detail (or in the no-activity block); no activity
  shows `No activity in the last 7 days.`; load failure shows the error in
  `status-danger` with Retry while the window buttons stay usable; Refresh is
  hidden in the error state.
- **Data**: `Sessions.List({ server: "*" })` (fallbacks `{}`, `undefined`),
  deduped by `serverId|id`, sorted by `updated` desc, newest 50 sessions,
  skipping sessions updated before the window start. Messages are read from
  `GET /api/session/{sid}/message?limit=4&order=desc` with
  `{ server: serverId }`, up to 300 messages (75 pages) or until the oldest
  message is older than the window start, with concurrency 4. Each page is
  normalized before the next request, so a page of multi-megabyte tool output
  stays inside the Rune plugin VM's 64 MiB heap. Turn metrics are cached by
  `serverId|id` and session `messagesVersion`, keeping the 50 most recent
  entries.
  The page refreshes on open (at most once a minute for the same window), on
  Refresh, and on window change; it does not poll or refresh on
  `Sessions.Changed`.

## Formulas

- **Turn**: every assistant step (`type === "assistant"`) after one user
  message, up to the next. Compaction messages (`type: "compaction"`) are
  excluded. Assistant steps before the first loaded user message are dropped.
- **TTFT**: first step in the turn with `time.firstToken`:
  `max(0, firstToken - created)` ms. Steps without `firstToken` are skipped.
- **TPS**: port of Rune's `tokens_per_second`
  (`crates/opencode-kit/src/model/turn.rs`): tokens are `output + reasoning`;
  each step's window is `streamed - (firstToken ?? created)`, clamped at 0;
  tokens and time are summed before dividing. `null` when any step lacks
  `streamed`, or when steps, tokens, or the window are zero.
- **Duration**: last `completed` minus the turn's user `created` (includes
  tool time).
- **Cost**: sums `cost` over assistant steps in the loaded messages. Compaction
  messages (`type: "compaction"`) are excluded, so the panel's Cost can be
  lower than the app header's session cost, which includes compaction.
- **Cache hit**: `cache.read / (input + cache.read + cache.write)` over the
  session sums; `null` when the denominator is 0.
- **Medians**: over non-null turn values in the range; even count averages the
  middle two.

## Data

- Reads `GET /api/session/{sid}/message?limit=100&order=desc`, paging back with
  `cursor.next` until 100 turns are covered or 5 pages are read, then sorts
  ascending. Refresh reads page 1: with no cursor it replaces the cache (so
  reverted and cleared sessions drop deleted messages); with a cursor it drops
  cached messages newer than the oldest page-1 message that are absent from
  page 1, keeps older cached messages, and falls back to a full read when page
  1 does not overlap the cache.
- Caches per `serverId|sessionId`, keeping the 8 most recent entries. A session
  switch renders its cache at once and refreshes in the background; a stale
  generation is discarded.
- Refreshes on `onFocus`, `Server.Connected`, and `session.step.ended`,
  `session.execution.succeeded|failed|interrupted` for the routed session.
  Debounced 500 ms, at most one request per second, single-flight with one
  queued follow-up. A running turn also polls every 3 s while the panel is
  visible and the routed session is unchanged.
- States: no session (`Open a session to see its stats.`), first load (loader
  and `Loading stats…`), no assistant steps (`No responses yet. Stats appear
  after the first one.`), running turn (labels end in `running turn`, speed
  `–` until a step has `streamed`), fetch failure without cache (`Couldn't
  load stats · HTTP 500` in `status-danger`, Retry replaces Refresh), fetch
  failure with cache (keeps data, `Couldn't refresh. Showing the last loaded
  numbers.` in `status-warning` under the model line). The panel labels the
  metrics `First token` and `Speed`; the command keywords keep `ttft` and
  `tps`.

## Tests

```sh
node --check plugins-rune/provider-stats/*.js
node --test plugins-rune/provider-stats/
```

`stats.test.js` covers the formulas, formatting, chart sizing, model runs,
machine windows, and machine totals. `panel.test.js` loads `init.js` against a
fake `@opencode/plugin` and `@opencode/ui` host and checks the panel states,
range and window stores, cache, session switch, truncation, event debounce,
hover/pin behavior, model markers, and the Machine page loader.
