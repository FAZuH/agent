---
name: ship-issue
description: >-
  Ship work from an idea or GitHub issue(s) to a merged PR: plan, file
  issue(s), open worktree(s), implement, PR closing the issue(s), merge on
  green CI. Start and stop points vary; see body. Triggers:
  "ship #N", "do A end to end", "make issues for A". Not for a finished
  worktree with no issue at the front.
---

# Ship issue

One pipeline, four starts, four stops. This skill owns the front — plan,
issues, worktrees — and names the tail steps directly.

> Always follow *Safety rules* below.

## Pick start and stop

State both in one line before any work: `start=<plan|issue|worktree|pr>
stop=<issues|local|pr|merged>`.

- Words that name them win: "make a github issue" → `stop=issues`;
  "implement locally, don't push" → `stop=local`; "ship #1" →
  `start=issue stop=merged`. Missing stop → `merged`. Missing start →
  step 1 decides from artifacts that exist.
- Full run (the repeat): `start=plan stop=merged` — plan → issue(s) →
  worktree(s) → implement → PR closing the issue(s) → merge on green CI
  → issue closeout → worktree removed.

## Workflow

Each step's Done-when is the check before the next; confirming a step
means verifying that condition, never asking the user to approve it. Stop
at the stop point.

### 1. Find state

Check what already exists before creating anything: `gh issue view` per
issue, `git worktree list`, `gh pr view` for the branch. Resume at the
first missing step; never duplicate an issue, worktree, or PR. Before
starting a `ready-for-agent` issue, check its open blockers: skip a blocked
issue, or pause and remove `in-progress` if a blocker appears during work.
For any pre-existing issue, claim catch-up via @issue-lifecycle after
`gh issue view` (idempotent; skip when `stop=issues`). Read the target
repo's flow first (its AGENTS.md): base branch, whether CI exists.

Done when: every artifact is located or proven absent, start/stop stated.

### 2. Plan (`start=plan` only)

Cut A into issue-sized units. Independent units → one issue each,
parallel work. Parts of one feature → separate issues, one worktree,
one PR closing all of them. Note dependencies between units.

New or large plan → @plan-confirm on the issue list (title + body)
before filing. A single explicit "make a github issue" files directly.

Done when: the issue list stands confirmed.

### 3. File issues (`start=plan`, `stop=issues` or beyond)

File each unit with @issue-create (plain title, short body, its report-hygiene
gate); record every number.

`stop=issues` ends here: report the numbers, nothing else.

Before step 4, when `stop != issues`: label each issue via @issue-lifecycle.

### 4. Worktrees (`stop=local|pr|merged`)

@worktree create per issue — per independent unit, not per plan.
One feature split across issues takes one worktree unless the user
asks for parallel lanes.

Done when: each issue has a branch and a path.

### 5. Implement

Work inside the worktree; run the repo's checks, then @verify-change
(it picks the lane for this diff) and record its evidence. Repo
checks alone do not finish this step. Scope stays the issue's: a
follow-up found here gets its own issue (step 3) and a line in the
report, never a silent expansion.

`stop=local` ends here: report branch, path, check results, and the
@verify-change evidence. No push, no PR.

### 6. Ship the tail (`stop=pr|merged`)

Name each step directly — this skill adds ordering only:

1. @pr-create (with `Closes #N` per resolved issue)
2. @pr-watchmerge (watches CI, merges on green, runs @issue-lifecycle)
3. @worktree close
4. Branch cleanup, only once the PR is merged and the worktree is gone:
   `git branch -d <branch>` from the main tree. Delete the remote branch
   only if it still exists (pr-watchmerge may already have removed it):
   `git ls-remote --exit-code --heads origin <branch>` then
   `git push origin --delete <branch>`, tolerating an already-deleted
   branch. Merges run as ZuBot Jr (github-bot MCP merge tool or token-minted
   `gh api` merge), never plain `gh pr merge`. Guard: never delete a branch
   the merge check does not list (`git branch --merged <main>`), and never
   the default branch.

`start=worktree|pr` enters here directly, skipping step 5's verify;
step 1 says at which sub-step.

Opening a PR does not by itself mean `ready-for-human`: a PR may merge
directly after verification and agent review pass. Use `ready-for-human` on
a PR only when a human must act, review, or merge.

- `stop=pr`: PR open and CI watched; stop before merge, worktree stays.
- `stop=merged`: merge uses a merge commit per the repo flow from
  step 1 — no-CI repo: skip the watch; non-`main` base: that flow's
  rule, never a hardcoded `main`.

## Dependency graph

- step1
- step2 -> step1
- step3 -> step2
- step4 -> step3
- step5 -> step4
- step6 -> step5

## Safety rules

- Step 1 runs every time: a rerun after compaction or a fork resumes,
  never duplicates.
- No approval gate: opening a PR, merging on green CI, and issue closeout
  proceed without `prompt_user` sign-off. Stop only on failing CI, a
  draft PR, a non-trivial conflict, or an explicit FAZuH hold.
- Report the stop point actually reached. Failing CI → stop at `pr`,
  surface the failure, no merge, no worktree close.
- No @verify-change evidence, no step 6 and no `stop=local` report:
  run it in step 5 (lane per that skill); when step 5 was skipped, run
  @verify-change here first.
- @report-hygiene before any issue or PR is published; sub-skill safety
  rules bind at every delegation.
- Never close a worktree whose issues still need closeout, and never
  merge before the PR's `Closes #N` lines name every resolved issue.