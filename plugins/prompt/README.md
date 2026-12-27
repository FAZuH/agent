# prompt (`fazuh.prompt`)

`prompt_user` replaces a printed prompt block at the end of a reply. The tool
stores a record; the reply carries only the answer. It replaces the `question`
tool for follow-ups: calls are non-blocking by default, so the agent prompts,
continues with independent work, and resumes the waiting task when the answer
arrives as a new message. Hosts without the plugin fall back to printing the
prompt in the reply.

- **`prompt_user`** (`description`, `procedures?`, `questions?`, `block?`, `timer?`): the
  prompt for a standalone ask. `description` is required and at
  most 35 characters. Send exactly one kind: `procedures` or `questions`, never
  both, even when one array is empty. Several items of the same kind are fine.
  A question item may also use the `question` tool's fields: `header` for
  `title`, `question` for `body`, and `options` (`label`/`description` pairs)
  listed in the body, with a `(Recommended)` label becoming the
  recommendation. An empty call's error names this expected shape.
  Calls are non-blocking by default: the tool returns immediately and the
  answer arrives as a new message. Set `block: true` only when the user
  explicitly asks to wait for the answer in the same turn; it needs at least
  one question. A dismissed blocking prompt returns as dismissed, and a
  deferred one returns as deferred and stays unanswered.
- A question left blank, on a card submitted with no field values or left blank in the Rune panel,
  is recorded with no answer and shown as "Not answered" in the agent's text
  and the views. The recommendation stays a hint on the card and is never used
  as an answer.
- Both the native question card and the Decisions dialog question card end with
  one optional **Extra note** free-text field per card (not per question). Its
  trimmed text is stored under the reserved non-numeric key `note` in the
  record's `answers` map, delivered as a trailing `Note: ...` block in the
  agent's answer text, and shown in the Rune panel's Responses card and detail
  view. The native form field is keyed `note` with title and description
  **Extra note**. On the Decisions card the note alone never enables sending
  and is not counted toward the 8-question open fallback.
- A procedure opens no question card. The user reports what happened from the
  Rune Prompts panel, optionally with a quick choice plus notes or notes
  alone. The server sends that report to the record's own session as a new
  message and stores it as a separate `outcome` with status `reported`. An
  outcome is not a question answer. Web and mobile have no report control.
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

Dismissing a prompt notifies the owning session without waking it. A single
dismissal (`prompt.dismiss`) sends one synthetic notice (`resume: false`, no
steer delivery) naming the prompt's title, id, kind and question/procedure
titles, the description when it differs from the title, and the dismissal
minute, stating that a dismissal is not an answer and grants no approval. The
notice is sent only on the first transition to dismissed: a repeated dismissal
changes nothing and sends nothing, a blocking `prompt_user` prompt is excluded
because it resolves as a dismissed tool result instead, and a deferral or
native-card cancellation stays silent. If the notice cannot be sent, the
failure is logged and the dismissal stands.

Each prompt carries a timer: `prompt_user` accepts an optional `timer` in
seconds. Omitting it defaults to 3600 seconds (1 hour); a number sets that
many seconds; `null` disables the timer. The choice is stored as `timer`
with its `timerExpiresAt` deadline, and `prompt_list` always reports
`timer` through that rule: a record created before timers existed has no
stored value and loads as `null`, so no historical or restored record gets
a retroactive timer. When the deadline passes with the record still pending,
the server stamps `expiredAt` once, under the session lock, and sends the
owning session one synthetic notice (`resume: false`, no steer delivery)
naming the prompt and stating that it expired unanswered, grants no approval,
and stays open. Expiry never answers, dismisses, or closes the prompt: it
can still be answered, dismissed, or deferred afterwards, and its status
stays `pending` throughout. Answering, dismissing, deferring, or reporting
an outcome before the deadline cancels the timer, so none of them produces
an expiry notice. Reopening a prompt clears any expiry and starts a fresh
timer from the reopen; a `null` timer stays `null`. If the notice cannot
be sent, the failure is logged and the expiry stamp stands. Expiry does not
settle the synchronous `block: true` wait, which still resolves only on an
answer, a dismissal, a deferral, or an abort.

`prompt.dismissAll` coalesces to one notice per affected session, including
subagent sessions, listing each dismissed prompt's title, id and creation
minute earliest first. At most 10 entries are listed per session: when more
were dismissed, the 10 most recent are listed earliest first, followed by
`[and N more older than ...]` naming the earliest listed prompt's time, and
the notice points at `prompt_list` with status `dismissed` to recover the
omitted entries. Answered, reported and already-dismissed records are skipped,
as is a record with an outcome still being sent; a blocking prompt in the
batch resolves its waiter as dismissed and is excluded from the list. Its
scope is every unresolved prompt in the routed family, procedure-only
prompts included.

