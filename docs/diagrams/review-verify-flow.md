# Review and verify flow

On every stack, `zubot-jr` claims the Board review task in channel `review`,
gives each PR a fresh `review` subagent, and reuses that session for later
rounds of the same PR (a new one only for a new PR, an unusable recorded one, or
work it wrote). The reviewer returns one verdict; `zubot-jr` always posts it as
ZuBot Jr. Look for the Board's auto-created review task and wait briefly; only
if none appears, the author creates one unowned in channel `review` (do not set
`for`) with the repo, PR URL, and full head commit, then waits; `zubot-jr`
follows and claims channel `review`; an author never spawns a reviewer.

```mermaid
flowchart TD
  start([review round starts]) --> read["zubot-jr reads workspace review.md,<br/>verify.md, earlier PR verdicts/findings,<br/>and the repo's verify feature map<br/>from the default branch"]
  read --> spawn["give the PR a fresh review subagent<br/>(later rounds reuse its session id;<br/>new only for a new PR, unusable one,<br/>or work it wrote)"]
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
  verdict["one combined verdict/findings +<br/>lessons and feature-map mismatches<br/>APPROVE - no must-fix and PASS or skipped no tool<br/>REQUEST_CHANGES - must-fix or FAIL<br/>COMMENT - BLOCKED or tool fix pending or carried over"]
  verdict --> post["zubot-jr posts the single verdict<br/>as ZuBot Jr (review never posts)"]
  post --> record["zubot-jr records lessons/mismatches<br/>in the feature map Gotchas via small<br/>batched PRs reviewed by a fresh<br/>review subagent (no direct push, no lock tool)"]
  record --> done([complete the Board task with verdict and link])
```
