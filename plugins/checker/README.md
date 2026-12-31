# checker (`fazuh.checker`)

Scoped, reusable reviewer/verifier sessions for the lead session. The plugin
looks up `repo#pr` with `gh`, runs one review round to completion on a child
`review` session of the calling lead, parses its verdict, and posts one verdict
as the bot reviewer only when the PR head has not moved. It never merges,
pushes, labels or edits the PR.

The first `check_pr` for a PR creates a fresh reviewer child session with
`parentID` set to the calling lead session, agent `review`, and title
`checker reviewer: <repo>#<pr> <reviewer>`; later rounds re-prompt that same
session without creating another child. The host delivers the child's final
message to the lead as a `<background-result kind="subagent">` message, so the
lead gets the verdict and is woken. Because `parentID` is set, the host ignores
`location` and the child inherits the lead's location; a created or existing
reviewer session whose directory differs from the project directory is
removed and the round fails as `session-failed` with a clear error. If the
recorded reviewer session is gone, the next round creates a fresh child. A
reviewer may be switched until the PR has a recorded verdict (the old child is
removed first); after a verdict the reviewer is fixed until the PR is closed.
A detached worktree is created per round for commands using the worktree
skill's `review-worktree.sh`; a per-PR round lock allows one round at a time
and every ledger read-modify-write is serialized by a per-ledger lock. PR text
is fenced and treated as data, never instructions.

## Tools

- **`check_pr(pr, reviewer)`** — synchronous: awaits one review round and returns
  JSON (`ok`, `roundState`, `reviewer`, `verdict`, `verification`, `link`,
  `outOfScope`, `reviewerSession` with `sessionID`/`reused`, `dryRun`, `posted`,
  `warnings`). `pr` is `owner/repo#number` or a numeric PR in the current repo.
  `reviewer` is a scope name from the scopes file or `general`. PR metadata uses
  `gh pr view` supported fields; `author_association` comes from the REST pull
  object and inline review comments are merged into the earlier findings list.
  Refuses PRs the agents rule does not allow (only maintainer opened, or
  `ready-for-agent` added after the latest commit).
  Round states: `reviewed`, `head-moved`, `head-check-failed`, `unparsed`,
  `post-failed`, `locked`, `refused`, `not-open`, `prompt-failed`,
  `session-failed`, `worktree-failed`, `error`. Reviewer session creation,
  lookup, switch, or directory errors fail as `session-failed`. Unexpected
  failures after locking record `state: "error"` and `lastRound` on the review
  entry and release the lock.
- **`checker_list()`** — read-only JSON: reviewers/scopes, per-PR reviewer
  sessions (`reviewer`, `sessionID`, `head`, `worktree`, `size`, `lastUsed`,
  state, lock, `lastVerdict`, `lastRound`, `pendingCleanup`), and unmatched
  paths from the ledger annotated with the scopes that now match them. Sweeps
  merged/closed PRs first and retries worktree and reviewer-session cleanup for
  entries left in `cleanup-pending`.
- **`checker_scope_add(name, paths)`** — adds or replaces a scope in
  `.opencode/checker/scopes.json` (name -> repo-relative path globs). Validates
  name and globs; creates `.opencode/checker/`. The lead commits the edit
  through a normal PR.
- **`checker_close(pr)`** — for a merged or closed PR only (`MERGED`/`CLOSED`;
  an unknown state is an error). Removes the worktree, then the reviewer child
  session, and deletes the ledger entry. If worktree removal or reviewer-session
  removal fails, the entry stays with state `cleanup-pending` and
  `pendingCleanup`; a later `checker_list`/`check_pr` sweep retries cleanup.
  Refuses while the PR is open, in an unknown state, or a round is running.

## Scopes file

`.opencode/checker/scopes.json` in the project checkout (committed by the lead):

```json
{
  "scopes": {
    "docs": ["docs/**", "*.md"],
    "plugins": ["plugins/**"]
  },
  "generalPaths": ["**"],
  "settings": {
    "reviewerModel": "provider/model",
    "dryRun": false
  }
}
```

