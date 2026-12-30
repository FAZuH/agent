# checker (`fazuh.checker`)

Scoped, reusable reviewer/verifier sessions for the lead session. The plugin
looks up `repo#pr` with `gh`, runs one review round to completion on a forked,
primed `review` session, parses its verdict, and posts one verdict as the bot
reviewer only when the PR head has not moved. It never merges, pushes, labels
or edits the PR.

The base session for each scope is created once in the project checkout
directory with agent `review`, primed with a stable prompt (role, scope paths,
review rules and verdict contract), and reused. When a lead session calls
`check_pr`, the base is created as a child of that lead (`parentID`), so it is a
subagent rather than a top-level session; a base is owned by the first lead
that created it, and an old top-level base is migrated under the next lead that
uses it (a failed old-session removal keeps the old base and fails the round as
`base-failed`). Because `location` is ignored when `parentID` is set, a base
inherits the lead's location; a created base whose actual directory differs
from the project directory is removed and fails the round clearly instead of
being stored. Each PR gets one fork of that base (created over the HTTP fork
API, with a CLI fallback) and later rounds re-prompt that same fork. The v2.7.0
host has no way to parent a fork: `POST /api/session/{id}/fork` has no
`parentID` field (fork bodies carry only a boundary selector) and `PATCH
/api/session/{id}` has none either. The host stores every fork with
`parent_id: null` and links it to the base through `fork.sessionID`, so fork
sessions are top-level by host design; the sandbox proof records this. The
server's `session.forked` event `parentID` names the fork source, not the new
session's parent.
A detached worktree is created per round for commands using the worktree
skill's `review-worktree.sh`; a per-PR round lock allows one round at a time
and every ledger read-modify-write is serialized by a per-ledger lock. PR text
is fenced and treated as data, never instructions.

## Tools

- **`check_pr(pr, reviewer)`** — synchronous: awaits one review round and returns
  JSON (`ok`, `roundState`, `reviewer`, `verdict`, `verification`, `link`,
  `outOfScope`, `base`, `fork`, `warnings`). `pr` is `owner/repo#number` or a
  numeric PR in the current repo. `reviewer` is a scope name from the scopes
  file or `general`. PR metadata uses `gh pr view` supported fields;
  `author_association` comes from the REST pull object and inline review
  comments are merged into the earlier findings list. Refuses PRs the agents
  rule does not allow (only maintainer opened, or `ready-for-agent` added
  after the latest commit).
  Round states: `reviewed`, `head-moved`, `head-check-failed`, `unparsed`,
  `post-failed`, `locked`, `refused`, `not-open`, `prompt-failed`,
  `fork-failed`, `base-failed`, `worktree-failed`, `error`. A PR with no fork
  session, or a fork left by a failed round with no recorded verdict yet, may
  be re-run with a different reviewer: the old fork session is removed and the
  fork is rebuilt from the new reviewer's base. Once the fork has a verdict,
  the reviewer is fixed until the fork is closed. Unexpected failures after
  locking record `state: "error"` and `lastRound` on the fork and release the
  lock.
- **`checker_list()`** — read-only JSON: reviewers/scopes, base sizes, parent
  ids and last used times, open forks (state, lock, `pendingCleanup`), and
  unmatched paths from the ledger annotated with the scopes that now match
  them. Sweeps merged/closed PRs first and retries worktree and fork-session
  cleanup for forks left in `cleanup-pending`.
- **`checker_scope_add(name, paths)`** — adds or replaces a scope in
  `.opencode/checker/scopes.json` (name -> repo-relative path globs). Validates
  name and globs; creates `.opencode/checker/`. The lead commits the edit
  through a normal PR.
- **`checker_retire(name)`** — drops the base session and ledger entry for a
  scope (or `general`) from every repo ledger of this project; rebuilt on next
  use. Refuses while a review round is running for that scope. If removing a
  base cascades to its forked sessions in the host, retire clears those forks'
  `sessionID`/lock and marks them `active`, so the next round forks again from
  the rebuilt base; otherwise forks survive. Returns `removedBases`, `forksReset`
  and warnings.
- **`checker_close(pr)`** — for a merged or closed PR only (`MERGED`/`CLOSED`;
  an unknown state is an error). Removes the worktree, then the fork session;
  merged then appends a short fenced PR summary to the base with
  `synthetic({resume:false})`; closed unmerged has no summary. If worktree
  removal, fork-session removal, or the merged summary append fails, the fork
  stays with state `cleanup-pending` and `pendingCleanup` (no summary yet); a
  later `checker_list`/`check_pr` sweep retries cleanup and appends the summary
  once cleanup succeeds. Refuses while the PR is open or a round is running.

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
    "maxBaseBytes": 400000,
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
  `provider/model#variant` passed to base session create; omitted uses the
  agent/session default.
