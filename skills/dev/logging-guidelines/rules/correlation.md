---
title: Cross-Service Correlation
impact: HIGH
tags: logging, correlation, tracing, opentelemetry, w3c-trace-context
---

## Cross-Service Correlation

**Impact: HIGH**

Every event needs a shared identifier to reconstruct a cross-service journey.

### Request ID vs. Trace Context

Custom `x-request-id` (used elsewhere in this skill) is one opaque string across hops. Limits: no standard format, parent-child expression across async graphs, or interoperability across a polyglot mesh with team-specific header names.

**W3C Trace Context** is the vendor-neutral replacement:

- `traceparent`: a single header encoding protocol version, a 128-bit trace ID, a 64-bit parent span ID, and trace flags, e.g. `00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01`
- `tracestate`: vendor-specific key-value metadata that preserves propagation for other vendors

**OpenTelemetry (OTel)** builds on Trace Context; it is the industry default for distributed tracing. OTel Logs standardizes structured events as `LogRecord` with `trace_id`/`span_id`, timestamp, severity, `Attributes`/`Resource`. OTel semantic conventions (`http.request.method`, `service.name`, `user.id`) partly address `rules/schema-governance.md` with published field names.

### What to Use When

- **OTel Collector or tracing backend** (Jaeger, Tempo, Honeycomb): `trace_id`/`span_id` from the active span, not custom `request_id`. Propagate `traceparent` across hops.
- **No tracing infrastructure**: custom `request_id` (`rules/wide-events.md`) is a reasonable zero-dependency fallback. Never block correlation on standing up OTel. Correlate first, migrate field names later.

### Wide-Event Logs vs. Direct OTLP Export

- **Stdout + JSON** (this skill's default): reliable, no network or SDK export-buffer dependency: stdout writes either happen or the process is dead. A forwarder (Vector, Fluent Bit) picks them up downstream.
- **Direct OTLP export**: structured `LogRecord` straight to a collector via gRPC/HTTP. No forwarder text-parsing, native types end to end. Needs a working SDK exporter and collector.

Default to stdout + JSON unless OTLP export already works end to end for traces/metrics; then wiring logs into the same pipeline is a natural next step, not a new dependency.

### References

- [OpenTelemetry Logs Specification](https://opentelemetry.io/docs/specs/otel/logs/)
- [OpenTelemetry Trace Context Compatibility for Logging](https://opentelemetry.io/docs/specs/otel/compatibility/logging_trace_context/)
- [OpenTelemetry Semantic Conventions: Traces](https://opentelemetry.io/docs/specs/semconv/general/trace/)
- [A Practitioner's Guide to Wide Events](https://jeremymorrell.dev/blog/a-practitioners-guide-to-wide-events/)
