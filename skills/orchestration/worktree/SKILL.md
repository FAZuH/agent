---
name: worktree
description: >-
  Work a feature, branch, or PR review in a separate git worktree so the main
  tree stays clean: create, finish, remove. Keeps untracked files like
  `.scratch/` on the main project. Triggers: start or work on a worktree,
  close the worktree, review worktree.
---

# Worktree branch work

One branch, one git worktree. The main tree keeps untracked project state;
creating or removing a worktree never touches `.scratch/` or other untracked files.

> **Untracked means main-tree only.** `.scratch/` (see @scratch) is untracked, so it lives only in the main tree: never create or edit it inside a worktree.
>
> **A concurrent session's broad `git clean` deletes them.** Scope cleans to your own paths (`git clean -fd -- <path>`) or dry-run first (`git clean -nd`). Untracked means "not on any branch", not "not wanted".

A worktree sees tracked files only. A task needing `.scratch/` state belongs to the main-tree session, not the branch.

> Always follow the rules in the *Safety rules* section at the bottom.

## When to use

- **Start**: the user wants to begin work on a feature or task in an isolated git worktree.
  Extra trigger: "create a branch for this".
- **Finish**: the user wants to finish a worktree, prepare its PR for merge, or check whether a worktree PR is ready.
- **Close**: the user wants to wrap up and clean up a worktree session.
  Extra trigger: "done with this worktree".

## Creating a worktree

Use these branch-name, sibling-location and `git worktree add` conventions.

1. **Identify the task.** Use the user's stated task or feature description as the goal. If none was given, ask what they want to work on before creating the worktree.
2. **Start from the main tree**, so the worktree branches off current state.
3. **Pick a branch name**: short kebab-case slug, e.g. `feat/my-feature`.
4. **Choose a location** outside the main tree, same parent dir: `<parent>/<project>-wt/<branch>`.
5. **Create it** (creates and checks out the branch):
   ```
   git worktree add -b <branch> <path>
   ```
   e.g. for a project at `<parent>/<project>`:
   ```
   git worktree add -b feat/my-feature <parent>/<project>-wt/feat-my-feature
   ```
6. **Work inside the worktree path** (`workdir` for bash/pty). Tracked work (code, commits) happens there.

## PR review worktrees

Review a PR at its head without touching the checkout with the skill's script
(installed at `~/.config/opencode/skills/worktree/scripts/review-worktree.sh`;
repo path `skills/orchestration/worktree/scripts/review-worktree.sh`):

```
review-worktree.sh <owner/repo> <pr> <sha>
review-worktree.sh remove <owner/repo> <pr>
```

Create mode finds the local clone for `<owner/repo>` (current git checkout,
`./repos/<repo>`, or a clone with matching origin under `~/Projects`, `~/Work`,
`~/Apps`, `~/Sandbox`), fetches `refs/pull/<pr>/head` from origin when `<sha>`
is missing, and adds a detached worktree at `<sha>` under
`${XDG_CACHE_HOME:-$HOME/.cache}/fazuh-agent/review-<owner>-<repo>-<pr>` (cache
dir, disk-backed). It prints the path on stdout; rerunning at the same `<sha>`
reuses it, and an existing worktree at another commit or on a branch is
reported and left untouched. `--repo DIR` / `REVIEW_WORKTREE_REPO` overrides the
clone; `--worktree-dir DIR` / `REVIEW_WORKTREE_DIR` overrides the base dir.

Remove mode deletes that worktree and prints its path. It refuses modified or
untracked files unless `--force` is given, and never creates or deletes a
branch. Never put a review worktree under `/tmp/opencode`: it is a small
RAM-backed filesystem, so cargo builds run out of space there and `git worktree
move` across devices fails.

## While working

- Before calling work done on a path with no PR (local stop), run @verify-change and report its evidence, except a direct-to-main request in @ship, which skips the verify tool.
- No `git worktree remove` or `git branch -D` mid-work; removal belongs to the removal section below.
- Rust worktree: `CARGO_TARGET_DIR=<worktree-path>/target` before building. Path-sensitive locks and fingerprints serialize concurrent worktrees on a shared target dir and can force a cold rebuild.

## Finishing the branch

