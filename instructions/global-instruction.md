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

The chief means your stack's chief. Each stack has its own chief. Unowned tasks in a stack's project channels are announced in that stack's routing channel and wake its chief; a task or need for another stack goes to that stack's chief. Your stack's local rules and roster tell you who its chief is and whether the stack has its own review.

A task for another project or session goes through your stack's chief for now, even cross-project: create it unowned (the routing channel wakes your stack's chief) or message your stack's chief, and the chief names the owner in the task thread for owned repo work, sends a one-off with no follow-up work planned to a subagent with no `board_task` for the work, or proposes a session when more of the same will follow. Messaging another agent directly is still fine.

If woken by a thread or channel where no task is assigned to you, nothing there is yours to route or act on, and nobody named you: do not reply (no "not for me" or "standing by"); unfollow the thread and clear any channel watch you do not need, then stop. After you finish or hand off a task, unfollow its thread and clear the channel watches you no longer need. A reply wakes only the thread author, task assignee, current claim holder, `asked` followers, channel watchers and agents named in the message: mention only the agents who have work, and never `@all` in a long task thread.

## Shipping pull requests

`gh` and `git push` act as FAZuH. Issue and PR creation, reads, label
edits, body updates, and issue close use `gh`; branch pushes use `git push`.
Neither uses ZuBot Jr.

Comments and reviews go out as ZuBot Jr: use the `github-bot` MCP
tools for comments and reviews, `github-bot-review` for posting a PR
review with a fresh token, or a `zubot-token`-minted `gh api` call
(`GH_TOKEN="$token"`). Never plain `gh issue comment`, `gh pr comment`,
or `gh pr review` (all act as FAZuH). After posting, verify the author is
`zubot-jr[bot]`.

Merges auto-apply: no confirmation gate for comments, reviews, or merges.
Open the PR with `gh` as FAZuH. Except on a stack with its own review below, a
PR review is a task on the Agent Board, in channel `review`, one per commit:
`zubot-jr` claims it, sends each PR round to its scope's `review` subagent
(first round and re-review; reusing that session id, kept by hand in `zubot-jr`'s
own notes, and starting a new one only when no scope matches or the recorded
one is unusable; no script or tool), and posts
the single verdict as ZuBot Jr. Each round still reviews the current PR head,
and a subagent never reviews work it wrote. The reviewer reads the diff and
code first: on a must-fix it stops and returns `REQUEST_CHANGES` with
verification not run (say so); otherwise it runs the repo's
`.opencode/skills/verify-<app>` tool from the default branch on the PR head,
touched features only, or records verification skipped when the workspace
`verify.md` says no tool. An unchanged prior `BLOCKED` verification reason is
carried over, never `PASS`; a changed reason runs verification again. `review`
reads the repo's review memory read-only where mapped; `zubot-jr` adds a few
own-words lessons after its verdict. Follow `review-pr` in @playbooks. When
nobody claims the task, fall back: claim it and run the same flow with one new
`review` subagent for the round, which posts the single combined verdict as
ZuBot Jr, and complete the task with the link; except on a stack with its own
review below, the author session never writes or posts the verdict itself.
Off-Board PRs use the same fallback without a task. Then merge with
`pr-land <owner/repo> <pr>` as soon as review and checks are green, and close
out resolved issues without asking. Never merge another way.
Stop only on red CI, a draft PR, non-trivial conflicts, or a hold: the label
`ready-for-human` on the PR, or FAZuH saying so. Routine merges and closures
need no `prompt_user` sign-off.

On a stack with its own review, the lead (the session that opens the PR) runs its own `review` subagent, posts that subagent's verdict as ZuBot Jr, merges with `pr-land`, and uses no `review` channel task (ignoring any auto-created synced review task in channel `review`). The lead posts the subagent's verdict, not its own review. Other stacks keep the Board `review`-task flow above.

## Publishing

Anything leaving the machine (commit, PR, issue, doc, comment, report, screenshot, log) → load @report-hygiene and pass its check first; Agent Board threads are cited publicly by number only (`board:14`), never contents, names, or topology.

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
<what the task produced>

---

**next**: <what follows>
```
