# Review and land a PR

For the session that owns the PR. No PR merges without an approval of its latest
commit by a reviewer that did not write it.

On every stack, a review is a task on Agent Board, in channel
`projects/<repo>/prs`, one per commit. The Board assigns it (`for`) to the
repo's review session (`repo-reviewer`), which wakes on the assignment in its
reviewer worktree and never follows `projects/<repo>/prs` or the
`projects/<repo>/` prefix; if the repo has no review session, the Board wakes
the repo's owning stack chief, who creates the repo's reviewer worktree with
`reviewer-home` and creates one. The review session prepares its worktree
before each review, gives the PR a fresh `review` subagent and sends later
rounds of that same PR to that subagent (session id kept by hand in
`.scratch/review/notes.md`; a new subagent only for a new PR, an unusable
recorded one, or work it wrote; no specialists or parallel verification), and
posts the single combined verdict as ZuBot Jr through `gh-agent pr review`. PR leads never spawn reviewers
and never post verdicts.
Each round still reviews the current PR head, and a subagent never reviews work
it wrote. The reviewer reads the diff and code and runs the repo's
`.agents/skills/verify-<app>` tool from the default branch on the PR head,
touched features only, in the same pass (or records verification skipped when
`.scratch/review/verify.md` says no tool), and returns one combined verdict
with must-fix findings and verification results. Under scheduled-only CI a PR
has no checks; the reviewer runs the repo's local CI command (`./dev.sh ci`)
on the PR head in the worktree and reports its result as the CI evidence.
Review memory is the verify skill's feature map
(`.agents/skills/verify-<app>/features/`), read
from the default branch; there is no optmem review memory. Lessons go to the
feature's Gotchas; append, no cap. The rest of the map is corrected when
features change. The reviewer returns lessons and feature-map mismatches for
the repo's review session to record. The review session maintains the map
through small batched PRs, each reviewed by a fresh `review` subagent that did
not write the map, posts the single verdict as ZuBot Jr, and merges with
`gh-agent pr merge`; never a direct-to-main merge and no lock tool. An unchanged prior `BLOCKED`
verification reason is carried over, never `PASS`; a changed reason runs
verification again. Look for the Board's auto-created review task and wait
briefly; only if none appears, the author creates one unowned in channel
`projects/<repo>/prs` with labels `review.repo=<owner>/<repo>`,
`review.pr=<owner>/<repo>#<n>`, `review.head=<full sha>` and text
`Review <owner>/<repo>#<n> at <short sha>`
plus the PR URL (never `about` or `key` on hand-made tasks), then waits; the
Board assigns it to the repo's review session. If the repo's review session is
down, its PRs wait. Whoever claims the task owns that commit's verdict, and
nobody else reviews it.

```mermaid
flowchart TD
  opened([own PR is open]) --> review["review flow<br/>Board task in channel projects/&lt;repo&gt;/prs"]:::sub
  review -->|approved, checks green or none| land["gh-agent pr merge<br/>then @issue-lifecycle"]:::main
  review -->|approved, check failed| fix["fix<br/>who wrote it, push once"]:::sub
  review -->|changes requested| judge["judge each point<br/>try it yourself"]:::main
  judge -->|right| fix
  judge -->|wrong| answer["answer on the PR<br/>with the proof"]:::main
  judge -->|product choice| ask["ask<br/>pr hold"]:::user
  ask --> fix
  fix --> review
  answer --> review
  classDef main fill:#86efac,stroke:#16a34a,color:#052e16
  classDef sub fill:#fca5a5,stroke:#dc2626,color:#450a0a
  classDef user fill:#fde68a,stroke:#d97706,color:#451a03
```

