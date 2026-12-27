# Review and verify flow

When `zubot-jr` runs `verify` or skips it, and how the verdict follows.

```mermaid
stateDiagram-v2
    [*] --> ReadWorkspace: zubot-jr claims review task

    state "Read workspace review.md + verify.md" as ReadWorkspace
    state "verify.md says: no tool: skip verification" as VerifyMdSkip
    state "verify.md absent / ambiguous / has a tool" as SpawnBoth

    ReadWorkspace --> VerifyMdSkip: marker present
    ReadWorkspace --> SpawnBoth: no marker

    VerifyMdSkip --> ReviewOnly: spawn review only
    ReviewOnly --> Skipped: verification skipped (no tool)

    SpawnBoth --> VerifyRun: spawn review + verify in parallel
    VerifyRun --> Pass: PASS
    VerifyRun --> Fail: FAIL
    VerifyRun --> Blocked: BLOCKED (tool exists, fails or cannot run)
    VerifyRun --> NoTool: NOT VERIFIED (no verify-#lt;app#gt; on main)
    NoTool --> Skipped: verification skipped (no tool)

    Pass --> Verdict
    Fail --> Verdict
    Blocked --> Verdict
    Skipped --> Verdict

    Verdict --> Approve: no must-fix AND (PASS or skipped-no-tool)
    Verdict --> RequestChanges: must-fix OR FAIL
    Verdict --> Comment: BLOCKED or tool fix pending

    Approve --> [*]
    RequestChanges --> [*]
    Comment --> [*]
```
