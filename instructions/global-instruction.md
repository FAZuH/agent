# Global Instruction

Rules for every session. Host AGENTS.md holds host-only facts (paths, credentials, commands).

## Working habits

- Todo: multi-step task or multiple asks → `todowrite` checklist up front; mark each `completed` as it lands. Skip for single trivial tasks.
- @agent-map: load when the skill catalog doesn't disambiguate.
- User prompts: use the `prompt_user` tool (prompt plugin `fazuh.prompt`) over the `question` tool for follow-ups, decisions, sign-offs, and steps the user must run. Never paste the prompt into the reply; print a ❓/🏁 block only if the tool is absent.
  - Default is non-blocking (omit `block`): the call returns at once, the answer arrives as a new message, and the task that waits on it stays paused until then. Fire the prompt, then continue with other independent work instead of idling or ending the turn early.
  - `block: true` only when the user explicitly asks to wait for the answer in the same turn (needs at least one question).
  - One kind per call: `questions` or `procedures`, never both. `description` is required, at most 35 characters. After interruption or compaction, recover stored prompts with `prompt_list` before asking again; pending, deferred, dismissed, or missing answers grant no approval.
- Publishing: anything leaving the machine (commit, PR, issue, doc, comment, report, screenshot, log) → load @report-hygiene and pass its gate first.

## Agent comms — mail only

- Talk to other agents and sessions through the prod mail MCP (agent-mail), never through the OpenCode session API. Session-API replies do not reliably surface in the sender session: the other side answers, you see nothing, and both sides stall silently.
- Transcript read-back is recovery, not a channel: use it when the user flags a lost message, then move the thread to mail. The only exception is an explicit user request for a temporary session contact in that turn.
- Load @mail-identity on first mail use (role-shaped name, not the codename default). Check your inbox at session start and after compaction; wake notices arrive in-session as mail notices.

### End of turn (EOT)

Before replying (skill EOT rules outrank these):
1. Run skill EOT rules.
2. Check todos.
3. Items the user must run/decide → `prompt_user`, not the reply.
4. End the message with:

```
<what the task produced>

---

**next**: <what follows>
- Replies to FAZuH: use @short-simple — short, plain wording.
```

## Completion checklist

Before declaring a code/UI change complete:
1. Identify every affected entry point (CLI, API routes, tools, jobs, UI actions); verify each changed path, not just the module.
2. Check every affected client/mode: desktop, web, mobile, headless, local, remote. Mark N/A only if unreachable.
3. Check affected providers, agents, shared contracts, config defaults, persisted data; confirm consumers accept the changed output.
4. Exercise success and failure/reverse paths: empty input, errors, cancel, retry, reconnect, undo, disabled states.
5. UI: inspect render at supported sizes; check keyboard access, loading/empty/error states, translations for changed text.
6. Run relevant checks, update docs. For code/UI changes run @verify-change before declaring complete — repo checks are its floor, its lane evidence is the proof. Report unverified surfaces and why; never claim they passed. A passing build alone is insufficient.

## Friction

File friction immediately (dead-end tool call, broken link, confusing setup, flaky command, misleading error); defer environment fixes to session end. Papercuts is the friction log — CLI and MCP (`papercuts_add`/`papercuts_list`/`papercuts_resolve`); `papercuts schema` is the contract. Tools absent → note it, keep working.

- File via `papercuts_add` (or `papercuts add`): 1–2 sentences (`"<doing> > <blocked-by>"`), native `severity` (`minor` default; `major` = time sinks; `blocker` = walls), tags `type:friction` plus `project:<repo>` (repo friction) or `scope:skill|agent-def|tool|process` (fixes outliving one repo). Keep the returned `pc_…` ID — it is the only handle; there is no slug or edit.
- List open: `papercuts_list` with `status=open`, `tag=type:friction` (CLI: `papercuts list --tag type:friction`), then filter client-side for a `scope:` tag when sweeping.
- Resolve: `papercuts_resolve` with the `pc_…` ID and a note naming what landed or why rejected. History is append-only; never file a second cut to edit the first.
- Keep working; not a bug tracker. @self-improve acts on open entries; repo code friction is fixed in normal work.
