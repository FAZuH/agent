# Issue tracker: GitHub

Issues and published specs live in GitHub Issues for `FAZuH/agent`.
Use `gh-agent` for issue and PR operations: reads, creation, edits, labels,
relations, state transitions, comments, closes, CI, and merges. `gh-agent`
runs FAZuH writes as FAZuH and comments, reviews, and merges as ZuBot Jr, and
enforces one status label on every open issue (see
[Triage labels](triage-labels.md)).

This configuration overrides older local-tracker instructions.
`.scratch/` holds working records, not tracker issues.
`scripts/issue-create`, `scripts/pr-land`, `scripts/github-bot-review`, and
`scripts/pr-watch` are compatibility aliases during migration; prefer
`gh-agent`. The `github-ro` and `github-bot` MCP servers are replaced by
`gh-agent` and removed in migration step 5; do not use them for operations
`gh-agent` covers.

## Target

Before the first issue creation in a session, run `gh-agent repo view` and
confirm the repo is `FAZuH/agent`. If it differs, stop and confirm the target.
Never publish into the upstream skills repository.

## Operations

- Create: `gh-agent --repo FAZuH/agent issue create --title "..." --body-file <file> --state <status>`
  from a `FAZuH/agent` checkout. Pass exactly one status with `--state`; there
  is no default and a call without a status fails. `--state needs-triage` is
  for an issue nobody has judged yet; `--state ready-for-agent` only after the
  maintainer approves in writing; `--state in-progress` is refused (use
  `issue claim`). `--label` takes non-status labels only, and the repo must
  have them; supply multiline content from a file. Add relations with
  `--parent`, `--blocked-by`, and `--blocking`.
- Read: `gh-agent --repo FAZuH/agent issue view <number> --comments`
  (`--json` for structured output).
- List: `gh-agent --repo FAZuH/agent issue list --state open` with `--label`
  and `--search` filters as needed.
- Comment: `gh-agent --repo FAZuH/agent issue comment <number> --body-file <file>`.
  It posts as ZuBot Jr and verifies the author is `zubot-jr[bot]`. Never plain
  `gh issue comment` (posts as FAZuH).
- Edit: `gh-agent --repo FAZuH/agent issue edit <number> --body-file <file>`
  (or `--body`). Non-status labels use `--add-label` and `--remove-label`; a
  status label in label flags is refused. Status changes use
  `gh-agent issue status set <number> <state>` or a dedicated transition below;
  never edit a status label by hand.
- Labels: `gh-agent labels list` shows the eight canonical status labels;
  `gh-agent labels sync <owner/repo>...` creates or updates them in a repo and
  leaves other labels alone.
- Issue and comment bodies: reference Agent Board threads by number only
  (`board:14`); never paste contents, names, or topology.
- Close: `gh-agent --repo FAZuH/agent issue closeout <number> --pr <pr> --merge-commit <sha> --resolved`
  posts the closeout comment as ZuBot Jr, ticks verified criteria, closes with
  the state labels removed in the same update, and releases approved unblocked
  sub-issues. Use `--partial` to comment only and keep the issue open. For a
  manual close, edit the body with `gh-agent issue edit --body-file` only after
  verifying the criteria, then run `gh-agent issue close <number>` (add
  `--tick-criteria` when criteria remain; `--not-planned` for not planned).
  `issue close` removes all eight status labels in the same issue update.
  Do not rely on `gh issue close --comment` for an already-closed issue; it can
  discard the comment.

## Relationships

Create a child with
`gh-agent issue create --state <status> --parent <parent> ...`.
Link an existing child with
`gh-agent issue relation add <child> --parent <parent>`.
Create dependencies with
`gh-agent issue create --state <status> --blocked-by <blocker>,<blocker> ...`.
Add an existing dependency with
`gh-agent issue relation add <child> --blocked-by <blocker>`.
Remove them with `gh-agent issue relation remove`.

If relationships are unavailable, put `Part of #<parent>` and
`Blocked by: #<n>, #<n>` at the top of the child body with
`gh-agent issue edit`.
Also list children in the parent's task list.
An issue is unblocked only when every blocker is closed. After a blocker
closes, `gh-agent pr merge` cleanup, `gh-agent issue close` cleanup, or
`gh-agent issue approvals sync --parent <parent>` marks an approved,
now-unblocked sub-issue `ready-for-agent` when the candidate is OPEN, its only
status label is `needs-triage`, and every blocker is CLOSED. Other states are
skipped; only a maintainer moves them. Approval is the parent body's
`Approved:` line (see [Triage labels](triage-labels.md)).

Before starting a `ready-for-agent` issue, check its open blockers with
`gh-agent issue view <number>` and skip a blocked issue. Claim the issue's
Board task, then run `gh-agent issue claim <number>` to move it to
`in-progress`. If a blocker appears during work, pause and run
`gh-agent issue release <number>`. Release to `ready-for-human` with
`gh-agent issue release <number> --to ready-for-human`.

Invalid or out-of-band states are repaired with
`gh-agent issue status validate <number>...` and
`gh-agent issue status normalize <number>... [--state <state>]`. Reopen with
`gh-agent issue open <number> [--state <state>]` (default `needs-triage`).

## Outside the wrapper

Agent Board tools (`board_*`), `git` branch/commit/push/worktree, repo/fork
creation and settings, secrets/variables, releases, workflow files and
rulesets, auth login, `reviewer-home`, `gh-deploy`, and `gh-fork-setup` keep
raw `gh` or their own tools. Raw `gh` is also allowed when the wrapper lacks a
needed operation. Raw `gh` issue/PR writes are discouraged and outside the
single-state guarantee.

## Pull requests as a triage surface

PRs as a request surface: no.

## Skill instructions

“Publish to the issue tracker” means create a GitHub issue.
“Fetch the relevant ticket” means read its GitHub issue.
