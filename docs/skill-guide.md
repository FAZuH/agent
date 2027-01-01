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
  T[Task lands] --> O[pdf-read orients you]
  O --> R[how, why gather facts]
  R --> D[Decide]
```

- **codebase-audit**: a whole-repo sweep for broken, inconsistent, inefficient, or dead material, before deciding what to change.
- **pdf-read**: pull text, tables, or figures out of a spec or a paper.
- **how**, **why**: walk through how code works, or why it was built that way (pstack).

The orchestrator agent routes the work; see [Any time](#any-time).

### Decide

Settle the design before code exists.

```mermaid
flowchart LR
  Q[Question] --> G[grilling]
  G --> O[design-tradeoffs, architect]
  O --> P[poteto-mode prototype]
  P --> S[plan in .scratch spec.md, plan-confirm]
  S --> I[Isolate]
```

- **grilling**: be grilled until the plan survives.
- **design-tradeoffs**: compare options on a fixed set of axes.
- **architect**: types, signatures, and module structure before code (pstack).
- **domain-modeling**: sharpen the terms, and record the decisions in `GLOSSARY.md` and ADRs.
- **poteto-mode** `prototype` playbook: a throwaway build to answer a design question.
- **poteto-mode** `multi-phase-plan` playbook: a PR-by-PR plan for work larger than one session, kept in the `.scratch/` spec.md.
- **plan-confirm**: present a long plan for grouped accept, reject, or defer.

### Isolate

Give the work its own branch, workspace, and context.

```mermaid
flowchart LR
  N[Decided ticket] --> S[scratch note]
  S --> W[worktree]
  W --> B[Build]
```

- **scratch**: uncommitted notes and plans in `.scratch/<YYYY-MM-DD>_<name>/` in the main checkout.
- **worktree**: an isolated branch in a separate worktree, then its finish and cleanup.

### Build

Write the thing.

```mermaid
flowchart LR
  C[Context packet] --> T[feature or bug-fix playbook]
  T --> I[implement agent, tdd]
  I --> H[house rules]
  H --> V[Verify]
```

- **playbooks**: the feature, bug-fix, needs-design, and review-pr state diagrams the build steps follow.
- **poteto-mode**: playbooks for other work, such as refactoring; load **pstack-opencode** first.
- **tdd**: the failing test first, when a cheap local test exists (pstack).
- **test-guidelines**: what a focused, deterministic, meaningful test looks like.
- **logging-guidelines**: canonical log lines, redaction, correlation, sampling.
- **secrets-argv**: keep credentials out of argv, history, logs, and transcripts.
- **terse**: terse docs and comments that earn their place.
- **ffmpeg-skill**: cut, caption, convert, and normalise local media.
- **pdf-write**: build a PDF from Markdown, or assemble scans and existing PDFs to a matching page width, then read the render back.

### Verify

Make the checks mean the same thing here and on the runner.

```mermaid
flowchart LR
  B[Built change] --> T[test-guidelines]
  T --> G{Checks green where the repo runs them?}
  G -->|no| B
  G -->|yes| R[Review]
```

- **review** agent: verification-only checks and PR-head runs of the repo's `verify-<app>` tool from the default branch in the same pass as the PR review; returns one combined verdict with PASS/FAIL/BLOCKED/NOT VERIFIED evidence.
- **playbooks** `bug-fix` and **poteto-mode** `perf-issue`: reproduce, binary-search the cause, verify on the same surface.
- **principle-prove-it-works**: verify against the real artifact, not a proxy.
- **create-verification-skill**: generate a project skill that drives the app the way a user does.

### Review

Standards and spec, read side by side.

```mermaid
flowchart LR
  D[Diff since a fixed point] --> S[review agent, interrogate]
  P[PR head] --> Z["repo review session: one verdict"]
  S --> A{Approved?}
  Z --> A
  A -->|no| B[Build]
  A -->|yes| S2[Ship]
```

- **review** agent: the Standards axis and the Spec axis side by side, plus PR-head verification. It is a fresh subagent for each PR, reused by the repo's review session (`repo-reviewer`) for later rounds of that same PR (a new one only for a new PR, an unusable recorded one, or work it wrote; a subagent never reviews work it wrote). It reads `.scratch/review/review.md` and `.scratch/review/verify.md` (loaded as instructions in the reviewer worktree), reads the diff/code and runs the repo's `verify-<app>` tool from the default branch on the PR head, touched features only, in the same pass, returning one combined verdict with must-fix findings and verification results. Review memory is the verify feature map (`.agents/skills/verify-<app>/features/`), read from the default branch; there is no optmem review memory. Each repo gets one review session on `repo-reviewer` in its own reviewer worktree created with **reviewer-home**, created by the repo's owning stack chief; the Board assigns each review task to it and wakes it, so it never follows `projects/<repo>/prs` or the `projects/<repo>/` prefix. The session prepares its worktree before each review, gives each PR a fresh `review` subagent, reuses it for later rounds (session id kept by hand in `.scratch/review/notes.md`), posts the single combined verdict as ZuBot Jr, and records lessons in the feature's Gotchas (append, no cap; correct the rest of the map when features change) through small batched PRs in temporary `/tmp/opencode` worktrees, opened with `gh-agent pr create` as FAZuH, reviewed by a fresh `review` subagent, posted as ZuBot Jr, and merged with `gh-agent pr merge`; never a direct-to-main merge, no lock tool. PR leads never spawn reviewers or post verdicts; look for the Board's auto-created `review` task and wait briefly; only if none appears, the author creates one unowned in channel `projects/<repo>/prs` with labels `review.repo`, `review.pr`, `review.head` and text `Review <owner>/<repo>#<n> at <short sha>` plus the PR URL, and waits; the Board assigns it to the repo's review session (waking the repo's owning stack chief when the repo has none). If the repo's review session is down, its PRs wait. **playbooks** `review-pr` goes from there to the merge.
- **reviewer-home**: one command gives a repo's review session its own reviewer worktree; the skill covers creating, moving, and retiring the reviewer session and worktree, copying notes out before removal.
- **interrogate**, **blast-radius**: adversarial review, and what a change breaks outside the diff (pstack).
- **report-hygiene**: check artifacts that leave the machine for provenance leaks.

