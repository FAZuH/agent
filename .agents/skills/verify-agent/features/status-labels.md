# Status labels

One shared set of eight GitHub status labels across active repos. `scripts/status-labels` owns the names, descriptions, and colors; `gh-agent` imports them and enforces the issue state machine.

## Sub-features

- `status-labels-list`: `scripts/status-labels list [--json]` and `gh-agent labels list` print the canonical labels.
- `status-labels-sync`: `gh-agent labels sync [--dry-run] [repo...]` (or the `scripts/status-labels sync` CLI) creates or updates only the eight shared labels in each repo, leaves other labels alone, skips archived repos, and keeps going after a per-repo failure. `--dry-run` reads labels but writes nothing.
- `gh-agent-status`: `gh-agent issue create --state` requires exactly one of seven non-`in-progress` states (no default; never adds `needs-triage` implicitly); `gh-agent issue status set` replaces all eight status labels in one full-array API write and verifies the readback; `gh-agent issue status validate <n>...` and `normalize <n>...` repair `no_state`, `multiple_state`, and `state_on_closed`; `gh-agent issue open <n>` sets the state in the same issue update. Status labels are refused in `--label`/`--add-label`/`--remove-label`.
- `claim-release`: agent-side skills claim with `gh-agent issue claim <n>` after claiming the Board task (`ready-for-agent` -> `in-progress`), release with `gh-agent issue release <n>` (`in-progress` -> `ready-for-agent`; `--to ready-for-human` hands off); `renew` changes no label, `complete` leaves labels to merge and closeout, and the Board server never writes GitHub. Board keeps an active task for `ready-for-agent` or `in-progress`; zero or multiple state labels leave the task unchanged.
- `pr-merge-cleanup`: after a merge, `gh-agent pr merge` (compatibility alias `scripts/pr-land` during migration) removes all shared status labels from linked issues in `CLOSED` state, leaves type/scope labels alone, and replaces labels with `ready-for-agent` (plus non-state labels) on open approved sub-issues that the closed ones unblocked only when their only status label is `needs-triage`; unlabeled, other-status, already-ready, or blocked sub-issues are skipped. `gh-agent issue close <n>` and `gh-agent issue closeout <n> --resolved` do the same on close; `gh-agent issue approvals sync --parent <n>` reruns the release. Cleanup is best-effort and branch deletion still runs.
- `pr-markers`: `gh-agent pr hold <n>`/`--clear` toggles `ready-for-human` on a PR (a hold, not an issue state); `gh-agent pr allow <n>`/`--revoke` toggles `ready-for-agent` on someone else's PR; `pr create` adds the hold when a linked issue is `needs-design`.
- `compatibility-aliases`: `scripts/issue-create`, `scripts/pr-land`, `scripts/github-bot-review`, and `scripts/pr-watch` remain aliases over `gh-agent` during migration and retire after the deprecation window.

## How to get to it (user POV)

- Run `python3 scripts/status-labels list`, `gh-agent labels list`, or
  `gh-agent labels sync --dry-run <owner/repo>...`.

## Driving it with control-agent

No server: `control-agent` is not used.

```sh
./dev.sh ci
python3 scripts/status-labels-test.py
python3 scripts/issue-create-test.py
python3 scripts/gh-agent-test.py
python3 scripts/gh-agent-model-test.py
python3 scripts/pr-land-test.py
python3 scripts/pr-watch-test.py
python3 scripts/github-bot-review-test.py
python3 scripts/status-labels list --json
python3 scripts/status-labels sync --dry-run FAZuH/agent
```

Pass: the tests exit 0, `list --json` matches `STATUS_LABELS`, and the dry run
reports no failure.

## Gotchas

- `scripts/status-labels` is the source of truth; `status-labels-test.py`
  asserts that the table in `docs/agents/triage-labels.md` matches it.
- A status-label model change also touches every repo's copy of
  `docs/agents/triage-labels.md`; the follow-up list has the full set (for the
  #304 sweep, FAZuH/agent#312), while
  `gh search code "ready-for-human" --owner FAZuH` finds only some.
- `sync` returns 1 when any repo fails (including a missing `gh`) and 2 for bad
  usage. Archived repos are skipped without failing the run.
- `scripts/status-labels`, `scripts/gh-agent`, and the compatibility aliases
  load `scripts/status-labels` as a sibling; keep them together on flat deploy.
  Missing status labels are refused with a pointer to
  `gh-agent labels sync <repo>`.
- `gh-agent pr merge` cleans only issues in `CLOSED` state from
  `closingIssuesReferences`; open linked issues keep their labels. Read/edit
  failures are reported and do not skip branch deletion.
- `gh label list` defaults to 30 labels sorted by creation date; existence
  checks need `--limit 1000` (or `--search <label> --limit 1000`).
- `gh issue view --json blocking,blockedBy,parent` nodes carry `number`,
  `state`, `url` (and `id`/`title`), with no `repository`, so `gh-agent` and
  `pr-land` parse the repo from the URL; `parent` carries `url` too.
- The issue lifecycle diagram lives at `docs/diagrams/issue-lifecycle.mmd`
  with its rendered PNG, linked from `docs/agents/triage-labels.md`.
  `scripts/gh-agent` holds the transition table; `gh-agent-model-test.py`
  checks its internal edges, not the docs diagram, so update the diagram with
  any table change.
- `gh-deploy` sets labels and app access only; it does not create or manage
  branch rulesets or branch protection.
- A closeout or approvals implementation marks ready only issues whose parent
  matches (repo and number), and releases only open approved sub-issues whose
  only status label is `needs-triage` with all blockers closed: it replaces
  their labels with `ready-for-agent` plus any non-state labels in one write,
  and skips unlabeled, other-status, already-ready, or blocked sub-issues,
  matching `docs/agents/triage-labels.md`, `scripts/pr-land`, and `gh-agent`
  (`issue closeout`, `issue close`, `issue approvals sync`).
- `gh-agent pr merge` (alias `pr-land`) requires a ZuBot Jr approval at the
  head commit, no `ready-for-human` hold, and every existing check passed. A PR
  with no rollup checks and no suite check runs passes and prints the no-checks
  note on stderr for merge and `--check`; failed or pending checks, and an
  Actions suite that never started (0 check runs with a failing or pending
  result), still refuse, while a skipped or neutral 0-run suite passes.
- GitHub `GET repos/{repo}/pulls/{n}` carries both `user` (the PR author) and
  `merged_by` (who merged). Merge verification must read `merged_by`; fakes
  need `user` too so a regression to reading `user` fails.
- The `pr-watch` compatibility alias exits 4 on a failed `gh` call; the
  pre-alias script exited 2.