- `settings.maxBaseBytes`: base context size limit (JSON byte length); a base
  over it is compacted after a round and its ledger size updated.
- `settings.dryRun`: when true, no review is posted; the intended
  `github-bot-review` argv and body are written to the ledger and a body file
  under the checker state dir. `OPENCODE_CHECKER_DRY_RUN=1` enables the same.
  Real posts call `scripts/github-bot-review <owner/repo> <pr> --commit <sha>
  --event E --body-file F` as the bot reviewer, never plain `gh`.

## Ledger and state

Local, not committed, under
`${XDG_STATE_HOME:-~/.local/state}/opencode/checker` (override with
`OPENCODE_CHECKER_STATE_HOME`). Files are keyed by project directory and repo:

- `ledgers/<project>-<owner__repo>.json`: bases per scope (`sessionID`,
  `parentID`, `directory`, `model`, scope signature, size, last used,
  primed/compacted times), forks per PR (`sessionID`, base scope, head,
  worktree, size, last used, state, lock, last verdict, last round,
  `pendingCleanup`), unmatched paths, recent verdict records.
- `locks/...lock`: atomic per-PR round lock (stale after 2 hours); the lock is
  also recorded in the fork entry. Stale takeover is guarded by a `.takeover`
  mkdir so waiters cannot both remove a recreated lock.
- `ledger-locks/...lock`: per-project/repo directory lock serializing every
  ledger read-modify-write (`writeLedger`, `mutateLedger`, round lock acquire
  and release), including operations for different PRs. Stale takeover is
  guarded the same way.
- `dry-run/` bodies and `tmp/` review bodies (mode 0600; tmp removed after use).
- A corrupt or unreadable ledger is moved aside to `<file>.corrupt-<time>` and
  reported as a warning instead of being silently overwritten.

Merged/closed forks are swept on later `check_pr`/`checker_list` calls and
`checker_close`.

## Fork helper

`src/fork.ts` discovers the server in this order. If `VERIFY_AGENT_RUN` is set,
only `$VERIFY_AGENT_RUN/server/service.json` is used and its file password wins;
a missing or invalid sandbox service throws instead of falling through to env or
live service. Otherwise an explicit `OPENCODE_SERVER_URL` plus
`OPENCODE_SERVER_PASSWORD` is used, then the live
`$XDG_STATE_HOME/opencode/service.json`. It sends `POST /api/session/{id}/fork`
with boundary `{"type":"through"}` and Basic auth `opencode:<password>`; when
HTTP fails it falls back to `opencode2 api [--server URL] post ...` (then
`opencode`) with `--data '{"boundary":{"type":"through"}}'`. Forked sessions
must stay in the base directory or the prompt cache breaks. The packed v2.7.0
OpenAPI schema allows `parentID` on session create only (`location` is ignored
when it is set). The fork request body has no `parentID` field
(`additionalProperties: false`, a boundary selector only); the host inserts the
fork row with `parent_id: null` and `fork_session_id` set to the base, so a fork
of a lead-parented base has no `parentID` and is listed top-level.

Prompts fence untrusted PR text with `<<<PR_DATA_OPEN>>>`/`<<<PR_DATA_CLOSE>>>`
markers; `escapePrData` neutralizes injected markers and
`<checker-round>`/`<fork-notice>` tags. The merged-PR summary appends one
sanitized, escaped title line inside that fence instead of the raw title.

## Tests

```sh
bun test plugins/checker
cd plugins && bun run typecheck
```

Sandbox proofs (never a real model, never the live service):

```sh
plugins/checker/test/sandbox-proof.sh /tmp/opencode/checker-sandbox
```

The script starts `scripts/fake-provider` with
`test/fixtures/review-verdict-approve.json`, writes a throwaway config with the
`fixture` provider, launches a verify-agent sandbox (`control-agent launch
--model fixture/fake-model --plugins checker`), runs both proofs, and stops the
sandbox and provider on exit. It writes `fork-proof.json` (lead-parented base,
HTTP fork plus CLI fallback, same directory/model/permissions verified, fork
prompt/wait, fork `parentID`/top-level state, and whether removing the base
session cascaded to the forks) and `sandbox-e2e.json` (one mock round: base
priming, lead `parentID` and listing checks, HTTP fork, worktree stub, dry-run
post, verdict parse). `sandbox-e2e.ts` sets `settings.reviewerModel` to
`fixture/fake-model`; without it the host default model would answer the
primed base prompt, which is a real model, not the fixture.

Fixtures under `test/fixtures/` are sanitized (no real session ids, home paths,
tokens or private names). The sandbox proof observes that deleting a base
session (`DELETE /api/session/{id}`) left both forked sessions readable, so the
current host does not cascade removal; `checker_retire` still resets forks when
a fork lookup reports the session is gone.
