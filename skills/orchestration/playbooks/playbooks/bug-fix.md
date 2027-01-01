# Bug fix

```mermaid
flowchart TD
  start([bug report]) --> repro["reproduce<br/>on the real app"]:::sub
  repro --> seen{seen it?}
  seen -->|no| ask["not reproduced<br/>say what was tried, ask one question"]:::user
  ask -->|new facts| repro
  ask -->|user drops it| stop([close or leave it])
  seen -->|yes| proof["record the proof<br/>on the issue, if there is one"]:::main
  proof --> cause["find the cause<br/>rule out until one is left"]:::sub
  cause --> fix["fix<br/>failing test first, smallest change"]:::sub
  fix --> verify["verify<br/>the same steps again"]:::sub
  verify -->|still broken| cause
  verify --> pr["open the PR<br/>@ship"]:::main
  pr --> review["review<br/>review-pr playbook"]:::sub
  review -->|needs fix| fix
  review -->|needs decision| cause
  review -->|approved| land["land<br/>gh-agent pr merge"]:::main
  classDef main fill:#86efac,stroke:#16a34a,color:#052e16
  classDef sub fill:#fca5a5,stroke:#dc2626,color:#450a0a
  classDef user fill:#fde68a,stroke:#d97706,color:#451a03
```

- **reproduce**: ask for the exact steps and their output or a screenshot. Use
  the repo's `verify-<app>` skill when it has one. A bug that comes and goes:
  loop it under load, or write a @tear model.
- **record the proof**: say how strong it is. `real run`: seen in the real app.
  `simulated`: seen against a mock. `from the code`: read, never seen. Only the
  first two count as reproduced.
- **find the cause**: each step rules something out with a run, not with
  reading. Two failed fixes built on the same idea: load
  `principle-attack-the-premise`.
- **fix**: in a @worktree, never on the default branch. Every changed line
  follows from the cause. Where a cheap test exists, the subagent shows it
  failing before the fix and passing after.
- **verify**: put before and after next to each other in the PR.
- **review**: read `playbooks/review-pr.md` when the PR is open.
- **land**: `gh-agent pr merge <pr>` after an approved PR. A FAZuH direct-to-main request in
  @ship (`direct`, "push to main", "no PR") skips PR, review, and verify,
  checks the commits hold only the asked change, pushes/merges to the default
  branch without force-push, reports the commit hashes, and runs @issue-lifecycle
  closeout by commit hash for referenced issues; never infer it or carry it on
  as standing permission.
