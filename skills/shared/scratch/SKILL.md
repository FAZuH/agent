---
name: scratch
description: >-
  Uncommitted notes and plans in `.scratch/<YYYY-MM-DD>_<name>/` in the main
  checkout. Triggers: creating or resuming a scratch workspace.
---

# scratch

Uncommitted notes and plans live in `.scratch/<YYYY-MM-DD>_<name>/` in the
main checkout. The plan goes in `spec.md`; write it there, no template.
Read `spec.md` first when resuming.

Untracked: worktrees cannot see it, and `git clean` deletes it.
Nothing shipped may depend on it.
