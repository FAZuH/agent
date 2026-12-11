---
name: following-procedures
description: >-
  How to run a numbered procedure: read it whole first, live deviation
  logging, interruption and resume, fixed post-run report. Load only when a
  procedure tells you to.
---

# following-procedures

Only procedures invoking this skill get this treatment.

## Before starting

1. Before step 1, read whole procedure, every step top to bottom.
2. Note dependency graph.
3. Note bottom rules; header references them; they bind from the start.

## If a step fails

- Immediately log failure as `failed`.
- Skip dependent later steps; mark each `skipped (depends on step N)`.
- Continue steps without failed dependencies.

## Deviation log

Running list: write immediately, never reconstruct:

- `[date] step N: what happened, why`

Session deviation log (e.g. `.scratch/`) → log there; else working notes. Tool
failures, dead ends, environment friction → Hindsight friction entries
(`type:friction`, per global instructions) wherever one exists.

## Interruption

User interjects mid-procedure:

1. Pause current step.
2. Log interruption as deviation.
3. Persist resume state: `## Interrupted procedures` in session `spec.md` (session skill defines workspace), else working notes.
4. Handle message.
5. Resume same step.

One entry/interruption, updated in place; delete only when resumed and finished:

```markdown
## Interrupted procedures
- [date] <procedure>: paused at step n
  - done: <steps already completed>
  - next: <step n+1>
  - notes: <anything needed to resume>
```

## The EOT report

End of turn (EOT): report procedure output. Decisions/actions → separate
`prompt_user` call (prompt plugin).

## Authoring convention (for procedure authors)

A procedural skill must:

- Number steps `1.`, `2.`, … top to bottom; one action/step.
- Say at the top: "Always follow the rules in the *Rules* section at the bottom."
- Put references, rules, exceptions at the bottom.
- Include a `## Dependency graph` right after the steps:

  ```
  ## Dependency graph
  - step1
  - step2
  - step3 -> step1
  - step4 -> step1, step2
  ```

  Rules:

  - No arrow → no dependency; `step4 -> step1, step2` needs BOTH.
  - Arrows only backwards (DAG); required even when linear (`stepN -> stepN-1`).
  - Independent steps may run parallel; narrate/report each.
  - No "run after failure" operator. Step that must run after failed dependency lists no dependency; agent decides/reports.

- State deviation-log destination in one line, else default above.
