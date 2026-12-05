---
title: Sampling for Cost Control
impact: HIGH (once event volume is a real cost constraint)
tags: logging, sampling, cost, observability
---

## Sampling for Cost Control

**Impact: HIGH once volume is a real constraint. Skip this rule if it isn't**

`rules/context.md` recommends 20-100 fields per event for debugging, with
proportional ingestion, storage and query costs. Apply this rule only when
request volume × field count makes the bill or query latency the optimization
target rather than debugging quality. Otherwise sampling adds needless
complexity; never add it pre-emptively.

### Head-Based vs. Tail-Based Sampling

| Dimension | Head-based | Tail-based |
|---|---|---|
| Decision point | In-process, at request start | A buffering proxy, at request/trace end |
| Context available at decision time | Initial headers only | Full event: status, latency, all fields |
| Error/outlier retention | Probabilistic: can drop the exact request you needed | Deterministic: errors can be retained at 100% |
| Infrastructure cost | None | A stateful proxy (buffers in-flight events) |

Head-based decides before the outcome, dropping failures as readily as
unremarkable successes. Tail-based decides at completion, guaranteeing
error/outlier retention at the cost of a buffering proxy (e.g. OTel Collector
tail sampling processor, Honeycomb Refinery).

### The Practical Rule

- **Always retain 100% of**: 5xx, uncaught exceptions, past-latency-threshold requests (e.g. p99).
- **Downsample**: high-volume unremarkable 2xx. Default: dynamic/frequency-based: track a key signature (route + status + tier), sample rarer combinations higher than routine traffic, never one flat rate for everything.
- **Record sample rate on retained events** (e.g. `sample_rate: 1000` means "1 in 1000 kept") so queries multiply back to accurate totals.

### Where This Runs

Tail-based sampling decides *after* the event is fully built: the wide-event
middleware (`rules/structure.md`). Sample in-process before
`logger.info(wideEvent)` (simplest, no infra or cross-instance coordination),
or use a proxy between services and backend (infra cost, centralized decision,
tune without redeploying).

### References

- [Honeycomb Refinery: tail-based sampling proxy](https://github.com/honeycombio/refinery)
- [Honeycomb: Tuning Refinery Dynamic Sampling](https://www.honeycomb.io/blog/tuning-refinery-dynamic-sampling)
