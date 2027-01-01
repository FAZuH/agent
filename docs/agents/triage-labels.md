# Triage labels

Every repo uses the same status labels. Scope labels stay per repo.
`scripts/status-labels` is the canonical list (names, descriptions, colors);
sync a repo with `scripts/status-labels sync <owner/repo>...`, which adds or
updates the eight labels and leaves every other label alone.

## Status labels

| Label | Meaning | Set by | Color |
| --- | --- | --- | --- |
| `needs-triage` | Nobody has judged it | Triage on other people's issues and PRs; maintainer on their own | `F9D0C4` |
| `needs-info` | Waiting on the reporter | Triage | `0052CC` |
| `needs-design` | Wanted, but what to build is open | Maintainer, or triage | `D4C5F9` |
| `planned` | Will do, not now; don't start | Maintainer | `0e8a16` |
| `ready-for-agent` | Approved to build | Needs maintainer approval | `C2E0C6` |
| `in-progress` | Someone has it | Claiming the Board task | `1d76db` |
| `ready-for-human` | Held for a person; no agent merges a held PR | Maintainer, or a human holding a PR | `0052CC` |
| `wontfix` | Not doing it | Maintainer | `ffffff` |

## Rules

- `needs-design` takes two steps: the choice is written into the issue, then
  approval.
- Approval is a written rule. No issue template may set `ready-for-agent`.
- A parent issue and its sub-issue list are approved once: a parent body line
  starting `Approved:` lists the approved numbers (`#N` or `#N-#M`,
  comma-separated, e.g. `Approved: #N-#M, #K`; malformed tokens and
  tokens on no such line approve nothing; only listed sub-issues count).
  Agents mark those sub-issues ready. New scope needs new approval.
- An approved sub-issue is marked ready automatically only when it is OPEN,
  its status labels are exactly `needs-triage`, and every blocker is closed;
  then `needs-triage` is replaced with `ready-for-agent`. Any other state
  (including `planned`, `needs-info`, `needs-design`, `ready-for-human`,
  `wontfix`, `in-progress`, already `ready-for-agent`, unlabeled, or multiple
  status labels) is skipped: only a maintainer moves those, and status
  normalize repairs invalid state labels. Merge closeout (`pr-land`) and
  manual closeout apply the same rule. Blocks are recorded on GitHub only
  (native dependency; no `blocked` label).
- Agents triage only when asked.
- Work from other people: agents start by themselves only on issues and PRs
  the maintainer opened, and only when the state label allows it. On anybody
  else's, the maintainer adds `ready-for-agent` to say an agent may work on
  it, or review it if it is a PR. A commit newer than the label was not allowed
  by it: treat the label as absent until the maintainer adds it again. An
  agent never adds `ready-for-agent` to somebody else's issue or PR.
- Before starting a `ready-for-agent` issue, check its open blockers; skip a
  blocked issue. If a blocker appears during work, pause and remove
  `in-progress` until the blocker closes.
- Opening a PR does not by itself mean `ready-for-human`: a PR may merge after
  verification and agent review pass. On a PR, `ready-for-human` is a hold; no
  agent merges it. A PR from a `needs-design` issue gets `ready-for-human`.
- Agent Board never writes to GitHub.
- `planned` never appears with `ready-for-agent`.
- No `ready-for-review` label: opening a PR requests review.

## Lifecycle

```mermaid
flowchart TB
  subgraph legend["Legend"]
    direction TB
    l1{{label}}:::plain ~~~ l2[step]:::plain ~~~ lh[Human]:::human ~~~ la[Agent]:::agent ~~~ lc[[Automatic]]:::auto
  end

  mine([Maintainer's issue]):::plain
  theirs([Someone else's issue or PR]):::plain
  triage{{"needs-triage"}}:::human
  info{{"needs-info"}}:::human
  nd{{"needs-design"}}:::human
  chosen[Agent writes your choice<br/>into the issue]:::agent
  approve{Maintainer<br/>approves?}:::human
  rfa{{"ready-for-agent"}}:::agent
  planned{{"planned<br/>will do, not now"}}:::human
  task[[Board task created]]:::auto
  wip{{"in-progress"}}:::agent
  pr[PR open and reviewed]:::agent
  hum{{"ready-for-human"}}:::human
  clean[[pr-land cleans labels]]:::auto
  closed([Closed]):::plain
  wontfix{{"wontfix"}}:::plain

  theirs --> triage
  mine -->|not sure yet| triage
  mine -->|open question| nd
  mine -->|clear| approve
  triage <-->|question / reply| info
  triage -->|open question| nd
  triage -->|clear| approve
  triage -->|not doing it| wontfix
  nd -->|you choose| chosen
  chosen --> approve
  approve -->|yes| rfa
  approve -->|not now| planned
  planned -->|you say go| rfa
  rfa --> task
  task -->|agent claims| wip
  wip -->|released| rfa
  wip --> pr
  pr -.->|hold| hum
  hum -.->|cleared| pr
  pr -->|merged| clean
  clean --> closed

  classDef human fill:#ffd8a8,stroke:#d9480f,stroke-width:2px,color:#111
  classDef agent fill:#a5d8ff,stroke:#1864ab,stroke-width:2px,color:#111
  classDef auto fill:#b2f2bb,stroke:#2b8a3e,stroke-width:2px,color:#111
  classDef plain fill:#e9ecef,stroke:#495057,color:#111
  classDef phase fill:#f8f9fa,stroke:#adb5bd,color:#111
  class legend phase
```

- `ready-for-agent` creates the Board task.
- Claiming the issue's Board task sets `in-progress` with `gh` as FAZuH;
  releasing, failing, or blocking it removes the label.
- `pr-land` removes every status label from each linked issue a merged PR
  closed, and releases approved sub-issues those closes unblocked by the rule
  above.
- A held PR carries `ready-for-human` until the hold is cleared.

## Type labels

| Tracker label | Meaning |
| --- | --- |
| `bug` | Something isn't working |
| `enhancement` | New feature or request |
| `documentation` | Improvements or additions to documentation |
| `question` | Further information is requested |
| `duplicate` | This issue or pull request already exists |
| `invalid` | This doesn't seem right |
| `good first issue` | Good for newcomers |
| `help wanted` | Extra attention is needed |

## Scope labels

Per repo, named after the subsystem, tool or feature the issue belongs to
(for example `zubot` or `plugin`). Each repo defines its own. When the issue
clearly belongs to one scope, prefer its label; when no matching label
exists, ask before creating one (name, description, color).
