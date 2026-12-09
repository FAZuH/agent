# Unit and/or integration tests

> **Load @following-procedures first**; always follow *Gates* below.

## When to use

Write, plan, or run a test suite.

## State machine

```
START (test work requested)
  → PLAN      plan in Plan mode with test guidelines
  → TRIM      drop tautological cases
  → BUILD     proceed in Build mode with /goal
  → IMPLEMENT delegate test writing (test-first) + running
  → ITERATE   until the suite passes and tests add real signal
  → REVIEW    optional, only if the user wants it
  → FINISH    mark plan complete, @finish cleanup
  → DONE
```

## Steps

| # | State | Owner | Action |
|---|---|---|---|
| 1 | PLAN | you | Plan mode + @test-guidelines and @principle-test-behavior-not-implementation; add @gui-test-guidelines for UI. |
| 2 | TRIM | you | Remove tautological/redundant cases ("tests apples is apples"). |
| 3 | BUILD | you | Build mode with `/goal`. |
| 4 | IMPLEMENT | `implement` | Delegate test-first writing and suite execution. |
| 5 | ITERATE | `implement` | Iterate to gate below. |
| 6 | REVIEW | `review` | Review if the user wants it. |
| 7 | FINISH | `finish` | Mark plan complete; @finish cleanup. Restate grouped commit proposals for user approval, then commit yourself. |

## Dependency graph

- linear: PLAN → TRIM → BUILD → IMPLEMENT → ITERATE → FINISH, with REVIEW
  optional off ITERATE

## Gates

- REVIEW optional, only on user request.
- FINISH depends on ITERATE, never REVIEW: skipped/failed review doesn't block finish; red suite does.
- Iteration ends when suite green and new tests add real signal.
