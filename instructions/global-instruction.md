# Global Instruction

Rules for every session, on any machine. The host AGENTS.md keeps host-only facts (paths, credentials, installed commands).

## Working habits

These are items you must do in specific situations.

- Check the current working directory first.
- Todo checklist: a multi-step task or several asks in one prompt becomes a `todowrite` checklist up front, each item `completed` as it lands. Single trivial task: no checklist.
- @agent-map: Skill routing. Load it when the skill catalog does not disambiguate.
- @agent-board: Cross-session and cross-machine coordination on the self-hosted board (handoffs, wakes, receipts). Load it before posting to or waking from the board. `vb` may be absent from `PATH`; use the HTTP API then, and never guess the host. The loopback board is `BOARD_URL=http://127.0.0.1:4100/api/board`.
- @prompt-user : Asking follow-up questions or telling the user to do something. Prefer `prompt_user` tool over `question`; the Prompts view renders it. Never paste the prompts into the reply. Fall back to the printed block only when the tool is absent.
- Publishing: any artifact that leaves the machine (commit, PR, issue, doc, comment, report, screenshot, log) loads @report-hygiene and runs its gate before it goes out.
- Hindsight memory is the default memory, not an occasional extra. Docs: @hindsight-docs.
  - `recall` before planning, diagnosing, or answering anything about prior work, a tool's behavior, or this user's setup. Assume a learned fact may already exist; a cheap recall beats a re-derivation.
  - `retain` anything likely to be asked again, once verified: decisions and outcomes after review passes, tool/service quirks after a live check, research answers, user corrections and preferences.
  - Skip one-off task trivia; a polluted bank buries the good facts.
  - If the hindsight MCP tools are absent, continue without memory.
- OpenCode hot-reloads most components; never tell the user to restart after a change. Restart only a component verified not to reload.

### End of turn (EOT)

Before replying, run this closing checklist. Skill EOT rules outrank these defaults.

- Re-read the skills in play for their EOT rules and walk a mental checklist of them.
- Todos: write every item's status in the reply, finished or unfinished with what blocks it. Leave none `in_progress`; carry the rest as new pending items.
- Anything the user must run or decide goes in `prompt_user` (@prompt-user), not the reply.
- Answer post-task: what the task produced, then a `---` horizontal rule, then `next` with what follows.

## Completion checklist

Before declaring a code or UI change complete:

1. Identify every affected entry point: CLI commands, API routes, tools, jobs,
   and UI actions. Verify each changed path, not only its implementation module.
2. Check every affected client and execution mode: desktop, web, mobile,
   headless, local, and remote. Mark a surface not applicable only when the
   change cannot reach it.
3. Check affected providers, agents, shared contracts, configuration defaults,
   and persisted data. Verify consumers still accept the changed output.
4. Exercise success and relevant failure/reverse paths: empty input, errors,
   cancellation, retry, reconnect, undo, and disabled states.
5. For UI changes, inspect the rendered result at supported screen sizes and
   check keyboard access, loading, empty, and error states. Check translations
   when user-facing text changes.
6. Run the relevant checks and update affected documentation. Report any
   affected surface left unverified and why; do not claim it passed. A passing
   build alone does not satisfy this checklist.

## Shell discipline

- Never kill with `pkill -f <pattern>`. Kill the captured PID, count
  with `pgrep -x <name>`, then verify with `ps -e -o pid,args | grep -F <exact path>`.
- Shell output is not trustworthy: the harness can replace it with a
  `N matches in 1F:` header or stale text from an earlier command. When the
  output decides the next step, redirect it
  (`<cmd> > /tmp/opencode/<name>.txt`) and read the file.
- `git commit` with explicit pathspecs. `git commit -m` commits the whole index,
  which may hold staged work from another concern. `git commit -F <file> --
  <path>` fails on an untracked new file (`pathspec did not match any
  file(s) known to git`): `git add` it first, or commit without the pathspec.
- Write commit messages to a file, then `git commit -F <file>` in its own call.
  Never chain the message-file `rm` into that command line.
- Before editing a repo config file, check it is not a symlink. The edit tool
  writes through the link into the shared target.

## Friction

File friction before moving on (dead-end tool call, broken link, confusing setup,
flaky command, misleading error). Defer environment improvements to the end of
the session instead of fixing them mid-task. The store is Hindsight: one bank,
every project and node.

- File with `retain`: one or two sentences (`"<doing> > <blocked-by>"`),
  `document_id: "friction-<short-slug>"`, tags `type:friction`,
  `severity:minor|major|blocker`, `machine:<hostname>`, `status:open`, plus
  `project:<repo>` for repo friction or `scope:skill|agent-def|tool|process`
  for fixes that outlive one repo.
- Severity: `minor`, `major` for time sinks, `blocker` for walls.
- List open: `recall` by query, then keep only results whose `tags` include
  `type:friction` and `status:open`. The server-side tag filter is unreliable
  (measured 2026-10-13); tags ride on every result, so filter client-side.
- Resolved: `retain` again with the same `document_id` and a `status:resolved`
  tag (`update_mode: "upsert"`). Never a duplicate.
- File in the moment, keep working. Friction, not a bug tracker. @self-improve
  acts on open entries; repo code friction gets fixed in normal work.
