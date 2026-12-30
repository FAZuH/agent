# Feature

```mermaid
flowchart TD
  start([request or ready-for-agent issue]) --> map["map<br/>where it lives, what it touches"]:::sub
  map --> plan["plan<br/>shape, files, done when"]:::main
  plan --> choice{open choice?}
  choice -->|a run can settle it| proto["prototype<br/>throwaway"]:::sub
  proto --> plan
  choice -->|only the user can| ask["ask"]:::user
  ask --> plan
  choice -->|none| build["implement<br/>one subagent per independent part"]:::sub
  build --> check["review subagent<br/>tests, then the real thing"]:::sub
  check -->|fails| build
  check --> pr["open the PR<br/>@ship"]:::main
  pr --> review["review<br/>review-pr playbook"]:::sub
  review -->|needs fix| build
  review -->|needs decision| plan
  review -->|approved| land["land<br/>pr-land"]:::main
  classDef main fill:#86efac,stroke:#16a34a,color:#052e16
  classDef sub fill:#fca5a5,stroke:#dc2626,color:#450a0a
  classDef user fill:#fde68a,stroke:#d97706,color:#451a03
```

- **map**: `explore`. Skip it when you know the code. Claim an issue with
  @issue-lifecycle first.
- **plan**: write `spec.md` in a @scratch folder. It ends with "done when": things
  a reviewer can check. A change across module borders: load `architect`.
- **implement**: in a @worktree, never on the default branch. Parts of one
  feature share it; parts that touch the same file go one after another. A rule
  that can be tested cheaply gets its test first.
- **verify**: @verify-change; spawn `review` for verification-only checks.
  Anything visible needs a before and an after picture. PR-head verification
  happens inside the scope's `review` subagent, reused across PR rounds (new
  only when no scope matches or the recorded one is unusable); on a stack with
  its own review, the lead's own `review` subagent.
- **review**: read `playbooks/review-pr.md` when the PR is open. On other
  stacks, `zubot-jr` claims the review task and sends each PR round (first and
  re-review) to the scope's `review` subagent, reusing its session id, kept by
  hand in `zubot-jr`'s notes, and starting a new one only when no scope matches
  or the recorded one is unusable. On a stack with its own review, the lead (the
  session that opens the PR) runs its own `review` subagent, posts that
  subagent's verdict as ZuBot Jr, merges with `pr-land`, and ignores any
  auto-created synced review task in channel `review`; no `review` channel task
  is used. Each round reviews the current PR head, and a subagent never reviews
  work it wrote. The reviewer reads first, stops on a must-fix, else runs
  verification, and returns one verdict. Without a PR, a fresh `review` subagent
  gets the diff and the spec, not your opinion of them.
- **needs fix**: resume the subagent that wrote the code. Verify again after
  every fix.
- The same finding comes back a third time: the plan is wrong. Go to **plan**.
