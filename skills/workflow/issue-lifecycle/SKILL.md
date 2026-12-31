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
- After a merge: `pr-land` has already removed every status label from each linked issue the PR closed; when you close an issue by hand, remove every status label it carries (the eight shared status labels; type and scope labels stay). Comment on each referenced issue with the PR number, merge commit, and its commits (list which commits hit which issue when not one-to-one); close the fully resolved ones, comment only on partial ones (they keep the label). Complete the Board task the session holds for the issue (`board_task` action `complete`): the Board no longer cancels a claimed issue task when the issue closes as completed.
- Never post the same closeout twice: skip issues already carrying an equivalent comment or already closed (still unlabel resolved ones and complete the Board task you hold).

```sh
repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
gh label list --search in-progress --limit 1000 --json name --jq '.[].name' | grep -qx in-progress || gh label create in-progress --color 1d76db
gh issue edit <N> --add-label in-progress        # start; --remove-label to release

# closeout comment as ZuBot Jr, never plain gh issue comment
token="$(zubot-token)"
GH_TOKEN="$token" gh api --method POST "repos/$repo/issues/<N>/comments" \
  -f body="Merged via #<pr> (<merge-sha>). Commits: <per issue>."
gh api "repos/$repo/issues/<N>/comments" --jq '.[-1].user.login'  # expect zubot-jr[bot]

# manual closeout: remove each carried status label (pr-land does this on linked issues)
for label in needs-triage needs-info needs-design planned ready-for-agent in-progress ready-for-human wontfix; do
  if gh issue view <N> --json labels --jq '.labels[].name' | grep -qx "$label"; then
    gh issue edit <N> --remove-label "$label"
  fi
done
gh issue close <N>                               # fully resolved only
```
