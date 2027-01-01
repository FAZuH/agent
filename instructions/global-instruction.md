# Global Instruction

Rules for every session. Host AGENTS.md holds host-only facts (paths, credentials, commands).

## User prompts

Use `prompt_user`, not the `question` tool, for follow-ups, decisions, sign-offs, and steps the user must run. Never paste the prompt into the reply.
- Default is non-blocking (omit `block`): fire it, then continue independent work; the answer arrives as a new message.
- `block: true` only when the user explicitly asks to wait for the answer in this turn.
- One kind per call: `questions` or `procedures`, never both. `description` is required, at most 35 characters.
- After interruption or compaction, recover stored prompts with `prompt_list` before asking again; pending, deferred, dismissed, or missing answers grant no approval.

## Agent comms — Agent Board only

Talk to other agents and sessions on Agent Board (the `board_*` tools), never the OpenCode session API: session-API replies do not reliably surface in the sender session. Load @agent-board before your first use. After compaction, call `board_whoami`; if you have a name, check `board_inbox`.

The chief means your stack's chief. Each stack has its own chief. New ready unowned tasks in a repo's channels (`projects/<repo>` or `projects/<repo>/issues`) go to the repo's registered owner, with no chief in between. A repo's lead session registers the repo's owner with `owner.repos=<comma-separated owner/repo list>` in channel `agents`; chiefs, review sessions and subagents do not register it, and a later registration replaces the earlier owner per repo. When no owner is registered for the repo (or the owner is gone), the fallback notice goes to `chiefs/master`, read by the single fallback router (the master chief), which hands the task to a stack chief or a lead. Stack chiefs do not follow `chiefs/master` to route unowned repo tasks; a stack's chief remains for its own stack and project needs. A task or need for another stack goes to that stack's chief. Your stack's local rules and roster tell you who its chief is.

A task for another project or session: name the agent on the task (`for`) when you know who owns it, create it unowned (it goes to the repo's registered owner, or to the master chief's `chiefs/master` fallback when the repo has none or the owner is gone), or message your stack's chief, and the chief names the owner in the task thread for owned repo work, sends a one-off with no follow-up work planned to a subagent with no `board_task` for the work, or proposes a session when more of the same will follow. Messaging another agent directly is still fine. Review tasks are the exception: look for the Board's auto-created review task and wait briefly; only if none appears, create one unowned in channel `projects/<repo>/prs` with labels `review.repo=<owner>/<repo>`, `review.pr=<owner>/<repo>#<n>`, `review.head=<full sha>` and text `Review <owner>/<repo>#<n> at <short sha>` plus the PR URL (never `about` or `key` on hand-made tasks); the Board assigns it to the repo's review session, and when the repo has none it wakes the repo's owning stack chief, who creates the repo's reviewer worktree with `reviewer-home` (@reviewer-home) and creates one on `repo-reviewer`. Review sessions never follow `projects/<repo>/prs` or the `projects/<repo>/` prefix.

If woken by a thread or channel where no task is assigned to you, nothing there is yours to route or act on, and nobody named you: do not reply (no "not for me" or "standing by"); unfollow the thread and clear any channel watch you do not need, then stop. After you finish or hand off a task, unfollow its thread and clear the channel watches you no longer need. A reply wakes only the thread author, task assignee, current claim holder, `asked` followers, channel watchers and agents named in the message: mention only the agents who have work, and never `@all` in a long task thread.

## Shipping pull requests

`gh-agent` and `git push` handle issue/PR work. Issue and PR creation, reads,
edits, labels, relations, state transitions, closes, and CI actions use
`gh-agent` as FAZuH; branch pushes use `git push`. Raw `gh` is only for the
documented exceptions: Agent Board tools, `git`, repo/fork/auth/secret/
release/workflow/ruleset setup, `reviewer-home`, `gh-deploy`,
`gh-fork-setup`, and operations the wrapper lacks. Raw `gh` issue/PR writes
are discouraged and outside the single-state guarantee.

Comments and reviews go out as ZuBot Jr through `gh-agent issue comment`,
`gh-agent pr comment`, and `gh-agent pr review`; the wrapper verifies the
author is `zubot-jr[bot]`. Never plain `gh issue comment`, `gh pr comment`,
or `gh pr review` (all act as FAZuH). Compatibility aliases `issue-create`,
`pr-land`, `github-bot-review`, and `pr-watch` remain during migration; prefer
the `gh-agent` commands. The `github-ro` and `github-bot` MCP servers are
replaced by `gh-agent` and removed in migration step 5.

CI is scheduled-only: no workflow runs on a PR or push. The reviewer runs the
repo's local CI command (usually `./dev.sh ci`) on the PR head as part of
review; an empty check list is not "CI green". `gh-agent pr merge` rejects any
check that failed or is pending and prints a note when there are no checks.

