---
name: best-of-n
description: >-
  Best of N: N isolated parallel tries, a deterministic test or eval keeps
  the winner.
disable-model-invocation: true
---

# best-of-n

Parallel tries explore different solution spaces; only the eval winner survives. Needs an automatic check (tests, evals, benchmarks, playing engines). No such check: @council.

| Input | Default |
|---|---|
| task (required), context pointers | — |
| eval (required): command(s) + metric (+ threshold if pass/fail) | — |
| tie-break metric | none; ties stay ties (step 4) |
| budget: `low`/`standard`/`high` or try cap | standard |
| models (one per try) | current model per try |
| output | winner kept in place; losers discarded |

Flags in any order: `best-of-n budget=low eval="pytest -q" task: ...`.

Tries: low 2, standard 3, high 5. Model-graded eval steps count as calls; deterministic commands count as time, not calls.
Cap <2 tries: refuse, do one normal pass. Report cost/time only if measured, else tries spent.

Unspecified model = current: name its id in plan, omit `model` on dispatch (inherits), never guess a slug.
Named model: exact `provider/model` via `models` tool (own provider first). Rejected → nearest same-family, say so. None → drop that try (keep ≥2), else use current, say so.
All-current: identical task, independent attempts; vary brief constraints only if user asks for diverse approaches.

## Procedure

1. Frame: fix task brief + eval contract (commands, metric, threshold, tie-break) before any try. Sanity-run eval on baseline: must run clean and give the expected result. Flaky eval: fix it first, or declare repeat-runs + aggregation now, never mid-flight.
2. Try: parallel, fresh sessions, identical brief. Isolate each try (own worktree or output dir): no shared writes, no seeing other tries. Each ends runnable and eval-ready in its own space.
   Need ≥2 eval-ready tries; else retry a dropout once within budget, else abort + report. Exclude and note crashed/empty tries.
3. Eval: run declared

```mermaid
flowchart LR
  MT["Main Thread<br>sends task"] --> T1["Try 1<br>isolated"] & T2["Try 2<br>isolated"] & T3["Try N<br>isolated"]
  T1 & T2 & T3 --> E["Test or Eval<br>deterministic"]
  E --> R["Main Thread<br>keeps winner"]
```
