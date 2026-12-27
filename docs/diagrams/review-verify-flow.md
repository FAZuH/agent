# Review and verify flow

When `zubot-jr` or the fallback caller spawns one new `review` subagent for a PR
round, and how the single verdict follows.

```mermaid
flowchart TD
  start([claimant takes review task]) --> read["read workspace review.md,<br/>verify.md, earlier PR verdicts/findings,<br/>and the repo's review memory<br/>where mapped (read-only)"]
  read --> spawn["spawn ONE NEW review subagent<br/>for this round (first round or re-review;<br/>never resume an old reviewer)"]
  spawn --> readFirst["review reads diff/code first<br/>(no verification before must-fix decision)"]
  readFirst --> mustfix{"must-fix?"}
  mustfix -->|yes| noVerify["return REQUEST_CHANGES<br/>verification not run (say so)"]
  mustfix -->|no| skip{"workspace verify.md says skip,<br/>no tool?"}
  skip -->|yes| skipped["verification skipped<br/>NOT VERIFIED, no tool"]
  skip -->|no| carry{"re-review with prior BLOCKED,<br/>reason unchanged?"}
  carry -->|yes| carried["carry BLOCKED over,<br/>no rerun, never PASS"]
  carry -->|no| runVerify["run default branch's<br/>.opencode/skills/verify-&lt;app&gt;<br/>on PR head, detached worktree,<br/>touched features only"]
  runVerify --> outcome{"verify outcome"}
  outcome -->|PASS| verdict
  outcome -->|FAIL| verdict
  outcome -->|BLOCKED| verdict
  outcome -->|no tool| skipped
  skipped --> verdict
  carried --> verdict
  noVerify --> verdict
  verdict["one combined verdict/findings<br/>APPROVE - no must-fix and PASS or skipped no tool<br/>REQUEST_CHANGES - must-fix or FAIL<br/>COMMENT - BLOCKED or tool fix pending or carried over"]
  verdict --> post{"normal path?"}
  post -->|zubot-jr| normal["zubot-jr posts as ZuBot Jr"]
  post -->|fallback| fallback["review posts as ZuBot Jr"]
  normal --> lessons["zubot-jr: 0-3 own-words lessons<br/>to reviewed repo's store where mapped<br/>(fallback: review posts, no writer)"]
  lessons --> done([on-Board: complete task with verdict and link<br/>off-Board: verdict posted only])
  fallback --> done
```
