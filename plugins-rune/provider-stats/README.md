# Provider Stats

Side panel for the routed session's provider stats: TTFT, tokens per second,
tokens, cost, cache hit, per-turn history charts, and a per-model rollup. The
command `Provider Stats` (View group) opens it.

## Panel

- **Header**: title, latest model (`provider · model (variant)`) 2 px under
  it, and range buttons `10`, `30`, `100` with a `turns` label. The range is
  kept in the plugin's `range` store and applies to the charts, medians, and
  By model table; the Session sums use every loaded turn. The range buttons
  are hidden when there is no session or no assistant steps.
- **Hero cards**: latest turn's TTFT and TPS, with a caption: `last turn ·
  median X` normally, `running · median X` while the latest turn is running,
  `last turn · no first-token time` / `last turn · no streamed time` when the
  latest turn lacks that time. Missing values show `–` in `text-weaker`, never
  `0`.
- **Charts**: TTFT and TPS per turn, oldest left, newest right. Bars are
  `ui.box` columns (no chart primitive) that grow to fill the width; with
  fewer than 10 turns they cap at 48 px and left-align. The y scale tops at
  `1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10 × 10ⁿ`. The bar count narrows to the panel
  width, the start label shows the actual bar count, and `latest n of N`
  appears when it cannot fit the range. Missing values are a 2 px
  `text-weaker` stub; TTFT bars above 2× the range median turn
  `status-warning` when there are at least 5 points. Fewer than 2 valid points
  shows `Chart needs 2 turns`.
- **Last turn** and **Session** (or **Loaded** when history is truncated):
  two columns with a 24 px gap on wide panels, one column when narrow. Last
  turn: duration, steps, input, output, reasoning, cache read. Session: turns,
  cost, cache hit, output.
- **By model**: titled `By model · median, last N`, hidden when only one model
  appears. Groups by `providerID/modelID` of the step that gave TTFT, else the
  first step; variants merge.
- **Footer**: `Updated HH:MM`, `Latest N messages` when truncated,
  `Could not refresh` when a refresh failed over cached data, and Refresh.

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
- States: no session (`Open a session to see provider stats.`), first load
  (loader and `Loading stats…`), no assistant steps (`No responses yet.`),
  running turn (caption `running · median X`, TPS `–` until a step has
  `streamed`), latest turn without `firstToken` (caption `last turn · no
  first-token time`), fetch failure without cache (`Couldn't load stats ·
  HTTP 500` in `status-danger`, a small Retry, range buttons hidden), fetch
  failure with cache (keeps data, footer `Could not refresh`).

## Tests

```sh
node --check plugins-rune/provider-stats/*.js
node --test plugins-rune/provider-stats/
```

`stats.test.js` covers the formulas, formatting, and chart sizing.
`panel.test.js` loads `init.js` against a fake `@opencode/plugin` and
`@opencode/ui` host and checks the panel states, range store, cache, session
switch, truncation, and event debounce.
