---
name: playbooks
description: >-
  Playbooks for common kinds of work, each a state diagram with the rules it
  cannot show. Triggers: a feature or refactor, a bug fix, a rough idea or
  `needs-design` issue, getting an open PR reviewed and merged, choosing a
  playbook for a task.
---

# playbooks

Pick one playbook and read only that file. A small task needs none.

| Work | File |
| --- | --- |
| New or changed behaviour | `playbooks/feature.md` |
| Something is broken | `playbooks/bug-fix.md` |
| A rough idea, a `needs-design` issue | `playbooks/needs-design.md` |
| An open PR of yours, until it is merged | `playbooks/review-pr.md` |

For other work use the playbook in @poteto-mode's `playbooks/`, after loading
@pstack-opencode: `investigation`, `refactoring`, `prototype`, `perf-issue`,
`visual-parity`, `multi-phase-plan`.

## Run one

- Copy the states into the todo list. Follow the arrows, including the ones
  that go back.
- `main` states (green) are yours, `sub` states (red) go to a subagent, `user`
  states (yellow) wait for the user.
- Leave a state when you have seen its proof: output, a screenshot, a diff. A
  subagent saying "done" is not proof.
- Skip a state that does not apply and say so in the report.
- A question for the user goes through `prompt_user`. Work that does not depend
  on the answer continues.
- Normal flow opens a PR and gets its review. Only a FAZuH request that itself
  uses `direct` or plain words like "push to main"/"no PR" skips the PR, review,
  and verify for a direct-to-main merge (@ship, which still closes out referenced
  issues by commit hash); never infer it or carry it as standing permission.

## Write one

One diagram, then only the rules it cannot show, in about 40 lines. Use the
same three classes. Add a row above and in the `orchestrator` agent.
