---
name: verify-change
description: >-
  Prove a change works by trying the real thing before calling it done.
  Triggers: verify this, prove it works, verification-only checks, local
  stops, debugging, or a reviewer's PR-head verification lane.
---

# Verify change

Tests and lint are the floor, not proof. Try the change itself. For a code PR,
the repo's `review` subagent runs the PR-head verification as part of its one
review-and-verify pass; authors do not run a separate pre-PR verify-change.
Implementers still run their own tests and repo checks. Use verify-change
directly for a local stop (no PR), verification asked outside a PR, or
debugging. Other agents spawn `review` for these lanes; `review` applies them
itself and never spawns itself (each PR gets a fresh `review` subagent, reused
by the repo's review session for later rounds of that same PR; a new one only
for a new PR, an unusable recorded one, or work it wrote).

1. Pick the closest way to exercise it:
   - PR-head verification: the repo's review session sends the round to the
     PR's `review` subagent; it reads the diff and code and runs the repo's
     `.agents/skills/verify-<app>` tool from the default branch on the PR
     head, touched features only, in the same pass, and returns the result
     with its review findings (`PASS | FAIL | BLOCKED` with evidence).
     When `.scratch/review/verify.md` says
     skip (`no tool: skip verification`) or the default branch has no
     `verify-<app>` tool, record PR-head verification as skipped (`NOT
     VERIFIED`) and never claim a pass.
   - verification-only checks (tests/lint/typecheck/commands): the caller spawns
     `review`; it runs the requested checks without edits.
   - the repo has a `verify-<app>` skill: use it for the change you are
     verifying (for a PR head, `review` runs main's copy as above)
   - a rule that must hold for any input, or ordering and concurrency: @tear
   - UI or plugin panel: @opencode-plugin-gui-verify or @rune-ui-verify
   - otherwise: run it
2. Use throwaway data: point config, data and state dirs at a `mktemp -d`
   folder. Never the real store. Never kill servers by process name.
3. Show the commands and their output. No output, not done. Say what you did
   not check.

`review` also owns verify-tool gaps: only `.agents/skills/verify-*` editable on
its own branch from the default branch, never the PR head; a small gap is a note
in the verdict, not a block; `BLOCKED` only when the gap stops checking a touched
feature.