Records are one JSON file per session under
`${XDG_STATE_HOME:-~/.local/state}/opencode/prompt/prompts/`, newest last,
capped at 50; `OPENCODE_PROMPT_STATE_HOME` overrides the root. The server
writes them atomically and exposes `prompt.list({sessionIDs})`, `prompt.pending()`,
`prompt.answer`, `prompt.report({sessionID, promptID, comment, choice?})`,
`prompt.resolveReport({sessionID, promptID, delivered, reportToken?})`,
`prompt.dismiss`, `prompt.dismissAll`, `prompt.defer`, `prompt.reopen({sessionID, promptID?})`, and a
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
`SIGKILL`. More than one server on one directory — Desktop, a second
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
shares the directory — Desktop, each `opencode2` process — before the
new version starts, rather than upgrading under a running one.

The panel passes the routed session's family
(`data.session.family`), so a subagent's prompts appear in the parent's view.
Forks stay out of the family.

The server also opens each question prompt as a native question card through
`POST /api/session/{id}/form`, with `metadata.kind: "question"` because Desktop
and the web client render only that kind (and `mcp-elicitation` and
`websearch.provider`). Creating it server-side is what reaches every client, including mobile. Its fields are one per question, with the
recommendation as the first option and free text still allowed. The host paints
`description ?? title` as the card's question text and never shows `title` on
its own, and newlines collapse, so each description leads with a bracketed
title to keep it distinct from the body. The server
listens for `form.replied` and `form.cancelled` and settles the same record the
RPC handles, so answering the card or the Rune panel takes one path. `/prompt-latest` reopens the latest unanswered question as a new
card when the old one is still pending or has scrolled away. It is registered
once, server-side, so Desktop and mobile autocomplete each show a single
entry. Panel errors are read from the object's `message` field so RPC failures do
not render as `[object Object]`.

The Rune Prompts panel (`plugins-rune/prompt/`) is the only view. It lists
the session family in Pending, Responses, and Dismissed tabs, with a kind
filter (All, Questions, Procedures, Settles) and a Settings tab for
toggles. A card opens in place: an awaiting question can be answered,
reopened as a question card, deferred, or dismissed; an awaiting procedure
can be reported, reconciled, or dismissed. **Dismiss**, **Dismiss all**,
**Mark sent**, and **Retry** take two presses, with no confirm dialog; a button
pressed once disarms after 5 seconds, or when the tab, kind filter, or
session changes. This plugin is server-only: the panel
drives it over RPC; this plugin ships no UI half of its own.

The Settings page's **Retention** section holds two numeric settings:
**Auto-dismiss days** (default 7, 0 disables) and **Hide old hours** (default 24,
0 disables). Both must be finite numbers greater than or equal to 0; invalid
input stays on the page with an error and is not saved. The server writes
`settings.json` atomically and ignores unknown or removed keys, dropping them
on the next write.

The server silently dismisses unresolved prompts and waiting settle decks
older than **Auto-dismiss days**, including deferred prompts, using the normal
dismissal state (`dismissedAt`, timer cancelled, blocking waiter resolved as
dismissed) with no dismissal notice. Answered, reported, already-dismissed,
and still-reporting records are never touched, and a dismissed record is not
restored. The sweep runs at server startup, immediately after a settings
change, and hourly on an unref'd timer, so already-old records are dismissed
when the server starts or the cutoff shrinks. Archived or deleted sessions do
not break it.

The Settings page's **Opening** section holds **Open on new prompt** (off by
default): a newly created prompt in the routed session or its family opens
the panel, following the taskgraph reveal pattern — a visible panel stays,
a tab being read in the open side region is not taken over (Prompts is
added behind it), and **Don't open on narrow windows** (on by default)
keeps narrow windows closed. Only creation triggers it; answers,
dismissals, deferrals, outcomes, and reopens do not, and turning it on
opens nothing until the next prompt.

The session header also carries a **Decisions** button, beside the inbox
plugin's, that counts what waits on the user in every session. It opens a
searchable dialog (command **Show decisions**, no keybind): pending and
unconfirmed prompts and waiting settle decks under **Waiting on you**, deferred
prompts under **Deferred**, which the count leaves out. Each group folds what is
older than **Hide old hours** (default 24; 0 disables the fold) behind a
**Show N older than 24 hours** button; the count still includes it, and a search
looks through it. The dialog loads settings when it opens, refreshes them on
`prompt.changed` settings events, and falls back to the defaults when they
cannot be read. The header icon is gray with no count at zero, dim blue when
every counted decision is folded away, and bright blue otherwise, keeping the
metric when anything waits. A question is answered or deferred
inside the dialog; a procedure is reported there. Each question card ends with
an optional multiline **Extra note** field (`decision-note`); it is kept in the
card's draft, redraws as it is typed, and is sent as `answers.note`, but a note
alone cannot enable **Send answer**. Every row has **Dismiss**, as
do the answer and report cards; dismissing takes a second press. An unconfirmed
outcome has none until it is marked sent or retried. A settle deck, an
unconfirmed outcome, and a prompt with more than 8 questions open in their
session. A question answered with a note shows `Note: ...` on its Responses
card and an **Extra note** section in its detail view. A row opens its
session on that record. The list comes from `prompt.pending`, which reads every
stored session and drops those that are archived or deleted. Windows narrow
enough for the host's mobile layout have no session-header row, so only the
command opens the dialog there.

