---
title: Wide Events / Canonical Log Lines
impact: CRITICAL
tags: logging, wide-events, canonical-log-lines
---

## Wide Events / Canonical Log Lines

**Impact: CRITICAL**

Per request, emit **one context-rich event per service**. Never scatter 10-20 lines through the handler; consolidate into one event at the end.

### The Pattern

Build through the lifecycle; emit once at completion in `finally`, with full context even on failure.

**Incorrect**: 6 scattered `console.log` lines (Inline Pattern anti-pattern, `references/typescript.md`). Cannot query "all article creates by free trial users".

**Correct**: one event in `finally` (Inline Pattern, `references/typescript.md`), queryable by any field.

### Connect Events with Request ID

Every event carries a propagated identifier for cross-service journeys.
Prefer W3C Trace Context / OpenTelemetry `trace_id`/`span_id` where tracing exists
(`rules/correlation.md`); otherwise `x-request-id` (generate-and-propagate:
`references/typescript.md` Correlation).

### Emit in Finally Block

Always emit in `finally` or equivalent: full context on success or failure.

### Known Limitations

- **Long-lived streaming connections** (WebSockets, SSE, gRPC streams): close-only emission loses mid-stream visibility and data on crash. Emit periodic checkpoints.
- **High-fan-out parallel sub-operations**: packing subtasks into one event oversizes payloads and loses per-task timing. Pair with distributed tracing (child spans): wide event summarizes, trace gives timeline.
- **Payload bloat**: unbounded enrichment produces 100KB+ JSON records, GC pressure and ingestion cost. Bound field values (`rules/security.md` truncation).
- **Loss of intermediate timeline**: completion events cannot show where request time went; use spans/traces, not a wider event.

Pair wide events with distributed tracing; never treat them as the whole observability strategy.

Reference: [Stripe Blog - Canonical Log Lines](https://stripe.com/blog/canonical-log-lines), [A Practitioner's Guide to Wide Events](https://jeremymorrell.dev/blog/a-practitioners-guide-to-wide-events/)
