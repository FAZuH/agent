---
name: issue-lifecycle
description: >-
  Own a GitHub issue's state and post-merge closeout: claim on claiming the
  issue's Board task, release on release, fail, block, pause, drop, or
  hand-off, mark approved unblocked sub-issues ready, and after a merge comment
  on each referenced issue, closing the fully resolved ones. Triggers:
  claiming or releasing a Board task, taking over an issue, pausing work,
  after a merge.
---

# Issue lifecycle

Run @report-hygiene before posting anything.

- State changes use `gh-agent` as FAZuH. Comments go out as ZuBot Jr through
  `gh-agent issue comment` and `gh-agent issue closeout`; the wrapper verifies
  the author is `zubot-jr[bot]`. Never plain `gh issue comment` (posts as
  FAZuH).
- Work starts when you claim the issue's Board task: its `about=<owner>/<repo>#<n>` label names the issue; the task's channel is `projects/<repo>/issues`. A task with no issue `about` (none, or `about=pr=...`) labels nothing. Check open blockers first; skip a blocked issue. On an unblocked OPEN issue whose only status label is `ready-for-agent`, run `gh-agent --repo <owner>/<repo> issue claim <n>`; it replaces `ready-for-agent` with `in-progress`. It refuses a closed issue, any other or invalid state, and an open blocker; never claim a CLOSED issue.
- Pause, drop, hand off, a blocker appearing during work, or a Board task `release`, `fail`, or `block` where work stops: run `gh-agent --repo <owner>/<repo> issue release <n>` to return `in-progress` to `ready-for-agent`; use `--to ready-for-human` to hand the issue to a person. `renew` changes no label; `complete` leaves labels to merge and closeout. A label failure never blocks the takeover, claim, release, or closeout: report it and continue.
- After a merge: `gh-agent pr merge` has already removed every status label from each linked issue the PR closed and released approved sub-issues those closes unblocked (see Approved sub-issues below). For each referenced issue, use `gh-agent issue closeout <n> --pr <pr> --merge-commit <sha> [--commits <sha,...>]` (with `--resolved` or `--partial`; the default is `--partial`): it posts one closeout comment per issue as ZuBot Jr, ticks accepted criteria on the body only after verifying the readback, closes completed with status labels removed in the same issue update, and sweeps blocked approved sub-issues. `--resolved` is for fully resolved issues; `--partial` comments only, keeps the state label and leaves the Board task to its holder. On a manual close use `gh-agent issue close <n>` (add `--tick-criteria` when unchecked criteria remain; `--not-planned` for not planned), which removes status labels in the same update and sweeps blocked approved sub-issues; invalid label sets are repaired with `gh-agent issue status normalize <n>...`. Complete the Board task the session holds for the issue (`board_task` action `complete`) only once the issue is closed or the task is handed off: the Board no longer cancels a claimed issue task when the issue closes as completed, and `complete` changes no label. A partial issue keeps its task: the holder keeps working or releases/fails/blocks the task and runs `gh-agent issue release`.
- After a direct-to-main merge requested by FAZuH (`direct`, "push to main", "no PR"; @ship options are normally `issues=off`, which creates no new issues or Board task but closeout still runs for referenced issues), there is no PR: comment on each referenced issue with the commit hashes and close the fully resolved ones with `gh-agent issue comment <n>` and `gh-agent issue close <n>` (add `--tick-criteria` when criteria remain), marking approved unblocked sub-issues ready with `gh-agent issue approvals sync --parent <parent>`.
- Never post the same closeout twice: `issue closeout` skips the comment when the issue is closed or an equivalent marker comment is authored by `zubot-jr[bot]`; a marker by another author stops with an author mismatch before closing. Skip closed issues for closeout; still clean any stale status labels with `gh-agent issue close <n>`, which removes them on an already-closed issue and sweeps unblocked sub-issues.

## Approved sub-issues

A parent issue approves sub-issues with one or more lines in its body. A line
counts when, after optional leading whitespace, it starts with the exact text
`Approved:`. The rest of the line is a comma-separated list; a token is `#N`
or a range `#N-#M` (both numbers have `#`; optional whitespace around `-`).
Numbers from every `Approved:` line are combined. Blank, malformed, or
reversed-range tokens are ignored. Only listed sub-issues count; no
`Approved:` line means none are approved. Example: `Approved: #N-#M, #K`.

Cleanup releases a sub-issue to `ready-for-agent` when: the candidate is OPEN;
its only status label is `needs-triage`; every blocker in its `blockedBy` is
CLOSED (missing or empty `blockedBy` counts as no open blocker); and its
parent's `Approved:` lines list the candidate number. It replaces the labels
with `ready-for-agent` plus the candidate's non-state labels. Any other state
(unlabeled, multiple status labels, `planned`, `needs-info`, `needs-design`,
`ready-for-human`, `wontfix`, `in-progress`, already `ready-for-agent`) is
skipped; `gh-agent issue status normalize <n>...` repairs invalid state labels. `gh-agent pr merge`,
`gh-agent issue close`, and `gh-agent issue closeout --resolved` apply this
rule; run `gh-agent issue approvals sync --parent <parent>` after writing an
`Approved:` line or when a blocker closed outside the wrapper.

```sh
# task labels carry about=<owner>/<repo>#<n>; pr= or empty labels nothing
about="<about>"
printf '%s\n' "$about" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$' || about=""
issue_repo="${about%%#*}"; n="${about##*#}"

# claim: only an OPEN issue in ready-for-agent with no open blocker
[ -n "$about" ] && gh-agent --repo "$issue_repo" issue claim "$n"

# release, fail, block, pause, drop, hand-off
[ -n "$about" ] && gh-agent --repo "$issue_repo" issue release "$n"
[ -n "$about" ] && gh-agent --repo "$issue_repo" issue release "$n" --to ready-for-human

# closeout: comment + verified criteria + close + cleanup in one command
gh-agent --repo "$issue_repo" issue closeout <N> \
  --pr <pr> --merge-commit <sha> --commits <sha,...> --resolved
```
