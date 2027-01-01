# Triage labels

Every repo uses the same status labels. Scope labels stay per repo.
`scripts/status-labels` is the canonical list (names, descriptions, colors);
`gh-agent labels list` prints it and `gh-agent labels sync <owner/repo>...`
adds or updates the eight labels and leaves every other label alone. The
`scripts/status-labels` CLI remains available.

## Status labels

| Label | Meaning | Set by | Color |
| --- | --- | --- | --- |
| `needs-triage` | Nobody has judged it | Triage on other people's issues and PRs; maintainer on their own; explicit `issue create --state needs-triage` or `issue status set needs-triage` | `F9D0C4` |
| `needs-info` | Waiting on the reporter | Triage (`issue status set needs-info`) | `0052CC` |
| `needs-design` | Wanted, but what to build is open | Maintainer, or triage (`issue status set needs-design`) | `D4C5F9` |
| `planned` | Will do, not now; don't start | Maintainer (`issue status set planned`) | `0e8a16` |
| `ready-for-agent` | Approved to build | Maintainer (`issue status set ready-for-agent`); automatic release of approved unblocked sub-issues | `C2E0C6` |
| `in-progress` | Someone has it | `issue claim` after claiming the Board task | `1d76db` |
| `ready-for-human` | Held for a person; no agent merges a held PR | Maintainer (`issue status set ready-for-human`), agent handoff (`issue release --to ready-for-human`), or `pr hold` on a PR | `0052CC` |
| `wontfix` | Not doing it | Maintainer (`issue status set wontfix`) | `ffffff` |

## Rules

- An open issue carries exactly one of the eight status labels; a closed issue
  carries none. Status labels change only through `gh-agent` transition commands
  (`issue create --state`, `issue status set`, `issue claim`, `issue release`,
  `issue open`, `issue close`, `issue closeout`, `pr hold`, `pr allow`). Never
  add or remove a status label with raw `gh issue edit`, `gh label`, the GitHub
  UI, or an issue template.
- Invalid states (zero or two or more status labels on an open issue, or any
  status label on a closed issue) are reported by
  `gh-agent issue status validate <n>...` and repaired with
  `gh-agent issue status normalize <n>... [--state <state>]`. An open
  multi-state needs explicit `--state`; `--state in-progress` is a repair
  exception only. Repair preserves non-status labels.
- `needs-design` takes two steps: the choice is written into the issue, then
  approval.
- Approval is a written rule. No issue template may set `ready-for-agent`.
- A parent issue and its sub-issue list are approved once: a parent body line
  starting `Approved:` lists the approved numbers (`#N` or `#N-#M`,
  comma-separated, e.g. `Approved: #N-#M, #K`; malformed tokens and
  tokens on no such line approve nothing; only listed sub-issues count).
  Agents mark those sub-issues ready. New scope needs new approval.
- An approved sub-issue is marked ready automatically only when it is OPEN,
  its status labels are exactly `needs-triage`, and every blocker is closed;
  then `needs-triage` is replaced with `ready-for-agent`. Any other state
  (including `planned`, `needs-info`, `needs-design`, `ready-for-human`,
  `wontfix`, `in-progress`, already `ready-for-agent`, unlabeled, or multiple
  status labels) is skipped: only a maintainer moves those, and status
  normalize repairs invalid state labels. Merge cleanup (`gh-agent pr merge`),
  close cleanup (`gh-agent issue close`), and `gh-agent issue approvals sync
  --parent` apply the same rule. Blocks are recorded on GitHub only (native
  dependency; no `blocked` label).
- Agents triage only when asked.
- Work from other people: agents start by themselves only on issues and PRs
  the maintainer opened, and only when the state label allows it. On anybody
  else's, the maintainer adds `ready-for-agent` to say an agent may work on
  it, or review it if it is a PR. A commit newer than the label was not allowed
  by it: treat the label as absent until the maintainer adds it again. An
  agent never adds `ready-for-agent` to somebody else's issue or PR.
- Before starting a `ready-for-agent` issue, check its open blockers; skip a
  blocked issue. Claim the issue's Board task, then `gh-agent issue claim <n>`;
  the claim refuses an open blocker. If a blocker appears during work, pause
  and run `gh-agent issue release <n>` until it closes.
- Opening a PR does not by itself mean `ready-for-human`: a PR may merge after
  verification and agent review pass. On a PR, `ready-for-human` is a hold; no
  agent merges it. `gh-agent pr hold <n>` sets the hold and
  `gh-agent pr hold <n> --clear` clears it. A PR from a `needs-design` issue
  gets `ready-for-human` on `gh-agent pr create`. On someone else's PR,
  `gh-agent pr allow <n>` adds `ready-for-agent` bound to the head commit and
  `gh-agent pr allow <n> --revoke` removes it.
- Agent Board never writes to GitHub.
- `planned` never appears with `ready-for-agent`.
- No `ready-for-review` label: opening a PR requests review.

## Lifecycle

The state machine, transitions, refusals, and repair paths live in
`docs/diagrams/issue-lifecycle.mmd` (rendered to
[`issue-lifecycle.png`](../diagrams/issue-lifecycle.png)); `scripts/gh-agent`
is the transition-table source.

- `ready-for-agent` creates the Board task. Claiming the issue keeps the task,
  and an open issue marked `ready-for-agent` or `in-progress` keeps its active
  task; zero or multiple status labels leave the task unchanged.
- Claiming the Board task, then `gh-agent issue claim <n>`, sets `in-progress`.
  Releasing, failing, or blocking the Board task, then
  `gh-agent issue release <n>`, returns the issue to `ready-for-agent`;
  `gh-agent issue release <n> --to ready-for-human` hands it to a person.
  `renew` changes no label; `complete` leaves labels to closeout and merge.
- `gh-agent pr merge` removes every status label from each linked issue a
  merged PR closed, and releases approved sub-issues those closes unblocked by
  the rule above; `gh-agent issue close` and `gh-agent issue closeout
  --resolved` do the same on close. `gh-agent issue approvals sync --parent`
  reruns the release.
- A held PR carries `ready-for-human` until `gh-agent pr hold --clear`.
- Closed issues have zero status labels; reopen with `gh-agent issue open
  <n> [--state <state>]` (default `needs-triage`).

## Type labels

| Tracker label | Meaning |
| --- | --- |
| `bug` | Something isn't working |
| `enhancement` | New feature or request |
| `documentation` | Improvements or additions to documentation |
| `question` | Further information is requested |
| `duplicate` | This issue or pull request already exists |
| `invalid` | This doesn't seem right |
| `good first issue` | Good for newcomers |
| `help wanted` | Extra attention is needed |

## Scope labels

Per repo, named after the subsystem, tool or feature the issue belongs to
(for example `zubot` or `plugin`). Each repo defines its own. When the issue
clearly belongs to one scope, prefer its label; when no matching label
exists, ask before creating one (name, description, color). `gh-agent labels
sync` manages only the eight canonical status labels; create a missing scope
label with raw `gh label create` after approval.
