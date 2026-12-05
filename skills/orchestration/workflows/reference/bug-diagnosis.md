# Bug reports / hard bugs

> **Load @following-procedures first**; always follow *Gates* below.

## When to use

Broken, failing, or resisting a quick fix.

## State machine

```
START (bug report)
  → DIAGNOSE  run @diagnosing-bugs: tight feedback loop first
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
| 1 | DIAGNOSE | you | Do not guess. @diagnosing-bugs: tight loop (one command already red on bug), then fix + regression test. |
| 2 | MAP | `research-discovery` | Delegate first pass mapping failing code before diagnosis. |
| 3 | FIX | `implement` | Delegate fix. |
| 4 | TEST | `implement` | Delegate regression run in verification-only mode. |
| 5 | REVIEW / FINISH | `review` / `finish` | As in `feature-development.md`. |

## Dependency graph

- DIAGNOSE gates FIX; MAP informs FIX but does not gate it

## Gates

- MAP only for unfamiliar codebase.
- FIX depends on DIAGNOSE, never MAP.
- Review and commit follow feature-development exactly.
