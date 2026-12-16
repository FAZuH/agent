---
name: verify-change
description: >-
  Prove a change works by trying the real thing before calling it done.
  Triggers: verify this, prove it works, before a PR or reporting done.
---

# Verify change

Tests and lint are the floor, not proof. Try the change itself.

1. Pick the closest way to exercise it:
   - the repo has a `verify-<app>` skill: use it
   - a rule that must hold for any input, or ordering and concurrency: @tear
   - UI or plugin panel: @opencode-plugin-gui-verify or @rune-ui-verify
   - otherwise: run it
2. Use throwaway data: point config, data and state dirs at a `mktemp -d`
   folder. Never the real store. Never kill servers by process name.
3. Show the commands and their output. No output, not done. Say what you did
   not check.