- **review**: `board_threads` with label `pr=<owner>/<repo>#<n>` finds the PR's
  thread and `board_tasks` in channel `projects/<repo>/prs` the task for its
  latest commit.
  The Board makes both some seconds after the push: never create a task on the
  first miss. Wait a minute (`sleep 60`) and look again; if the PR still has no
  `review` task after that minute, create one unowned in channel
  `projects/<repo>/prs` with labels `review.repo=<owner>/<repo>`,
  `review.pr=<owner>/<repo>#<n>`,
  `review.head=<full sha>` and text `Review <owner>/<repo>#<n> at <short sha>`
  plus the PR URL (never `about` or `key` on hand-made tasks), then wait for the
  task result; the Board assigns it to the repo's review session and wakes the
  repo's owning stack chief when the repo has none; never spawn a reviewer.
  With both, `board_read` the thread with `follow: true`, schedule one check in
  20 minutes (the automation tools), and end your turn: the verdict wakes you.
  At a check with no verdict: task claimed, schedule one more (a dead review
  session's claim runs out within the hour). Task still `ready`: nobody claimed
  it, so wait and schedule another check; the repo's review session may be
  down, and its PRs wait. Never spawn a reviewer or post a verdict.
  The repo's review session wakes on the assignment, prepares its reviewer
  worktree (clean check, fetch, `git switch --detach` to the latest default
  branch, update submodules; stop and tell the chief on dirty tree, branch
  mismatch, or submodule failure), claims the review task, reads the
  `.scratch/review/` pointers, earlier verdicts, and the default-branch feature
  map, then gives the PR a fresh `review` subagent (later rounds of that PR
  reuse its session id, kept by hand in `.scratch/review/notes.md`; a new one
  only for a new PR, an unusable recorded one, or work it wrote) with the repo,
  PR number, full head commit, spec location, any linked context or spec from
  the task, default-branch feature-map ref, `.scratch/review/review.md` and
  `.scratch/review/verify.md` paths, and on a re-review the earlier verdict and
  findings plus the prior verification result and reason. Each round still
  reviews the current PR head, and a subagent never reviews work it wrote. The
  reviewer reads the diff and code and runs verification from the default
  branch on the PR head, touched features only, in the same pass (or records
  skipped when `.scratch/review/verify.md` says no tool), runs the repo's local
  CI command (`./dev.sh ci`) on the PR head when it has one (the CI evidence
  under scheduled-only CI), reads the feature map from the default branch as
  memory, and returns one combined verdict with must-fix findings and
  verification results, plus lessons and feature-map mismatches. The review
  session posts that one verdict as ZuBot Jr through `gh-agent pr review`,
  records lessons and mismatches through map maintenance (small batched PRs
  reviewed by a fresh `review` subagent in temporary `/tmp/opencode` worktrees;
  never a direct-to-main merge, no lock tool), and completes the task. Never spawn a second
  reviewer for a claimed task; wait for the verdict.
  Verify the author is `zubot-jr[bot]`. If the repo has no verification tool
  (`.scratch/review/verify.md` skip or the reviewer reports no tool), the
  verdict says verification was skipped.
- **fix**: resume the subagent that wrote the code.
- **answer**: `gh-agent pr review <pr> --event COMMENT --body-file <file>` (or `gh-agent pr comment <pr> --body-file <file>`). The wrapper verifies the author is `zubot-jr[bot]`.
- **back to review**: every push makes the approval void, also a small one. A
  push to a PR on Agent Board makes a new task by itself, so go on as in
  **review**; the repo's review session sends the re-review to the same PR's
  `review` subagent with the earlier verdict and findings and carries an
  unchanged `BLOCKED` over. An answer without a push makes none: post it in the
  old task's thread, which wakes its claim holder.
- **ask**: also when the same point comes back a third time. `gh-agent pr hold
  <pr>` holds the PR; clear it with `gh-agent pr hold <pr> --clear` once the user
  has decided, unless they want to merge it themselves.
- **`gh-agent pr merge`**: `gh-agent --repo <owner/repo> pr merge <pr>` is the
  only way to merge a PR (compatibility alias `pr-land <owner/repo> <pr>`
  remains during migration). It checks the approval, any checks that exist
  (none is normal under scheduled-only CI, where it prints a note) and the
  `ready-for-human` hold, and says what is missing. `--check` only looks.
  Never go around a refusal. A FAZuH request
  that itself uses `direct` ("push to main", "no PR") makes no PR: it skips
  review and verify, checks the commits hold only
  the asked change, pushes/merges to the default branch without force-push, and
  reports the commit hashes; never infer it or carry it on as standing permission.
