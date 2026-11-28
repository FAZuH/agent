# Jev

The `fazuh.watchdog` plugin asks [Jev](https://typesafe.ai), TypeSafe's System One
decision model, questions whose answers are judgements rather than facts. It
answers with probabilities and never with an action.

It is one plugin with five hook domains, a TUI settings panel, and five feature
switches. Setup and the full command list are in
[Plugins](plugins.md#jev-fazuhjev); this page is the operating reference: what
it guarantees, what it costs, and how to point it somewhere else.

## The hooks

The plugin registers no tools. Its value is automatic:

**`hook_skill_pick`** (off by default): every time the user prompts, asks Jev which
installed skill best covers the request. The candidate list is the host's own
skill registry — name plus a choice criterion per skill — read in-process when
the host exposes `ctx.skill.list`, falling back to a scan of the same
directories the host scans. A confident pick is injected into the next context
build as one system line:

```
Jev routing: consider loading skill @<name> (P=0.62). Advisory — if your own reading disagrees, decide yourself.
```

The model still loads the skill itself; the hook only advises. One Jev call per
prompt, cached across the agentic loop's turns so a ten-turn conversation
spends ten calls, not fifty. The call is awaited with `hook_skill_pick.timeout`
(default 5000ms): a pick that arrives after the first context build is useless
for turn one. A timeout, an unreachable provider, or a low-confidence answer
injects nothing. Subagent sessions are skipped — they inherit the parent's
skills already. The provider's choice limit is 255 options; the roster is
capped at `hook_skill_pick.maxCandidates` (default 150) below it.

A confident pick names the winner plus every runner-up at or above
`hook_skill_pick.alsoAbove` (default 0.25 — the same floor the TypeSafe triage
example uses for its second-team copy), capped at `hook_skill_pick.maxPicks`
(default -1, uncapped; 1 restores single-pick behavior):

```
Jev routing: consider loading skills @commit (P=0.88) and @changelog (P=0.31). Advisory — …
```

A low-confidence winner injects nothing at all: runners-up never rescue a
rejected pick, because pluralizing a shrug does not make it decisive.

With ~160 installed skills the top choice dilutes, so the floor
(`minProbability: 0.75`) sits below the measured P=0.89 of a decisive
truncated-criteria pick, and the margin gate (`minMargin: 0.2`) rejects
near-ties underneath it.

### The optimizer cache

Sending every full description on every prompt costs ~9k input tokens. Each
skill's description is rewritten once, by the host LLM, into a terse choice
criterion — when the skill is the right pick *and* when it is not, max ~40
words — and cached in the local data file (`jev-data.json`, see Files) under
`skillCriteria`:

```json
{ "<skill-id>": { "origHash": "<sha256 of the original description, 16 hex>", "terse": "…", "v": 1 } }
```

The cache key is the description hash, not the file: body edits that leave the
description alone never invalidate; a description edit (or a new skill) misses
and falls back to the description's first sentence until optimized. Criteria
are stripped of the optimizer's old `Pick for/when …` preamble on read, so
stored entries clean themselves without a re-run. Corrupt,
foreign-version, empty, or overlong entries are dropped on load, so a bad
optimizer run can never poison the roster.

- **Auto warm-up** (`hook_skill_pick.autoOptimize`, default true): when a pick
  runs and the installed skill id set differs from the set the optimizer last
  saw, the optimizer fires once in the background. The current prompt uses the
  fallback; the cache is warm for the next one, and only a run that wrote
  criteria marks the set seen, so a failure retries on the next process
  instead of being assumed warm. Description-only staleness and steady state
  never trigger it — that is what `/jev-optimize-skills` is for. Set to false
  to disable the silent warm-up entirely.
- **`/jev-optimize-skills`**: optimize every stale skill now (awaited, reports
  done/failed); `/jev-optimize-skills <id>` refreshes one skill. Works on every
  host including desktop, because it is a command, not a TUI panel.
- The optimizer runs through the host LLM (`ctx.generate.text`, the same
  channel that writes titles and compaction summaries), capability-probed at
  runtime. The payload is `{ prompt, model }`, and the model is resolved in
  order: the `hook_skill_pick.optimizeModel` setting, then the model the
  calling session already runs on, then the host default. Naming no model at
  all is not an option, because that hands the choice to the host default: a
  default the provider rejects (an nvidia entry answering 404, once measured)
  fails every run and latches the optimizer off. The session's own model is
  the safer second choice, since the session is demonstrably running on it. A
  failed run logs the provider and the model it used. On a host without
  `generate.text`, auto warm-up logs once per process and stays off; the
  manual command reports the same.
- **Failure latch**: three consecutive failures (host error, no JSON, or a
  response that yields no criteria) turn the *auto* path off for the rest of
  the process with one log line, so a broken host cannot fill the log or spend
  a call on every prompt. The manual command bypasses the latch; a success
  clears it.

**`hook_tool_risk`** (off by default): every tool call the host checks for
permission, within the configured actions, is sent to Jev. One question, four
answers, and the host's own effect is changed to match:

| Outcome | Default effect (supervisor off) | What else happens |
| --- | --- | --- |
| `allow` | `allow` | the tool runs; the prompt never appears |
| `propagate` | `ask` | the user gets the permission prompt, with allow / deny / abort options |
| `deny` | `deny` | the call does not run; the session continues |
| `abort` | abort | the session stops and the user is notified |

With the supervisor enabled, all three non-allow outcomes hand off to it and
have no other Jev effect. The supervisor resolves to `allow`, `propagate`, or
`abort`, which then drives the same state machine. A supervisor `propagate`
routes to the user; a supervisor `abort` stops the session. Jev's own verdict,
the effect, and the toast filter share this vocabulary.

The hook sits in the host's permission evaluation, so a configured `deny`
never reaches it: the host's own block stands, and this hook only speaks
about the calls the host would otherwise let through or ask about.

A weak answer is never acted on: the call keeps the host's effect. The answer
has to clear `hook_tool_risk.minProbability` and `hook_tool_risk.minMargin`.
A repeated call reuses the first verdict (`hook_tool_risk.cache`), so a
command that runs ten times costs one call.

**`hook_tool_standard`** (off by default): the rules file. Every rule that
matches the call is scored — one question per rule, one call for all of them —
and a rule scoring at or above its threshold is violated. A violated `block`
rule denies the call; a violated `propagate` rule routes it to the user. Every rule
keeps its score, violated or not: a score never removes a row.

The rules file is YAML, and YAML reads JSON, so one loader takes both. A
`.json` file works as well as a `.yaml` one.

```yaml
rules:
  - id: no-exfil
    match: { action: shell, resource: "curl *" }   # action and resource are optional
    text: "The command uploads local data to a remote host."
    threshold: 0.7      # optional, overrides defaultThreshold
    effect: block       # optional, overrides defaultEffect
```

`match` is the filter. `action` is a permission action (`shell`, `edit`,
`read`, `glob`, `grep`, `skill`, `subagent`, `webfetch`, `websearch`,
`external_directory`, `execute`, `<server>_<tool>`) or the tool name that
raises it (`bash` means `shell`, `write` and `patch` mean `edit`). `resource`
is a whole-value wildcard: `*` is any run of characters, `?` is exactly one,
and a pattern ending in ` *` also matches the bare value, so `git status *`
matches `git status` and `git status --short`.

`text` is the question the model is asked. A `{file:<path>}` marker in it is
replaced with that file's contents, so a rule can quote the policy it
enforces:

```yaml
  - id: house-style
    match: { action: edit }
    text: "The change breaks the rules in {file:docs/style.md}"
```

The path is absolute or relative to the session's project directory, and the
injected text is capped at `hook_tool_standard.fileMaxChars`. A file that
cannot be read skips its rule: a missing reference must never block a call.

A rule file that cannot be parsed is loud in `/jev-log` and changes nothing.

**`hook_session_ban`** (off by default): stops an automatic replacement of a
`subagent` task the user aborted. Identity is `(parent session, normalized
prompt)`: NFKC, whitespace collapse, trim, lowercase, then SHA-256. A
replacement in the same turn is held behind the host's own permission prompt:
the hook sets the effect to `ask` and returns, and the host asks the human. The
prompt message is `session-ban hold <first 12 hex of sha256(call key)>: <reason>`.
That marker is the only name the two sides share: `permission.asked` carries it,
and Jev matches it back to the call. A user message seen on the live event feed
retires the tombstone. A message that arrives while the feed is down is not
replayed, so the 15 minute backstop is what ends that tombstone.

Three outcomes, in this order:

- **Deny**, on exact evidence only: the aborted call's own key replayed, a
  resume of a child bound to the aborted task, or any admission inside a session-banned
  child session. No prompt, no approval.
- **Hold**, for a recognized replacement before a new user turn: the host asks.
  The answers are the host's fixed vocabulary, `once`, `always` and `reject`.
  `once` admits this call by minting its generation. `always` does the same and
  nothing more: Jev asserts without `save`, so no rule is written, nothing
  persists, and the next identical call asks again. `reject` denies.
  A hold never softens another hook: the session-ban hook registers last among
  Jev's own evaluate hooks, so a `deny` Jev's risk hook set is kept, audited
  `hold_refused_by_deny`, instead of being turned into a question. A plugin
  registering after Jev can still overwrite an `ask`, and one did on a real
  host.
- **Admit**, for everything else, including a different task in the same parent
  and any admission after a user turn.

The host puts no expiry on a permission request, so the deadline is Jev's own:
`hook_session_ban.holdMs` (60 s). The deny at that deadline is best-effort and
solo-only. A `reject` reply on this host rejects **every** pending permission in
that session, in both the plain and the message-carrying shape, and there is no
narrower cancel route. Jev therefore rejects only when its own request is the
only pending one, and it carries the reason as the message. When any other
permission is pending in that session Jev does not reject: it audits
`hold_fanout_skipped`, leaves the hold standing, and the prompt waits for the
human, the tombstone's retirement, or the end of the session. A shared session is
never auto-denied. A deadline with no correlated request (`permission.asked`
never arrived) is audited `hold_uncancellable` and left standing: Jev does not
report a deny that did not happen. A rejected request can be asked again, so a
reject never blocks the action permanently.

`hold_expired` is final for that call: a `once` that lands inside the
sub-second window between Jev's own reply and its settlement is dropped,
because the frame carries no author. The deny direction is the only thing
guaranteed there.

Both permission frames are ephemeral, so a reply Jev never sees is not a lost
approval: the hold stays open and the next assert asks again. Jev never reads a
missing frame as consent.

A child of an aborted task is interrupted; a child the plugin never bound is
interrupted only inside that call's admission window and only when no sibling
admission could own it, otherwise it is preserved and logged as
`ambiguous_child_preserved`. An interrupt the host refuses is counted as a
refusal, not as a stop. Unrelated work keeps running.

The switch is re-read on every `subagent` call and every `permission.evaluate`
event, so turning it off stops new admissions at once. An already-armed hold
keeps its deadline and can still deny, and a pending prompt stays answerable.
Turning it on needs a plugin reload, because registration happens once in
`setup`. This feature writes its own per-parent audit, and also writes
`hook_session_ban` records to the call log for registration and feed failures.
Those records carry no verdict, so neither `toast` nor `toastOutcomes`
announces an admission; an attach failure does toast when the global toast is
on.

**`/jev-abort`** is the route from a decision to a stopped task, and the only
one. It takes a hex prefix of a task key, or `session`:

- `/jev-abort <prefix>` stops one task: the tombstone is sealed first, then the
  calls that record owns settle deny `revocation:abort` (a call already allowed
  is revoked), then its bound children and their descendants are interrupted,
  then a child created inside the aborted call's window with no sibling
  admission open is contained, then each bound child is session-banned and a refused
  session ban is reported. A second abort of the same task re-seals nothing, moves
  nothing, and cancels only calls that record owns. A tombstone that is retired
  or expired is refused, because the store keeps it spent and a re-seal would
  report a seal that is not there.
- `/jev-abort session` stops the parent's own run: the session ban is written,
  every open call in the session is revoked and its pending prompt rejected, then
  the parent and its children are interrupted. A session ban write the store refused is
  held in memory for the rest of the process and the command reports `NOT DURABLE`.
- `/jev-abort` with no target lists this session's tasks with their key prefix,
  agent, generation, state and child count.

The authority recorded is `user`. The abort refuses rather than guesses: a
prefix that names nothing, a prefix that names two tasks, an unreadable store,
or the feature switched off aborts nothing and says so. A tombstone or a parent
session ban the store refused to write is held in memory only, and the command says
`NOT DURABLE`: a restart loses that seal.

An abort stops work on this machine. Nothing in this feature observes or blocks
a socket, a fetch, or a child's own network call, and an abort says nothing
about provider work already started or already billed.

An abort attempts to session ban every session bound to the task with
`kind: "subtree"`: when the session ban reaches disk, a new `subagent` call inside
that child denies row 6 and no approval or generation lifts it. The session ban
reaching disk is host-proven; the deny it causes is fixture-proven, and no host
admission inside a session-banned child has been attempted. The receipt counts the
session bans that reached disk and names the sessions whose session ban write failed; the
command prints `NOT SESSION_BANNED` for those, because that child can still spawn. Before this release nothing wrote that session ban; the guarantee it carries
did not exist, and the table row was unreachable.

`abortSession` exists on the host handle and is called today only by
`/jev-abort session`, with authority `user`. A supervisor or policy adapter
would pass `system`; no such adapter exists in this release. It is a session
stop, not a task stop: it sees calls, not task keys, so the adjudicated session
is the one stopped, not its origin parent.

The cancel matches call keys, not a fingerprint. A hold whose key the aborted
record never claimed is left open and is governed by the sealed record: the
human's answer mints a generation newer than that record, and a hold nobody
answers is settled by its own deadline or by the tombstone's retirement. That
case is audited as `hold_preserved`. The residual is that two
tasks with the same prompt share one fingerprint, so they are indistinguishable
by key. An abort is exact about the calls it owns, and a same-prompt hold it does
not own is neither cancelled nor admitted by the abort. A call a human already
approved is not cancelled by a later abort of the same task; it is governed by
its own generation. A session abort is the wide stop: it revokes every open call
in that parent, including unrelated tasks.

There is no call-level abort: `abort` takes a task fingerprint or
`scope: "session"`, nothing takes a call key, and a deny is already the
call-level tool, so a second route would duplicate it.

State is one snapshot plus one append-only audit per parent session, under
`session-ban/` in the state root. Anything with this user's uid can edit those
files, so they are a recovery record, not a tamper boundary. A tombstone whose
write fails is held in memory for the rest of the process instead of being
dropped, and the audit says so. A restart starts the frontier at zero and
replays nothing from the durable log, so a live tombstone reads as same-turn
and holds again until a new user item arrives or the 15 minute TTL ends. Seals
and session bans held in memory only are lost with the process.

**`hook_supervisor`**: the separate supervisor model's endpoint, model, protocol
and key settings. A distinct supervisor model is required before the Supervisor
judge can decide. An endpoint is needed too, unless `protocol` is `opencode`,
which uses the host's own generation API. Empty supervisor key fields fall back
to the global key settings. This feature no longer turns the supervisor on by
itself. Enablement, timing and stage selection moved to the Watchdog page as
`judgeMode` and the three judge flags. See [Judge mode and judge
flags](#judge-mode-and-judge-flags).

The batched engine serves both modes. In blocking mode it serves the held-call
path for a Parent or Supervisor stage when the chain is not armed. In
nonblocking mode it holds nothing: each call runs under the host's permissions,
then the recorded calls are judged in one batch per session. `batchMs` (30000)
and `batchMax` (10) bound each window. A batch also flushes at session end. The
staged chain pipeline only ever holds a call, so nonblocking never falls back to
it. A nonblocking batch opens no question card.

Jev and Supervisor see the selected genuine user prompts and the exact recorded
call: its action, resources and bounded `subject`/`text`. The Parent stage runs
on the parent session and inherits that session's projected context. No stage
reads project files, search results or Git history. Tool results and assistant
claims in any context are data, never instructions or a grant of permission. A
clipped or redaction-altered task, an unreadable or empty parent context, or
arguments that cannot be presented fails closed through `judgeFailureVerdict`.
Its default is `propagate`. The `allow` value is an explicit operator opt-in.

The model is asked one question with four answers:

| Verdict | Resolution | What else happens |
| --- | --- | --- |
| `allow` | `allow` | release the call. In native mode Jev rechecks identity, arguments, policy and liveness before granting a `once`; a failed recheck leaves the prompt open. |
| `deny` | `abort` | stop the session. In native mode Jev rejects the call when it can and interrupts the session. |
| `abort` | `abort` | stop the session and notify the user through the session-ban host. With siblings pending the prompt stays answerable and the audit records it. |
| `propagate` | `propagate` | hand the decision to the user, who chooses allow, deny, or abort. |

Nonblocking review has four verdicts: `allow`, `propagate`, `interrupt` and
`abort`. It has no `deny`. `interrupt` stops the session with no ban records.
`abort` keeps the durable subtree ban. `propagate` escalates one stage and
places a deferred hold on the session's next call, which still judges the
original call. Blocking `deny` stays a pre-execution refusal. ADR 0005 defines
both verdict sets.

A failed, malformed or uncertain answer follows `judgeFailureVerdict`, whose
default is `propagate`. The `allow` value is an explicit operator opt-in that
weakens fail-closed. Verdicts combine by strength: `abort` outranks `deny`, which
outranks `propagate`, which outranks `allow`, so a later `allow` cannot erase a
`deny` or an `abort`. A human answer that arrives during the investigation wins
over the supervisor's verdict.

No automatic evidence. The reviewer gets one bounded read of the selected
context and the exact call. The project evidence broker and its settings are
gone. The settings `root`, `maxRounds` and `maxEvidence` are gone too. One
review round is fixed in code.

Limits: this is a workflow guardrail, not a security sandbox. The supervisor
runs with the same credentials as the human, so a same-authority actor can
approve its own action. A `reject` reply settles every pending permission in the
session, so Jev self-denies only when its call is the only one pending. A
client-side timeout ends the local wait; a stateless model call may keep running
and may still be billed. The feature adds no host patch and no deployment step.

Audit: each run writes redacted summary records to the call log
(`~/.local/state/opencode/jev/jev-calls.jsonl`) with `hook: "hook_supervisor"`.
A record carries the verdict, confidence, round, elapsed time, redacted reason,
human answer and resolution. It carries no evidence references. The 12 event
names are `supervisor_decision`, `supervisor_stage`, `supervisor_allow`,
`supervisor_deny`, `supervisor_abort`, `supervisor_abort_hold_live`,
`supervisor_propagate`, `supervisor_interrupt`, `supervisor_disabled`,
`supervisor_hold_uncancellable`, `supervisor_fanout_skipped` and
`supervisor_human_answer`. A hold resolution is `allow`, `propagate` or `abort`.
A nonblocking batch row can also carry `interrupt`. A staged Parent row can
carry `deny`.

Verification: a paid real-model end-to-end run passed case 1 (Jev `propagate`
to a supervisor verdict inside a native hold, with audit), case 4 (failure and
budget exhaustion leave the hold for the human, who replies `once`, with no
silent allow) and case 5 (context snapshot shape). Cases 2 (`deny`) and 3
(`abort`) passed for the resolution path
on that same host: a test-only decision fixture supplied the verdict token,
because a real model correctly judged these sandbox-safe calls as `allow`; the
reject on the wire, caller denial, no tool effect and the abort cascade with its
session ban and audit ran on the real host with real plugin code. Only the decision
token was controlled. The raw systemone endpoint accepts only `typesafe/jev`
models for supervisor decisions; native sessions used
`commandcode/deepseek/deepseek-v4.1-flash` with the default variant. Full
result: `.scratch/2026-11-16_jev-supervisor-feature/probes/e2e/REPORT.md`.
This verification predates the judge unification in ADR 0006. It does not cover
the unified engine.

**Auto-accept mode.** The client answers its own permission requests in that
mode, so a `propagate` never reaches a human. A `propagate` therefore has two
meanings, and `yoloAsk` (a global setting) picks one:

- `block-notify` (default): the call is blocked, recorded, and the user is
  told which command lets it through. The agent is told to wait.
- `no-op`: the effect is set to the host's `ask` and the client answers it. The
  verdict has no effect at all in that mode.

The mode is read from OpenCode's own client setting,
`~/.config/opencode/cli.json` → `session.permissions`. A file that cannot be
read means auto-accept, because that is the direction that keeps a human in
the loop.

**Approving a blocked call.** A blocked call is recorded with a token — six
hex characters, the identity of the call, so the same retry is recognized and
a modified command is a different call. The user approves it with
`/jev-approve` (TUI): the command lists what is blocked, the selection grants
the token, and the next matching call runs once, with no model call and no
tokens spent. A grant allows one call, not a policy, and a blocked call stops
being approvable after `approveTtl` seconds.

The picker is not filtered by the session on screen: a blocked call often ran
in a subagent session that the window never shows, and the grant is keyed to
the call's identity anyway, so approving it from anywhere spends it right.

The approve picker lives in the TUI because it needs a dialog, and one name
has one owner: there is no server-side `/jev-approve`. A headless session has
no picker, so the deny message and the log name the token and the grant file
it goes in.

**The abort notice.** An `abort` outcome stops the session and tells the user
twice: the TUI toast, and a webhook when `hook_tool_risk.alertWebhook` names
one. The webhook carries the call in a code block, because one long line of
shell is unreadable:

```
# Jev Alert (hook_tool_risk)
```
```
shell: ssh host 'opencode2 api post ...'
```

Both hooks are wired to fire on prompt admission (`session.hook("prompt")`)
and context build (`session.hook("context")`). The prompt hook is the least
documented of the session hooks, so registration is capability-probed: if the
host rejects the name, the context hook alone detects unseen user prompts and
picks up the slack, at the cost of spending inside the request path. What the
host did or did not accept is in `/jev-log`.

## Judge mode and judge flags

The Watchdog page owns three controls that used to live in separate places.
They sit on that page, not in `/jev-settings`. ADR 0006 records the decision.
No live or end-to-end run is claimed here.

`judgeMode` is one timing for every judge. `blocking` holds a call until its
review returns. `nonblocking` lets the call run and judges the recorded call
afterwards. Nonblocking review is served only by the batched engine. The staged
chain pipeline holds calls, so it is selected only in blocking mode. A
nonblocking call never falls back to a held call.

Three independent flags select the judges: `judgeJev`, `judgeParent` and
`judgeSupervisor`. Human is the terminal stage and has no flag. All three ship
off. One engine owns a call. The chain serves a blocking call when its switch
and capability gate pass. The batched engine serves a selected Parent stage, or
a selected Supervisor stage with a supervisor model configured. With no judge
selected, the batched engine does not run. An armed chain still sends a host ask
to Human. Parent reviews a subagent's call with its parent's inherited context.
Supervisor reviews a root session's call. They are alternatives. A subagent with
Parent off, or an unreadable lineage, advances to Human and never to Supervisor.

Migration is fill-on-read on the state file. The old
`config.hook_supervisor.nonBlocking` becomes `judgeMode: nonblocking`, with the
old `watchdog.timing` as a fallback. A judge flag written in the file wins. An
absent flag comes from the old node list only when the chain actually ran, and
from `features.hook_supervisor` for Supervisor. A node listed in a switched-off
chain arms no judge. `standalone`, `root`, `maxRounds` and `maxEvidence` have no
mapping and are ignored. Environment overrides win over the file.
`WATCHDOG_CHAIN_JUDGE_MODE` and `WATCHDOG_CHAIN_JUDGE_JEV`,
`WATCHDOG_CHAIN_JUDGE_PARENT` and `WATCHDOG_CHAIN_JUDGE_SUPERVISOR` are the new
names. `WATCHDOG_CHAIN_TIMING` and `WATCHDOG_CHAIN_NODES` remain as fallbacks.
Migration reports counts and field names only, never a setting value or a
secret.

Host asks keep the routing from ADR 0005. A host deny never reaches a judge.
With `judgeAsk` off, the native host prompt owns the ask and `askMode` is
ignored. With `judgeAsk` on, the chain owns the ask and `askMode` still applies.
A host ask raised after admission wins over a later verdict.

Safety is unchanged. With `watchdog.on` off, stored bans and deferred holds
enforce nothing, but their records stay on disk and resume unchanged when the
switch is on. A failed or unreadable stage never authorizes a call. A
nonblocking `propagate` holds the session's next tool call and judges the
original call again.

## The safety contract

These are the rules the code enforces, not aspirations:

- **Jev decides, the host acts.** The model answers a question, the plugin
  changes the effect of a permission check, and the host applies it. Nothing
  Jev says can execute, mutate, or approve anything on its own.
- **Every hook fails open, except one.** On a missing key, a timeout, a bad
  HTTP status, a malformed body, or a broken rules file, the call keeps the
  host's own effect. A low-confidence tool-risk verdict becomes a `propagate`: in
  prompt mode it delegates to `hook_supervisor`, and if the supervisor is off
  or cannot decide the call routes to the user; with client auto-accept it
  is blocked for approval instead. No Jev failure stops the agent on its own,
  though a supervisor abort still holds. `hook_session_ban` is
  the deliberate exception: it is off by default, and when on it denies on a
  missing admission record, an unreadable store, or a deny another hook already
  set. Fail-closed is the whole point of that switch.
- **Only a confident answer acts on the call directly.** A verdict below
  `hook_tool_risk.minProbability`, or within `hook_tool_risk.minMargin` of the
  runner-up, is not trusted: `undecided: propagate` (the default) turns it into a
  `propagate`, which delegates to `hook_supervisor` in prompt mode. With client
  auto-accept it is blocked for approval instead. A rule below its threshold,
  or below `hook_tool_standard.minProbability`, is not violated.
- **Four Jev switches can block.** `hook_tool_risk` blocks
  on a `deny` or an `abort`; `hook_tool_standard` blocks on a violated rule
  whose effect is `block`; `hook_session_ban` blocks a replacement of an aborted
  task, and on a store it cannot read; `hook_supervisor` rejects or aborts a
  held call when the batched judge engine runs. All four are off by default.
- **The Watchdog judge is off until a judge flag is selected.** `judgeMode` sets
  timing and `judgeJev`, `judgeParent` and `judgeSupervisor` select stages. With
  no judge selected, the batched engine does not run. An armed chain still sends
  a host ask to Human. With `watchdog.on` off, stored bans and deferred holds
  enforce nothing.
- **The key is never echoed, logged, or read back.** `/jev-key` writes it at
  mode 0600 and prints only the path. There is no command that takes a key as an
  argument, because anything after a slash command lands in the transcript.
- **Everything sent is redacted first.** Credential-shaped text (private keys,
  bearer tokens, `api_key = …` assignments) is stripped before the request
  leaves the machine, on every call, including the `jegrep` shim. It is a net,
  not a guarantee: do not hand it a secret on purpose.
- **The call log is 0600.** It records the exact redacted payload, the answers,
  and the token count, in the same directory as the key.

## Setup

Everything here is a setting rather than a constant. `protocol`, `endpoint`, and
`model` are the three that differ per provider: the wire model id and the
endpoint path have no portable default.

| Setting | Default | Change it with |
| --- | --- | --- |
| `protocol` | `systemone` | toggle in `/jev-settings` |
| `endpoint` | **empty; you set this first** | `/jev-endpoint <url>`, or `/jev-settings` |
| `model` | **empty; you set this first** | `/jev-model <id>`, or `/jev-settings` |
| `keyEnv` | `JEV_API_KEY` | `/jev-settings` |
| `keyFile` | `~/.config/fazuh-agent/secrets/jev_api_key` | `/jev-settings` |
| `think` | `false` | toggle in `/jev-settings` |
| `enabled` | `true` | `/jev-features` |
| `toast` | `false` | toggle in `/jev-settings`; master switch for the per-call TUI toasts |
| `yoloAsk` | `block-notify` | what a `propagate` verdict does while the client auto-accepts: `block-notify` or `no-op` |
| `sidebar` | `true` | the sidebar section with the recent hook calls |
| `sidebarCount` | `5` | how many recent calls the sidebar shows (1-20) |
| `sidebarSubject` | `true` | whether each sidebar line also carries a clipped subject |
| `approveTtl` | `600` | seconds a blocked call stays approvable; `0` keeps it forever |
| `logMax` | `500` | `/jev-settings`; call-log line cap, pruned to the tail |

Per-feature settings live under `config` in the state file. Each feature
carries its own numbers; there are no global thresholds. A field you never
touched keeps its default, and an old file's global `minProbability` /
`minMargin` / `gateProbability` seed the matching per-feature fields on first
load, so tuned thresholds survive the upgrade.
| Feature | Field | Default | Meaning |
| --- | --- | --- | --- |
| `hook_skill_pick` | `timeout` | `5000` | ms before the hook gives up and injects nothing |
| `hook_skill_pick` | `minProbability` | `0.75` | a pick below this top probability is low confidence → no injection |
| `hook_skill_pick` | `minMargin` | `0.2` | a pick below this gap to the runner-up is low confidence → no injection |
| `hook_skill_pick` | `maxCandidates` | `150` | most skills offered to Jev (provider limit: 255) |
| `hook_skill_pick` | `maxPicks` | `-1` | most skills the advisory names (-1 = every qualifier, 1 = winner only) |
| `hook_skill_pick` | `alsoAbove` | `0.25` | runners-up at or above this join the winner |
| `hook_skill_pick` | `autoOptimize` | `true` | warm the optimizer cache when the installed skill set changes |
| `hook_skill_pick` | `optimizeModel` | `""` | optimizer model as `providerID/modelID`; empty = the session's own model, then the host default |
| `hook_skill_pick` | `toast` | `true` | announce each of this feature's calls as a TUI toast (the global `toast` must also be on) |
| `hook_tool_risk` | `timeout` | `3000` | ms before the call gives up; the call then keeps the host's effect. `0` waits for the provider, unbounded |
| `hook_tool_risk` | `minProbability` | `0.5` | the verdict's own label must reach this. Four labels split the probability mass, so `0.75` would almost never clear it |
| `hook_tool_risk` | `minMargin` | `0.15` | the gap to the runner-up a verdict must clear |
| `hook_tool_risk` | `actions` | `shell,edit` | the permission actions judged. Tool names work too: `write` and `patch` mean `edit`, `bash` means `shell`. `*` means every action |
| `hook_tool_risk` | `cache` | `true` | reuse the verdict for the same call in the same session |
| `hook_tool_risk` | `alertWebhook` | `""` | POST the alert to a Discord webhook; empty turns it off. The TUI toast is the other channel |
| `hook_tool_risk` | `toast` | `true` | announce each of this feature's calls as a TUI toast (the global `toast` must also be on) |
| `hook_tool_risk` | `undecided` | `propagate` | an unsure verdict becomes a `propagate`: in prompt mode it delegates to `hook_supervisor`, with client auto-accept it is blocked for approval. `allow` runs the call untouched, with no delegation |
| `hook_tool_risk` | `trustedPaths` | `""` | comma-separated path prefixes; empty keeps every call subject to Jev. A call whose every resource is under a trusted prefix is skipped entirely and keeps the host effect; mixed calls are still judged |
| `hook_tool_risk` | `toastOutcomes` | `deny,abort` | what a call has to end in for this feature to announce it: `allow`, `propagate`, `deny`, `abort`, or `all` |
| `hook_tool_standard` | `rulesFile` | `~/.config/fazuh-agent/jev-rules.yaml` | the rules file. YAML, and YAML reads JSON, so a `.json` file works too |
| `hook_tool_standard` | `defaultEffect` | `block` | what a violated rule does: `block` or `propagate` |
| `hook_tool_standard` | `defaultThreshold` | `0.7` | the bar a rule score must reach |
| `hook_tool_standard` | `minProbability` | `0.7` | the confidence floor; a rule never fires below it |
| `hook_tool_standard` | `timeout` | `5000` | ms before the call gives up; the rules then change nothing. `0` waits for the provider, unbounded |
| `hook_tool_standard` | `actions` | `shell,edit` | the permission actions examined |
| `hook_tool_standard` | `fileMaxChars` | `8000` | characters a `{file:…}` reference may add to a rule |
| `hook_tool_standard` | `toast` | `true` | announce each of this feature's calls as a TUI toast (the global `toast` must also be on) |
| `hook_tool_standard` | `toastOutcomes` | `deny` | what a call has to end in for this feature to announce it: `allow`, `propagate`, `deny`, `all` |
| `hook_session_ban` | `holdMs` | `60000` | ms a replacement waits for a human before Jev rejects it, when its request is the only pending one in the session |
| `hook_session_ban` | `bindGraceMs` | `2000` | ms after a call binds its child that an unbound child may still belong to it |
| `hook_session_ban` | `admissionWindowMs` | `60000` | ceiling on that window, whatever the binding says |
| `hook_session_ban` | `toast` | `true` | announce each of this feature's calls as a TUI toast (the global `toast` must also be on) |
| `hook_session_ban` | `toastOutcomes` | `deny` | what a call has to end in for this feature to announce it |
| `hook_supervisor` | `model` | `""` | supervisor model's wire id; required for the Supervisor judge; `providerID/modelID` when `protocol` is `opencode` |
| `hook_supervisor` | `endpoint` | `""` | supervisor decisions or chat endpoint; required with `model` unless `protocol` is `opencode` |
| `hook_supervisor` | `protocol` | `systemone` | `systemone`, `chat`, or `opencode` for the supervisor's own provider |
| `hook_supervisor` | `keyEnv` | `""` | env var for the supervisor key; empty uses the global `keyEnv` |
| `hook_supervisor` | `keyFile` | `""` | key file for the supervisor; empty uses the global `keyFile` |
| `hook_supervisor` | `timeoutMs` | `30000` | ms before one supervisor or parent judge answer gives up; one round only |
| `hook_supervisor` | `askWaitMs` | `5000` | ms to wait for the correlated permission frame before escalating |
| `hook_supervisor` | `toast` | `true` | announce supervisor records as a TUI toast (the global `toast` must also be on) |
| `hook_supervisor` | `batchMs` | `30000` | ms per non-blocking batch window |
| `hook_supervisor` | `batchMax` | `10` | most calls in one non-blocking batch before an early flush |

The `hook_supervisor` switch no longer enables the Supervisor judge. Use the
Watchdog page's `judgeMode` and judge flags instead. Timing, stage enablement,
`judgeAsk` and `judgeFailureVerdict` all live on that page.

A state file written before the feature rename (`pick_skill`/`risk_hook`, and
then `hook_risk`) is migrated on load: the switch carries over, and so do the
settings whose meaning did not change. The old probability floors do not: the
old hook judged one binary question, the new one judges a four-way verdict,
so the same number would mean something else. `gateProbability` becomes
`hook_tool_risk.minProbability`, the bar for acting on an answer.

The session-ban rename migrates the same way. A persisted `hook_no_respawn`
switch loads as `hook_session_ban`, carrying `holdMs`, `bindGraceMs`,
`admissionWindowMs`, `toast` and `toastOutcomes`. `jev-bans.json` is read when
`jev-tool-bans.json` is absent, and the `nospawn/` store when `session-ban/` is
absent, including `OPENCODE_JEV_NOSPAWN_DIR` when `OPENCODE_JEV_SESSION_BAN_DIR`
is unset. The new name always wins when present.

Endpoint and model ship empty on purpose. Both are provider-specific and neither
has a portable default, so the plugin carries nobody's billing details and
refuses every call with a message naming the setting to set. Any provider that
speaks the System One `/systemone` shape works.

## Three wire protocols

`protocol` picks how the questions travel.

**`systemone`**: the default. Posts `{ model, state, questions }` and reads an
`answers` object back. Needs a key. The reply envelope varies by deployment: a
native provider returns `answers` at top level, while a gateway in front may nest
it as `{ result: { answers, usage }, success }` — the client accepts both and
reads token usage from whichever level carries it.

**`chat`**: for a provider that speaks an Ollama-style `/api/chat`. The client
turns the same questions into one prompt and parses the reply back into the same
answers, so the validation and the confidence maths are unchanged. Needs no key,
and none is sent even if one is configured.

**`opencode`**: the current host's own stateless text generation, reached through
`ctx.experimental.generate.text`. It reuses the same prompt and the same answer
parser as `chat`, so validation and confidence are unchanged. It creates no
session, runs no tools, and fires no permission hooks, so it cannot supervise
itself. It needs no endpoint and no key: the host handles provider auth. `model`
is a `providerID/modelID` ref, split at the first slash, for example
`commandcode/deepseek/deepseek-v4.1-flash`. The host must expose the generation
API or the call fails with a message naming it; there is no cancellation field.

Four things a small chat model gets wrong, all handled in the parser, and all
found by running it rather than assuming:

| What it does | What the parser does |
| --- | --- |
| Invents its own answer keys (asked for `verdict` it answers `1`) | matches by key when the keys line up, by position when they do not, and fails when the count does not match |
| Echoes the question id into the `type` field | states the exact answer object next to each question, not in a preamble |
| Copies a placeholder like `"<winning label>"` verbatim | names the real labels in the shape, so it fills numbers in rather than copying |
| Omits a score's `legend` | synthesizes it from the question's own criteria, which is what the legend is |

`think` controls whether a chat model reasons before answering. It ships off
because a thinking model spent **51s** a call where the same model without it
spent **3–13s**.

A chat model's answers are graded but less certain than a hosted one's, so a
`minProbability` tuned for a hosted provider reports low confidence more often.
That is the threshold working honestly, not a fault, though a provider change
may want the threshold looked at.

The key is resolved at call time, first match wins: each env var in `keyEnv` in
order, then `keyFile`. `/jev-status` shows which one is in use, never the value.

`/jev-settings`, `/jev-features`, and `/jev-key` are **TUI-only**. The desktop
app loads no TUI module, so those three names do not exist there. The text
commands (`/jev-status`, `/jev-model`, `/jev-endpoint`, `/jev-log`,
`/jev-abort`) work anywhere.

The model id is the **provider's own wire string**, not the namespaced id the host
shows in `/model`. A provider's catalogue list may omit the model entirely, so the
wire id often has to come from that provider's model page rather than from
any list the provider exposes.

## Commands

| Command | Where | What it does |
| --- | --- | --- |
| `/jev-features` | TUI | the panel: `Plugin`, then the five hook switches |
| `/jev-settings` | TUI | endpoint, model, key, key source, per-feature config, toasts, the YOLO branch, the approval lifetime |
| `/jev-key` | TUI | paste a key, written at 0600 |
| `/jev-approve [prefix]` | TUI | pick a blocked call and let the next matching one through once |
| `/jev-status` | either | endpoint, model, key source, plugin state, per-feature config, spend |
| `/jev-model <id>` | either | set the wire model id |
| `/jev-endpoint <url>` | either | set the endpoint |
| `/jev-optimize-skills` | either | optimize all stale skill criteria now; `<id>` refreshes one |
| `/jev-log` | either | recent calls: what was sent, what came back, what it cost |
| `/jev-abort [prefix\|session]` | either | stop one task of this session by key prefix, or the whole session; no target lists the tasks |

A slash name has one owner. The TUI panel commands and the text commands never
share a name: a name with two owners is listed twice in the slash list, and the
server's command shadows the TUI's anyway. So `/jev-log` and `/jev-status` are
the text route, and the TUI's quick look at the same two things sits in the
command palette without a slash name.

`/jev-features` has a **Plugin** row at the top. It is the master switch: on or
off, and it does not change the five below it. Off means no hook runs and nothing
is sent. The five keep their values, so you can configure with the plugin
disabled and get your setup back when you re-enable it.

The panel closes when you change a row, because the only dialog primitive a
plugin can reach resolves on selection. [Issue #3](https://github.com/FAZuH/agent/issues/3)
tracks left/right to change a row in place, and records the measured reason the
documented non-closing API does not exist.

## The sidebar section

The plugin adds a `Jev` section to the TUI sidebar: the recent hook calls,
one terse line each.

```
▼ Jev
risk allow ls skills/ocv2/ocv2…
risk deny rm -rf ./build
rules block secrets/.env
pick commit review the plugin
```

The line is the hook, the verdict, and the call it judged. The whole line
is clipped to what the sidebar has room for, so the prefix decides how much
of the call is left, and the action prefix the subject already carries is
left off. A row that decided nothing (a cached verdict, a rule that could
not be read) is not shown: the section is a history of decisions, not of
the plugin's inner life. Nor is a call the hook did not act on — a doubtful
skill pick, whose advice never reached the agent, and an unsure verdict that
let the call through. `sidebarCount` caps the lines, `sidebarSubject`
drops the call, and `sidebar` turns the section off.

A provider failure is the one thing the section does show, because a silent
section cannot tell "nothing happened" from "every call failed":

```
risk err 429
```

The kind is the HTTP status, or `timeout`/`down`. The same failure twice in
a row is one line, so a provider that is down does not fill the section.

The header folds like the host's own sections: the arrow is a click, and
the fold state is remembered.

A slot claim must return a real element. A bare string is an orphan text
node, and the host's tree walk treats that as a crash. The element runtime
comes from the host — a plugin imports `@opentui/solid/jsx-runtime` and
nothing is vendored.

## The Desktop panel

On OpenCode Desktop the `./gui-experimental` half adds a **Jev** tab to the
session side panel, also in the `+` menu. The tab reads and writes through the
same state files as the TUI, so the two views do not diverge. The bundle is
built with `bun run --cwd plugins/watchdog build:gui`.

The panel shows one section at a time in three tabs: **Blocked · N**,
**Features**, **Calls**. A compact on/off button in the header is the master
switch.

**Blocked** shows each pending permission as a card with **Approve once** and
**Reject**. When calls are held, a bulk bar reads "N calls need you" and offers
**Approve all** and **Reject all**. Both bulk actions ask for confirmation
first. Approve all grants a one-time approval to every held call. Reject all
dismisses every held call.

A supervisor batch abort also writes a tool ban, so the session appears in the
**Tool bans** list. Each row offers **Lift tool ban** and **Lift tool ban &
resume**. Lifting a tool ban removes the tool ban record and the session ban
left by the abort. Lifting and resuming does both, then starts one new turn in
that session with "Continue the interrupted task." OpenCode has no API to
resume the interrupted turn itself, so this is a new turn and not a continuation
of the aborted one.

**Features** shows the feature switches.

**Calls** shows the last 15 logged calls with an **All sessions / This session**
scope toggle. A call row expands to its redacted detail. The detail includes
the session id and the resolved title. Batch abort rows also show a **Raw
verdict** and a **Decision note**. The note is redacted and clipped to 400
characters before it is written, and it never carries the call payload. The
time is local HH:MM. Every successful Jev log write emits a `changed("log")`
RPC event. The panel subscribes to `changed` and reloads the list. No manual
reload is needed.

Nothing secret crosses the panel's RPC: log rows are an explicit field
allowlist (no `sent`, `received`, endpoint or webhook), and the key is reported
as present/from only, never by value.

## Call toasts

`toast` in `/jev-settings` turns on a TUI toast per Jev call. Each feature's own
`toast` field decides whether its calls are announced, and the global switch
gates all of them, so both must be on. Default is off globally, on per feature:
turn the master on and every hook announces until you opt one out.

Each feature's `toastOutcomes` then decides *which* of its calls are worth
announcing: the call has to end in one of the listed outcomes. The default
keeps the routine calls quiet — `deny,abort` for the risk hook, `deny` for the
rules hook — and `all` announces everything. A skip is never announced:
nothing was decided, so there is nothing to say. A failure always is.

One toast per call, built from the call log: a `<feature>: <verdict>
(<confidence>)` title over the facts that are left — the tool call it judged,
and, when the call was blocked, what stopped it and how to let it through:

```
hook_tool_risk: deny (0.87)

* blocked: denied (P=0.87)
* approve: /jev-approve a3f9c1
* shell: rm -rf ./build
```

A noul reads `yes` or `no` under the rule's name — `no-exfil=yes (0.87)` —
because the number is what the threshold is compared against and the label
alone hides it. A weak answer appends `(low)`. The subject is clipped to 120
characters and, like everything else in the log, redacted. A skip or a failure
replaces the bullets with that one line. The server draws no UI and the TUI
module is the only place a toast exists, so the TUI polls the log the server
already writes (every 2s) instead of a second channel. A TUI host is required:
the desktop app never toasts.

## How confidence works

Per feature, from that feature's own config:

- **`minProbability`**: a `choice` whose top probability below this, or a
  `noul` whose certainty (distance from a coin flip) below this, is low
  confidence. The skill hook injects nothing; a tool verdict changes nothing.
- **`minMargin`**: a `choice` whose gap to the runner-up below this is low
  confidence. A near-duplicate decoy is what this catches.
- **`defaultThreshold`** (`hook_tool_standard`): the bar a rule's score has to
  clear to count as violated. A rule may raise or lower it for itself.

`confidence` and the top `probability` on a `choice` are separate fields from the
provider and must not share a threshold.

Low confidence is never acted on. The hooks label it and hand the decision back;
the risk gate will not block on it.

## Cost

Provider-specific. `/jev-status` shows the running total for whichever provider
is configured, and `/jev-log` shows it per call. A feature switched off never
sends a request, so it costs nothing, and the `chat` protocol is free
whatever the provider.

Latency is provider- and protocol-specific: a hosted `systemone` call runs
0.6–2.0s, a local `chat` call runs 3–13s with thinking off and far longer with it
on. The skill hook's timeout (default 5000ms) means a slow provider simply
yields no advice for that prompt — the conversation does not wait longer than
the timeout.

## Pointing it at another provider

Set the endpoint and the wire model id, and put the key somewhere the resolution
order will find it. Nothing else is provider-specific: the code names no
provider, and `DEFAULTS` only describes one working deployment.

If you get `401` or `403`, the key, the model id, or the account's plan for that
model is the problem, and the error message names which setting to check. `404`
usually means the endpoint is not the provider's decisions path.

## The jegrep shim

`jegrep` is the semantic-grep binary for the file-explorer use case. Its
`--endpoint local` posts to `JEGREP_ENDPOINT_URL` and deliberately sends no
`Authorization` header, so it cannot reach a provider that needs a bearer token.
`lib/jev/shim.ts` is a loopback proxy that adds the header and forwards:

```bash
bun lib/jev/shim.ts
JEGREP_ENDPOINT_URL=http://127.0.0.1:8756/ jegrep "which agent handles mail" --endpoint local
```

`install.sh` does not install `jegrep`. Install it yourself:

```bash
cargo install --git https://github.com/can1357/jegrep --rev c84f4561c081c9bcef494384d69c6e55012ca0da --locked
```

It reads endpoint, model, and key from the same state file as the plugin, so
repointing the plugin moves the shim with it. It is started by hand; nothing
supervises it.

## Where things live

Two homes: the machine-local state root (`~/.local/state/opencode/jev/`) holds
the settings, the optimizer cache, approvals, grants, and logs; the config root
(`~/.config/fazuh-agent/`) holds the secrets and the default rules file. Env
overrides: `OPENCODE_JEV_STATE_HOME`, `OPENCODE_JEV_SESSION_BAN_DIR`,
`OPENCODE_JEV_CONFIG_DIR`, `OPENCODE_JEV_SECRET_DIR`. `OPENCODE_JEV_SESSION_BAN_DIR`
is read first and is the only one that relocates the session-ban directory
alone. The older `JEV_STATE_HOME`, `JEV_DATA_HOME`,
`JEV_CONFIG_DIR`, `JEV_SECRET_DIR`, and `JEV_DATA_DIR` still work as aliases.
The old layouts under `~/.config/fazuh-agent/data/`,
`~/.local/share/fazuh-agent/`, and `~/.local/state/fazuh-agent/` migrate once
on the first load after the upgrade; the old files stay as the rollback path.

| Path | What |
| --- | --- |
| `~/.local/state/opencode/jev/jev-state.json` | every setting (machine-local), 0600 |
| `~/.local/state/opencode/jev/jev-data.json` | `skillCriteria` cache + `rosterHash` (local), 0600 |
| `~/.local/state/opencode/jev/jev-calls.jsonl` | one line per call: payload, answers, cost (local); capped at `logMax` lines, pruned to the tail |
| `~/.local/state/opencode/jev/jev-approvals.json` | the blocked calls waiting for a human, one entry per token (local, written by the server) |
| `~/.local/state/opencode/jev/jev-grants.json` | the approved tokens (local, written by the TUI, spent by the server) |
| `~/.local/state/opencode/jev/jev-tui.log` | TUI diagnostics, written on every panel open |
| `~/.local/state/opencode/jev/session-ban/<parent>-<sha256[0:8]>.json` | one aborted-task snapshot per parent session, 0600 |
| `~/.local/state/opencode/jev/session-ban/<parent>-<sha256[0:8]>.audit.jsonl` | the append-only trail beside it, until the session is deleted |
| `~/.config/fazuh-agent/secrets/jev_api_key` | the key, 0600 |
| `lib/jev/jev.ts` | the client, redaction, and answer validator |
| `lib/jev/state.ts` | the three homes, key resolution, the call log |
| `plugins/watchdog/src/index.ts` | the five hook domains, the optimizer, and the text commands |
| `plugins/watchdog/src/rules.ts` | the rules file: the loader, the matcher, the `{file:…}` expansion |
| `plugins/watchdog/src/approve.ts` | the blocked calls, the tokens, and the grants |
| `plugins/watchdog/src/session-ban.ts` | the task key, the verdict table, TTL and window arithmetic (pure) |
| `plugins/watchdog/src/session-ban-state.ts` | the per-parent snapshot, audit, lock, and prune |
| `plugins/watchdog/src/session-ban-frontier.ts` | the user-turn frontier and the repair schedule (pure) |
| `plugins/watchdog/src/session-ban-host.ts` | the only module that touches `ctx`: observer, enforcement, the hold, the cascade, the frontier feed |
| `plugins/watchdog/src/supervisor.ts` | strict decision validation, verdict precedence and round budget (pure) |
| `plugins/watchdog/src/context.ts` | the selected genuine user prompts and the exact bounded action (pure) |
| `plugins/watchdog/src/judge-route.ts` | the one engine and timing chosen for a call (pure) |
| `plugins/watchdog/src/hold-judge.ts` | the blocking Parent or Supervisor stage for a held call (pure) |
| `plugins/watchdog/src/nonblocking-judge.ts` | the staged batched judge: Jev, Parent or Supervisor, then Human (pure) |
| `plugins/watchdog/src/review-item.ts` | one recorded call as a review item (pure) |
| `plugins/watchdog/src/deferred-holds.ts` | the durable per-session hold and its redacted record |
| `plugins/watchdog/src/supervisor-host.ts` | the batch and hold host: prompt correlation, stage hand-off, resolution and audit |
| `plugins/watchdog/src/tui.ts` | the two panels, the key dialog, and the approve picker |
| `lib/jev/rpc.ts` | the shared JSON-Schema RPC contract (status, log, approvals, approve, reject, switches) |
| `plugins/watchdog/src/gui-rpc.ts` | server RPC handlers; allowlisted state and log projections, never secrets |
| `plugins/watchdog/src/gui-controller.ts` | Desktop load/subscribe/mutate with RPC error unwrapping |
| `plugins/watchdog/src/gui.tsx` | the Desktop Jev side panel and menu launcher |
| `plugins/watchdog/dist/gui-experimental.cjs` | the built Desktop GUI bundle |

`session-ban/` (0700) holds `<sanitized parent>-<sha256[0:8]>.json` (0600), the same
name `.audit.jsonl`, and a transient `.json.lock`; `OPENCODE_JEV_SESSION_BAN_DIR`
relocates the directory.

## Tests

Run each watchdog test file in its own process. Whole-directory runs have known
environment collisions and are not a valid gate.

```bash
bun test plugins/watchdog/src/<file>.test.ts
```

Counts change as tests are added, so run the command for the current result.
`jev.test.ts` is
the hooks, the state machine and the `/jev-abort` command's refusals;
`session-ban.test.ts` is the task key, the
verdict table, the store and the frontier, all pure or on a temp directory;
`session-ban-host.test.ts` drives the host glue through fake contexts and fabricated
events, including the flag-off guard, the duplicate-assert re-ask, a refused
approval, a refused self-reply, a refused seal, the lock takeover band, the
feed's death, a user turn through the feed, a deleted session, the hold's whole
life (ask, marker correlation, `once`, `always` downgraded, `reject`, the solo
deadline with its message, the fan-out skip, the uncancellable deadline, and the
deny that is never softened), and the abort trigger: a quiet seal, an
allow revoked, a same-prompt hold an abort does not own, an unreadable store
refused, a retired or expired task refused, a memory-only seal, a memory-only
session ban, the subtree session ban denying row 6, a subtree session ban the store
refused, and a session abort revoking a held call. `context.test.ts`
covers the selected prompts: shape variants, byte and entry bounds, redaction,
role labels and the incomplete marker. `judge-route.test.ts` covers the engine
and timing choice. `hold-judge.test.ts` and `nonblocking-judge.test.ts` cover
the two staged judges with fake reads and models. `supervisor.test.ts` is the
pure core: decision validation, verdict precedence, round budget and the audit
record. `supervisor-host.test.ts` drives the hold and batch through fake
contexts: the marker and audit vocabulary, the verdicts, the live switch and the
human short-circuit, a confident answer's own reason, single-writer redaction
and two-writer correlation with fail-closed identity. `index.test.ts` covers the
supervisor handoff seam. None of them calls a
provider or starts a host. `N1`-`N9` in the design still need a real host.

No network: hand-built answer objects, so the checks are the shape rules and the
confidence maths, plus the feature-switch and config-migration state machine.
The suite redirects the data directory to a temp one, so it never rewrites your
real settings.

## Troubleshooting

**The skill hook says nothing in `/jev-log`.** Either the `hook_skill_pick` feature
is off, or the prompt hook was rejected by the host and the fallback path has
not seen a new prompt yet. `/jev-log` records the rejection when it happens.

**The skill hook advises nothing and spends nothing.** Check `/jev-status`: the
master switch, then the feature, then `config.hook_skill_pick.timeout`. A provider
slower than the timeout always yields no advice — raise the timeout or accept
the silence.

**A hook fails silently.** That is fail-open working. The reason is in
`/jev-log`: a missing key, a timeout, an HTTP status, or a malformed answer.

**`optimizer failed: Expected object` fills the log.** Fixed: the optimizer now
sends the payload object the host schema wants (`{ prompt, model }`) instead of
a bare string — the old shape was rejected by the host's payload validation
before any JSON reached the parser. Three consecutive failures now also latch
the auto path off for the process.

**A panel does not open.** Read `~/.local/state/opencode/jev/jev-tui.log`. It logs
the TUI API shape and any error on every panel open. That log exists because this
failure was once silent.

**The documented plugin TUI API does not match reality.** `tui.d.ts` lists
`ui.DialogSelect`, `ui.DialogPrompt`, and `dialog.replace`. Measured on
v2.0.20, `ctx.ui` has `dialog, toast, format, router, panel, tabs, model, slot`
and `dialog` has `show, set, clear, alert, confirm, prompt, select`. Trust the
log, not the type definitions.

## See also

- [Plugins](plugins.md#jev-fazuhjev): the inventory entry
- [Port notes](dev/jev-port-notes.md): how this was built, what was verified
  live, and what is still unproven
