---
name: pr-to-close
description: >-
  Close a worktree feature end to end: create the PR (@pr-creator), watch CI,
  merge when green and close out the resolved issues (@pr-watchmerge), close the
  worktree (@worktree). Triggers: create a PR then close the worktree, ship and
  clean up.
---

# PR to close

Finish worktree: open PR → watch CI → merge green → close worktree.

> Always follow *Safety rules* below.

## Workflow

Confirm each step before the next.

### 1. Create the PR

Verify gate first: if this branch has no @verify-change evidence on
record (@worktree finishing or ship-issue step 5 usually made it), run
@verify-change now and record its evidence. No PR until evidence
exists or its lane records why repo checks alone suffice.

@pr-creator: open current worktree branch PR; owns branch safety, commits,
checks, push, `gh` call; returns PR URL/number. No PR → no next step.

### 2. Watch CI and merge when green

@pr-watchmerge on step 1 PR. Failing checks → do NOT merge or close worktree;
surface failure and wait. Proceed only after merge and issue closeout.

### 3. Close the worktree

Merged branch already gone remotely. @worktree: finish workflow (skip
merge-satisfied steps), remove local worktree/branch, verify untracked main-tree items survived.

## Dependency graph

- step1
- step2 -> step1
- step3 -> step2

## Safety rules

- Three skills strictly in order; never merge before PR open, never close before merge.
- Never open the PR before the step-1 @verify-change gate passes.
- Unmerged PR/failing checks → never close worktree; stop and report.
- Never close while merged PR's issues need closeout.
- Sub-skill safety rules bind; no additions beyond ordering.
- Report PR number, merge commit, worktree cleanup.
