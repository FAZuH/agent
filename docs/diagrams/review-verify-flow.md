# Review and verify flow

When `zubot-jr` sends a PR round to its scope's `review` subagent (reusing the
recorded session id; a new one only when no scope matches or the recorded one is
unusable; the fallback caller spawns one), or on a stack with its own review the
lead (the session that opens the PR) runs its own `review` subagent, and how the
single verdict follows.

```mermaid
flowchart TD
  start([review round starts]) --> read["read workspace review.md,<br/>verify.md, earlier PR verdicts/findings,<br/>and the repo's review memory<br/>where mapped (read-only)"]
  read --> spawn["send round to the scope's review subagent<br/>(reuse session id; new only if no scope matches<br/>or old one is unusable; fallback spawns one)"]
  spawn --> readFirst["review reads diff/code first<br/>(no verification before must-fix decision)"]
  readFirst --> mustfix{"must-fix?"}
  mustfix -->|yes| noVerify["return REQUEST_CHANGES<br/>verification not run (say so)"]
  mustfix -->|no| skip{"workspace verify.md says skip,<br/>no tool?"}
  skip -->|yes| skipped["verification skipped<br/>NOT VERIFIED, no tool"]
  skip -->|no| carry{"re-review with prior BLOCKED,<br/>reason unchanged?"}
  carry -->|yes| carried["carry BLOCKED over,<br/>no rerun, never PASS"]
  carry -->|no| runVerify["run default branch's<br/>.opencode/skills/verify-APP<br/>on PR head, detached worktree,<br/>touched features only"]
  runVerify --> outcome{"verify outcome"}
  outcome -->|PASS| verdict
  outcome -->|FAIL| verdict
  outcome -->|BLOCKED| verdict
  outcome -->|no tool| skipped
  skipped --> verdict
  carried --> verdict
  noVerify --> verdict
  verdict["one combined verdict/findings<br/>APPROVE - no must-fix and PASS or skipped no tool<br/>REQUEST_CHANGES - must-fix or FAIL<br/>COMMENT - BLOCKED or tool fix pending or carried over"]
  verdict --> post{"who posts?"}
  post -->|zubot-jr| normal["zubot-jr posts as ZuBot Jr"]
  post -->|fallback| fallback["review posts as ZuBot Jr"]
  post -->|own-review lead| lead["lead posts its review subagent's verdict as ZuBot Jr"]
  normal --> lessons["zubot-jr: 0-3 own-words lessons<br/>to reviewed repo's store where mapped<br/>(fallback: review posts, no writer)"]
  lessons --> done([on-Board: complete task with verdict and link<br/>off-Board or stack with its own review: verdict posted only])
  fallback --> done
  lead --> done
```
