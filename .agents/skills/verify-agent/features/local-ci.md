# Local CI and scheduled CI

The repo runs checks locally with `./dev.sh ci`; PRs have no PR checks.

## Sub-features

- `local-ci`: `./dev.sh ci` runs every check part (`ci-plugin`, `ci-rune`,
  `ci-python`, `ci-shellcheck`, `ci-isolated`, `ci-sync`, `ci-skill-graph`)
  with the same commands as the GitHub workflow jobs.
- `scheduled-ci`: `.github/workflows/ci-scheduled.yml` runs hourly on `main`,
  skips when the head matches the last successful or failed run (cancelled,
  timed-out, and startup-failure runs are ignored), and calls `ci.yml` (which
  still serves `workflow_call` for release).

## How to get to it (user POV)

- Run `./dev.sh ci` in the checkout; reviewers run it on the PR head as the
  green-CI evidence.

## Driving it

```sh
./dev.sh ci
```

Pass: exit 0 and every part passes. Run it on the PR head, not the base.

## Gotchas

- A PR has no checks under scheduled-only CI; an empty check list is never CI
  green. When a PR has no rollup checks and no suite check runs, `pr-land`
  passes it and prints `pr-land: no PR checks on <sha7>; scheduled-only CI
  requires local CI evidence in the review` on stderr for merge and `--check`.
  Failed or pending checks, and an Actions suite that never started (0 check
  runs with a failing or pending result), still refuse; a skipped or neutral
  0-run suite passes.
- The scheduled `check` job compares `main` with the last completed successful
  or failed run; cancelled, timed-out, and startup-failure runs are ignored, so
  a failed run on `main`'s head makes later hourly runs skip until a new
  commit while `workflow_dispatch` retries. The `CI_SCHEDULED_LAST_SHA` repo
  variable only pins the last SHA when `ACT=true`.
- `docs/dev/release.md` may still describe PR CI runs and the generated-only
  fast path until the release template sync lands.
