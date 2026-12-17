# Triage labels

The canonical label set: use this mapping when a skill names a triage role,
and as the labels `issue-create` picks from. Only labels `gh label list`
shows exist; this table says what each one means.

## State labels

| Canonical role | Tracker label | Meaning |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | Maintainer evaluation is pending |
| `needs-info` | `needs-info` | Reporter information is pending |
| `ready-for-agent` | `ready-for-agent` | Fully specified for unattended agent work |
| `ready-for-human` | `ready-for-human` | Human implementation is required |
| `in-progress` | `in-progress` | Claimed, work in flight; @issue-lifecycle owns applying/removing |
| `planned` | `planned` | Spec pending; do not implement yet |
| `wontfix` | `wontfix` | The issue will not be implemented |

Use the tracker label column when applying or removing state labels.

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