1. **Verify the change.** For a code PR, do not run a separate @verify-change pass: the repo's `review` subagent reviews and verifies the PR head in one pass, and that verification is the evidence. For a local stop (no PR), except a direct-to-main request in @ship, which skips the verify tool, load and follow @verify-change: pick its lane for this diff and drive the real thing with isolated data; no local stop done without evidence, or @verify-change records why repo checks alone suffice. Re-run repo checks after any later change (conflict resolution included) before step 8.
2. **Propose commit groups for the orchestrator.** Inspect git read-only, split the session's changes into logical groups, and propose one conventional message per group. Ask before committing.
3. **Load the PR workflow.** Read and follow the @pr-create skill before creating, updating, or pushing the PR. Its branch-safety, template, checks, and push rules are authoritative.
4. **Identify the worktree and PR.** Read-only checks for the current worktree, branch, remote, and PR:

   ```bash
   branch="$(git branch --show-current)"
   git worktree list
   git branch --show-current
   gh-agent pr list --head "$branch" --json | jq '.data.prs[] | {number,title,state,url}'
   gh-agent pr view <pr> --json | jq '.data | {number,url,state,baseRefName,headRefName,mergeable}'
   ```

   If no PR exists, complete the applicable @pr-create steps first. If the current directory is the main tree rather than the feature worktree, locate the feature worktree from `git worktree list` and run worktree commands there.
5. **Check mergeability.** Read `mergeable` (`gh-agent pr view <pr> --json | jq -r '.data.mergeable'`) and compare the feature branch with its current base branch. Refresh the base branch first when the repo's normal workflow permits it. Use the repo's standard PR or CI checks per @pr-create.

   Treat these as conflict signals:

   - `mergeable` is `CONFLICTING`.
   - `mergeStateStatus` reports conflicts or a blocked merge caused by divergence (use raw `gh pr view --json mergeStateStatus` when the wrapper lacks that field).
   - Git reports conflicts during a merge or rebase against the PR base.
   - PR checks, when the repo runs them, reveal a conflict-resolution regression.
6. **Resolve only simple conflicts.** When conflicts are limited, mechanical, and behavior-preserving, resolve them in the worktree. Examples: importing both independent additions, keeping compatible formatting changes, choosing the version matching the already-agreed implementation without changing its behavior.

   After each resolution:

   1. Inspect every resolved file and the staged diff.
   2. Search for conflict markers with `git diff --check` and a repository search.
   3. Run the repository's relevant checks from @pr-create.
   4. Commit the conflict resolution using the repository's commit convention.
   5. Push the feature branch and re-check the PR's mergeability.
7. **Ask before semantic resolution.**

   Resolving
   a conflict where either side changes behavior, public API, persisted data,
   compatibility, security, performance characteristics, or user-visible
   semantics, or where the correct side cannot be established from the existing
   code, tests, issue, or PR description, is the user's call, not yours.

   Explain choices, likely behavior or compatibility impact, and files involved. Never commit, push, or discard either choice until the user answers.
8. **Finish the worktree.** When the PR is reviewed and verified by the repo's review session, conflict-free, and checks pass, report the PR URL, branch, checks, and what changed, and whether the worktree is safe to remove. Merged work is cleaned automatically by `gh-agent pr merge` (or the named-target cleanup below for leftovers); follow the removal section only for what it keeps.

## Removing the worktree

Only when branch work is done (merged, or the user wants the worktree gone).

