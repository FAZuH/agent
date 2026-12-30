---
name: verify-change
description: >-
  Prove a change works by trying the real thing before calling it done.
  Triggers: verify this, prove it works, before a PR or reporting done.
---

# Verify change

Tests and lint are the floor, not proof. Try the change itself. Other agents
spawn `review` for these lanes; `review` applies them itself and never spawns
itself (each PR round goes to the scope's `review` subagent, reused across
rounds; a new one only when no scope matches or the recorded one is unusable).

Verify-skip flow diagram: [review-verify-flow.md](../../../docs/diagrams/review-verify-flow.md)

1. Pick the closest way to exercise it:
   - PR-head verification: `zubot-jr` sends the round to the scope's `review`
     subagent (the fallback caller spawns one for the round); on a stack with its
     own review, the lead (the session that opens the PR) runs its own `review`
     subagent; it reads the diff first, stops on a must-fix, otherwise runs the
     repo's `.opencode/skills/verify-<app>` tool from the default branch on the
     PR head, touched features only, and returns `PASS | FAIL | BLOCKED` with
     evidence.
     When the workspace `verify.md` says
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

`review` also owns verify-tool gaps: only `.opencode/skills/verify-*` editable on
its own branch from the default branch, never the PR head; a small gap is a note
in the verdict, not a block; `BLOCKED` only when the gap stops checking a touched
feature.
