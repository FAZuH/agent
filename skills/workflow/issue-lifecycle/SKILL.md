---
name: issue-lifecycle
description: >-
  Own a GitHub issue's `in-progress` label and post-merge closeout: label on
  claiming the issue's Board task, unlabel on release, fail, block, pause,
  drop, or hand-off, mark approved unblocked sub-issues ready, and after a
  merge comment on each referenced issue, closing the fully resolved ones.
  Triggers: claiming or releasing a Board task, taking over an issue, pausing
  work, after a merge.
---

# Issue lifecycle

Run @report-hygiene before posting anything.

- Labels and closes use `gh` as FAZuH. Comments go out as ZuBot Jr via the
  `github-bot` MCP tools, or mint a token with `zubot-token` and call
  `GH_TOKEN="$token" gh api`; never plain `gh issue comment` (posts as FAZuH).
  After posting, verify the author is `zubot-jr[bot]` with the REST call
  below (`gh issue view` prints `zubot-jr`).
- Work starts when you claim the issue's Board task: its `about=<owner>/<repo>#<n>` label names the issue; the task's channel is `projects/<repo>/issues`. A task with no issue `about` (none, or `about=pr=...`) labels nothing. Check open blockers first; skip a blocked issue. On an unblocked OPEN issue, add `in-progress` (create the label if missing; never label a CLOSED issue).
- Pause, drop, hand off, a blocker appearing during work, or a Board task `release`, `fail`, or `block` where work stops: remove `in-progress`. `renew` changes no label; `complete` leaves labels to `pr-land` and closeout. A label failure never blocks the takeover, claim, release, or closeout: report it and continue.
- After a merge: `pr-land` has already removed every status label from each linked issue the PR closed and added `ready-for-agent` to each approved sub-issue those closes unblocked (see Approved sub-issues below); when you close an issue by hand, remove every status label it carries (the eight shared status labels; type and scope labels stay) and mark its approved, now-unblocked sub-issues ready the same way. Comment on each referenced issue with the PR number, merge commit, and its commits (list which commits hit which issue when not one-to-one); close the fully resolved ones, comment only on partial ones (they keep the label). Complete the Board task the session holds for the issue (`board_task` action `complete`): the Board no longer cancels a claimed issue task when the issue closes as completed, and `complete` changes no label.
- After a direct-to-main merge requested by FAZuH (`direct`, "push to main", "no PR"; @ship options are normally `issues=off`, which creates no new issues or Board task but closeout still runs for referenced issues), there is no PR: comment on each referenced issue with the commit hashes and close the fully resolved ones with the same manual closeout below, marking approved unblocked sub-issues ready.
- Never post the same closeout twice: skip issues already carrying an equivalent comment or already closed (still unlabel resolved ones, mark its unblocked sub-issues, and complete the Board task you hold).

## Approved sub-issues

A parent issue approves sub-issues with one or more lines in its body. A line
counts when, after optional leading whitespace, it starts with the exact text
`Approved:`. The rest of the line is a comma-separated list; a token is `#N`
or a range `#N-#M` (both numbers have `#`; optional whitespace around `-`).
Numbers from every `Approved:` line are combined. Blank, malformed, or
reversed-range tokens are ignored. Only listed sub-issues count; no
`Approved:` line means none are approved. Example: `Approved: #N-#M, #K`.

`pr-land` releases a sub-issue to `ready-for-agent` after a merge when: the
candidate is OPEN; its only status label is `needs-triage`; every blocker in
its `blockedBy` is CLOSED (missing or empty `blockedBy` counts as no open
blocker); and its parent's `Approved:` lines list the candidate number. It
replaces the labels with `ready-for-agent` plus the candidate's non-state
labels. Any other state (unlabeled, multiple status labels, `planned`,
`needs-info`, `needs-design`, `ready-for-human`, `wontfix`, `in-progress`,
already `ready-for-agent`) is skipped; status normalize repairs invalid state
labels. On manual closeout, apply the same rules to the blocking issues of the
issue you closed: use `gh issue view <N> --json blocking`, check each
candidate's `parent` (same repo and number) and that parent's `Approved:`
lines, then replace `needs-triage` with `ready-for-agent` while keeping its
non-state labels (`gh issue edit <child> --remove-label needs-triage
--add-label ready-for-agent`).

```sh
# task labels carry about=<owner>/<repo>#<n>; pr= or empty labels nothing
about="<about>"
printf '%s\n' "$about" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$' || about=""
issue_repo="${about%%#*}"; n="${about##*#}"

# start (claim): only an OPEN issue; never label a CLOSED issue
if [ -n "$about" ] && [ "$(gh issue view "$n" -R "$issue_repo" --json state --jq .state)" = OPEN ]; then
  gh label list -R "$issue_repo" --limit 1000 --json name --jq '.[].name' | grep -qx in-progress ||
    gh label create in-progress -R "$issue_repo" --color 1d76db --description "Someone has it"
  gh issue edit "$n" -R "$issue_repo" --add-label in-progress
fi

# release, fail, block, pause, drop, hand-off
[ -n "$about" ] && gh issue edit "$n" -R "$issue_repo" --remove-label in-progress

repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"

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
