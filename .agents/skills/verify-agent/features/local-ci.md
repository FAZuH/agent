# Local CI and scheduled CI

The repo runs checks locally with `./dev.sh ci`; PRs have no PR checks.

## Sub-features

- `local-ci`: `./dev.sh ci` runs every check part (`ci-plugin`, `ci-rune`,
  `ci-python`, `ci-shellcheck`, `ci-isolated`, `ci-sync`, `ci-skill-graph`)
  with the same commands as the GitHub workflow jobs.
- `scheduled-ci`: `.github/workflows/ci-scheduled.yml` is `workflow_dispatch`
  only (no GitHub cron); a server-side checker dispatches it on new commits,
  and it calls `ci.yml` (which still serves `workflow_call` for release).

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
  green. When a PR has no rollup checks and no suite check runs,
  `gh-agent pr merge` (and its `pr-land` compatibility alias) passes it and
  prints a no-checks note on stderr for merge and `--check`. Failed or pending
  checks, and an Actions suite that never started (0 check runs with a failing
  or pending result), still refuse; a skipped or neutral 0-run suite passes.
- A dispatch always runs full CI. The failure notice posts to Discord only on
  the default branch; a missing webhook fails the notify job loudly.
- `docs/dev/release.md` may still describe PR CI runs and the generated-only
  fast path until the release template sync lands.
