# Skill Guide

Skills by the phase of work.

## Phases

The eight phases, in order:

| Phase | What it settles |
| --- | --- |
| [Frame](#frame) | Understand the task before touching anything |
| [Decide](#decide) | Settle the design before code exists |
| [Isolate](#isolate) | Give the work its own branch, workspace, and context |
| [Build](#build) | Write the thing |
| [Verify](#verify) | Make the checks mean the same thing here and on the runner |
| [Review](#review) | Standards, spec, and publication, read side by side |
| [Ship](#ship) | Branch to merged |
| [Close](#close) | Commit, document, archive, improve |


```mermaid
flowchart LR
  F[Frame] --> D[Decide]
  D --> I[Isolate]
  I --> B[Build]
  B --> V[Verify]
  V --> B
  V --> R[Review]
  R --> S[Ship]
  S --> C[Close]
  C --> F
```

### Frame

Understand the task before touching anything.

```mermaid
flowchart LR
  T[Task lands] --> O[agent-map, pdf-read orient you]
  O --> R[deep-research, how, why gather facts]
  R --> D[Decide]
```

- **codebase-audit**: a whole-repo sweep for broken, inconsistent, inefficient, or dead material, before deciding what to change.
- **agent-map**: what is installed — skills, agents, plugins, commands, CLIs — and how to search outward when nothing fits.
- **pdf-read**: pull text, tables, or figures out of a spec or a paper.
- **deep-research**: one narrow external question, one cited findings file.
- **how**, **why**: walk through how code works, or why it was built that way (pstack).

`orchestrate` and `workflows` do the routing itself, and are listed under
[Any time](#any-time).

### Decide

Settle the design before code exists.

```mermaid
flowchart LR
  Q[Question] --> G[grilling]
  G --> O[design-tradeoffs, architect, oop]
  O --> P[poteto-mode prototype]
  P --> S[session spec and tickets, plan-confirm]
  S --> I[Isolate]
```

- **grilling**: be grilled until the plan survives.
- **design-tradeoffs**: compare options on a fixed set of axes.
- **architect**: types, signatures, and module structure before code (pstack).
- **oop**, **improve-architecture-oop**: the shared vocabulary for talking about structure.
- **domain-modeling**: sharpen the terms, and record the decisions in `GLOSSARY.md` and ADRs.
- **poteto-mode** `prototype` playbook: a throwaway build to answer a design question.
- **poteto-mode** `multi-phase-plan` playbook: a PR-by-PR plan for work larger than one session, kept in the `session` spec.
- **plan-confirm**: present a long plan for grouped accept, reject, or defer.

### Isolate

Give the work its own branch, workspace, and context.

```mermaid
flowchart LR
  N[Decided ticket] --> S[session opens the workspace]
  S --> W[worktree]
  W --> C[session context packet]
  C --> B[Build]
```

- **session**: the `.scratch/` workspace: spec, tickets, deviations, checkpoints, context packet.
- **scratch**: the workspace layout and lifecycle those files follow.
- **worktree**: an isolated branch in a separate worktree, then its finish and cleanup.

### Build

Write the thing.

```mermaid
flowchart LR
  C[Context packet] --> T[poteto-mode feature or bug-fix playbook]
  T --> I[implement agent, tdd]
  I --> H[house rules]
  H --> V[Verify]
```

- **poteto-mode**: the feature, bug-fix, and refactoring playbooks the build steps follow; load **pstack-opencode** first.
- **tdd**: the failing test first, when a cheap local test exists (pstack).
- **test-guidelines**: what a focused, deterministic, meaningful test looks like.
- **rust-idioms**, **rust-tea**: type-driven Rust design, and TEA/MVU for Rust UIs.
- **logging-guidelines**: canonical log lines, redaction, correlation, sampling.
- **secrets-argv**: keep credentials out of argv, history, logs, and transcripts.
- **terse**: terse docs and comments that earn their place.
- **ffmpeg-skill**: cut, caption, convert, and normalise local media.
- **pdf-write**: build a PDF from Markdown, or assemble scans and existing PDFs to a matching page width, then read the render back.

### Verify

Make the checks mean the same thing here and on the runner.

```mermaid
flowchart LR
  B[Built change] --> T[test-guidelines, gui-test-guidelines]
  T --> G{Green where CI is green?}
  G -->|no| B
  G -->|yes| R[Review]
```

- **gui-test-guidelines**: selectors, synchronization, visual and accessibility checks.
- **poteto-mode** `bug-fix` and `perf-issue` playbooks: reproduce, binary-search the cause, verify on the same surface.
- **principle-prove-it-works**: verify against the real artifact, not a proxy.
- **create-verification-skill**: generate a project skill that drives the app the way a user does.

### Review

Standards and spec, read side by side.

```mermaid
flowchart LR
  D[Diff since a fixed point] --> S[review agent, interrogate]
  S --> A{Approved?}
  A -->|no| B[Build]
  A -->|yes| S2[Ship]
```

- **review** agent: the Standards axis and the Spec axis, side by side.
- **interrogate**, **blast-radius**: adversarial review, and what a change breaks outside the diff (pstack).
- **report-hygiene**: the Publication axis: comprehension gaps and provenance leaks.

### Ship

Branch to merged.

```mermaid
flowchart LR
  G[Approved diff] --> H[report-hygiene]
  H --> P[pr-creator]
  P --> W[pr-watchmerge]
  W --> C{Conflicts?}
  C -->|yes| R[resolving-merge-conflicts]
  R --> W
  C -->|no| I[issue-closeout]
  I --> Cl[Close]
```

- **report-hygiene**: the gate before any artifact here goes out: PR body, issue comment, merge text.
- **pr-creator**: the pull request, using the repository's own template and checks.
- **contact-sheet** (external): turn a before/after screen recording into annotated keyframe sheets and diff triptychs — the evidence a PR's Before/After section attaches.
- **pr-watchmerge**: watch the checks, merge when they pass, then close out the issues the PR resolved.
- **pr-to-close**: the whole worktree lifecycle: create, merge, close issues, clean up.
- **ship-issue**: the front half — plan to GitHub issue(s) to worktree(s) — then hands off to pr-to-close. Pick a start and a stop point.
- **resolving-merge-conflicts**: the mechanics of an in-progress merge or rebase.
- **issue-closeout**: link the merge back to the issues it fixed, and close them.

### Close

Commit, document, archive, improve.

```mermaid
flowchart LR
  M[Merged] --> F[finish]
  F --> A[scratch-finish, worktree finish]
  A --> I[self-improve]
  I --> N[Next ticket]
```

- **finish**: the end-of-session workflow: docs, commit grouping, summary, next steps.
- **scratch-finish**: archive a finished `.scratch/` workspace.
- **worktree**: prepare the branch for merge, then remove the worktree and the branch.
- **commit**, **commit-scopes**: group the commits and use the closed scope vocabulary.
- **changelog**: the release notes for the next version.
- **readme**: README structure and house style.
- **setup-dev-docs**: bootstrap, audit, or refresh `docs/dev/`.
- **self-improve**: propose lessons from the session that just ended, then apply the approved improvement backlog.

## Any time

Legal in every phase. Load them when their condition holds, not on a schedule.
Long work also checkpoints through `session`, which [Isolate](#isolate) sets
up.

```mermaid
flowchart LR
  A[Any turn] --> O[orchestrate, workflows]
  O --> G[gate]
  G --> P[session checkpoint]
  P --> H[offload, long-horizon]
```

- **orchestrate**: the orchestrator role: delegation, permissions, run mode, subagent reuse.
- **workflows**: the routing table that turns a task into a workflow and a subagent.
- **verify-change**: prove a change works before it ships (verify-<app>, tear, GUI, or isolated-tmp lane); @worktree calls it when finishing a branch.
- **pstack-opencode**: run pstack skills here; maps Cursor names and says which rules win.
- **gate**: approval gate classes and the `GATE` tag.
- **session**: persists state before the context window runs out (the compaction checkpoint).
- **offload**: move builds, checks, and agent batches to a remote machine.
- **long-horizon**: supervisors and heartbeats that keep overnight work alive.
- **skill-doctor**: audit skill links, name collisions, and drift from the source.
- **external-skills**: install, update, or remove upstream-owned skills.
- **papercuts** (not a skill): the friction log — CLI + MCP, pinned in `install.sh`; the filing contract lives in the global instructions (`instructions/global-instruction.md`).
- **scheduled-task**, **scheduled-agent**: systemd user timers and the restricted agents they run.
- **omarchy-plugin-install**: install an Omarchy shell plugin end to end.
- **simple-english**: plain, layman-readable prose for readers outside the field.
- **writing-for-agents**: structure for skills, agent definitions, and `AGENTS.md`.
- **antislop** and **antislop-code**, **-copywriting**: the anti-slop filter for generic AI output.
- **show-me**: one correct visual when a picture carries the idea.
- **handoff**: compact the session for another agent.
- **opencode-guideline**: the OpenCode v2 operations: API, models, sessions, plugin authoring, plugin loading.

## Common workflows

Named composites of the phases above. Pick the one that matches the job. Every
node is a skill, in the order it fires; an edge label marks the one step that
is not a skill.

### Ticket to merged

The default path for a feature or a fix that has a ticket.

```mermaid
flowchart TD
  S[session] --> W[worktree]
  W --> X[session context packet]
  X --> B[tdd, implement]
  B --> R[review, interrogate]
  R --> P[pr-creator, pr-watchmerge]
  P --> F[finish]
```

- **session** holds the spec, the tickets, and the deviation log for the whole path.
- **finish** runs last, not first: it commits the merged result, not the work in progress.
- **pr-to-close** is this path with the worktree steps already wired together.

### Worktree lifecycle

An isolated branch that ends as a merged pull request and leaves nothing behind.

```mermaid
flowchart LR
  W[worktree] --> I[implement]
  I --> F[worktree finish]
  F --> P[pr-creator]
  P --> M[pr-watchmerge]
  M --> C[worktree close]
```

- **worktree** takes the branch from ready to mergeable, then removes the worktree and the branch.
- **pr-to-close** runs the whole lifecycle for you when the branch is already done.

### Changing this repository

Adding or editing a skill, an agent, a plugin, or a command.

```mermaid
flowchart LR
  W[writing-for-agents] --> D[docs/skills.md entry]
  D --> S[skill-doctor]
  S --> C[commit]
```

- **writing-for-agents** covers skill and agent document structure; the source
  directory follows the repo layout (`skills/<category>/<name>/`,
  `agents/<role>/<name>.md`, `plugins/<name>/`, `commands/<name>.md`).
- **simple-english** and **readme** cover the prose and the front door.
- Never hand-edit a deployed copy in the config dir. Change the repository,
  commit to `deploy`, then run `./sync.sh deploy`.

### Unattended or overnight run

Work that continues without you at the keyboard.

```mermaid
flowchart LR
  T[scheduled-task] --> A[scheduled-agent]
  A --> H[long-horizon]
  H --> N[notes]
```

- **scheduled-agent**: a deny-by-default agent definition, so a timer cannot do more than it was given.
- **long-horizon**: health-gated restarts and a heartbeat that wakes the orchestrator.
- **offload**: move the heavy build or the agent batch to a remote machine first.

