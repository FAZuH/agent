# Status labels

One shared set of eight GitHub status labels across active repos. `scripts/status-labels` owns the names, descriptions, and colors.

## Sub-features

- `status-labels-list`: prints the canonical labels, or JSON with `--json`.
- `status-labels-sync`: creates or updates only the eight shared labels in each
  given repo, leaves other labels alone, skips archived repos, and keeps going
  after a per-repo failure. `--dry-run` reads labels but writes nothing.
- `issue-create`: `scripts/issue-create` is an alias over `gh-agent issue
  create`; it requires an explicit `--state` (no default; a single status
  `--label` becomes `--state`), never adds `ready-for-agent` implicitly,
  refuses more than one status label (including `planned` with
  `ready-for-agent`), and validates labels against the repo.
- `pr-land-cleanup`: after a merge, `scripts/pr-land` removes all shared status
  labels from linked issues in `CLOSED` state, leaves type/scope labels alone,
  and replaces labels with `ready-for-agent` (plus non-state labels) on open
  approved sub-issues that the closed ones unblocked only when their only
  status label is `needs-triage`; unlabeled, other-status, already-ready, or
  blocked sub-issues are skipped. Cleanup is best-effort and branch deletion
  still runs.
- `claim-release`: agent-side skills set `in-progress` when an issue's Board
  task is claimed and remove it on release, fail, or block; complete leaves
  labels to `pr-land`, and the Board server never writes GitHub.

## How to get to it (user POV)

- Run `python3 scripts/status-labels list`, or
  `python3 scripts/status-labels sync --dry-run <owner/repo>...`.

## Driving it with control-agent

No server: `control-agent` is not used.

```sh
./dev.sh ci-python
python3 scripts/status-labels-test.py
python3 scripts/issue-create-test.py
python3 scripts/gh-agent-test.py
python3 scripts/gh-agent-model-test.py
python3 scripts/pr-land-test.py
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
- `scripts/issue-create`, `scripts/gh-agent`, and `scripts/pr-land` load
  `scripts/status-labels` as a sibling; keep them together on flat deploy.
  Missing status labels are refused with a pointer to
  `gh-agent labels sync <repo>`.
- `pr-land` cleans only issues in `CLOSED` state from
  `closingIssuesReferences`; open linked issues keep their labels. Read/edit
  failures are reported and do not skip branch deletion.
- `gh label list` defaults to 30 labels sorted by creation date; existence
  checks need `--limit 1000` (or `--search <label> --limit 1000`).
- `gh issue view --json blocking,blockedBy,parent` nodes carry `number`,
  `state`, `url` (and `id`/`title`), with no `repository`, so `pr-land` parses
  the repo from the URL; `parent` carries `url` too.
- The issue lifecycle diagram lives in two places: inline in
  `docs/agents/triage-labels.md` and as `docs/diagrams/issue-lifecycle.mmd`
  with its rendered PNG. Keep both in sync, or replace one with a link.
- When a doc adds a ruleset bypass (in gh-deploy, release, or github-bot-mcp),
  check `skills/workflow/gh-deploy/scripts/protect-main` actually writes and
  preserves that bypass actor; a rerun replaces the bypass list.
- A closeout or approvals implementation marks ready only issues whose parent
  matches (repo and number), and releases only open approved sub-issues whose
  only status label is `needs-triage` with all blockers closed: it replaces
  their labels with `ready-for-agent` plus any non-state labels in one write,
  and skips unlabeled, other-status, already-ready, or blocked sub-issues,
  matching `docs/agents/triage-labels.md`, `scripts/pr-land`, and
  `gh-agent issue closeout`.
- `pr-land` requires a ZuBot Jr approval at the head commit and every existing
  check passed. A PR with no rollup checks and no suite check runs passes and
  prints the no-checks note on stderr for merge and `--check`; failed or
  pending checks, and an Actions suite that never started (0 check runs with a
  failing or pending result), still refuse, while a skipped or neutral 0-run
  suite passes.