1. **Skip what a merge already satisfied.** The docs update and commit proposal above are no-ops for merged work: re-running them invites "updating" docs for merged work. Left: the summary.
2. **Let the merge or named cleanup remove merged work.** Merged local worktrees and branches are cleaned automatically; no hand `git branch -D` is needed.
   - `gh-agent pr merge` removes the PR head branch's local worktree and branch after a confirmed merge when the command runs inside a checkout whose `origin` matches the PR repo and:
     - merged proof: the local branch tip equals the merged PR head sha, or is an ancestor of a locally present merge commit or local `origin/<default>` ref;
     - the worktree is clean (`git status` empty, submodules clean) and every ignored entry is a rebuildable cache in the allowlist (`__pycache__`, `node_modules`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`);
     - the branch is not protected: never `main`, `master`, `deploy` or the repo default branch, the current branch, a branch checked out by another worktree, a detached worktree (`reviewer-home`), a locked worktree, or a worktree containing the cwd.
     - the worktree is not in use: no readable process cwd under `/proc` lies inside it, and no local OpenCode session listed by `opencode session list` has its directory inside it (session lookup missing or failing is skipped, not escalated).
     It keeps and reports anything it cannot prove or clean; `--no-worktree-cleanup` opts out, and `pr-land` inherits this.
   - For leftovers or work merged elsewhere, clean one named branch or worktree at a time. Dry-run is the default (it fetches `origin` once for the repo, then reports the action, reason, ignored paths, and total bytes; dry-run says `would remove worktree+branch` / `would remove branch` / `would remove worktree`, `--apply` says `removed`):
     ```
     gh-agent worktree cleanup <branch|path> [--directory DIR]
     gh-agent worktree cleanup <branch|path> [--directory DIR] --apply
     ```
     `gh-agent worktree cleanup --help` (or `gh-agent worktree --help`) prints usage. The target is one local branch name or one worktree path; `--directory DIR` selects the repo (default: the current checkout). It never sweeps other worktrees or branches, and there is no `--all`/`--root`. With no target it exits 2 and deletes nothing. A branch target removes its checked-out worktree (when it has one), then the branch after proving merged by ancestry of `origin/<default>` or a merged PR whose head sha matches the local tip (squash/rebase), never by `git branch --merged`/`-d` from a behind checkout. A detached worktree path target removes only the worktree, when clean, unused, and its HEAD is reachable from a local branch or remote-tracking ref (saved elsewhere), and never deletes a branch. Dirty/untracked worktrees, non-rebuildable ignored files (`.scratch`, `.env`, notes, evals output, unknown paths), unmerged branches, protected branches (`main`, `master`, `deploy`, repo default), main checkout, current checkout, reviewer-home, locked or prunable, cwd-containing, and in-use (process cwd or local OpenCode session directory) targets are kept with their reason. `--apply` removes the worktree first, then the branch; failures exit 4.
3. **Manual fallback only for discarded or kept work.** When the cleanup kept an unmerged, dirty, or unsaved worktree and the user confirms discarding it, remove the worktree from the **main** tree, delete the branch, then verify with `git worktree list` that the worktree is gone and that the untracked main-tree items survived:
   1. **Remove the worktree** from the main tree:
      ```
      git worktree remove <path>
      ```
      Refuses over untracked/modified files: `--force` only after confirming nothing there is worth keeping. A PR review worktree from `scripts/review-worktree.sh` uses its `remove <owner/repo> <pr>` mode, with the same rules.
   2. **Delete the branch** once the worktree is gone and work is merged or discarded:
      ```
      git branch -D <branch>
      ```
   3. **Verify**: `git worktree list` shows it gone; `.scratch/` still in the main tree.

## Dependency graph

- step1
- step2 -> step1
- step3 -> step1, step2
- step4 -> step2, step3
- step5 -> step4
- step6 -> step5
- step7 -> step5
- step8 -> step1, step6, step7

## Safety rules

- Always create the worktree from the **main** tree, not from inside another worktree.
- Never create or edit untracked main-tree items (`.scratch/`) inside the worktree.
- No removing a worktree with uncommitted work or an unmerged branch without explicit user confirmation. `gh-agent pr merge` and `gh-agent worktree cleanup` keep dirty, untracked, unmerged, non-rebuildable ignored files, in-use worktrees (live process cwd or local OpenCode session), locked worktrees, detached worktrees unless named and already saved elsewhere, and protected branches (`main`, `master`, `deploy`, repo default).
- Never delete the main tree or its untracked files.
- `git worktree remove` / `git branch -D` always from the **main** tree, never inside the worktree being removed.
- Decide the deploy source before the first commit. When an unmerged branch is what the live deploy runs, land the fix on that branch and merge once; fixing the base branch instead forces a cherry-pick, and the merge then carries the same patch twice (duplicate commits, a pre-push reset).
- Never push the default branch; follow @pr-create branch-safety rules. The one exception is a FAZuH direct-to-main request in @ship (`direct`, "push to main", "no PR"): then merge/push to the default branch without force-push, check the commits hold only the asked change, and report the commit hashes; never infer it or carry it on as standing permission.
- Never claim a PR is ready until mergeability and relevant checks have been verified after the final push; the reviewer's verification on the PR is the evidence for a code PR.
