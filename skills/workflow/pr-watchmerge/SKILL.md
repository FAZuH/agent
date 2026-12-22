---
name: pr-watchmerge
description: >-
  Watch a PR's CI checks to completion, merge as soon as they pass, then close
  out the issues the PR resolved. Triggers: watch the PR and merge, merge once
  green, watch CI then merge. Not PR creation or review.
---

# PR watch-and-merge

> Always follow the rules in the *Safety rules* section
> at the bottom.

## Workflow

Reads and CI checks use `gh` as FAZuH; merges go out as ZuBot Jr.

### 1. Identify the PR and its checks

Resolve the PR first. Merges never use plain `gh pr merge` (which is FAZuH and picks the current branch's PR); pass the PR number explicitly.

Check CI checks and runs:

```bash
gh pr checks
gh run list --branch <branch>
```

`gh pr checks` shows check states (PENDING / SUCCESS / FAILURE); `gh run list` shows workflow runs.

- If there are **no checks** (nothing to wait for), go to step 3.
- If checks are already **all green** (SUCCESS), go to step 3.
- Otherwise proceed to step 2 to watch the in-flight runs.

### 2. Watch the runs to completion

Watch the in-progress run(s) until they finish. Use `--exit-status` so the watch command itself fails if the run fails:

```bash
gh run watch <run-id> --exit-status
```

Watch each run. Bare `gh run watch` follows the current branch's most recent run, suitable for a single workflow.

Run each long watch with `background: true`. It returns immediately and notifies on completion; wait for that, never poll.

On completion, check the final state:

```bash
gh run view <run-id>
gh pr checks
```

### 3. Resolve conflicts (if any)

Check whether the PR can be merged: `gh pr view <pr> --json mergeable` (MERGEABLE / CONFLICTING / UNKNOWN). If it's **CONFLICTING**:

- Inspect the conflicts (`git fetch`, then `git merge-base`, or the files GitHub lists). A **simple** conflict is pure textual overlap (adjacent lines, whitespace, a moved unchanged block) with **no behavior change** in the result.
- A **simple** conflict: resolve by hand or `git checkout --theirs/--ours` per file, keep both sides' logic, commit, push, then merge.
- **Non-trivial** (changes behavior, needs judgment, intent unclear): do NOT guess. Report with details and wait.

### 4. Merge if green

First run `gh pr view <pr> --json labels`. With `ready-for-human` on it, stop: report the PR green and leave the merge to the user.

If every check/run is green (SUCCESS) and the PR is mergeable, merge immediately. No user confirmation is needed before merging when every check is green.

Merge as ZuBot Jr using the `github-bot` MCP merge tool, or mint a token with `zubot-token` and call `GH_TOKEN="$token" gh api`. Never plain `gh pr merge` (acts as FAZuH). Merge with a merge commit (`merge_method=merge`), never squash, and pass the PR number explicitly. Resolve the current repo once:

```sh
repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
token="$(zubot-token)"
GH_TOKEN="$token" gh api --method PUT "repos/$repo/pulls/<pr>/merge" \
  -f merge_method=merge
```

Verify the merge actor is `zubot-jr[bot]` via REST and the PR reads merged:

```sh
repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
gh api "repos/$repo/pulls/<pr>" --jq '.merged_by.login'   # expect zubot-jr[bot]
gh pr view <pr> --json state,mergedAt,mergeCommit
```

After the merge, delete the remote branch if it still exists; tolerate an already-deleted branch. Local branch deletion belongs to @ship's cleanup once its worktree is gone:

```sh
branch="$(gh pr view <pr> --json headRefName --jq .headRefName)"
if git ls-remote --exit-code --heads origin "$branch" >/dev/null 2>&1; then
  git push origin --delete "$branch"
fi
```

Any check **failed**: do NOT merge. Report the failing run/check and let the user decide. Red CI merges only on explicit user override.

### 5. Close out the issues it resolved

A successful merge is not done until issue closeout runs. Load @issue-lifecycle
and follow it on this PR: collect `Closes #N` and `Refs #N` from the PR body and
the session, post one closeout comment per issue, and close only issues fully
resolved by the merge. Reference-only issues get a comment, not a close.

Record in the final report which issues were commented and which were closed.
Never skip this step after a merge, even when the PR body names no issues:
report "no issues to close" explicitly instead.

## Dependency graph

- 1. identify the PR and its checks
- 2. watch the runs to completion -> 1
- 3. resolve conflicts (if any) -> 1
- 4. merge if green -> 2, 3
- 5. close out the issues it resolved -> 4

## Safety rules

- Never merge on failing checks. Merge only when every run is green, or the PR has no checks.
- No confirmation gate: merging on green needs no user confirmation and no `prompt_user` sign-off. Stop only on red CI, a draft PR, a non-trivial conflict, a hold (label `ready-for-human`, or the user said so), or unmet branch-protection/admin conditions.
- Draft PR: stop and surface the blocker, never force-merge.
- Conflicts: resolve only simple, behavior-preserving ones. Non-trivial or ambiguous: report and wait, never guess.
- Respect branch protection and merge-queue semantics. Admin requirements or unmet conditions: surface them instead of `--admin`, unless explicitly authorized.
- At end of turn (EOT), report the result (PR number, merge commit, issues commented/closed, or failure reason).
