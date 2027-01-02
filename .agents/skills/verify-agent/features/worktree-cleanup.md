# Worktree cleanup

Merged local worktrees and branches clean up automatically after a PR merge,
and a named branch or worktree can be cleaned up one at a time.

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
  worktrees. It only ever touches the PR head branch's own worktree and branch;
  any other clean merged worktree in the repo is left alone. Keeps and warns on
  anything else; failures never fail the merge. `--no-worktree-cleanup` opts
  out; `pr-land` inherits the cleanup and flag.
- `worktree cleanup` named target: `gh-agent worktree cleanup <branch|path>
  [--directory DIR] [--apply]` cleans up exactly one target and never sweeps
  other worktrees or branches. There is no `--all`/`--root`, no positional
  repo directory, and no multi-repo scanning; `--directory DIR` selects the
  repo (default: the current checkout). With no target it exits 2 with usage
  naming `<branch|path>` and deletes nothing. Dry-run is the default
  (`--apply` mutates). The target is a local branch name, or a worktree path
  (a branch name matching an existing directory inside a checkout resolves to
  the branch; a subdirectory path resolves to its worktree root only when no
  branch has that name); a value that is both a branch and an exact worktree
  path is a usage error, and an unknown target exits 2.
  It fetches `origin --prune` once for the repo (warns and falls back to local
  refs on failure). A branch target that has a checked-out worktree removes
  that worktree then the branch, with the same guards as the worktree; a branch
  with no worktree removes only the branch. Both prove merged by ancestry of
  `origin/<default>` or a merged PR with matching head sha via `gh pr list`.
  A detached worktree path target is allowed only when it is clean, unused,
  locked/prunable/reviewer-home/cwd guards pass, and its HEAD is saved
  elsewhere: contained in any local branch (`refs/heads/*`) or remote-tracking
  ref (`refs/remotes/*`) in the repo. It then removes only the worktree and
  never deletes a branch. An unsaved detached HEAD is kept with reason
  `detached HEAD not saved elsewhere`; non-target detached worktrees are never
  touched. Guards keep dirty/untracked/submodule-dirty worktrees,
  non-rebuildable ignored files (`.scratch`, `.env`, notes, evals output,
  unknown paths), unmerged branches, protected branches (`main`, `master`,
  `deploy`, repo default), main checkout, current branch, reviewer-home,
  locked/prunable, cwd-containing, and in-use (process cwd or local OpenCode
  session directory) targets with their reason. Dry-run human lines say
  `would remove worktree+branch` / `would remove branch` / `would remove
  worktree`; `--apply` says `removed`; JSON actions stay `remove
  worktree+branch` / `remove branch` / `remove worktree` with status
  `would-remove` in dry-run and `removed` after apply. Removals apply per
  target (worktree then branch); failures exit 4. `--help`/`-h` on `worktree`
  and `worktree cleanup` prints usage and exits 0. JSON data has `repo`,
  `repos`, `items` (one item), `counts`, `dry_run`, `apply`; each item carries
  action, status, reason, path, branch, ignored paths/size.

## Driving it

```sh
python3 scripts/gh-agent-test.py PrMergeLocalCleanup
python3 scripts/gh-agent-worktree-test.py
```

Both run temp git repos and a fake `gh`; the cleanup tests use a local bare
origin rewritten from a GitHub-looking URL so `origin` normalization and
`gh pr list` lookup work without network. `gh-agent-worktree-test.py` covers
the no-target error, named branch and worktree targets, detached saved vs
unsaved HEAD, every refusal reason, `--all`/`--root` rejection, help, and
`pr merge` leaving other worktrees alone.

## Gotchas

- Pr merge cleanup never runs `git fetch`. Its normal proof is the local branch
  tip matching the PR `headRefOid` (`headRefName`, `headRefOid` from the PR
  payload); merge-sha ancestry only works when that commit exists locally, and
  `origin/<default>` ancestry uses existing local refs.
- Named cleanup dry-run still runs `git fetch --prune origin` once for the
  repo; removals and ignored-file deletion happen only with `--apply`. A
  failed fetch warns and falls back to local refs.
- Saved-elsewhere for a detached worktree is deliberately conservative: `git
  for-each-ref --contains <head>` over `refs/heads` and `refs/remotes` after
  the fetch. Tags alone, other detached worktrees, or a merged PR whose head
  cannot be matched without a branch name do not count, so the target is kept.
  Cleaning a detached worktree never deletes a branch.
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
  JSON, timeout, or undecodable output skips the session check with no failure
  rather than guessing.
