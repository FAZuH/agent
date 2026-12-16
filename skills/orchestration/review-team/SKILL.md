---
name: review-team
description: >-
  Team of specialist reviewers: parallel read-only reviewers, one aspect each, findings collected by the main thread.
disable-model-invocation: true
---

# review-team

Aspect-specialized reviewers find more than generalists. Aspects follow the artifact's risks (UX, code simplicity, edge cases, security are examples, not a fixed set).

| Input | Default |
|---|---|
| change/artifact (required), context pointers | — |
| aspects | derived in step 1 |
| budget: `low`/`standard`/`high` or call cap | standard |
| models (one per reviewer) | current model per seat |
| severity floor | all findings; trivial last |
| output | inline findings report |

Flags in any order: `review-team budget=low aspects=[security,ux] task: ...`.

Calls = reviewers: low 2, standard 4, high 6.
Cap fill order: user-named aspects, then highest-risk derived.
Cap <2: refuse, do one normal review. Trim aspects, never merge them (merging weakens specialization).
Report cost/time only if measured, else calls spent.

Unspecified model = current: name its id in plan, omit `model` on dispatch (inherits), never guess a slug.
Named model: exact `provider/model` via `models` tool (own provider first). Rejected → nearest same-family, say so. None → drop that aspect (keep ≥2), else use current, say so.
All-current: fresh-context diversity only; never fake family labels.

## Procedure

1. Frame: derive disjoint aspects from artifact + task risks. One shared brief: change, context pointers, output contract, severity scale. Each reviewer gets only its aspect + what's out of its scope.
2. Review: parallel, fresh read-only sessions, same change. Each returns findings for its aspect only: severity, location (file:line or section), evidence, suggested fix. No edits, no cross-talk.
   Need ≥2 aspects back; else retry a dropout once within budget, else report it missing. Never invent findings.
3. Collect: main thread dedupes overlaps (keep aspect attribution), orders by severity, spot-checks each finding against the artifact. Mark unverified, never drop silently. Keep aspect conflicts (e.g. security vs UX) explicit; never average.

Skip when: one aspect covers the change (single review); a deterministic check covers the aspect (run tests/lint/scans); cap <2; grounding unavailable; fixes wanted (reviewers read-only; main thread routes fixes after).

## Return

Findings grouped by aspect, severity-ordered, each with location, evidence, suggested fix.
Header: aspects covered/missing, calls, seats/models (`current model (inherited)` if unspecified).
Footer: unverified findings, aspect conflicts, dropped seats/substitutions.

```mermaid
flowchart LR
  MT["Main Thread<br>sends change"] --> A1["Aspect 1<br>read-only"] & A2["Aspect 2<br>read-only"] & A3["Aspect N<br>read-only"]
  A1 & A2 & A3 --> C["Main Thread<br>collects findings"]
```
