---
name: ship
description: Ship work from an idea or GitHub issue(s) to a merged PR or a direct-to-main push requested with the direct keyword
---

# Ship

## Options

Set by `key=value` or plain words ("with issues", "no worktree"). State the
resolved set in one line before any work.

| Option | Values | Default | Effect |
| --- | --- | --- | --- |
| `issues` | on / off | off | on: file and label issues, PR closes them, closeout runs |
| `worktree` | on / off | on | off: work in the current tree on a feature branch |
| `start` | plan / issue / worktree / pr | first missing artifact | where to enter |
| `stop` | plan / issues / local / pr / merged | merged | where to end |
| `direct` | on / off | off | on: FAZuH's own request allows merging to main with no PR, review, or verify tool; sets `issues=off`, `worktree=on`, `stop=merged` |

- `start=issue` or `stop=issues` ("make a github issue") turns `issues` on.
- `stop=local` ("don't push") ends before any push.
- `stop=issues` needs `issues=on`.
- `direct`, or plain words like "push to main" or "no PR", turns `direct` on
  only from FAZuH's own words in that request. Never infer it, and never pass
  it on to another request as standing permission.

## Steps

1. **Find state.** `git worktree list`, `gh-agent pr list --head "$(git branch --show-current)" --json` (or `gh-agent pr view <pr> --json` when the PR is known), and `gh-agent issue view <n>` for each issue when issues are on. Resume at the first missing step; never duplicate an issue,
   worktree, or PR. Read the repo's AGENTS.md for base branch and CI. With
   issues on: skip a `ready-for-agent` issue with open blockers; claim each
   existing issue's Board task via @issue-lifecycle (claiming sets
   `in-progress`, releasing removes it).
2. **Plan** (`start=plan`). Read and write the plan to `spec.md` in a @scratch
   workspace in the main checkout. Independent units get separate branches;
   parts of one feature share one branch and one PR. Confirm a new or large
   unit list with @plan-confirm. A worktree reads the spec by its 
   main-checkout path.
3. **File issues** (`issues=on`) with @issue-create, one per unit; record
   numbers. `stop=issues` ends here. Otherwise label each via
   @issue-lifecycle.
4. **Branch.** `worktree=on`: @worktree create per independent unit.
   `worktree=off`: create a feature branch in the current tree; never work on
   the default branch.
5. **Implement.** Run the repo's tests and checks; implementers run their own
   tests and repo checks. For a code PR, the reviewer's verification is the
   evidence; do not run a separate pre-PR @verify-change pass. A follow-up
   found here becomes a new unit (an issue when issues are on), not scope
   creep. `stop=local` ends here: run @verify-change and report branch, path,
   checks, evidence; no push.
6. **Ship** (`stop=pr|merged`):
   - If `direct=on`: no PR, review task, reviewer, or verify tool. Work stays on
     the branch in its worktree (`worktree=on`; never the default branch).
     Confirm the commits hold only the asked change: `git fetch origin`,
     `git log --oneline origin/<default>..HEAD`, and `git diff --stat
     origin/<default>...HEAD`. Merge or fast-forward the branch into the latest
     default branch and push it as FAZuH (`git push origin <default>`); never
     force-push, and if the default branch moved, integrate its new commits and
     retry. GitHub's ruleset allows FAZuH's bypass. Report the commit hashes,
     then run @issue-lifecycle closeout by commit hash for referenced issues
     (comment each with the commit hashes, close fully resolved ones, mark
     approved unblocked sub-issues ready; `issues=off` creates no new issues or
     Board task, but closeout still runs for referenced issues). Then run
     `gh-agent worktree cleanup <branch>` from the main checkout (dry-run, then
     `--apply`) to remove the merged worktree and branch; @worktree close only
     for what the cleanup keeps. Stop at merged.
   - Otherwise:
     1. @pr-create, with `Closes #N` per resolved issue when issues are on.
     2. `review-pr` in @playbooks, up to the approval: an independent reviewer's
        verdict on the PR, posted as ZuBot Jr by the repo's review session; the
        author never spawns a reviewer or posts a verdict.
     3. @pr-watchmerge (watch CI, merge, closeout). `stop=pr` stops before the
        merge and keeps the worktree.
     4. Local cleanup is automatic: `gh-agent pr merge` removes the local
        merged worktree and branch when its guards pass (origin match, merged
        proof, clean worktree with only allowlisted ignored caches, not
        protected, not in use) and warns when it keeps them. `stop=pr` skips this.
     5. `worktree=off`: switch back to the base branch first (`git switch
        <base>`); cleanup keeps a checked-out branch. Then for leftovers (or
        switched `worktree=off` merged branches), run
        `gh-agent worktree cleanup <branch>` for each one from the main
        checkout (dry-run, then `--apply`). @worktree close only for what the
        cleanup keeps; never delete the default branch or an unmerged branch.

## Rules

- No `prompt_user` gate for opening a PR, merging a reviewed PR (checks green
  when present), a direct-to-main push FAZuH requested, or closeout. Stop on a
  failed check, a draft PR, a non-trivial conflict, or a hold.
- `direct` comes only from FAZuH's own words in that request (`direct`, "push
  to main", "no PR"); never infer it and never carry it as standing permission.
  A direct merge skips PR, review task, review, and the verify tool; it still
  checks the commits hold only the asked change, never force-pushes, reports
  the commit hashes, and runs @issue-lifecycle closeout by commit hash for
  referenced issues (even with `issues=off`).
- For a code PR, step 6 waits for repo checks; the reviewer verifies the PR
  head. No separate pre-PR @verify-change evidence is required.
- @report-hygiene before publishing any issue or PR.
- With issues on: never close a worktree before issue closeout, or merge
  before `Closes #N` names every resolved issue.
- Report the stop point actually reached.