Server rules the panel relies on:

- `prompt.reopen` cancels every card this plugin has opened in the session
  before creating the new one, so the selected prompt replaces the card on
  screen instead of waiting behind it. The record stays unanswered. A
  successful reopen clears a deferral; a failed open leaves it.
- A report takes the delivery lease and claims the record before sending,
  then sends one `# Procedure outcome: …` block to the record's own session.
  A second process finds the lease held and does not send. A transport throw
  is uncertain: the host may have enqueued the message first, so the claim
  stays `unconfirmed` and is never resent automatically. If the sending
  process dies, the kernel releases the lock and **Retry outcome** can claim
  the record again. The user then marks it sent (`resolveReport` with
  `delivered: true`) or retries with the draft kept.
- Dismiss, answer, and deferral are refused while an outcome claim is
  unresolved.
- `prompt.dismissAll({sessionIDs})` dismisses every unresolved record in the
  family, hidden by filters included. It reads each session's prompts before
  settling any of them, closes any card those prompts had open, and skips a
  record whose outcome is still being sent.
- Answers reach the agent as a `# Prompt: <description>` block. The native
  card caps each question body at 12 lines and 1,200 characters and appends
  a pointer to the Prompts panel, because the host card has no height cap
  or scroll.

The **Notifications** section in the Rune panel's Settings page carries a
**Discord notifications** switch and a Discord webhook URL field. The
boolean setting `discordWebhookEnabled` defaults to true, including for
existing installs whose `settings.json` has no such key, so a saved webhook
keeps sending after upgrade. Turning the switch off suppresses Discord
posts for new prompts while the stored URL stays saved and the configured
status stays visible; **Send test** still tests the stored URL, and turning
the switch back on resumes new-prompt posts. Flipping any other setting, or
saving or clearing the webhook URL, preserves the switch value; clearing the
URL never resets it. The server stores the URL in
`settings.json` beside the prompt records (same atomic write, mode `0600`)
under a stored-only field. The URL is a credential: it is write-only over
RPC, never returned to a panel, never prefilled in the field, and never
logged or echoed in an error. Panels see only whether one is configured and
the last 4 characters of its token. Only `https` Discord webhook URLs are
accepted (host `discord.com`, `discordapp.com`, `canary.discord.com`, or
`ptb.discord.com`, path `/api/webhooks/<numeric id>/<token>`, no query
string or hash, at most 512 characters). **Save** stores it, **Clear**
removes it (an empty save clears too), and **Send test** posts one test
message through the stored URL. Each new question or procedure prompt then
posts one Discord message, fire-and-forget after the prompt is saved, so a
Discord outage, revoked webhook, or timeout never delays or fails
`prompt_user`; failures are logged by status only and dropped, with no
retry (a burst can exceed Discord's roughly 5 requests per 2 seconds
per-webhook limit). Reopening a prompt sends nothing. The message is one
embed: its title is the prompt description, its description lists child
titles only (question titles, or procedure titles with their step counts),
and its fields are the prompt title, its kind, and the session title when
one resolves. Question bodies and procedure step text are never included,
and every send carries `allowed_mentions: {parse: []}`, so a prompt titled
with `@everyone` pings no one. The boolean toggles on the page cannot edit
the URL, and flipping any of them preserves the stored webhook.

The same plugin carries the settle deck, vendored from `opencode-settle` under
`plugins/prompt/settle/`. Its `package.json` `@opencode/plugin` version must
match the workspace pin in `plugins/package.json`; `plugins/prompt/settle/test/pin.test.ts`
enforces it. The `settle` tool hands the user several open
decisions as a deck, and the `settle` RPC (`list`, `get`, `save`, `finish`,
`dismiss`) backs the Rune deck view and the `/settle` command. Each
decision shows two options at a time; keeping one advances until one is left,
with snooze, discard, undo, and Markdown copy. Each decision also has a trailing
optional **Extra note** field; its text is kept in the deck state's per-decision
`notes` map and saved (not finished) shortly after typing stops, and appears as
a `Note:` line under that decision in the answers attached to the composer.
When the last decision is
settled the answers are attached to the composer. In Rune's Prompts panel decks
list as cards in the Pending, Responses, and Dismissed tabs beside prompts
(the kind filter has a **Settles** entry): **View** opens the deck in place and
the back control returns to the tab it was opened from, **Dismiss** marks a
waiting deck dismissed, and **Copy** copies the decision on show. Tests:
`bun test plugins/prompt`.