### Ship

Branch to merged.

```mermaid
flowchart LR
  G[Approved diff] --> H[report-hygiene]
  H --> P[pr-create]
  P --> W[pr-watchmerge]
  W --> C{Conflicts?}
  C -->|yes| R[resolving-merge-conflicts]
  R --> W
  C -->|no| I[issue-lifecycle]
  I --> Cl[Close]
```

- **report-hygiene**: the gate before any artifact here goes out: PR body, issue comment, merge text.
- **pr-create**: create the pull request through `gh-agent pr create`, using the repository's own template and checks.
- **contact-sheet** (external): turn a before/after screen recording into annotated keyframe sheets and diff triptychs — the evidence a PR's Before/After section attaches.
- **pr-watchmerge**: watch the PR and its checks with `gh-agent` (none under scheduled-only CI), merge with `gh-agent pr merge` when reviewed and checks pass or are absent, then close out the issues the PR resolved.
- **issue-create**: file one issue through `gh-agent`, with a plain title, a short body, explicit `--state`, and non-status labels.
- **ship**: plan to GitHub issue(s) to worktree(s), then PR, merge once reviewed and checks pass or are absent, and worktree close; a FAZuH direct request (`direct`, "push to main", "no PR") skips PR, review, and verify for a direct-to-main merge and closes out referenced issues by commit hash. Pick a start and a stop point.
- **resolving-merge-conflicts**: the mechanics of an in-progress merge or rebase.
- **issue-lifecycle**: move issue state with `gh-agent` (`claim`, `release`, `status set`); after the merge, comment and close the resolved ones.

### Close

Commit, document, close.

```mermaid
flowchart LR
  M[Merged] --> F[/finish command]
  F --> A[worktree finish]
  A --> N[Next ticket]
```

- **`/finish`** command: docs, commit grouping, summary, next steps.
- **worktree**: prepare the branch for merge, then remove the worktree and the branch.
- **commit**, **commit-scopes**: group the commits and use the closed scope vocabulary.
- **changelog**: the release notes for the next version.
- **readme**: README structure and house style.
- **setup-dev-docs**: bootstrap, audit, or refresh `docs/dev/`.

## Any time

Legal in every phase. Load them when their condition holds, not on a schedule.
Long work keeps its plan in the `.scratch/` `spec.md`.

```mermaid
flowchart LR
  A[Any turn] --> H[offload]
```

- **verify-change**: prove a change works by trying the real thing (verify-<app>, tear, GUI, or isolated-tmp lane); used for local stops, verification-only checks, and debugging. Code PRs verify in the reviewer's pass.
- **pstack-opencode**: run pstack skills here; maps Cursor names and says which rules win.
- **offload**: move builds, checks, and agent batches to a remote machine.
- **skill-doctor**: audit skill links, name collisions, and drift from the source.
- **external-skills**: install, update, or remove upstream-owned skills.
- **papercuts** (not a skill): the friction log — CLI + MCP, pinned in `install.sh`.
- **omarchy-plugin-install**: install an Omarchy shell plugin end to end.
- **short-simple**: short, simple words; brief and concise.
- **writing-for-agents**: structure for skills, agent definitions, and `AGENTS.md`.
- **antislop-copywriting**: headlines, tone, CTAs, and anti-AI-writing patterns.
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
  S[scratch spec.md] --> W[worktree]
  W --> B[tdd, implement]
  B --> P[pr-create, pr-watchmerge]
  P --> F[/finish command]
```

- **scratch** holds the plan in `spec.md` for the whole path.
- The PR's review task sends the `review` subagent; it reviews and verifies the PR head in one pass. `interrogate` stays optional adversarial review before the PR.
- **`/finish`** runs last, not first: it commits the merged result, not the work in progress.

### Worktree lifecycle

An isolated branch that ends as a merged pull request and leaves nothing behind.

```mermaid
flowchart LR
  W[worktree] --> I[implement]
  I --> F[worktree finish]
  F --> P[pr-create]
  P --> M[pr-watchmerge]
  M --> C[worktree close]
```

- **worktree** takes the branch from ready to mergeable, then removes the worktree and the branch.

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
- **short-simple** and **readme** cover the prose and the front door.
- Never hand-edit a deployed copy in the config dir. Change the repository,
  commit to `deploy`, then run `./sync.sh deploy`.

### Unattended or overnight run

Work that continues without you at the keyboard.

- **offload**: move the heavy build or the agent batch to a remote machine first.

