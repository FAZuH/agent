# Feature map

Each feature is one or more `scenario_*` functions in
`../scripts/control-context-watch`.

| Feature | File | Scenarios |
| --- | --- | --- |
| [Idle auto-compaction](idle-compaction.md) | `src/idle.ts` | `idle-compacts`, `small-context`, `activity-cancels`, `two-locations` |
| [Idle countdown RPC](idle-status.md) | `src/idle.ts`, `src/rpc.ts` | `idle-status`, `disable-disarms` |
| [Warnings and compact_context](warnings-and-tool.md) | `src/index.ts`, `src/compact.ts` | `threshold-warning`, `compact-tool` |

Not mapped: the compact model override, per-model idle timeouts, subagent
gates, and the TUI sidebar.
