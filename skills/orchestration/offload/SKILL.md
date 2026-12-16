---
name: offload
description: >-
  Run builds, checks, or agent batches on a remote machine over ssh when local
  work would OOM or saturate. Covers bootstrap, tree sync, detached tmux runs,
  batch launches, result retrieval. Triggers: build or test remotely, offload.
---

# offload

Run builds, checks, or agents on a remote host over ssh. The local tree is the
single writer for commits; the remote never commits.

## Memory (`.opencode/offload.md`, gitignored)

Read it first when it exists; never assume remote paths from the local layout.
First run confirms `remote_host` and `remote_root` with the user, probes ssh
BatchMode, seeds `remote_root`, sets `safe.directory` and a git identity there,
then writes the memory file and gitignores it. It carries:

- `remote_host`, `remote_root`
- check command from `check_source` (AGENTS.md → dev.sh/Makefile →
  Cargo.toml/package.json/pyproject.toml), `check_override` only when the
  remote genuinely differs; the check must match CI exactly
- `excludes`: `.git`, `target`, `node_modules/`, `.scratch/`, plus per-repo
- `toolchain_notes`, `last_verified`

## Sync push

`rsync -a --delete <excludes> "$LOCAL_ROOT/" <host>:"$REMOTE_ROOT/"` (add
`--no-o --no-g` when the remote ssh user differs from the local uid).

Exclude `.git` and `target` with NO trailing slash. `.git/` matches
directories only: a worktree's `.git` is a file, and the pointer would
overwrite the remote repo's real `.git`. A symlinked `target/` slips past
`target/` the same way and lands broken on the remote.

## Remote runs

Detached tmux, so an ssh drop kills a connection, not the check:
`ssh <host> 'tmux new-session -d -s <name> "cd $REMOTE_ROOT && { <check>; } > <log> 2>&1"'`
Done when `tmux has-session -t <name>` fails; read the log.

Agent batch: copy a brief and a runner to the remote, launch detached the same
way; the runner execs `opencode run --auto --standalone "$(cat <brief>)"`.
`--standalone` sessions are private; without it they run through the remote
user's service. Sessions are per-user. No `gh` on the remote: embed ticket
text in the brief. Monitor with `tmux attach` (Ctrl-b d) or `tail -f` the log.

## Pull-back

Stage in a detached worktree, inspect, then adopt: `git worktree add --detach
/tmp/opencode/pullback-<branch> <branch>`, rsync the remote tree onto it
(same excludes), check `git status`/diff there, adopt the reviewed diff,
remove the worktree.

Never rsync onto the live tree without approval; state what would be
overwritten before asking. While a remote batch owns the branch, edit
nothing locally. Commits are made locally after review, never on the remote.
