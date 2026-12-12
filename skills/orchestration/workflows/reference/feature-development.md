# Feature implementation / bug fixes

> Always follow *Gates* below.

## When to use

Feature, refactor, ticket/spec/plan, or bug fix.

Method: poteto `playbooks/feature.md`; a behavior-preserving change follows
`playbooks/refactoring.md` (pin the contract before moving structure). Load
@pstack-opencode. The steps below say where each playbook step runs.

## State machine

```
START (user request: feature / ticket / bug fix)
  → RECALL    papercuts: list open friction relevant to the request
      │  tools absent? → note it, continue
  → PLAN      create a plan in Plan mode
  → GRILL     cover plan gaps
  → PERSIST   session doc + CONTEXT.md + ADRs, then read them
  → RESEARCH  map the code and gather library/API facts
  → IMPLEMENT delegate to implement (tdd)
  → VERIFY    test/lint/typecheck via implement in verification-only mode
      │  failures? → loop back to IMPLEMENT (RESUME sessions via sessionID)
  → REVIEW    delegate to review (Standards + Spec)
      │  fixes found? → loop back to IMPLEMENT, then VERIFY again (RESUME sessions via sessionID)
  → REMEMBER  papercuts: file friction hit during the work
      │  tools absent? → note it, continue
  → FINISH    only on explicit user request
  → DONE
```

## Steps

| # | State | Owner | Action |
|---|---|---|---|
| 1 | RECALL | you | At START, explicit GitHub `#N` ticket → @claim-issue once per request; generic tickets skip it. Then `papercuts_list` open `type:friction` entries relevant to the request before planning. Tools absent → note, continue. |
| 2 | PLAN | you | Plan in Plan mode. Playbook steps 1–3: trace the subsystem, @architect for the shape, write the throughput checkpoint. A fork a run can settle → `playbooks/prototype.md`, not a question. |
| 3 | GRILL | you | Gaps: @grilling. Plan too large for one session → `playbooks/multi-phase-plan.md`. |
| 4 | PERSIST | you | @domain-modeling keeps `GLOSSARY.md` + `docs/adr/`; read before implementation for domain names. @session persists plan and logs plan deviations as they surface. |
| 5 | RESEARCH | `research-discovery` | Delegate code map + library/API facts; read pointed-to files. Decision awaits deeper external fact → @deep-research delegates cited findings file to `research-discovery`. |
| 6 | IMPLEMENT | `implement` | Playbook step 4. Spawn/resume with research report, file scope, and the named data shape; role handoffs stay subagents. |
| 7 | VERIFY | `implement` | Playbook step 5, @principle-prove-it-works: checks in verification-only mode plus the matching real surface; wrong surface is not a pass. Fail → resume IMPLEMENT (step 6). |
| 8 | REVIEW | `review` | Spawn/resume with implement report. Contested design → @interrogate; cross-module change → @blast-radius. Fixes → resume implement session; never switch running child to another agent. |
| 9 | REMEMBER | you | After review passes: `papercuts_add` any friction hit during the work (global friction contract). Tools absent → note, continue. |
| 10 | FINISH | `finish` | Commit only on explicit user request. Delegate grouped commit proposals to `finish`, restate for approval, run `git add` + `git commit` yourself. |

## Dependency graph

- strictly linear: each step depends on the one before it (the state machine
  carries the order)

**Parallel lanes:** independent units touching different files → fan out per
`reference/parallel-lanes.md`. Steps within each lane remain a chain; lanes run
concurrently; shared files form chains. Lanes share working directory, so
parallel writers need separate worktrees.

## Gates

- RECALL every loop entry; papercuts failure → skip, not failure.
- GRILL only on plan gaps.
- Gate not fired → step skipped, not failed; later steps run.
- REMEMBER after review passes; IMPROVE inside FINISH retains explicit-user-request gate.
- FINISH only on explicit user request.
- VERIFY always before REVIEW; no implementation reaches review with failing tests.
- REVIEW → IMPLEMENT → VERIFY while fixes found; always resume same sessions.
- Lane starts only with scope disjoint from every other lane.

## Parallel multi-repo batches

Work spans multiple repositories (e.g. dependee/dependency pair) → parallel
batch, one lane/repo; `reference/parallel-lanes.md` owns procedure.

- One independent `implement`/repo; never share sessions across repos.
- Downstream compile gate: change affects dependee view (visibility, public signatures, message shapes) → `cargo check` or equivalent in dependee before batch green.
- Dirty sibling tree → retry dependee check in tight window (a few tries), not serialize batch.
- Each `implement` edits only its own repo; resolve cross-repo coupling via downstream gate, not editing both.
- Per-repo review gates: delegate `review` independently for each.
