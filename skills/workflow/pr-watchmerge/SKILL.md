---
name: pr-watchmerge
description: >-
  Watch a PR's CI checks (none under scheduled-only CI) to completion, merge it
  once reviewed and checks are green or absent with `gh-agent pr merge`, then
  close out the issues the PR resolved. Triggers: watch the PR and merge, merge
  once green, watch CI then merge. Not PR creation or review.
---

# PR watch-and-merge

> Always follow the rules in the *Safety rules* section
> at the bottom.

## Workflow

PR reads, check runs, and CI actions use `gh-agent` as FAZuH; comments,
reviews, and merges go out as ZuBot Jr through `gh-agent`, which verifies the
author is `zubot-jr[bot]`.

### 1. Identify the PR and its checks

Resolve the PR first. Pass its number explicitly from here on.

If you need a review on the head commit or a merge/close, wait with `gh-agent pr watch <pr>` instead of polling `gh-agent pr view`:

```bash
gh-agent --repo <owner/repo> pr watch <pr>
```

It reads PR state first, then listens for review and state events. A review at the current head or a MERGED/CLOSED state settles at once without listening; the printed state block ends with a `watch=` reason (`settled-before-listen`, `settled-after-attach`, `review-submitted`, `state-changed`, `event`, or `timeout`). Exit 0 means settled, an event arrived, or state/snapshot changed; 8 means timeout (default 30m, shorten with `--timeout 10m`), 2 is a usage error, 4 is a gh/API failure, 130 is interrupted, and 143/129 follow SIGTERM/SIGHUP after stopping the listener. It takes a PR number or URL; the `pr-watch` compatibility alias keeps the old optional target behavior during migration. It never writes to the PR (`gh event listen` creates or reuses an event subscription); `gh-agent ci run watch` waits on CI runs.

Check CI checks and runs:

```bash
gh-agent --repo <owner/repo> pr checks <pr>
gh-agent --repo <owner/repo> ci runs list --branch <branch>
```

`gh-agent pr checks` shows the overall state and each check (`pass`, `fail`,
or `pending`; exits 0 all pass or none, 1 any fail, 8 any pending);
`gh-agent ci runs list` prints workflow runs.

