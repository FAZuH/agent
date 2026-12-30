# Review and land a PR

For the session that owns the PR. No PR merges without an approval of its latest
commit by a reviewer that did not write it.

On a stack with its own review, the lead (the session that opens the PR) runs its
own `review` subagent, posts that subagent's verdict as ZuBot Jr, merges with
`pr-land`, and uses no `review` channel task (ignoring any auto-created synced
review task in channel `review`). The lead posts the subagent's verdict, not its
own review. Other stacks keep the Board `review`-task flow below.

On other stacks, a review is a task on Agent Board, in channel `review`, one per
commit. `zubot-jr` normally claims it, sends each PR round to its scope's
`review` subagent (first round and re-review; reusing that session id, kept by
hand in `zubot-jr`'s notes, with a new one only when no scope matches or the
recorded one is unusable; no specialists or parallel verification), and posts
the single combined verdict. Each round still reviews the current PR head, and a subagent
never reviews work it wrote. The reviewer reads the diff and code first: on a
must-fix it stops and returns `REQUEST_CHANGES` with verification not run;
otherwise it runs the repo's
`.opencode/skills/verify-<app>` tool from the default branch on the PR head,
touched features only (or records verification skipped when `verify.md` says no
tool), and returns one combined verdict/findings. An unchanged prior `BLOCKED`
verification reason is carried over, never `PASS`; a changed reason runs
verification again. On the normal `zubot-jr` path, `review` reads the repo's
review memory read-only where the review workspace maps its `optmem-<store>`
server, and `zubot-jr` writes a few own-words lessons to that repo's store after
its verdict. A fallback runs in the project workspace, which has no such server
or mapping: `review` skips the read, stays read-only, posts the single verdict,
and no writer adds lessons. Whoever claims the task owns that commit's verdict,
and nobody else reviews it.

Review flow diagram: [review-verify-flow.md](../../../../docs/diagrams/review-verify-flow.md)

```mermaid
flowchart TD
  opened([own PR is open]) --> review["review flow<br/>Board task or stack with its own review"]:::sub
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

- **review**: on a stack with its own review, the lead (the session that opens
  the PR) runs its own `review` subagent for each round (reusing it across rounds
  in a scope; new only when no scope matches or the recorded one is unusable)
  with the repo, PR number, full head commit, spec location, and workspace
  `review.md`/`verify.md` paths, posts its verdict as ZuBot Jr, merges with
  `pr-land`, and ignores any auto-created synced review task in channel `review`;
  no `review` channel task is used. Otherwise, on other stacks: `board_threads`
  with label `pr=<owner>/<repo>#<n>` finds the PR's
  thread and `board_tasks` in channel `review` the task for its latest commit.
  The Board makes both some seconds after the push: when one is missing, wait a
  minute (`sleep 60`) and look again. With both, `board_read` the thread with
  `follow: true`, schedule one check in 20 minutes (the automation tools), and
  end your turn: the verdict wakes you.
  At a check with no verdict: task claimed, schedule one more (a dead reviewer's
  claim runs out within the hour). Task still `ready`: nobody claimed it, so use
  the fallback.
  Normal: `zubot-jr` claims the review task, reads the workspace pointers,
  earlier verdicts, and the repo's review memory where mapped, then sends the
  round to the PR scope's `review` subagent (a new one only when no scope
  matches or the recorded one is unusable, its session id kept by hand in
  `zubot-jr`'s notes) with the repo, PR number, full head commit, spec location,
  workspace `review.md`/`verify.md` paths, and on a re-review the earlier verdict
  and findings plus the prior verification result and reason. Each round still
  reviews the current PR head, and a subagent never reviews work it wrote. The
  reviewer reads first: on a must-fix it stops and returns `REQUEST_CHANGES` with
  verification not run; otherwise it runs verification from the default branch
  on the PR head, touched features only, or records skipped when `verify.md`
  says no tool, and returns one combined verdict.
  `zubot-jr` posts that one verdict as ZuBot Jr and completes the task. On the
  normal `zubot-jr` path, `review` reads the repo's review memory read-only where
  the review workspace maps it, and `zubot-jr` adds a few own-words lessons to
  that repo's store after the verdict. Never spawn a second reviewer for a
  claimed task; wait for the verdict.
  Fallback when the task stays `ready` at a check (nobody claimed it): claim it
  with `board_task` and run the same flow with one new `review` subagent for the
  round, giving it the repo, PR number, full head commit, spec location,
  workspace `review.md`/`verify.md` paths, and on a re-review the earlier verdict
  and findings plus the prior verification result and reason. If the last
  verification result on the PR was `BLOCKED` and its reason is unchanged, tell
  the new reviewer so it carries the `BLOCKED` over, saying so; a changed reason
  lets verification run again. The reviewer posts the single combined verdict as
  ZuBot Jr; you `complete` the Board task with the verdict and link.
  Fallback runs in the project workspace with no repo store server or mapping:
  `review` skips the memory read and stays read-only, posts the verdict, and no
  lesson writer runs.
  Except on a stack with its own review, the author session never writes or
  posts the verdict itself.
  A refused claim means someone has it: wait.
  No thread or task after that minute: the PR is not on the Board; run the same
  fallback without a task (same flow and memory-skip rules), and let `review`
  post the single verdict; except on a stack with its own review, the author
  session never writes or posts it. There is no Board task to complete. On a
  re-review, spawn a new `review` subagent, never resume an old one.
  When `review` posts, never post the verdict yourself; verify the author is
  `zubot-jr[bot]`. If the repo has no verification tool (workspace `verify.md`
  skip or the reviewer reports no tool), the verdict says verification was
  skipped.
- **fix**: resume the subagent that wrote the code.
- **answer**: `github-bot-review <owner/repo> <pr> --body-file <file>`.
- **back to review**: every push makes the approval void, also a small one. A
  push to a PR on Agent Board makes a new task by itself, so go on as in
  **review**; on the normal path `zubot-jr` sends the re-review to the scope's
  `review` subagent with the earlier verdict and findings and carries an
  unchanged `BLOCKED` over. On a stack with its own review, the lead runs its
  `review` subagent again for the new head and ignores any auto-created synced
  review task. On other stacks, an answer without a push makes none: post it in
  the old task's thread, which wakes its reviewer. On a stack with its own
  review, the lead sends the answer to its own `review` subagent (no review
  task). Off the Board, spawn a new `review` subagent for the round with the
  earlier verdict and the answer.
- **ask**: also when the same point comes back a third time. Remove the label once
  the user has decided, unless they want to merge it themselves.
- **pr-land**: `pr-land <owner/repo> <pr>` is the only way to merge. It checks the
  approval, CI and the label, and says what is missing. `--check` only looks. Never
  go around a refusal.
