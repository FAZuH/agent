# Parallel lanes

> **Load @following-procedures first**; always follow *Gates* below.

## When to use

Two or more units touch different files; none needs another's result to start.

## State machine

```
START (work decomposes into N independent units)
  → SCOPE     name each lane and the files it may write
  → SPLIT     separate the lanes from the shared files
  → DISPATCH  one worker per lane, all in flight (subagent)
  → GATE      a shared file: predecessor's deliverable + binding check
  → COLLECT   read each lane's report
  → MERGE     reconcile lanes that landed in one tree
  → VERIFY    checks once, after the lanes land
  → DONE
```

## Steps

| # | State | Owner | Action |
|---|---|---|---|
| 1 | SCOPE | you | Name lanes and writable files. |
| 2 | SPLIT | you | Shared file leaves lanes; becomes a chain. |
| 3 | DISPATCH | you | One worker/lane, all in flight; @orchestrate assignment contract, task/lane ID, attempt ID, run mode. |
| 4 | GATE | you | Hold shared-file lane until predecessor deliverable exists and binding check passes. |
| 5 | COLLECT | you | Match reports to current task/lane and attempt; narrowed lane stops/reports; re-scope before continuing. |
| 6 | MERGE | you | Reconcile lanes in one tree. |
| 7 | VERIFY | you | Run checks once after lanes land. |

## Dependency graph

- lanes are independent of each other
- a shared file is a chain: `link1 -> link2 -> link3`
- the chain has no cycles, and its last link waits on a link that still exists
- every lane's own checks run before the batch's checks

## Four rules

**1. One writer per file.** Lane scope is a file set; intersecting lanes serialize.

**2. Shared file → chain, not fan-out.** Total order, no cycles. A link waiting
on a superseded link waits forever or proceeds on a guess.

**3. Shared-file gate:** predecessor deliverable exists on disk AND binding
check passes (pristine and working file agree, or project's binding).
**Re-check binding immediately before write**: waiting lanes may be overtaken.

**4. A tool that restores source writes.** Mutation gate restores pristine onto
the current tree; run when binding holds.

## A lane keeps one session

One session per lane's whole life; next ticket resumes it. @orchestrate owns
resume rules.

## Lanes in different trees

Reconcile common prefix, then each side's remainder. **Blind overwrite drops
other work.** Versions disagree on more than half a file → report conflict;
leave for human. Concatenate append-only logs; tree identifies the record.

## Reviews beside writers

Read-only lane review follows its landing; finished-work review runs beside
remaining lanes. Small tickets may share a reviewer: one independent review,
verdict and fix list per ticket.

## Gates

- Lane starts only with scope disjoint from all other lanes.
- Shared file: one lane at a time, chain order.
- Binding check again immediately before write, not only dispatch.
- Checks after lanes land unless lane's own check is its deliverable.
- Narrowed lane stops/reports; orchestrator re-scopes.
- Collection/checks must finish before archive; no task-owned writer active. @scratch-finish owns completion barrier.
