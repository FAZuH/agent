# announce (`fazuh.announce`)

`/announce-global <message>` sends the message to every target in the global
target set plus the session it is invoked from. `/announce-session <message>`
sends it to the calling session and its running descendants. The server owns
both commands. They have no TUI half and take no flags in v1.

## CLI

The plugin reads the OpenCode API through the CLI: `opencode2 api get <path>`,
falling back to `opencode api get <path>` when `opencode2` is not on PATH. If
neither command is found, the announcement fails with an error naming both.

## Target selection

Global targets are the deduped, non-blank session ids from:

- the invoking session;
- running sessions from `GET /api/session/active`, subagents included;
- root, non-subagent sessions whose last activity is within the recent
  activity window;
- sessions owning a running background job from
  `GET /api/experimental/job?status=running`.

Recent activity reads `GET /api/session?parentID=null&archived=false&order=desc&limit=500`,
paging with the returned cursor and deduping rows by id. A row's last activity
is `max(time.updated, time.created)`, falling back to `time.created` when
`updated` is missing; future timestamps count. Rows with a truthy `parentID`
are ignored defensively, so a recently active parent never pulls in its
subagents through this expansion. A failed session-list lookup fails the
command with the stderr reason in the transcript.

Running background jobs contribute their owning `sessionID` only when the
job's status is `running`; non-running jobs and malformed rows without that
status are ignored. A subagent job
targets its owning session, never its `childSessionID`. If the experimental
job endpoint is unavailable (non-zero exit, invalid JSON, or an unsupported
route such as 404, 405, or 501), the plugin logs an `[announce]` warning to
stderr and treats the set as empty, so global announcements still work.

`/announce-session` is unchanged: the caller plus its running descendants from
the active-session set.

## Settings

The recent activity window is `recentActivityMinutes`, a positive finite
integer, default `15`. Settings live in one JSON file:

- `OPENCODE_ANNOUNCE_STATE_HOME/settings.json` when that environment variable
  is non-empty;
- otherwise `${XDG_STATE_HOME:-~/.local/state}/opencode/announce/settings.json`.

The file is read fresh on every announcement, so an edit applies to the next
command with no restart. A missing file is silent and uses the default; no file
is written until the first edit. A malformed or partial file (including one
missing `recentActivityMinutes`) or an invalid stored value logs an
`[announce]` error and falls back to the default. Writes preserve unknown
stored keys, use a sibling temp file with mode `0600` (chmod), and rename it
over the old file. Invalid `setSetting` input returns an error without writing.

## RPC and settings page

The `announce` RPC contract exposes `getSettings` (no input, returns
`{ recentActivityMinutes }`) and `setSetting` (input
`{ key: "recentActivityMinutes", value: number }`, returns `{ ok, error? }`).
A successful write emits the `settingsChanged` event with
`{ settings: { recentActivityMinutes } }`.

The Rune plugin `plugins-rune/announce` adds an **Announce** settings page with
the recent activity window field, a `View` command `Announce settings`, a
search entry, validation, load-failure Retry, and a no-routed-session disabled
state.

## Delivery

Each delivery is a steer prompt. It wakes an idle target and runs after any
current turn, so it never interrupts work already in progress. Every target
runs a new turn on receipt. A global broadcast reaches many sessions and so
costs many turns.

The message is framed with an `[announce ...]` prefix that names the scope. A
global announcement is framed as coming from the user, never from the session
that ran the command; a session announcement names the calling session. The
message text is unchanged apart from trimmed outer whitespace.

An empty message fails with a usage error in the transcript. A failed lookup
of the active sessions also fails, with the reason in the transcript. One dead
target does not block delivery to the others; the command reports the ids it
could not reach in one error.
