---
name: verify-change
description: >-
  Verify a change before it ships: pick a lane (project verify-<app>
  skill, @tear property/model test, GUI/plugin verification, or an
  isolated /tmp fallback run), drive the real thing with isolated
  data, return evidence. Triggers: "verify this", "prove it works",
  finishing a worktree branch (@worktree calls this), a local stop
  before reporting done, and the @ship-issue/@pr-to-close gates. Repo checks
  alone (@pr-creator preflight) are the floor, not proof.
---

# Verify change

Prove the diff works by driving the real thing. Repo checks (build,
lint, tests) always run — they are the floor, never the proof: one
passing test suite does not satisfy a lane below.

> Always follow *Safety rules* below.

## 1. Pick a lane

State lane and target in one line: `lane=<verify-app|tear|gui|fallback>
target=<what the diff changes>`. First match wins:

1. **verify-app.** The repo has `.opencode/skills/verify-<app>/` →
   load it, run its doctor first, drive only through its helper.
   A `verify-<app>-formal` lane exists → use it when the claim needs
   proof over test cases, not examples.
2. **tear.** The risk is a rule that must hold for every input →
   property test in the project's runner. The risk depends on
   history or overlapping calls → model test, pass 1. Follow @tear:
   run green, plant a bug, replay the token, revert. Stop after
   pass 1 and report; grow only when asked.
3. **gui.** The change touches a UI or plugin panel →
   @opencode-plugin-gui-verify or @rune-ui-verify; new E2E test
   code → @gui-test-guidelines. Evidence is a recording (animation, layout
   shift, flash, reload behaviour) → @contact-sheet on it; its report and
   sheets are the evidence.
4. **fallback.** No lane fits → isolated run (step 2). A playbook
   names a control skill the repo lacks → file a follow-up issue
   to generate `verify-<app>` (`create-verification-skill`); do not
   grow the current change to build it.

Done when: lane and target are named, and the lane's skill is loaded.

## 2. Isolate

Every lane runs isolated. Create one dir per run:

```
mktemp -d /tmp/opencode/<slug>-verify.XXXXXX
```

- `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`,
  `XDG_CACHE_HOME`, and the app's own data-dir env vars point into
  the tmp dir — for the child/helper process only. Unset the real
  ones in the child (the `verify-papercuts` pattern). The real
  store and config are never touched; never drive a default store.
- Rust: `CARGO_TARGET_DIR` inside the tmp dir. Servers bind
  `127.0.0.1:0`, never a fixed port. Pin the clock when the app
  reads one from the environment.
- `HOME` stays put: `gh` and auth keep working.

Done when: every child of the run inherits only tmp-scoped paths.

## 3. Run and report

1. Repo checks per the repo's own commands.
2. Drive the lane against the real app/build from the worktree.
3. Save evidence in `<tmp>/evidence/`: stdout/stderr, exit codes,
   tear tokens, screenshots, contact-sheet artifacts. Summarize it in the report; commit
   nothing from tmp. Remove the tmp dir after reporting, unless
   the user asks to keep it.

Done when: evidence is printed — named checks plus their output
(tear: run count and token replay; gui: screenshots; fallback:
commands and exit codes). No evidence, no "done".

## On failure

A real failure (not the planted bug) goes back to implement: fix,
then re-verify from step 1. At a local stop, report the failure
and file it as a follow-up issue. A planted-bug red followed by a
reverted green is the proof pattern, not a failure.

## Dependency graph

- step1
- step2 -> step1
- step3 -> step2

## Safety rules

- Real data store and config are off-limits: isolation env on every
  child, every lane, no exceptions for "just a quick check".
- Never kill a verification server by process name; stop it by the
  pid/port its helper recorded.
- Sub-skill rules bind: @tear pass-1 stop, `verify-<app>` doctor
  before driving, GUI skills' evidence rules.
- No claim without printed evidence.