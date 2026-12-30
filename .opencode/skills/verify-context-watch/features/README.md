# Feature map

Server features are one or more `scenario_*` functions in
`../scripts/control-context-watch`. The Rune UI feature is checked with the
isolated offscreen capture in `features/rune-ui.md`.

| Feature | File | Scenarios |
| --- | --- | --- |
| [Idle auto-compaction](idle-compaction.md) | `src/idle.ts` | `idle-compacts`, `small-context`, `activity-cancels`, `two-locations`, `counts-from-request`, `overdue-turn`, `auto-cache-ttl`, `expired-cache`, `background-shell`, `background-subagent` |
| [Idle countdown RPC](idle-status.md) | `src/idle.ts`, `src/rpc.ts` | `idle-status`, `disable-disarms` |
| [Warnings and compact_context](warnings-and-tool.md) | `src/index.ts`, `src/context.ts`, `src/compact.ts`, `src/config.ts` | `threshold-warning`, `compact-tool`, `window-compact-hidden`, `compact-model-hidden` (compatible with both hidden-synthetic and visible-prompt plugins) |
| [Rune UI](rune-ui.md) | `plugins-rune/context-watch/` | isolated captures: settings page, side panel Session and All sessions pages, empty states |

Not mapped: per-model idle timeouts, the idle subagent gate, and the TUI sidebar.
