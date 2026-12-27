# Review and land a PR

For the session that owns the PR. No PR merges without an approval of its latest
commit by a reviewer that did not write it.

A review is a task on Agent Board, in channel `review`, one per commit.
`zubot-jr` normally claims it, runs the review flow (first round `review` alone;
`verify` only after no must-fix; re-reviews both in parallel; an unchanged
`BLOCKED` verify result carried over), and posts the single verdict. On the
normal `zubot-jr` path, `review` and `verify` read the repo's review memory
read-only where the review workspace maps its `optmem-<store>` server, and
`zubot-jr` writes a few own-words lessons to that repo's store after its
verdict. A fallback runs in the project workspace, which has no such server or
mapping: `review` and `verify` skip the read, stay read-only, and no writer adds
lessons. Whoever claims the task owns that commit's verdict, and nobody else
reviews it.

Review flow diagram: [review-verify-flow.md](../../../../docs/diagrams/review-verify-flow.md)

```mermaid
flowchart TD
  opened([own PR is open]) --> review["review task<br/>claimant runs the review flow"]:::sub
  review -->|approved, CI green| land["pr-land<br/>then @issue-lifecycle"]:::main
  review -->|approved, CI red| fix["fix<br/>who wrote it, push once"]:::sub
  review -->|changes requested| judge["judge each point<br/>try it yourself"]:::main
  judge -->|right| fix
  judge -->|wrong| answer["answer on the PR<br/>with the proof"]:::main
  judge -->|product choice| ask["ask<br/>label ready-for-human"]:::user
  ask --> fix
  fix --> review
  answer --> review
  classDef main fill:#86efac,stroke:#16a34a,color:#052e16
  classDef sub fill:#fca5a5,stroke:#dc2626,color:#450a0a
  classDef user fill:#fde68a,stroke:#d97706,color:#451a03
```

- **review**: `board_threads` with label `pr=<owner>/<repo>#<n>` finds the PR's
  thread and `board_tasks` in channel `review` the task for its latest commit.
  The Board makes both some seconds after the push: when one is missing, wait a
  minute (`sleep 60`) and look again. With both, `board_read` the thread with
  `follow: true`, schedule one check in 20 minutes (the automation tools), and
  end your turn: the verdict wakes you.
  At a check with no verdict: task claimed, schedule one more (a dead reviewer's
  claim runs out within the hour). Task still `ready`: nobody claimed it, so use
  the fallback.
  Normal: `zubot-jr` claims the review task, runs the review flow (first round
  `review` alone, `verify` only after no must-fix, a changes-requested verdict
  without `verify` saying verify was not run; re-reviews both in parallel;
  unchanged `BLOCKED` carried over), posts one verdict as ZuBot Jr, and
  completes the task. On the normal `zubot-jr` path, `review` and `verify` read
  the repo's review memory read-only where the review workspace maps it, and
  `zubot-jr` adds a few own-words lessons to that repo's store after the
  verdict. Never spawn a second reviewer for a claimed task; wait
  for the verdict.
  Fallback when the task stays `ready` at a check (nobody claimed it): claim it
  with `board_task` and run the same flow. On a first-round PR head spawn
  `review` alone with the repo, PR number, full head commit, and spec location.
  If `review` reports a must-fix, let it post the changes-requested verdict
  without verify, saying verify was not run. If no must-fix, spawn `verify`
  with the workspace `verify.md` path (skip it when `verify.md` says skip,
  `no tool: skip verification`), then resume `review` with its result or the
  skip so `review` posts the single combined verdict as ZuBot Jr. On a
  re-review (the PR has an earlier verdict, new commits or asked again), spawn
  `review` and `verify` in parallel instead. If the last verify result on the
  PR was `BLOCKED` and its reason is unchanged, spawn `review` alone and carry
  the `BLOCKED` over to it, saying so; a changed reason lets `verify` run
  again. You `complete` the Board task with the verdict and link.
  Fallback runs in the project workspace with no repo store server or mapping:
  `review` and `verify` skip the memory read and stay read-only, `review` posts
  the verdict, and no lesson writer runs.
  The author session never writes or posts the verdict itself.
  A refused claim means someone has it: wait.
  No thread or task after that minute: the PR is not on the Board; run the same
  fallback without a task (same first-round, re-review, `BLOCKED`, and
  memory-skip rules), and let `review` post the single verdict; the author
  session never writes or posts it. There is no Board task to complete.
  When `review` posts, never post the verdict yourself; verify the author is
  `zubot-jr[bot]`. If the repo has no verification tool (workspace `verify.md`
  skip or `verify` reports no tool), the verdict says verification was skipped.
- **fix**: resume the subagent that wrote the code.
- **answer**: `github-bot-review <owner/repo> <pr> --body-file <file>`.
- **back to review**: every push makes the approval void, also a small one. A
  push to a PR on Agent Board makes a new task by itself, so go on as in
  **review**; a re-review keeps `review` and `verify` in parallel and carries an
  unchanged `BLOCKED` over. An answer without a push makes none: post it in the
  old task's thread, which wakes its reviewer. Off the Board, resume the
  reviewer you spawned (and follow the same re-review rules).
- **ask**: also when the same point comes back a third time. Remove the label once
  the user has decided, unless they want to merge it themselves.
- **pr-land**: `pr-land <owner/repo> <pr>` is the only way to merge. It checks the
  approval, CI and the label, and says what is missing. `--check` only looks. Never
  go around a refusal.
