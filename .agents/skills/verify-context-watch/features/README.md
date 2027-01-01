# Feature map

Server features are one or more `scenario_*` functions in
`../scripts/control-context-watch`. The Rune UI feature is checked with the
isolated offscreen capture in `features/rune-ui.md`.

| Feature | File | Scenarios |
| --- | --- | --- |
| [Idle auto-compaction](idle-compaction.md) | `src/idle.ts` | `idle-compacts`, `idle-long-turn`, `small-context`, `activity-cancels`, `two-locations`, `counts-from-request`, `overdue-turn`, `auto-cache-ttl`, `expired-cache`, `background-shell`, `background-subagent` |
| [Idle countdown RPC](idle-status.md) | `src/idle.ts`, `src/rpc.ts` | `idle-status`, `disable-disarms` |
| [Warnings and compact_context](warnings-and-tool.md) | `src/index.ts`, `src/context.ts`, `src/compact.ts`, `src/config.ts`, `src/window.ts`, `src/status.ts` | `threshold-warning`, `compact-tool`, `window-compact-hidden`, `window-compact-long-turn`, `compact-model-hidden`, `window-split` (compatible with both hidden-synthetic and visible-prompt plugins) |
| [Rune UI](rune-ui.md) | `plugins-rune/context-watch/` | isolated captures: settings page, side panel Session and All sessions pages, empty states |

Not mapped: per-model idle timeouts, the idle subagent gate, and the TUI sidebar.

## Review memory

This feature map is the repo's review memory. The `review` subagent reads it
from the default branch (`main`, else `origin/main`), never the PR head, so a PR
cannot change what judges it. `Gotchas` sections hold appended review lessons;
append, no cap. Correct the rest of the map when features change. The repo's
review session (`repo-reviewer`, one per repo) maintains the map through small
batched PRs, opened with `gh-agent pr create` as FAZuH, each
reviewed by a fresh `review` subagent that did not write the map, posted as
ZuBot Jr, and merged with `gh-agent pr merge`; never a direct-to-main merge, no lock tool.
