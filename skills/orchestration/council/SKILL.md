---
name: council
description: >-
  Council of models: blind proposers, blind judges, one synthesizer.
disable-model-invocation: true
---

# council

Use when no deterministic check can rank drafts; otherwise use the check.

| Input | Default |
|---|---|
| task (required), context pointers | — |
| budget: `low`/`standard`/`high` or call/cost/time cap | standard |
| models, judges, judge-models, synthesizer-model | current model per seat |
| rubric | derived in step 1, 3-6 criteria |
| mode `synthesize`/`pick` | synthesize |
| rounds | 1; each re-runs steps 2-4 on result + flaws, counts vs cap |
| output | inline |

Flags in any order: `council budget=low models=[a,b] judges=1 task: ...`. Prefer different model families per seat.

Calls per round (proposers+judges+synthesizer): low 2+1+1=4, standard 3+3+1=7, high 5+3-5+1=9-11.
Cap fill order: 2 proposers, reserve synthesizer, more proposers, judges.
Cap <4: refuse, do one normal pass. Trim judges first; never the synthesizer; proposers ≥2.
Report cost/time only if measured, else calls spent.

Unspecified model = current: name its id in plan, omit `model` on dispatch (inherits), never guess a slug.
Named model: exact `provider/model` via `models` tool (own provider first). Rejected → nearest same-family, say so. None → drop seat (keep ≥2 proposers), else use current, say so.
All-current: fresh-context diversity only; state it, never fake family labels.

## Procedure

1. Frame: one brief (task, constraints, output contract) for all proposers; rubric for judges only. Only the main thread holds the draft→seat mapping.
2. Propose: parallel, identical brief, mutually blind. Need ≥2 drafts; else retry once within budget, else abort + report.
3. Blind vote: strip names/sign-offs, label A/B/C, shuffle per judge. Fresh read-only judges return per-rubric scores, ranking, winner, keepers, worst flaw per draft. Need ≥1 ballot; else retry once, else synthesize unvoted + disclose.
4. Synthesize/pick: one blind synthesizer gets drafts + ballots.
   - `synthesize`: include ballot-backed keepers, drop flawed parts, resolve conflicts by rubric/grounding evidence, no unsupported facts.
   - `pick`: winner minus ballot-flagged flaws.
   - Tie: make both branches explicit, never average.
5. Verify: main thread checks final vs task/grounding; every strong keeper present or its rejection reasoned in note. Loop rounds here.

Fresh session per seat. Proposers: own draft path or returned text only. Judges: read-only. Synthesizer: sole writer of final output path.

Skip council when: a deterministic check exists; cap <4; grounding unavailable; secrets would reach a named external model (redact, or use allowed seats only); live shared-state edits (main thread writes afterward).

## Return

Final first. Then note: tier + calls; seats/models (`current model (inherited)` if unspecified); tally + winner; keepers taken/rejected + why; dropouts/substitutions; convergence; unresolved disagreements.

```mermaid
flowchart LR
  MT["Main Thread<br>sends task"] --> P1[Proposer 1] & P2[Proposer 2] & P3[Proposer N]
  P1 & P2 & P3 --> J["Judges ×M<br>blind vote, anonymized"]
  J --> S[Synthesizer]
  S --> R["Main Thread<br>gets result"]
```
