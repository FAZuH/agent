# Global Instruction

Rules for every session. Host AGENTS.md holds host-only facts (paths, credentials, commands).

## User prompts

Use `prompt_user`, not the `question` tool, for follow-ups, decisions, sign-offs, and steps the user must run. Never paste the prompt into the reply.
- Default is non-blocking (omit `block`): fire it, then continue independent work; the answer arrives as a new message.
- `block: true` only when the user explicitly asks to wait for the answer in this turn.
- One kind per call: `questions` or `procedures`, never both. `description` is required, at most 35 characters.
- After interruption or compaction, recover stored prompts with `prompt_list` before asking again; pending, deferred, dismissed, or missing answers grant no approval.

## Agent comms — mail only

Talk to other agents and sessions through the prod mail MCP (agent-mail), never the OpenCode session API: session-API replies do not reliably surface in the sender session. Load @mail-identity on first mail use. Check your inbox at session start and after compaction.

## Shipping pull requests

When you ship a pull request, post a review comment on it as ZuBot Jr (the
`github-bot` MCP) describing how you verified it: what you ran, what you saw
before and after, which tests passed or failed. Short and factual. When the
change is visual, attach before/after screenshots. Pull requests only, not
issues.

Merges auto-apply: no confirmation gate for github-bot writes or PR merges.
Open the PR, merge as soon as required checks are green (merge commit, never
squash), and close out resolved issues without asking. Stop only on red CI,
a draft PR, non-trivial conflicts, or an explicit FAZuH hold. Routine merges
and closures need no `prompt_user` sign-off.

## Publishing

Anything leaving the machine (commit, PR, issue, doc, comment, report, screenshot, log) → load @report-hygiene and pass its check first; internal mail is cited publicly by identifier only (`<mail-name> / thread_id <id> / <subject>`), never contents, addresses, or topology.

Something broke or confused you? File a papercut.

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
