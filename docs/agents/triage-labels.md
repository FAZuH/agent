# Triage labels

The canonical label set: use this mapping when a skill names a triage role,
and as the labels `issue-create` picks from. Only labels `gh label list`
shows exist; this table says what each one means. One vocabulary applies to
issues and pull requests; read each meaning against the object carrying it.

## State labels

| Canonical role | Tracker label | Meaning |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | Maintainer evaluation is pending |
| `needs-info` | `needs-info` | Reporter information is pending |
| `ready-for-agent` | `ready-for-agent` | Fully specified for unattended agent work |
| `ready-for-human` | `ready-for-human` | Human action is required; see below |
| `needs-design` | `needs-design` | A rough idea waiting for the user's design choice; nobody starts it |
| `in-progress` | `in-progress` | Claimed, work in flight; @issue-lifecycle owns applying/removing |
| `planned` | `planned` | Spec pending; do not implement yet |
| `wontfix` | `wontfix` | The issue or PR will not be worked on |

Use the tracker label column when applying or removing state labels.

### Ready-for-human

On an issue, `ready-for-human` means a human must do the work, including
reviewing the issue before it can move to `ready-for-agent`.

Opening a PR does not by itself mean `ready-for-human`. A PR may merge
directly after verification and agent review pass. Use `ready-for-human` on
a PR only when a human must act, review, or merge. It is a hold: no agent
merges a PR that carries it.

`needs-design` is the kind of `ready-for-human` where the open question is what
to build. Use it alone on the issue. The PR that comes out of it gets
`ready-for-human`. The `needs-design` playbook in @playbooks has the steps.

### Work from other people

Agents start by themselves only on issues and PRs that the maintainer opened,
and only when the state label allows it.
On anybody else's, the maintainer adds `ready-for-agent` to say an agent may
work on it, or review it if it is a PR. A commit
newer than the label was not allowed by it: treat the label as absent until the
maintainer adds it again. An agent never adds it to somebody else's issue or PR.

GitHub lets only people with triage access or more add a label. The exception
is a label set by an issue template, so no template may set this one.

### Transitions

- `needs-triage` → `needs-info`, `ready-for-agent`, `ready-for-human`, or `wontfix` after maintainer evaluation.
- `needs-info` → back to the chosen state when the reporter replies.
- `ready-for-human` on an issue → `ready-for-agent` once a human has done the work or review.
- `ready-for-agent` → `in-progress` when work starts (@issue-lifecycle); `in-progress` is removed on pause, drop, or hand-off.
- `needs-design` → `ready-for-agent` once the issue holds the choice and the line that its PR gets `ready-for-human`.
- `planned` → `ready-for-agent` or `ready-for-human` when its spec is ready.
- `wontfix` is terminal; reopen only on new facts.

### Pickup rule

Before starting a `ready-for-agent` issue, check its open blockers. Skip a
blocked issue. If a blocker appears during work, pause and remove
`in-progress` until the blocker closes.

### No extra labels

No `ready-for-review` label: opening a PR requests review. No `blocked`
label: use GitHub's native `--blocked-by` dependency
(`docs/agents/issue-tracker.md`); an issue is unblocked only when every
blocker is closed.

### Creation commands

For reproducibility and other repositories, create only the labels missing
from `gh label list`; names, descriptions, and colors match this repository's
labels:

```sh
gh label create needs-triage --color F9D0C4
gh label create needs-info --color 0052CC
gh label create ready-for-agent --color C2E0C6
gh label create ready-for-human --color 0052CC
gh label create needs-design --color D4C5F9 --description "Rough idea; wait for the maintainer's design choice"
gh label create wontfix --color ffffff --description "This will not be worked on"
gh label create in-progress --color 1d76db --description "Work in progress"
gh label create planned --color 0e8a16 --description "Spec pending; do not implement yet"
```

## Type labels

| Tracker label | Meaning |
| --- | --- |
| `bug` | Something isn't working |
| `enhancement` | New feature or request |
| `documentation` | Improvements or additions to documentation |
| `question` | Further information is requested |
| `duplicate` | This issue or pull request already exists |
| `invalid` | This doesn't seem right |
| `good first issue` | Good for newcomers |
| `help wanted` | Extra attention is needed |

## Scope labels

Per repo, named after the subsystem, tool or feature the issue belongs to
(for example `zubot` or `plugin`). Each repo defines its own. When the issue
clearly belongs to one scope, prefer its label; when no matching label
exists, ask before creating one (name, description, color).
