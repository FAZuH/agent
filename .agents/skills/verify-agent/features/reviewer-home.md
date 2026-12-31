# Reviewer home

A repo's review session runs in its own reviewer worktree of the repo.

## Sub-features

- `create`: `reviewer-home <project dir>` creates or updates the reviewer
  worktree, config, review files, and exclude entries.
- `load`: `.scratch/review/*.md` loads as instructions in the worktree, after
  compaction, and in the `review` subagent, and merges with a tracked
  `.opencode/opencode.json`.

## Driving it

```sh
python3 scripts/reviewer-home-test.py
python3 scripts/reviewer-home-load-test.py
```

The first runs temp repos without a server. The second starts an isolated
OpenCode server through `scripts/isolated-service` and `scripts/fake-provider`
against a temp reviewer worktree, links this checkout's agents, checks
`context/raw`, compacts the session, and creates a `review` child session. It
skips when `opencode`, `git`, or `jq`/`curl`/`ss` are missing.

## Gotchas

- `.git/info/exclude` from a linked worktree resolves to the repo's common git
  dir, so the entries are shared by all its worktrees.
- Relative `instructions` entries in root `opencode.jsonc` and a tracked
  `.opencode/opencode.json` both resolve from the project root and merge.
- A fresh server loads project config lazily on the first location API call;
  poll `/api/agent` or `/api/config` before reading `context/raw`, or an early
  session can look instruction-free.
- A local-file submodule test needs `protocol.file.allow=always` in the global
  git config; repo-local config does not allow the submodule clone.
- `.scratch/review/` and `opencode.jsonc` stay ignored and untracked, so
  `git status --porcelain` stays clean for the reviewer's prepare step.
- CI's `python-tests` job runs `scripts/reviewer-home-load-test.py` without an
  `opencode` binary, so the load tests skip there; run them locally where
  `opencode` is installed.
