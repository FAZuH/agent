# Review and verify flow

When `zubot-jr` or the fallback caller runs `review` and `verify`, and how the
single verdict follows.

```mermaid
flowchart TD
  start([claimant takes review task]) --> read["read workspace review.md,<br/>verify.md, earlier PR verdicts,<br/>and the repo's review memory where mapped (read-only)"]
  read --> round{"earlier verdict on the PR?"}
  round -->|no - first round| reviewOnly["spawn review alone"]
  round -->|yes - re-review| skipRR{"verify.md says skip,<br/>no tool?"}
  skipRR -->|yes| reviewOnly2["spawn review only"]
  reviewOnly2 --> skipped["verification skipped<br/>NOT VERIFIED, no tool"]
  skipped --> verdict
  skipRR -->|no| blocked{"last verify BLOCKED,<br/>reason unchanged?"}
  blocked -->|yes| carry["spawn review alone<br/>carry BLOCKED over, no PASS, say so"]
  carry --> verdict
  blocked -->|no| parallel["spawn review and verify<br/>in parallel"]
  parallel --> outcome{"verify outcome"}
  reviewOnly --> mustfix{"review has must-fix?"}
  mustfix -->|yes| noVerify["post REQUEST_CHANGES<br/>no verify, say verify was not run"]
  noVerify --> verdict
  mustfix -->|no| firstSkip{"verify.md says skip,<br/>no tool?"}
  firstSkip -->|yes| skipped
  firstSkip -->|no| runVerify["spawn verify"]
  runVerify --> outcome
  outcome -->|PASS| verdict
  outcome -->|FAIL| verdict
  outcome -->|BLOCKED| verdict
  outcome -->|no tool| skipped
  verdict["single verdict<br/>APPROVE - no must-fix and PASS or skipped no tool<br/>REQUEST_CHANGES - must-fix or FAIL<br/>COMMENT - BLOCKED or tool fix pending"] --> done([post as ZuBot Jr])
  done --> write["zubot-jr: 0-3 own-words lessons<br/>to the reviewed repo's store where mapped<br/>(fallback: review posts, no writer)"]
```
