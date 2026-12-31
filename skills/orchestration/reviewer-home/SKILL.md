---
name: reviewer-home
description: >-
  Create, move, and retire a repo's reviewer worktree and session: one command
  gives a working reviewer worktree for a repo, then the chief creates or moves
  the review session there and retires it after copying notes out. Triggers:
  reviewer worktree, reviewer-home, set up a repo review session, move or
  retire a reviewer session.
---

# reviewer-home

One repo's review session runs in its own reviewer worktree of the repo, not in
a separate workspace. The command does not create the OpenCode session; the
chief does, on `repo-reviewer`.

## Create

Run the command with the main project dir:

```sh
reviewer-home <project dir>
```

It creates (or updates) `<parent>/<repo>-wt/reviewer-home`, detached at the
latest default branch, with submodules. It writes root `opencode.jsonc` with
`instructions: [".scratch/review/*.md"]`, excludes `opencode.jsonc` and
`.scratch/review/` in the repo's common `.git/info/exclude`, and creates
`.scratch/review/{notes,review,verify}.md`, keeping existing files. The worktree
is detached, so no branch is created or checked out. Rerunning fetches and
updates a clean worktree to the latest default branch and keeps its notes.

Clashes stop before anything is written and list the reasons: an existing path
that is not this repo's worktree, a checked-out branch, a dirty tree, a foreign
or tracked `opencode.jsonc`, or missing `git`. Fix them and rerun.

Then create the session in the worktree on `repo-reviewer`:

```
tools.opencode.session.create({
  directory: "<the worktree path reviewer-home printed>",
  agent: "repo-reviewer",
  title: "review <owner>/<repo>",
  prompt: "Join Agent Board as this repo's review session.",
})
```

Have it call `board_register` with labels `review.role=reviewer` and
`review.repo=<owner>/<repo>` only: a review session is not the repo's owner
and does not register `owner.repos`. Add it to `docs/agents-roster.md`, and
announce the stack's repos in channel `agents` with labels `review.role=chief`
and `review.repos=<comma-separated owner/repo list>` (review routing only).

The reviewer worktree's `.scratch/review/notes.md`, `review.md`, and `verify.md`
load as instructions in the session, after compaction, and in its `review`
subagent.

## Move

Move an existing review session to its reviewer worktree with
`tools.opencode.session.move({ sessionID, directory: "<worktree path>" })`. If
you recreate the worktree, copy its `.scratch/review/notes.md` and pointers to
the new worktree before moving the session. After the move, clear the PR ->
`review` subagent session ids in `notes.md`: those child sessions stay at the
old location, so the next round starts a fresh `review` subagent in the
worktree.

## Retire

Before removing a reviewer worktree, copy its `.scratch/review/notes.md` (and
`review.md`/`verify.md` pointers worth keeping) out to the chief workspace or
the replacement worktree. Then remove it from the main project:

```sh
git -C <project dir> worktree remove <worktree path>
```

Use `--force` only after confirming nothing else there is worth keeping. Retire
the session once the repo has no open review tasks or notes to hand over.
