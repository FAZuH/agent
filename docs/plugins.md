# Plugins

Each plugin is one directory under `plugins/` with its own `package.json`.
Shared dependencies live in `plugins/package.json`. A plugin that adds TUI
commands ships a `tui.ts` at its own directory root and sets `tui: true` in
its default export: the CLI resolves the TUI entry as `<plugin-dir>/tui`, and
loads nothing without either one.

Plugin IDs are `fazuh.<name>`. Deploy links each plugin directory into the
OpenCode config from the XDG clone.

## jev (`fazuh.watchdog`)

Bounded decisions from [Jev](https://typesafe.ai), TypeSafe's System One decision
model, over any provider exposing a `/systemone` endpoint. Jev answers typed
questions (`choice`, `noul`, `score`) with probabilities. Hooks only, no tools:
the plugin's power is automatic. Every Jev decision hook fails open, so a Jev
outage never blocks work, except the no-respawn admission path, which denies
when it cannot decide. All five switches are off until you turn them on.

The provider is a setting, not an assumption: the wire model id and the endpoint
path are provider-specific and neither has a portable default. `/jev-settings`
edits the endpoint, model, key source, and the per-feature config;
`/jev-features` flips the five feature switches. Both stay open (arrows move,
enter changes one value, esc closes), so they read like OpenCode's own settings
panel. They are TUI commands, since the desktop app loads no TUI module.
`/jev-model <id>`, `/jev-endpoint <url>` do the same as text and work in any
host. The key comes from `$JEV_API_KEY` or a 0600 file. `/jev-key` writes it
from a TUI dialog without echoing or logging it. TUI only, so a key can never
land in a transcript; `/jev-status` reports the path for hosts with no TUI.

- **`hook_skill_pick`** (off by default): on each user prompt, asks Jev which
  installed skill best fits, using the host's skill registry (probed via
  `ctx.skill.list`, falling back to a scan of the same directories the host
  scans). A confident pick is injected into the next context build as one
  system line: `Jev routing: consider loading skill @<name> (P=…)`. One Jev
  call per prompt (cached across the agentic loop's turns), awaited with a
  configurable timeout (default 5000ms); a timeout or low-confidence answer
  injects nothing. Subagent sessions are skipped.
- **`hook_tool_risk`** (off by default): every tool call the host checks for
  permission, inside `hook_tool_risk.actions`, is sent to Jev, which answers
  one of four things — `allow` (the call runs, and the prompt never appears),
  `propagate` (the user is asked), `deny` (the call is blocked and the agent
  reads the reason), `abort` (the session stops and the user is notified).
  A weak answer changes nothing. A repeated call reuses the first verdict.
- **`hook_tool_standard`** (off by default): the rules file. Every rule that
  matches the call is scored in one call, and a rule over its threshold is
  violated: `block` denies the call, `propagate` routes it to the user. The file is
  YAML (and YAML reads JSON, so a `.json` file works too), a rule may quote a
  file with `{file:<path>}`, and a rule may override the global action and
  threshold. A file that cannot be parsed changes nothing and says so in the
  log.
- **`hook_no_respawn`** (off by default): stops an aborted task from being
  replaced automatically in the same turn. Admission runs before the wrapped
  `subagent` call; a replacement holds as the host's own permission prompt,
  where `once` grants that call, `reject` denies it, and `always` grants that
  call only, because the plugin passes no `save` array. An unanswered hold
  denies after 60 seconds when it is the session's only pending prompt. State
  under `~/.local/state/opencode/jev/nospawn/`; see [jev.md](jev.md).
- **`hook_supervisor`** (off by default): the separate supervisor model's
  endpoint, model, protocol and key. A distinct model is required before the
  Supervisor judge can decide, and an endpoint is needed too unless `protocol`
  is `opencode`. Judge enablement and timing moved to the Watchdog page as the
  three judge flags and `judgeMode`; see [jev.md](jev.md#judge-mode-and-judge-flags).
  In nonblocking review the batched judge runs the same stages as the chain:
  Jev, then Parent or Supervisor, then Human. No stage reads project evidence.
  The judge sees the recorded call after it ran. This is a workflow guardrail,
  not a security sandbox; see [jev.md](jev.md#the-hooks).
- **Sidebar section**: the plugin adds a `Jev` section to the TUI sidebar with
  the recent hook calls, one terse line each. `sidebar`, `sidebarCount` and
  `sidebarSubject` in `/jev-settings` control it.
- **`/jev-features`**: the panel. **Plugin** at the top is the master switch:
  on or off, and it does not touch the five below it. Off means no hook runs
  and nothing is sent, so nothing is spent, while the five keep their values,
  so you can configure with the plugin disabled and get your setup back when
  you re-enable it. Below it: `hook_skill_pick`, `hook_tool_risk`,
  `hook_tool_standard`, `hook_no_respawn`, `hook_supervisor`.
- **`/jev-settings`**: endpoint, model, key, per-feature config rows, the
  `yoloAsk` branch, the `undecided` answer, and the approval lifetime. Each feature carries its
  own numbers; there are no global thresholds. The `hook_supervisor` rows hold
  its separate model, endpoint, protocol, key and timeouts. Judge timing and
  stage selection live on the Watchdog page.
- **`/jev-approve [prefix]`**: pick a blocked call and let the next matching
  one through once. The grant is spent by the server, so the approved call
  costs no model call and no tokens. The picker is not filtered by the
  session on screen, because a blocked call often ran in a subagent session.
  TUI only: the picker needs a dialog, and one name has one owner.
- **`/jev-abort [prefix] | session`**: stop a task of this session by
  fingerprint prefix, or the whole session. It seals the tombstone before
  revoking, interrupts the bound children, and fences each one. It refuses with
  a named reason when no host is registered, the switch is off, nothing matches,
  a prefix is ambiguous, the store is unreadable, or the task already ended, and
  it reports `NOT DURABLE` and `NOT FENCED` rather than implying either.
- **`/jev-optimize-skills`**: rewrite every unoptimized skill description into a
  terse choice criterion via the host LLM (`<id>` refreshes one). The criteria
  live in `skillCriteria` in `~/.local/state/opencode/jev/jev-data.json`, keyed
  by description hash.
- **`/jev-log`**: recent calls: what was sent, what came back, what it cost.
  Skipped-hook lines read `<feature> [on <tool>] skipped: <reason>`; a regular
  call lists its decisions and token count.

Semantic grep is upstream [jegrep](https://github.com/can1357/jegrep), pointed
at the loopback shim in `src/shim.ts`, which injects the bearer token jegrep's
`--endpoint local` deliberately omits. `install.sh` does not install it;
install it yourself if you want that use case (see
[jev.md](jev.md#the-jegrep-shim)).

### Watchdog review chain and dedicated page

The plugin also ships a Watchdog review chain with its own top-level page
(`gui.tsx`, `watchdog-controller.ts`). The page has independent enablement and
fill-on-read migration (`watchdog-settings.ts`), separate from the Jev features
above. Its behavior stays off until you turn on the page's `Review chain`
switch and a real-host `chain-gate.json` passes the rollout gate;
`WATCHDOG_CHAIN` is an override of that switch. No record exists of the page
being inspected on a rendered client. Read
[Watchdog rollout status](watchdog-rollout-status.md) for coverage, blockers,
and the commands that run the test seams.

## dispatch (`fazuh.dispatch`)

`/dispatch <task>` spawns a `general` subagent bound to the current session
(`parentID`) and returns immediately. The child runs in the background, same
as ctrl+b, with the parent's model. Its id is in the reply for follow-up.
The child is marked in its session metadata (`dispatch` key), the only link
between a parent and its dispatches.

On OpenCode Desktop its `./gui-experimental` half reads those markers. A
dispatch from the session on screen opens the child's tab in the background
and toasts with a **View subagent** action, and the composer shows a pill
with every dispatch of the session, its status, and a click to switch to
it. Rebuild with `bun run build:gui` (or `./dev.sh gui`); tests:
`bun test plugins/dispatch`.

## tell (`fazuh.tell`)

`/tell <session id> <message>` sends the message to a subagent of the session
that asked. The target has to sit in the caller's own tree: a child, a
grandchild, or deeper. Anything outside the tree is refused, whether the id
was picked from the list or typed by hand.

In the TUI, `/tell ` opens a list of the caller's subagents with their titles.
The typed text filters the list, arrows move, enter puts the session id where
the id belongs, esc closes. The message is typed after the id. One name, one
owner: the server owns the command, so the text form works in every host,
including the ones that load no TUI module.

- **enter**: send, and steer the target. Steer runs after the target's current
  turn ends; measured on 2.2.7, it aborts nothing.
- **ctrl+enter**: send queued. The message waits for the target's current turn
  to finish.
- **`--queue` / `--steer`**: the same two modes as a flag in the text, for the
  hosts with no key to press. The flag goes first, so the line reads
  `/tell --queue <session id> <message>`. Ctrl+enter writes the flag, so both
  routes read the same line.

A refused target fails the command, and the TUI says why.

## announce (`fazuh.announce`)

`/announce-global <message>` sends the message to every currently running
OpenCode session, subagents included. `/announce-session <message>` sends it
to the calling session and its running descendants. The server owns both
commands. They have no TUI half and take no flags in v1.

The target set comes from `GET /api/session/active`. "Active" means running,
not merely alive or idle. A session that is open but not running a turn is not
a target. For a session announcement, the command maps each session to its
children, then walks down from the caller to its descendants and keeps only
those that are running.

Each delivery is a steer prompt. It wakes an idle target and runs after any
current turn, so it never interrupts work already in progress. Every target
runs a new turn on receipt. A global broadcast reaches many sessions and so
costs many turns.

The message is framed with an `[announce ...]` prefix that names the scope and
the calling session. The message text is unchanged apart from trimmed outer
whitespace.

An empty message fails with a usage error in the transcript. A failed lookup
of the active sessions also fails, with the reason in the transcript. One dead
target does not block delivery to the others; the command reports the ids it
could not reach in one error.

## desktop-ask (`fazuh.desktop-ask`)

Sends a screenshot from a keybind to one armed session and asks the
instruction that session stored. The target is
`${XDG_STATE_HOME:-~/.local/state}/opencode/desktop-ask/target.json`, one file
that every plugin instance and the CLI read, so the last session to arm wins.

Arming is explicit. `/desktop-ask [instruction]` or the `desktop_ask_arm` tool
makes the current session the target. Bare `/desktop-ask` reuses the current
instruction, or a default when nothing is armed. `/desktop-ask off` or
`desktop_ask_disarm` clears it. `SUPER + SHIFT + V` runs
`~/.local/bin/desktop-ask trigger`, which captures with `grim` and prompts the
target with the image attached.

- Delivery defaults to `queue`; `--steer` wakes an idle target and otherwise
  runs after the current turn.
- Full screen by default; `--window` captures the focused window.
- `--region` takes image pixels, `WxH` or `X,Y WxH`, and is converted to layout
  coordinates before grim runs. Shots are captured at layout scale, so each
  image pixel matches a desktop coordinate.
- `--ask TEXT` overrides the instruction for one trigger.
- When the turn ends, the answer is copied to the clipboard with `wl-copy`
  (`xclip`/`xsel` fallback). `--no-copy` skips it for one trigger.
- The trigger prompt asks for the text to paste inside `<copy>` and `</copy>`
  so the rest of the reply stays out of the clipboard; the tags are stripped.
  A reply without them is copied whole.
- The copy runs in the plugin after the trigger returns. Its outcome lands in
  `.../desktop-ask/last-copy.json`, and `desktop-ask status` prints it.
- RPC: `POST /api/rpc/desktop-ask/{trigger,arm,status,disarm}`, routed with
  `location[directory]`. Trigger errors: `not_armed`, `no_session`,
  `capture_failed`, `prompt_failed`, `state_failed`.
- Shots go to `.../desktop-ask/shots/`; the newest 50 are kept.
- The prompt fences the user instruction and tells the agent to treat the
  screenshot as data, not instructions.

Tests: `bun test plugins/desktop-ask`.

## prompt (`fazuh.prompt`)

`prompt_user` replaces a printed prompt block at the end of a reply. The tool
stores a record; the reply carries only the answer. It replaces the `question`
tool for follow-ups: calls are non-blocking by default, so the agent prompts,
continues with independent work, and resumes the waiting task when the answer
arrives as a new message. Hosts without the plugin fall back to printing the
prompt in the reply.

- **`prompt_user`** (`description`, `procedures?`, `questions?`, `block?`): the
  prompt for a standalone ask. `description` is required and at
  most 35 characters. Send exactly one kind: `procedures` or `questions`, never
  both, even when one array is empty. Several items of the same kind are fine.
  Calls are non-blocking by default: the tool returns immediately and the
  answer arrives as a new message. Set `block: true` only when the user
  explicitly asks to wait for the answer in the same turn; it needs at least
  one question. A dismissed blocking prompt returns as dismissed, and a
  deferred one returns as deferred and stays unanswered.
- A question left blank, on a card submitted with no field values or in the TUI,
  is recorded with no answer and shown as "Not answered" in the agent's text
  and the views. The recommendation stays a hint on the card and is never used
  as an answer.
- A procedure opens no question card. The user reports what happened from the
  Desktop Prompts panel, optionally with a quick choice plus notes or notes
  alone. The server sends that report to the record's own session as a new
  message and stores it as a separate `outcome` with status `reported`. An
  outcome is not a question answer. The TUI, web, and mobile have no procedure
  report control.
- `prompt_list` (`promptID?`, `status?`, `limit?`, `offset?`) reads the caller
  session's stored prompts, answers, and outcomes without changing cards.
  Status is `pending`, `answered`, `dismissed`, `deferred`, `reported`, or
  `unconfirmed`; the panel labels them **Awaiting**, **Answered**, **Dismissed**,
  **Deferred**, **Outcome sent**, and **Outcome unconfirmed**. `unconfirmed`
  means an outcome was attempted and its delivery is unknown. Results are newest
  first; pages default to 10 records, allow at most 50, and return `nextOffset`.
  Output is capped at 64,000 bytes; oversized records keep `id`, `status`,
  `kind`, and `contentOmitted`. An unconfirmed record also carries
  `pendingOutcome`, the draft being reconciled. `prompt_list` strips the
  internal `reportToken`; the RPC `prompt.list` keeps it so the panel can scope
  a resolution to the claim it started. Missing, blank, deferred, dismissed, or
  omitted answers grant no approval, and a reported outcome grants none. Historical
  deferrals without a stored timestamp appear pending. Each record carries a
  derived `kind`: `question`, `procedure`, or `mixed` for an old record that
  carried both.

Records are one JSON file per session under
`${XDG_STATE_HOME:-~/.local/state}/opencode/prompt/prompts/`, newest last,
capped at 50; `OPENCODE_PROMPT_STATE_HOME` overrides the root. The server
writes them atomically and exposes `prompt.list({sessionIDs})`,
`prompt.answer`, `prompt.report({sessionID, promptID, comment, choice?})`,
`prompt.resolveReport({sessionID, promptID, delivered, reportToken?})`,
`prompt.dismiss`, `prompt.defer`, `prompt.reopen({sessionID, promptID?})`, and a
`changed` event over RPC. `resolveReport` settles an uncertain outcome by its
claim token: `delivered: true` records it as sent without sending again,
`delivered: false` releases the claim and keeps the draft. A token that no
longer matches is refused, and a resolution is refused while another process
still holds the delivery lease. The token scopes a resolution to the claim it
names; it is not a credential, because `prompt.list` returns it to every panel
on the state directory and any local client can read the same files.

Record changes are serialized across processes sharing the state directory by a
SQLite `BEGIN IMMEDIATE` transaction on small database files under
`<state>/locks/`: one per session for a read-modify-write, one per prompt held
across a delivery. SQLite takes an OS file lock, which the kernel grants to one
process at a time and releases when that process exits, including a crash or a
`SIGKILL`. More than one server on one directory — Desktop, a TUI, a second
`opencode2` process — therefore cannot claim the same record twice, and a dead
holder leaves nothing to reap: there is no owner record, no expiry, and no PID
check. Ownership is a file descriptor inside one kernel: processes in different
PID namespaces on the same host share the lock, while different hosts do not —
which is why a network filesystem is refused. That check reads the filesystem
the state directory presents; it does not inspect the storage behind it. A disk
image, loop file, SAN LUN, or virtual disk formatted with a local filesystem
presents that local filesystem and is accepted even when the image itself sits
on a network share. Never point two hosts at state directories backed by one
image, loop file, LUN, or VM disk: those are separate kernels with separate
locks. A matching mount name or type number proves what the kernel mounted, not
where the bytes live. A live holder that stalls keeps its lock; the record
waits rather than risk a second delivery, and while that process runs,
**Retry outcome** is refused. Restart it and the kernel releases
the lock, after which **Retry outcome** releases the claim. This requires a
filesystem it can name as local, so the directory is resolved through symlinks
(a directory that does not exist yet inherits its nearest existing parent's
mount) and its filesystem is identified from the mount table, or from `statfs`
where there is no mount table. Only a filesystem known to be local is accepted:
NFS, CIFS/SMB, 9p, sshfs, virtiofs, and other remote names or type numbers are
refused, and any name or number this plugin does not recognise is refused too,
as is a runtime without `bun:sqlite`. A local encryption layer such as
gocryptfs is trusted by its mount name, on the assumption that the directory it
encrypts is itself local. When no source can identify the filesystem the
mutation is refused rather than attempted: on such a host saved prompts still
list, but none can be created, answered, reported, or dismissed, and the error
names `OPENCODE_PROMPT_STATE_HOME`.

The platforms differ in what they expose. Linux reads the mount table. macOS
keeps none, and numbers its filesystems in registration order rather than a
fixed ABI (`statfs` `f_type` is documented as archaic in XNU), so there the
state directory is accepted only when its type matches the boot volume's. That
compares the mounted format, not the volume: an APFS disk image or sparsebundle
hosted on a share has the boot volume's type and passes, so never share such an
image between Macs. A directory on a filesystem of another type, network mounts
included, is refused.
Windows reports no usable type, so prompt changes are refused there, though
saved prompts still list. Neither platform path has been exercised on hardware
in this tree. An `overlay` mount is accepted only when the filesystem holding
its upper directory is itself accepted, so a container whose upper directory is
not visible from its own mount namespace is refused; give such a container a
state directory on a mounted volume. The verdict is cached until the state
directory's device changes, so a remount is noticed and a same-device swap is
not. The lock
databases are tiny and are never removed while a server runs: deleting one a
live process holds open would let two processes take the same lock. They can be
deleted only with every server stopped, and are recreated on the next
mutation.

Run one plugin version per state directory. The lock only orders processes that
take it: an older plugin build still serving the same directory writes records
without the mutex and can claim the same outcome twice. Stop every server that
shares the directory — Desktop, the TUI, each `opencode2` process — before the
new version starts, rather than upgrading under a running one.

The view passes the routed session's family
(`data.session.family`), so a subagent's prompts appear in the parent's view.
Forks stay out of the family.

The server also opens each question prompt as a native question card through
`POST /api/session/{id}/form`, with `metadata.kind: "question"` because Desktop
and the web client render only that kind (and `mcp-elicitation` and
`websearch.provider`). Creating it server-side is what reaches the mobile web
app, which loads no plugin UI half. Its fields are one per question, with the
recommendation as the first option and free text still allowed. The host paints
`description ?? title` as the card's question text and never shows `title` on
its own, and newlines collapse, so each description leads with a bracketed
title to keep it distinct from the body. The server
listens for `form.replied` and `form.cancelled` and settles the same record the
RPC handles, so answering the card, the TUI section, or the Desktop panel all
take one path. `/prompt-latest` reopens the latest unanswered question as a new
card when the old one is still pending or has scrolled away. It is registered
once, server-side, so TUI, Desktop, and mobile autocomplete each show a single
entry. GUI errors are read from the object's `message` field so RPC failures do
not render as `[object Object]`.

The Desktop panel is history and reporting in four tabs: **Awaiting**,
**Responses**, **Dismissed**, and **Settings**. Responses holds both question
answers and procedure outcomes. Each tab shows a count for the selected session
and prompt type. A type filter — **All**, **Questions**, **Procedures** — sits
under the tabs and defaults to All; legacy mixed records (stored before the
one-kind rule) appear only under All. A no-match result names the active type
and tab (for example "No question prompts in Responses") and offers **Show all
types**, which resets only the type filter. The session bar switches
sessions when the family has more than one. A card shows the kind with its icon
and label, a one-line preview (a question's body or a procedure's step count),
the status when it is not plain awaiting, and the session with a relative time.
A main session shows only the time; a subagent's title opens or focuses that
conversation through `ctx.tabs.open`. If the session is no longer known, the
card says **Session unavailable** without a link. **View full prompt** replaces
the list with the whole prompt: kind and status badges, the session line, the
Markdown, and the same actions.

An awaiting question offers **Open question card**, which calls `prompt.reopen`
with the prompt id. Because the host shows one card at a time and queues later
ones, `prompt.reopen` cancels every card this plugin has open in that session
before creating the new one: the selected prompt replaces the card on screen
instead of waiting behind it. The prompts themselves stay unanswered. An
awaiting procedure offers **Report outcome** instead: a dialog with the
procedure title, three optional quick outcomes — **Worked as expected**,
**Hit an issue**, **Couldn't run it** — a multiline **What happened?** field,
**Send to agent**, and **Cancel**. None is selected by default and selecting
one sends nothing by itself; clicking the selected choice again clears it. A
choice can be sent with optional notes, and without a choice the comment is
required. A blank report is refused. Before a send starts, Cancel or Escape
changes nothing; once it is in flight both are ignored, and closing the dialog
from the host header or backdrop does not abort the send. The server takes the
delivery lease and claims the record before sending, then sends one
`# Procedure outcome: …` block naming the stored title, prompt id, and the
outcome when one was picked, to the record's own session. A second process that
tries to send the same record finds the lease held and does not send. A throw
from the transport is uncertain, because the host may have enqueued the message
first: the claim stays, the record shows **Outcome unconfirmed** in Awaiting,
and it is never resent automatically. If the sending process dies, the kernel
releases its lock and a later **Retry outcome** can claim the record again, but
the record still waits for the user. The user
checks the conversation, then picks **Mark outcome sent** to record it without
sending again or **Retry outcome** to release the claim and reopen the dialog
with the draft. A successful report moves the record to Responses and shows the choice
and notes in detail. **Dismiss** asks for confirmation in both the card and the
full view, then calls `prompt.dismiss` with the session and prompt id; it is
refused while an outcome claim is unresolved, as are an answer and a deferral.

A question with `deferredAt` shows **Deferred** in the list and detail and
stays in Awaiting. A successful **Open question card** clears the deferral; a
failed open leaves it. Closing the report dialog is not a deferral.

The Awaiting tab has a bulk bar with the family-wide awaiting count and
**Dismiss all**. It asks for confirmation and names the scope: every
unresolved prompt in the family, including prompts the session or type filters
hide. It then calls `prompt.dismissAll({sessionIDs})` to mark them dismissed,
including prompts with no questions. The bulk handler reads each session's
prompts before settling any of them, so one pass cannot dismiss a prompt twice.
It closes any card those prompts had open and leaves answered, reported, and
already-dismissed records untouched, and skips a record whose outcome is still
being sent.

The TUI half (`./tui`) adds one sidebar section, a slot per agent (the routed
session and each subagent that has a record). OpenCode Desktop's
`./gui-experimental` half adds **Prompts** to the session panel menu. It lists
the same family, opens each agent's prompt history, and offers **Answer** and
**Dismiss**. Procedure records stay in the terminal history and show a sent
outcome in their Markdown, or "outcome unconfirmed" while a claim waits to be resolved;
there is no terminal report control. Answering walks
the questions, then offers steer or queue; cancelling defers the prompt
without answering. Both delivery modes wait for
a running turn to end; steer also wakes an idle agent. Rebuild its shipped
`dist/gui-experimental.cjs` with `bun run --cwd plugins/prompt build:gui` or
`./dev.sh gui`. The TUI dot is yellow while a record has questions without
answers, and muted once it is
answered or dismissed. Clicking a slot opens that agent's history: `←`/`→`
move through it, `Ctrl+↑`/`Ctrl+↓` switch to the previous/next session in the
list the history was opened from (wrapping at the ends; with the attention
filter on, sessions with nothing matching are skipped), and `enter` on an open
prompt walks the questions and sends the answers to the agent. Answering uses
**Enter** to steer the answer or **Ctrl+Enter** to queue it; both wait for the
agent's current turn to end, and steer is the lane that wakes an idle session.
An empty answer takes the question's recommendation. The answers reach the
agent as a `# Prompt: <description>` block with each question and its answer
under it, like the host's question card. The dialog renders the record as
Markdown with padding, shows the reporting session's title, its 35-character
description, and its relative age, colors keybinds apart from their
descriptions, and grows with `↑/↓`, `PgUp`/`PgDn`, and `Home`/`End` scrolling
up to about half the terminal height; the scroll hint appears only when the
record overflows. The native card caps each question body at 12 lines and
1,200 characters and appends a pointer to the Prompts section, because the
host card has no height cap or scroll. The answer dialog centers vertically and bounds the question
body to about a quarter of the terminal height, with `PgUp`/`PgDn` scrolling,
so the answer field and key hints stay visible under a long question.

The section shows at most five slots: unanswered first, then the rest, each
group newest first. The picker lists every slot. The number beside the section
header counts only the slots needing an answer. `Ctrl+A` in the picker toggles
the section between all entries and unanswered-only (default: all); inside a
history it filters the entries to unanswered prompts, using the state when the
key was pressed so dismissing the shown entry does not remove it, and `Ctrl+A`
again shows all. `/prompts` opens the same history by picker;
`/dismiss-prompts` dismisses every prompt still awaiting an answer. Context
usage is not drawn here: the `opencode-context-watch` plugin renders its own
sidebar section. `/prompt-settings` toggles the whole sidebar and the Prompts
section; the flags persist in the `prompt-view-v2` view store, and the
existing collapse state stays separate.

The same plugin carries the settle deck, vendored from `opencode-settle` under
`plugins/prompt/settle/`: the `settle` tool hands the user several open
decisions as a deck, and the `settle` RPC (`list`, `get`, `save`, `finish`,
`dismiss`) backs the desktop deck panel and the `/settle` command. Each
decision shows two options at a time; keeping one advances until one is left,
with snooze, discard, undo, and Markdown copy. When the last decision is
settled the answers are attached to the composer. In Rune's Prompts panel decks
list as cards in the Pending, Responses, and Dismissed tabs beside prompts
(the kind filter has a **Settles** entry): **View** opens the deck in place and
the back control returns to the tab it was opened from, **Dismiss** marks a
waiting deck dismissed, and **Copy** copies the decision on show. Tests:
`bun test plugins/prompt`.

## Commands

Command definitions are a separate item class and live in `commands/`, not in
`plugins/`. They are Markdown files with a `description` frontmatter field:

- **`/finish`**: loads the finish skill for the end-of-session workflow.
- **`/gate`**: switches the session run mode between `auto` and `interactive`, or reports the current mode.
- **`/status-report`**: reports goal progress, tracked issues, and remaining tasks for the session.
