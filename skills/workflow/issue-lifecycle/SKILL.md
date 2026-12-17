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

- Labels and closes use `gh` as FAZuH. Comments go out as ZuBot Jr via the
  `github-bot` MCP tools, or mint a token with `zubot-token` and call
  `GH_TOKEN="$token" gh api`; never plain `gh issue comment` (posts as FAZuH).
  After posting, verify the author is `zubot-jr[bot]` with the REST call
  below (`gh issue view` prints `zubot-jr`).
- Work starts: check open blockers first; skip a blocked issue. On an unblocked OPEN issue, add `in-progress` (create the label if missing; never label a CLOSED issue).
- Pause, drop, hand off, or a blocker appearing during work: remove `in-progress`. A label failure never blocks the takeover or closeout: report it and continue.
- After a merge: comment on each referenced issue with the PR number, merge commit, and its commits (list which commits hit which issue when not one-to-one); close and unlabel the fully resolved ones, comment only on partial ones (they keep the label).
- Never post the same closeout twice: skip issues already carrying an equivalent comment or already closed (still unlabel resolved ones).

```sh
repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
gh label list --search in-progress --limit 1000 --json name --jq '.[].name' | grep -qx in-progress || gh label create in-progress --color 1d76db
gh issue edit <N> --add-label in-progress        # start; --remove-label to release

# closeout comment as ZuBot Jr, never plain gh issue comment
token="$(zubot-token)"
GH_TOKEN="$token" gh api --method POST "repos/$repo/issues/<N>/comments" \
  -f body="Merged via #<pr> (<merge-sha>). Commits: <per issue>."
gh api "repos/$repo/issues/<N>/comments" --jq '.[-1].user.login'  # expect zubot-jr[bot]

gh issue close <N>                               # fully resolved only
```
