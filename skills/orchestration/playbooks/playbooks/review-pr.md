# Review and land a PR

For the session that owns the PR. No PR merges without an approval of its latest
commit by a reviewer that did not write it.

A review is a task on Agent Board, in channel `review`, one per commit. Whoever
claims it does the review and nobody else, so no commit is reviewed twice.

```mermaid
flowchart TD
  opened([own PR is open]) --> review["review task<br/>whoever claims it reviews"]:::sub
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
  claim runs out within the hour). Task still `ready`: claim it with
  `board_task`, spawn `review`, and `complete` the task with the verdict. A
  refused claim means someone has it: wait.
  No thread or task after that minute: the PR is not on the Board, spawn `review`
  without one.
  Give a reviewer the repo, the PR number, and where the spec is, nothing about
  how sure you are. It posts the verdict itself; never post one for it.
- **fix**: resume the subagent that wrote the code.
- **answer**: `github-bot-review <owner/repo> <pr> --body-file <file>`.
- **back to review**: every push makes the approval void, also a small one. A
  push to a PR on Agent Board makes a new task by itself, so go on as in
  **review**. An answer without a push makes none: post it in the old task's
  thread, which wakes its reviewer. Off the Board, resume the reviewer you
  spawned.
- **ask**: also when the same point comes back a third time. Remove the label once
  the user has decided, unless they want to merge it themselves.
- **pr-land**: `pr-land <owner/repo> <pr>` is the only way to merge. It checks the
  approval, CI and the label, and says what is missing. `--check` only looks. Never
  go around a refusal.
