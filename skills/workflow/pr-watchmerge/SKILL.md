---
name: pr-watchmerge
description: >-
  Watch a PR's CI checks (none under scheduled-only CI) to completion, merge it
  once reviewed and checks are green or absent, then close out the issues the PR
  resolved. Triggers: watch the PR and merge, merge once green, watch CI then
  merge. Not PR creation or review.
---

# PR watch-and-merge

> Always follow the rules in the *Safety rules* section
> at the bottom.

## Workflow

Reads and CI checks use `gh` as FAZuH; merges go out as ZuBot Jr.

### 1. Identify the PR and its checks

Resolve the PR first. Pass its number explicitly from here on.

If you need a review on the head commit or a merge/close, wait with `pr-watch` instead of polling `gh pr view`:

```bash
pr-watch <pr>
```

It reads PR state first, then listens for review and state events. A review at the current head or a MERGED/CLOSED state settles at once without listening; the printed state block ends with a `watch=` reason (`settled-before-listen`, `settled-after-attach`, `review-submitted`, `state-changed`, `event`, or `timeout`). Exit 0 means settled, an event arrived, or state/snapshot changed; 8 means timeout (default 30m, shorten with `--timeout 10m`), 2 is an error, 130 is interrupted, and 143/129 follow SIGTERM/SIGHUP after stopping the listener. No argument watches the current branch's PR. It never writes to the PR (`gh event listen` creates or reuses an event subscription); `gh run watch` still waits on CI runs.

Check CI checks and runs:

```bash
gh pr checks
gh run list --branch <branch>
```

`gh pr checks` shows check states (PENDING / SUCCESS / FAILURE); `gh run list` shows workflow runs.

- If there are **no checks** (nothing to wait for; normal under scheduled-only
  CI, where the reviewer's local `./dev.sh ci` evidence is the CI gate), go to
  step 3. An empty check list is not "CI green".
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

### 4. Merge with `pr-land`

```sh
repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
pr-land "$repo" <pr>
```

It merges as ZuBot Jr with a merge commit and deletes the remote branch. No user confirmation is needed. It refuses, and says why, unless the latest commit has ZuBot Jr's approval, every check that exists on it passed, and the PR has no `ready-for-human` label (under scheduled-only CI there are no PR checks; `pr-land` prints a note and relies on the approval):

- No approval, or one for an older commit: follow `review-pr` in @playbooks.
- `ready-for-human`: report the PR ready and leave the merge to the user.
- Never merge a PR another way: not `gh pr merge`, not the API, not an MCP tool.
  A FAZuH request that itself uses `direct` ("push to main", "no PR") makes no
  PR: it skips review and verify, checks the commits hold only the asked
  change, pushes/merges to the default branch without force-push, reports the
  commit hashes, and runs @issue-lifecycle closeout by commit hash. Never infer
  it or carry it on as standing permission.

Local branch deletion belongs to @ship's cleanup once its worktree is gone.

Any check **failed**: do NOT merge. Report the failing run or check. Only the user merges on a red check.

### 5. Close out the issues it resolved

A successful merge is not done until issue closeout runs. `pr-land` already
removed every status label from linked issues it closed and added
`ready-for-agent` to approved sub-issues those closes unblocked. Load
@issue-lifecycle and follow it on this PR: collect `Closes #N` and `Refs #N`
from the PR body and the session, post one closeout comment per issue, close
only issues fully resolved by the merge, and complete the Board task the
session holds.
Reference-only issues get a comment, not a close.

Record in the final report which issues were commented and which were closed.
Never skip this step after a merge, even when the PR body names no issues:
report "no issues to close" explicitly instead.

## Dependency graph

- 1. identify the PR and its checks
- 2. watch the runs to completion -> 1
- 3. resolve conflicts (if any) -> 1
- 4. merge with pr-land -> 2, 3
- 5. close out the issues it resolved -> 4

## Safety rules

- Merge a PR only through `pr-land`. Its refusal is final until the reason is gone. A FAZuH direct-to-main request (`direct`, "push to main", "no PR") skips the PR, review, and verify and pushes/merges to the default branch without force-push; check the commits hold only the asked change, report the commit hashes, and run @issue-lifecycle closeout by commit hash.
- No confirmation gate: merging a reviewed PR with checks green or absent needs no user confirmation and no `prompt_user` sign-off. Stop only on a failed check, a draft PR, a non-trivial conflict, a hold (label `ready-for-human`, or the user said so), or unmet branch-protection/admin conditions.
- Draft PR: stop and surface the blocker, never force-merge.
- Conflicts: resolve only simple, behavior-preserving ones. Non-trivial or ambiguous: report and wait, never guess.
- Respect branch protection and merge-queue semantics. Admin requirements or unmet conditions: surface them instead of `--admin`, unless explicitly authorized.
- At end of turn (EOT), report the result (PR number, merge commit, issues commented/closed, or failure reason).
