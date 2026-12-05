---
title: Non-HTTP Work Units
impact: MEDIUM
tags: logging, background-jobs, queues, cron, cli, daemons
---

## Non-HTTP Work Units

**Impact: MEDIUM**

One rich event per unit of work, emitted once at completion, applies beyond HTTP; only unit and fields change.

| Work unit | Execution boundary | Suggested fields |
|---|---|---|
| Queue/message consumer | One message processed | `messaging.system`, `messaging.destination`, `messaging.message_id`, `retry_count` |
| Cron/scheduled job | One scheduled run | `job_name`, `schedule`, `records_processed`, `records_failed`, `duration_ms` |
| Long-running daemon | One significant operation/cycle | whatever the daemon's actual unit of work is: a reconciliation pass, a sync cycle, a rule evaluation |
| CLI tool | One command invocation | `command`, `flags`, `exit_code`, `duration_ms` |

### Queue Consumers

Extract producer-set trace context (`traceparent`, or propagated `request_id`: `rules/correlation.md`) from message metadata to link the event to its creator. Bind queue metadata (consumer group, attempt count, queue wait time) and business fields; emit one event per message on ack/reject, never per internal step. Implementation: `references/typescript.md` Non-HTTP Work Units.

### Cron Jobs and CLI Tools

Treat the whole invocation as the unit. CLIs: one event before exit (top-level try/finally around `main()`), capturing flags, exit code, duration.

**Logged exit code must match the real exit status.** Swallowing an exception
(or `KeyboardInterrupt`) after emitting completion can log
`exit_code=130`/`outcome="interrupted"` while exiting `0`, breaking exit-status
alerting. After emitting, **re-raise** (or set the real exit code). Deeper
handlers setting exit codes must not double-log the exception; the wide-event
wrapper owns the structured error, the outer handler only translates to an exit code.

### The Long-Running Batch Exception

One wide event over a multi-hour, million-record batch loses mid-run visibility and crash data. Use checkpoints (e.g. every 10,000 records or 5 minutes, whichever first) with running totals, plus a final summary for post-hoc queries.
