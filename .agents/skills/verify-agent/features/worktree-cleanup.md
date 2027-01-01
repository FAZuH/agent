# Worktree cleanup

Merged local worktrees and branches clean up automatically after a PR merge,
with a one-shot sweep for leftovers.

## Sub-features

- `pr merge` local cleanup: after a confirmed merge, `gh-agent pr merge`
  removes the PR head branch's local worktree and branch when run inside a
  checkout whose `origin` matches the PR repo. It proves merged by PR head sha
  match (the normal proof), locally present merge-commit ancestry, or local
  `origin/<default>` ancestry; checks worktree cleanliness, initialized
  submodules (uninitialized submodules do not count as dirty), and ignored
  files recursively in the worktree and initialized submodules against the
  rebuildable allowlist (`__pycache__`, `node_modules`, `.pytest_cache`,
  `.mypy_cache`, `.ruff_cache`); keeps worktrees in use (a readable
  `/proc/<pid>/cwd` inside it, or a local OpenCode session directory inside
  it); protects `main`, `master`, `deploy`, repo default, current
  branch, other worktrees, detached/`reviewer-home`, locked, and cwd-containing
  worktrees. Keeps and warns on anything else; failures never fail the merge.
  `--no-worktree-cleanup` opts out; `pr-land` inherits the cleanup and flag.
- `worktree cleanup` sweep: dry-run by default (`--apply` mutates) over the
  current checkout, `--directory DIR` (or positional), or `--all --root DIR`
  (default `~/Projects`). Fetches `origin --prune` once per repo (warns and
  falls back to local refs on failure), proves merged by ancestry of
  `origin/<default>` or a merged PR with matching head sha via `gh pr list`,
  applies the same in-use keeps (process cwd or local OpenCode session
  directory inside the worktree) as `pr merge`, reports unregistered `*-wt`
  leftover dirs as kept, and applies removals per item (worktree then branch),
  continuing past failures with exit 4. Dry-run human lines say `would remove
  worktree+branch` / `would remove branch`; `--apply` says `removed`; JSON
  actions stay `remove worktree+branch` / `remove branch` with status
  `would-remove` in dry-run and `removed` after apply. `--help`/`-h` on
  `worktree` and `worktree cleanup` prints usage and exits 0. JSON data
  has `repos`, `items`, `counts`, `dry_run`, `apply`; each item carries action,
  status, reason, ignored paths/size.

## Driving it

```sh
python3 scripts/gh-agent-test.py PrMergeLocalCleanup
python3 scripts/gh-agent-worktree-test.py
```

Both run temp git repos and a fake `gh`; the sweep tests use a local bare
origin rewritten from a GitHub-looking URL so `origin` normalization and
`gh pr list` lookup work without network.

## Gotchas

- Pr merge cleanup never runs `git fetch`. Its normal proof is the local branch
  tip matching the PR `headRefOid` (`headRefName`, `headRefOid` from the PR
  payload); merge-sha ancestry only works when that commit exists locally, and
  `origin/<default>` ancestry uses existing local refs.
- Sweep dry-run still runs `git fetch --prune origin` once per repo; removals
  and ignored-file deletion happen only with `--apply`.
- Ignored entries are checked component-wise: an entry is rebuildable only if a
  path component is one of the small cache allowlist; `.scratch/`, `.env`,
  notes, evals output, and unknown paths keep the worktree. The same allowlist
  check runs recursively inside every initialized submodule and reports paths
  prefixed with the submodule path; uninitialized submodules (`-` in
  `git submodule status`) are skipped, not treated as dirty.
- Existing gh-agent tests run from the real checkout with fake repo `o/r`;
  origin normalization makes them skip local cleanup, and new tests must stay
  in temp repos under tempfile directories.
- A local file submodule test needs `protocol.file.allow=always`; pass
  `git -c protocol.file.allow=always submodule ...` in setup.
- In-use process detection scans readable `/proc/<pid>/cwd` links; processes of
  other users or a system without `/proc` are invisible. The reason names the
  pid(s) (`in use by process <pid>` / `in use by processes <pids>`).
- In-use session detection runs `opencode session list --format json
  --max-count 10000` from the repo root with a 5-second timeout and keeps a
  worktree when a listed top-level session has its `directory` inside it; the
  reason names the session id (`in use by session <id>`). It only sees
  sessions the local CLI lists for the project (not child sessions whose
  top-level session is elsewhere), and a missing binary, non-zero exit, bad
  JSON, or timeout skips the session check with no failure rather than guessing.
