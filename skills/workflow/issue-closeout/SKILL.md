---
name: issue-closeout
description: >-
  Link merged work to the issues it resolved: one comment per issue naming the
  PR, merge SHA, and commits, then close what is fully resolved. Required on
  non-default merge bases where `Closes #N` auto-close fails. Triggers: after
  a merge.
---

# Issue closeout

Do the steps in order. Skip entirely when the PR body references no issues
and the conversation named none.

## 1. Collect references

Gather candidate issues:

- The merged PR body (`gh pr view <pr> --json body`): both `Closes #N` and
  `Refs #N` lines.
- The session conversation: issues created for, briefed from, or explicitly
  resolved by this work.

Deduplicate. For each issue, decide the intent:

- **Resolved** by the merged work → comment AND close.
- **Referenced only** (partial progress, context, follow-up host) → comment,
  do not close.
- `in-progress` on referenced-only issues: keep, per @claim-issue Keep.

A `Closes #N` line means resolved intent, even off the default branch where
GitHub auto-close silently fails.

## 2. Post the closeout comment

Before composing, load @report-hygiene and run its gate on the comment.

One auditable comment per issue:

```sh
gh issue comment <n> --body "Merged via #<pr> (<merge-sha>). Commits: <short-sha> (<scope>), ... . Notes: <anything non-obvious, e.g. deviations or gate evidence>."
```

Non-one-to-one mapping: list which commits hit which issue. Acceptance
criteria mention verification: include gate/test evidence.

## 3. Close resolved issues

```sh
gh issue close <n>
```

For each resolved issue, also remove `in-progress` via @claim-issue.

Skip comment/close for any issue already carrying an equivalent closeout
comment or already closed; never double-post. Still remove `in-progress`
for every resolved issue, already-closed included.

## Rules

- Never close an issue the merged work does not fully resolve; comment-only
  for partial or related work.
- Never widen an issue's scope in the closeout comment; if scope changed,
  say so in one sentence and link the follow-up instead.
- On non-default merge bases, do not rely on `Closes #N` auto-close; this
  skill replaces it.
