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

State `start=<plan|issue|worktree|pr> stop=<issues|local|pr|merged>` before any work.
Named words win ("make a github issue" → `stop=issues`; "don't push" →
`stop=local`; "ship #1" → `start=issue stop=merged`). Default stop: `merged`.
Default start: the first missing artifact.

## Steps

1. **Find state.** `gh issue view`, `git worktree list`, `gh pr view`. Resume at
   the first missing step; never duplicate an issue, worktree, or PR. Skip a
   `ready-for-agent` issue with open blockers. Read the repo's AGENTS.md for
   base branch and CI. Claim existing issues via @issue-lifecycle (not for
   `stop=issues`).
2. **Plan** (`start=plan`). Independent units → one issue each; parts of one
   feature → one worktree, one PR closing all. Confirm a new or large list
   with @plan-confirm before filing.
3. **File issues** with @issue-create; record numbers. `stop=issues` ends
   here. Otherwise label each via @issue-lifecycle.
4. **Worktree** per independent unit with @worktree.
5. **Implement** in the worktree. Run repo checks, then @verify-change and
   record its evidence. A follow-up found here gets its own issue, not scope
   creep. `stop=local` ends here: report branch, path, checks, evidence; no
   push.
6. **Ship** (`stop=pr|merged`):
   1. @pr-create, `Closes #N` per resolved issue.
   2. @pr-watchmerge (watch CI, merge, closeout). `stop=pr` stops before the
      merge; the worktree stays.
   3. @worktree close.
   4. `git branch -d <branch>` from the main tree. Delete the remote branch
      only if it still exists. Never delete the default branch or an unmerged
      branch.

## Rules

- No `prompt_user` gate for opening a PR, merging on green, or closeout. Stop
  on red CI, a draft PR, a non-trivial conflict, or a FAZuH hold.
- Merges go out as ZuBot Jr, merge commit, never plain `gh pr merge`.
- No @verify-change evidence, no step 6.
- @report-hygiene before publishing any issue or PR.
- Never close a worktree before issue closeout, or merge before `Closes #N`
  names every resolved issue.
- Report the stop point actually reached.
