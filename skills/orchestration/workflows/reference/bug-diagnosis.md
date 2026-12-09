# Bug reports / hard bugs

> **Load @following-procedures first**; always follow *Gates* below.

## When to use

Broken, failing, or resisting a quick fix.

Method: poteto `playbooks/bug-fix.md` and @principle-fix-root-causes. Load
@pstack-opencode. Every shipped line traces to runtime evidence.

## State machine

```
START (bug report)
  → DIAGNOSE  playbook steps 1–2: reproduce, then binary-search the cause
  → MAP?      delegate first pass to research-discovery if the codebase is unfamiliar
  → FIX       delegate fix + regression test
  → TEST      delegate running the regression test
  → REVIEW    review as in feature-development
  → FINISH    commit as in feature-development
  → DONE
```

## Steps

| # | State | Owner | Action |
|---|---|---|---|
| 1 | DIAGNOSE | you | Do not guess. Reproduce on the matching surface (one command already red on the bug), then rule out hypotheses until one survives; @why for regression history. Two fixes on one premise failed → @principle-attack-the-premise. |
| 2 | MAP | `research-discovery` | Delegate first pass mapping failing code before diagnosis. |
| 3 | FIX | `implement` | Playbook step 3: smallest change the evidence justifies; crosses a function boundary → @architect first. Failing repro commits before the fix (@tdd when a cheap local test exists). |
| 4 | TEST | `implement` | Playbook step 4: the original repro passes on the same surface, in verification-only mode. |
| 5 | REVIEW / FINISH | `review` / `finish` | As in `feature-development.md`. |

## Dependency graph

- DIAGNOSE gates FIX; MAP informs FIX but does not gate it

## Gates

- MAP only for unfamiliar codebase.
- FIX depends on DIAGNOSE, never MAP.
- Review and commit follow feature-development exactly.
