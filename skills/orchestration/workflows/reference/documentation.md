# Documentation / decisions

> **Load @following-procedures first**; always follow *Gates* below.

## When to use

ADRs, glossary/runbook updates, architectural decisions.

## State machine

```
START (docs / decision request)
  → DELEGATE  ADRs, glossary, runbook updates to document
  → GLOSSARY  keep CONTEXT.md sharp (@domain-modeling / document)
  → ADR       record architectural decisions via document
  → LOG       @session when it affects an active plan
  → DONE
```

## Steps

| # | State | Owner | Action |
|---|---|---|---|
| 1 | DELEGATE | `document` | Delegate ADRs, glossary/runbook updates. |
| 2 | GLOSSARY | you / `document` | New term solidifies → @domain-modeling or `document` captures it in `CONTEXT.md`; stale glossary worse than none. |
| 3 | ADR | `document` | Record architectural decisions: context, decision, consequences, via @documentation-and-adrs. |
| 4 | LOG | you | Log decision with @session when it affects an active plan. |

## Dependency graph

- DELEGATE, GLOSSARY and ADR are independent; LOG depends on ADR

## Gates

- GLOSSARY continuous: trigger whenever a new term solidifies.
- LOG only when decision affects active plan.
