# Feature map

Each feature is one or more `scenario_*` functions in
`../scripts/control-context-watch`.

| Feature | File | Scenarios |
| --- | --- | --- |
| [Idle auto-compaction](idle-compaction.md) | `src/idle.ts` | `idle-compacts`, `small-context`, `activity-cancels`, `two-locations`, `counts-from-request`, `overdue-turn`, `auto-cache-ttl`, `expired-cache`, `background-shell`, `background-subagent` |
| [Idle countdown RPC](idle-status.md) | `src/idle.ts`, `src/rpc.ts` | `idle-status`, `disable-disarms` |
| [Warnings and compact_context](warnings-and-tool.md) | `src/index.ts`, `src/context.ts`, `src/compact.ts`, `src/config.ts` | `threshold-warning`, `compact-tool` |

Not mapped: the compact model override, per-model idle timeouts, the idle
subagent gate, and the TUI sidebar.