- If there are **no checks** (nothing to wait for; normal under scheduled-only
  CI, where the reviewer's local `./dev.sh ci` evidence is the CI gate), go to
  step 3. An empty check list is not "CI green".
- If checks are already **all green** (pass), go to step 3.
- Otherwise proceed to step 2 to watch the in-flight runs.

### 2. Watch the runs to completion

Watch the in-progress run(s) until they finish:

```bash
gh-agent --repo <owner/repo> ci run watch <run-id>
```

`ci run watch` waits for completion and exits 0 success/neutral/skipped, 1
failed/cancelled, 8 timeout, 4 API failure; it prints the final state.
`--timeout 10m` shortens the default 30m.

Watch each run. Run each long watch with `background: true`. It returns
immediately and notifies on completion; wait for that, never poll.

On completion, check the final state:

```bash
gh-agent --repo <owner/repo> ci run view <run-id>
gh-agent --repo <owner/repo> pr checks <pr>
```

### 3. Resolve conflicts (if any)

Check whether the PR can be merged:
`gh-agent --repo <owner/repo> pr view <pr> --json | jq -r '.data.mergeable'`
(`MERGEABLE` / `CONFLICTING` / `UNKNOWN`; use raw
`gh pr view --json mergeStateStatus` only if you need a field the wrapper lacks).
If it's **CONFLICTING**:

- Inspect the conflicts (`git fetch`, then `git merge-base`, or the files GitHub lists). A **simple** conflict is pure textual overlap (adjacent lines, whitespace, a moved unchanged block) with **no behavior change** in the result.
- A **simple** conflict: resolve by hand or `git checkout --theirs/--ours` per file, keep both sides' logic, commit, push, then merge.
- **Non-trivial** (changes behavior, needs judgment, intent unclear): do NOT guess. Report with details and wait.

### 4. Merge with `gh-agent pr merge`

```sh
gh-agent --repo <owner/repo> pr merge <pr>
```

It merges as ZuBot Jr with a merge commit pinned to the head SHA and deletes the remote branch as FAZuH. No user confirmation is needed. It refuses, and says why, unless the PR is open, not draft, mergeable, has no `ready-for-human` hold, the latest commit has ZuBot Jr's approval, and every check that exists on it passed (under scheduled-only CI there are no PR checks; `gh-agent pr merge` prints a note and relies on the approval). `--check` only reports preconditions without merging. The `pr-land <owner/repo> <pr>` compatibility alias remains during migration and inherits the local cleanup; use `gh-agent pr merge`.

After the confirmed merge it cleans the local PR head worktree and branch automatically when the command runs inside a checkout whose `origin` matches the PR repo, the local branch is proven merged (tip equals the merged PR head sha, or is an ancestor of a locally present merge commit or local `origin/<default>` ref), the worktree is clean with only rebuildable ignored caches (also checked inside initialized submodules), the worktree is not in use (no process cwd under `/proc` inside it and no local OpenCode session directory inside it), and the branch is not protected (`main`, `master`, `deploy`, repo default, current branch, other worktree, detached/`reviewer-home`, locked, or containing the cwd). Dirty, untracked, non-rebuildable ignored files (`.scratch`, `.env`, notes, evals output, unknown paths), in-use, unmerged, protected, or mismatch cases are kept and reported; failures warn and never fail the merge. `--no-worktree-cleanup` opts out. Leftovers can be cleaned one named branch or worktree at a time with `gh-agent worktree cleanup <branch|path>` (dry-run by default, then `--apply`).

- No approval, or one for an older commit: follow `review-pr` in @playbooks.
- `ready-for-human`: report the PR ready and leave the merge to the user. Clear a hold with `gh-agent pr hold <pr> --clear` only when the holder asks.
- Never merge a PR another way: not `gh pr merge`, not the API, not an MCP tool.
  A FAZuH request that itself uses `direct` ("push to main", "no PR") makes no
  PR: it skips review and verify, checks the commits hold only the asked
  change, pushes/merges to the default branch without force-push, reports the
  commit hashes, and runs @issue-lifecycle closeout by commit hash. Never infer
  it or carry it on as standing permission.

Local cleanup after a merge is automatic via `gh-agent pr merge`; use `gh-agent worktree cleanup <branch|path>` for one named leftover instead of deferred hand deletion.

Any check **failed**: do NOT merge. Report the failing run or check. Only the user merges on a red check.

### 5. Close out the issues it resolved

A successful merge is not done until issue closeout runs. `gh-agent pr merge`
already removed every status label from linked issues it closed and released
approved unblocked sub-issues. Load @issue-lifecycle and follow it on this PR:
collect `Closes #N` and `Refs #N` from the PR body and the session, use
`gh-agent issue closeout` to post one closeout comment per issue as ZuBot Jr,
close only issues fully resolved by the merge (`--resolved`), comment only on
partial ones (`--partial`, keeping the state label), and complete the Board
task the session holds only after the issue closes or is handed off.
Reference-only issues get a comment, not a close.

Record in the final report which issues were commented and which were closed.
Never skip this step after a merge, even when the PR body names no issues:
report "no issues to close" explicitly instead.

## Dependency graph

- 1. identify the PR and its checks
- 2. watch the runs to completion -> 1
- 3. resolve conflicts (if any) -> 1
- 4. merge with `gh-agent pr merge` -> 2, 3
- 5. close out the issues it resolved -> 4

## Safety rules

- Merge a PR only through `gh-agent pr merge` (compatibility alias `pr-land` during migration). Its refusal is final until the reason is gone. A FAZuH direct-to-main request (`direct`, "push to main", "no PR") skips the PR, review, and verify and pushes/merges to the default branch without force-push; check the commits hold only the asked change, report the commit hashes, and run @issue-lifecycle closeout by commit hash.
- No confirmation gate: merging a reviewed PR with checks green or absent needs no user confirmation and no `prompt_user` sign-off. Stop only on a failed check, a draft PR, a non-trivial conflict, a hold (label `ready-for-human`, or the user said so), or unmet branch-protection/admin conditions.
- Local cleanup never removes dirty/untracked work, non-rebuildable ignored files, unmerged branches, detached/locked worktrees, or protected branches (`main`, `master`, `deploy`, repo default); it keeps them with a warning. Never bypass those guards.
- Draft PR: stop and surface the blocker, never force-merge.
- Conflicts: resolve only simple, behavior-preserving ones. Non-trivial or ambiguous: report and wait, never guess.
- Respect branch protection and merge-queue semantics. Admin requirements or unmet conditions: surface them instead of `--admin`, unless explicitly authorized.
- At end of turn (EOT), report the result (PR number, merge commit, issues commented/closed, or failure reason).
