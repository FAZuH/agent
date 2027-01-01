# Issue tracker: GitHub

Issues and published specs live in GitHub Issues for `FAZuH/agent`.
Use the `gh` CLI as FAZuH from this repository for issue creation, reads,
label edits, body updates, and close. Comments go out as ZuBot Jr via the
`github-bot` MCP tools or a token-minted `gh api` call (`GH_TOKEN="$token"`,
token from `zubot-token`). After posting, verify the author is
`zubot-jr[bot]`.

This configuration overrides older local-tracker instructions.
`.scratch/` holds working records, not tracker issues.

## Target

Before the first issue creation in a session, run:
`gh repo view --json nameWithOwner,url`

The target must be `FAZuH/agent`.
If it differs, stop and confirm the target.
Never publish into the upstream skills repository.

## Operations

- Create: `scripts/issue-create --repo FAZuH/agent --title "..." --body-file <file> --state <status>`
  from a `FAZuH/agent` checkout. Pass exactly one status with `--state`; there
  is no default, and a call without a status fails. `--state needs-triage` is
  for an issue nobody has judged yet. It applies only labels from the shared
  status list and labels the repo has. Supply multiline content from a file.
- Read: `gh issue view <number> --json number,title,body,labels,comments`.
- List: `gh issue list --state open --json number,title,body,labels,comments`.
  Add label and state filters as needed.
- Comment: post as ZuBot Jr via the `github-bot` MCP tools, or mint a
  token with `zubot-token` and call
  `GH_TOKEN="$token" gh api --method POST repos/FAZuH/agent/issues/<number>/comments -f body="..."`.
  Never plain `gh issue comment` (posts as FAZuH). Verify the author with
  `gh api repos/FAZuH/agent/issues/<number>/comments --jq '.[-1].user.login'`
  (expect `zubot-jr[bot]`; `gh issue view` prints `zubot-jr`).
- Issue and comment bodies: reference Agent Board threads by number only
  (`board:14`); never paste contents, names, or topology.
- Add a label: `gh issue edit <number> --add-label "..."`.
- Remove a label: `gh issue edit <number> --remove-label "..."`.
- Close: post the outcome as ZuBot Jr via the `github-bot` MCP tools or
  token-minted `gh api` (see Comment), never plain `gh issue comment`.
  Fetch the body with `gh issue view <number> --json body`.
  Convert unchecked acceptance criteria with `sed 's/^- \[ \]/- [x]/'`.
  Write the updated body with `gh issue edit <number> --body-file -`
  using a quoted heredoc.
  Re-fetch the body. Verify every criterion is `- [x]` and nothing else changed.
  Then run `gh issue close <number>` as FAZuH.

Do not rely on `gh issue close --comment` for an already-closed issue.
It can discard the comment.

## Relationships

Create a child with `scripts/issue-create --state <status> --parent <parent> ...`.
Link an existing child with
`gh issue edit <parent> --add-sub-issue <child>`.

Create dependencies with
`scripts/issue-create --state <status> --blocked-by <blocker>,<blocker> ...`.
Add an existing dependency with
`gh issue edit <child> --add-blocked-by <blocker>`.

If relationships are unavailable, put `Part of #<parent>` and
`Blocked by: #<n>, #<n>` at the top of the child body.
Also list children in the parent's task list.
An issue is unblocked only when every blocker is closed. After a blocker
closes, `pr-land` marks an approved, now-unblocked sub-issue `ready-for-agent`
when the candidate is OPEN and its only status label is `needs-triage`; manual
closeout does the same. Approval is the parent body's `Approved:` line (see
[Triage labels](triage-labels.md)).

Before starting a `ready-for-agent` issue, check its open blockers. Skip a
blocked issue. If a blocker appears during work, pause and remove
`in-progress` until the blocker closes.

## Pull requests as a triage surface

PRs as a request surface: no.

## Skill instructions

“Publish to the issue tracker” means create a GitHub issue.
“Fetch the relevant ticket” means read its GitHub issue.