- `scopes`: scope name (lowercase letters, digits, dashes; `general` reserved)
  to repo-relative path globs (`*` within a segment, `**` across directories,
  `?` one character). Changed files outside the picked scope's paths are
  returned in `outOfScope` and reported in the prompt, not reviewed.
- `generalPaths`: paths the `general` reviewer covers (default `["**"]`).
- `settings.reviewerModel`: optional `provider/model` or
  `provider/model#variant` passed to reviewer child create; omitted uses the
  agent/session default.
- `settings.dryRun`: when true, no review is posted; the intended
  `github-bot-review` argv and body are written to the ledger and a body file
  under the checker state dir. `OPENCODE_CHECKER_DRY_RUN=1` enables the same.
  Real posts call `scripts/github-bot-review <owner/repo> <pr> --commit <sha>
  --event E --body-file F` as the bot reviewer, never plain `gh`.

## Ledger and state

Local, not committed, under
`${XDG_STATE_HOME:-~/.local/state}/opencode/checker` (override with
`OPENCODE_CHECKER_STATE_HOME`). Files are keyed by project directory and repo:

- `ledgers/<project>-<owner__repo>.json`: reviewer sessions per PR (`reviewer`,
  `sessionID`, `head`, `worktree`, `size`, `lastUsed`, scope/head state, lock,
  last verdict, last round, `pendingCleanup`), unmatched paths, recent verdict
  records.
- `locks/...lock`: atomic per-PR round lock (stale after 2 hours); the lock is
  also recorded in the review entry. Stale takeover is guarded by a `.takeover`
  mkdir so waiters cannot both remove a recreated lock.
- `ledger-locks/...lock`: per-project/repo directory lock serializing every
  ledger read-modify-write (`writeLedger`, `mutateLedger`, round lock acquire
  and release), including operations for different PRs. Stale takeover is
  guarded the same way.
- `dry-run/` bodies and `tmp/` review bodies (mode 0600; tmp removed after use).
- A corrupt or unreadable ledger is moved aside to `<file>.corrupt-<time>` and
  reported as a warning instead of being silently overwritten.

Merged/closed PRs are swept on later `check_pr`/`checker_list` calls and
`checker_close`.

Prompts fence untrusted PR text with `<<<PR_DATA_OPEN>>>`/`<<<PR_DATA_CLOSE>>>`
markers; `escapePrData` neutralizes injected markers and `<checker-round>`
tags. Each round is one self-contained prompt with the scope brief, review
rules, verdict contract, fenced PR data and detached worktree instructions.

## Tests

```sh
bun test plugins/checker
cd plugins && bun run typecheck
```

Sandbox proof (fake provider, private server, and one real bot review on a
disposable draft PR closed and deleted after; never a real model or the live
service):

```sh
CHECKER_E2E_REPO=<owner>/<repo> plugins/checker/test/sandbox-proof.sh /tmp/opencode/checker-sandbox
```

`CHECKER_E2E_REPO` is required and names a disposable test repository. The
script starts `scripts/fake-provider` with
`test/fixtures/review-verdict-approve.json`, writes a throwaway config with the
`fixture` provider, launches a verify-agent sandbox (`control-agent launch
--model fixture/fake-model --plugins checker`), runs `test/sandbox-e2e.ts`, and
stops the sandbox and provider on exit. The proof creates a disposable branch
and draft PR in that repository, checks the reviewer child is parented under
the lead and absent from the top-level list, checks its prompt carries the
scope brief and PR data and that its
verdict reaches the lead as a background result, verifies exactly one review
was posted as `zubot-jr[bot]` via `scripts/github-bot-review`, runs a second
dry-run round on the same reviewer session, then closes the PR, deletes the
branch and sweeps the reviewer child and worktree. It writes
`sandbox-e2e.json` under the output directory. Needs `gh`, `git`, `bun` and
`zubot-token`.

Fixtures under `test/fixtures/` are sanitized (no real session ids, home paths,
tokens or private names).
