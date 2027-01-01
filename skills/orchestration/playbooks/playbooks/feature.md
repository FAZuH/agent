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
  build --> pr["open the PR<br/>@ship"]:::main
  pr --> review["review<br/>review-pr playbook"]:::sub
  review -->|needs fix| build
  review -->|needs decision| plan
  review -->|approved| land["land<br/>gh-agent pr merge"]:::main
  classDef main fill:#86efac,stroke:#16a34a,color:#052e16
  classDef sub fill:#fca5a5,stroke:#dc2626,color:#450a0a
  classDef user fill:#fde68a,stroke:#d97706,color:#451a03
```

- **map**: `explore`. Skip it when you know the code. Claim the issue's Board
  task with @issue-lifecycle (sets `in-progress`) first.
- **plan**: write `spec.md` in a @scratch folder. It ends with "done when": things
  a reviewer can check. A change across module borders: load `architect`.
- **implement**: in a @worktree, never on the default branch. Parts of one
  feature share it; parts that touch the same file go one after another. A rule
  that can be tested cheaply gets its test first.
- **verify**: the implementer runs the repo's tests and checks; do not run a
  separate pre-PR `review` or @verify-change pass. Anything visible needs a
  before and an after picture. PR-head verification happens inside the PR's
  `review` subagent in the same pass as its review, every round, reused by the
  repo's review session for later rounds of that same PR (a new one only for a
  new PR, an unusable recorded one, or work it wrote).
- **review**: read `playbooks/review-pr.md` when the PR is open. On every stack,
  a review task in channel `projects/<repo>/prs`, one per commit, is assigned by
  the Board to the repo's review session (`repo-reviewer`), which wakes on the
  assignment, gives the PR a fresh `review` subagent, and sends later rounds of
  that same PR to that subagent (session id kept by hand in `.scratch/review/notes.md`;
  a new one only for a new PR, an unusable recorded one, or work it wrote). PR
  leads never spawn reviewers or post verdicts; look for the Board's
  auto-created `review` task and wait briefly; only if none appears, the author
  creates one unowned in channel `projects/<repo>/prs` with labels `review.repo`,
  `review.pr`, `review.head` and text `Review <owner>/<repo>#<n> at <short sha>`
  plus the PR URL, then waits; the Board assigns it to the repo's review session
  and wakes the repo's owning stack chief when the repo has none. Review sessions
  never follow `projects/<repo>/prs` or the `projects/<repo>/` prefix. Each round reviews the
  current PR head, and a subagent never reviews work it wrote. The reviewer
  reads the diff and code and runs verification in the same pass, returning one
  combined verdict. Without a PR, a fresh `review` subagent gets the diff and
  the spec, not your opinion of them.
- **needs fix**: resume the subagent that wrote the code; the next review round
  reviews and verifies the new head.
- **land**: `gh-agent pr merge <pr>` after an approved PR. A FAZuH direct-to-main request in
  @ship (`direct`, "push to main", "no PR") instead skips PR, review, and
  verify, checks the commits hold only the asked change, pushes/merges to the
  default branch without force-push, reports the commit hashes, and runs
  @issue-lifecycle closeout by commit hash for referenced issues; never infer
  it or carry it on as standing permission.
- The same finding comes back a third time: the plan is wrong. Go to **plan**.
