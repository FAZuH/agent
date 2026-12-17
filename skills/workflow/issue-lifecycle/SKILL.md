---
name: issue-lifecycle
description: >-
  Own a GitHub issue's `in-progress` label and post-merge closeout: label
  when work starts, unlabel on pause, drop, or hand-off, and after a merge
  comment on each referenced issue, closing the fully resolved ones.
  Triggers: taking over an issue, pausing work, after a merge.
---

# Issue lifecycle

Run @report-hygiene before posting anything.

- Work starts: check open blockers first; skip a blocked issue. On an unblocked OPEN issue, add `in-progress` (create the label if missing; never label a CLOSED issue).
- Pause, drop, hand off, or a blocker appearing during work: remove `in-progress`. A label failure never blocks the takeover or closeout: report it and continue.
- After a merge: comment on each referenced issue with the PR number, merge commit, and its commits (list which commits hit which issue when not one-to-one); close and unlabel the fully resolved ones, comment only on partial ones (they keep the label).
- Never post the same closeout twice: skip issues already carrying an equivalent comment or already closed (still unlabel resolved ones).

```sh
gh label list --search in-progress --limit 1000 --json name --jq '.[].name' | grep -qx in-progress || gh label create in-progress --color 1d76db
gh issue edit <N> --add-label in-progress        # start; --remove-label to release
gh issue comment <N> --body "Merged via #<pr> (<merge-sha>). Commits: <per issue>."
gh issue close <N>                               # fully resolved only
```