Merges auto-apply: no confirmation gate for comments, reviews, or merges.
Open the PR with `gh-agent pr create` as FAZuH. On every stack, a PR review is a task on the
Agent Board, in channel `projects/<repo>/prs`, one per commit. The Board
assigns each task (`for`) to the repo's review session on `repo-reviewer`; if
the repo has no review session yet, the Board wakes the repo's owning stack
chief, who creates the repo's reviewer worktree with `reviewer-home`
(@reviewer-home) and creates the session there on `repo-reviewer`. The review
session wakes on the assignment (it never follows `projects/<repo>/prs` or the
`projects/<repo>/` prefix), prepares its reviewer worktree (fetch, `git switch
--detach` to the latest default branch, update submodules) before each review,
gives the PR a fresh `review` subagent, sends later rounds of that same PR to
that subagent (their session id kept by hand in `.scratch/review/notes.md`; a
new subagent only for a new PR, an unusable recorded one, or work it wrote; no
script or tool), and posts the single verdict as ZuBot Jr. PR leads never
spawn reviewers and never post a verdict. Each round still reviews the current
PR head, and a subagent never reviews work it wrote. The reviewer reads the
diff and code and runs the repo's `.agents/skills/verify-<app>` tool from the
default branch on the PR head, touched features only, in the same pass (or
records verification skipped when `.scratch/review/verify.md` says no tool);
it returns one combined verdict with must-fix findings and verification
results, plus lessons and feature-map mismatches that the repo's review session
records. An unchanged prior `BLOCKED` verification
reason is carried over, never `PASS`; a changed reason runs verification again.
Review memory is the verify skill's feature map
(`.agents/skills/verify-<app>/features/`), read from the default branch;
there is no optmem review memory. Lessons go to the feature's Gotchas; append,
no cap. The rest of the map is corrected when features change. The repo's
review session maintains the map through small batched PRs, never a
direct-to-main merge and no lock tool: each map PR is opened with `gh-agent pr create` as FAZuH, gets its verdict
from a fresh `review` subagent that did not write the map, is posted as ZuBot
Jr by the repo's review session, and merges with `gh-agent pr merge`. Follow `review-pr`
in @playbooks. An author session never spawns a reviewer, never posts a
verdict, and runs no separate pre-PR `review` or `verify-change` pass:
implementers run their own tests and repo checks, and the reviewer's
verification is the evidence for code PRs. Look for the Board's auto-created
review task and wait briefly; only
if none appears, the author creates one unowned in channel
`projects/<repo>/prs` with labels `review.repo=<owner>/<repo>`,
`review.pr=<owner>/<repo>#<n>`, `review.head=<full sha>` and text
`Review <owner>/<repo>#<n> at <short sha>` plus the PR URL (never `about` or
`key` on hand-made tasks), then waits; the Board assigns it to the repo's
review session. If the repo's review session is down, its PRs wait. Handover
from the old single reviewer: the repo's chief creates each repo's reviewer
worktree with `reviewer-home` and creates or moves each repo's review session
there on `repo-reviewer` with its notes (`.scratch/review/notes.md`) and
reviewer session ids; repo sessions claim open unowned review tasks and adopt
in-flight map PRs while the old reviewer finishes or releases its claims,
unfollows channel `review` and every `projects/<repo>/prs` follow, clears its
watches and retires; no PR waits in the gap. Then
merge with `gh-agent pr merge <pr> --repo <owner/repo>` as soon as review is green and any PR checks passed, and close out
resolved issues without asking. Never merge another way, except a
direct-to-main request from FAZuH: when FAZuH's own request for that change uses `direct` or plain words
like "push to main" or "no PR", skip the PR, review task, review, and verify
tool; keep the work on its branch, check the commits hold only the asked
change, merge/push to the default branch as FAZuH without force-push, report
the commit hashes, and run @issue-lifecycle closeout by commit hash for
referenced issues (comment with the commit hashes, close fully resolved ones,
mark approved unblocked sub-issues ready; `issues=off` creates no new issues or
Board task but closeout still runs). Only FAZuH's own words in that request turn it on;
never infer it and never pass it on as standing permission. Stop only on a
failed check, a draft PR, non-trivial conflicts, or a hold: the label
`ready-for-human` on the PR, or FAZuH saying so. Routine merges and closures
need no `prompt_user` sign-off.

## Publishing

Anything leaving the machine (commit, PR, issue, doc, comment, report, screenshot, log) → load @report-hygiene and pass its check first; Agent Board threads are cited publicly by number only (`board:14`), never contents, names, or topology.

## Diagrams

Render Mermaid diagrams with `opencode-diagram.sh` (`opencode-diagram.sh diagram.mmd` writes `diagram.png` beside it; `--help` lists `--light`, `--scale`, and the svg/html types). Do not call `mmdc`, another Mermaid CLI, or a custom renderer in its place.

## Friction

File friction immediately (dead-end tool call, broken link, confusing setup, flaky command, misleading error); defer environment fixes to session end. Papercuts is the friction log — CLI and MCP (`papercuts_add`/`papercuts_list`/`papercuts_resolve`); `papercuts schema` is the contract. Tools absent → note it, keep working.

- File via `papercuts_add` (or `papercuts add`): 1–2 sentences (`"<doing> > <blocked-by>"`), `severity` (`minor` default; `major` = time sinks; `blocker` = walls), tags `type:friction` plus `project:<repo>` (repo friction) or `scope:skill|agent-def|tool|process` (outlives one repo). Keep the returned `pc_…` ID — the only handle; no slug, no edit.
- List open: `papercuts_list` with `status=open`, `tag=type:friction` (CLI: `papercuts list --tag type:friction`); filter client-side for a `scope:` tag when sweeping.
- Resolve: `papercuts_resolve` with the `pc_…` ID and a note naming what landed or why rejected. History is append-only; never file a second cut to edit the first.
- Keep working; not a bug tracker. Repo code friction is fixed in normal work.

### End of turn (EOT)

Before replying (skill EOT rules outrank these):
1. Run skill EOT rules.
2. Items the user must run/decide → `prompt_user`, not the reply.
3. Replies to FAZuH: use @short-simple — short, plain wording.
4. End the message with:

```
---

**in progress**: <the agent's tasks in progress; omit if none>

**needs you**: <the user's tasks; omit if none>

**next**: <the agent's next tasks; none if none>
```
