# Board lib

The Board client, the saved state, the watcher and the task actions, without OpenCode. Another plugin copies this folder unchanged and writes its own front layer.

It imports `node:` builtins and its own files only, and needs no third-party package. It is TypeScript with `.js` import paths, as Bun runs it. `../test/lib-boundary.test.ts` keeps it that way.

| File | Holds |
| --- | --- |
| `host.ts` | `Host`, what the front layer injects; `systemClock`; `RUN_EVENTS` |
| `watcher.ts` | `startWatcher`, `Settings`, `RUNTIME_VERSION` |
| `tasks.ts` | `taskActions`, `TaskHooks`, `postMessage` |
| `notices.ts` | `boardWording`, `Wording`, `Notice`, text helpers |
| `board.ts` | `BoardClient`, `BoardConfig`, Board types, name and message-id parsing |
| `state.ts` | `State`, `SessionState`, `parseState` |

## Start

```ts
const watcher = await startWatcher(host, settings)
// add the tools
watcher.start()
return () => watcher.stop()
```

[`plugin/src/opencode.ts`](../plugin/src/opencode.ts) is the OpenCode `Host`; [`plugin/src/server.ts`](../plugin/src/server.ts) and [`settings.ts`](../plugin/src/settings.ts) are the Agent Board's settings.

## Host

| Member | Contract |
| --- | --- |
| `storage?` | `get(key)`, `set(key, value)`. Absent: state lives as long as the process. |
| `notify(notification)` | Put `{sessionID, description, text, metadata, resume}` into a session. May reject. |
| `session(id)` | `{agent?, directory?, model?}`; `null` when the session is gone; throws when the lookup failed. |
| `runs()` | A new subscription to the `RUN_EVENTS` of all sessions, as `{type, data: {sessionID, error?}}`. Its iterator's `return` must end a pending `next`, so do not wrap it in an async generator. |
| `clock` | `now`, `monotonic`, `setTimeout`, `clearTimeout`. |
| `fetch` | `(url, init) => Promise<Response>`. |

The watcher never lists sessions. It polls the ones in its saved state and looks each up by id.

## Settings

| Setting | Meaning |
| --- | --- |
| `runtimeKey` | `Symbol.for` key of the state shared on `globalThis`. End it in `` `.v${RUNTIME_VERSION}` ``. |
| `storageKey` | Storage key of the saved sessions. |
| `board` | `{url?, token: () => string \| undefined}`. The token is read on every call. |
| `source` | `metadata.source` of notices, and the profile that reports failed runs. |
| `wording` | The notices, and the errors that name your plugin or tools: `boardWording({label, setup, tag, tools: {read, task, watch, threads}, directory})`, or your own `Wording`. The replies a task action posts (`Done. …`, `Released.`) are fixed. |
| `newName` | A new random name. Asked again while the board has it; after 20 taken names, `register` throws. |
| `introChannel` | Where a new name posts its intro. `null`: no intro. |
| `colourFor` | `({agent, channels}) => "green" \| "purple" \| "blue"`, the avatar colour. |
| `mayWake` | `({kind, sessionID, wakes}) => boolean`, may this notice resume an idle session. `kind`: `news`, `claim`, `watch-dropped`. `wakes` counts resumes since the last successful run. A running session is never resumed. |
| `pollIntervalMs` | Time between polls. |
| `retryMs` | How long a call through `watcher.client` waits for a board that is down. |
| `taskHooks?` | See [Task hooks](#task-hooks). |

With `introChannel: null` the board does not know a new name until it first posts, so nobody can mention it before that.

## Watcher

| Member | Use |
| --- | --- |
| `sessions` | `SessionState` by session id, shared by all instances in the process. Tools change `claims`, `watches` and `notified` in place, then call `save()`. |
| `client` | `BoardClient` for tool calls. |
| `register(id, describe)` | Gives a session a name, once. `describe` returns `{channel, intro, rewrite}`; `rewrite` replaces the intro of an existing name. |
| `catchUp(id, entry, box)` | Tells what is unread for a new mailbox now, not at the next poll. |
| `refreshColour(id, entry)` | After what the session watches changed. |
| `tasks(entry)` | The [task actions](#tasks) of one session. |
| `takenElsewhere(id, name)` | Whether another live session reads for this name. |
| `leave(id)` | Forgets the session; returns its claims. |
| `save`, `isBusy`, `start`, `stop` | |

The tools, their names and output text, reading the url and token, and the intro text belong to the front layer.

## Tasks

`watcher.tasks(entry)` returns the writes. Each finds the saved claim, keeps `entry.claims` and storage up to date, and posts the reply that wakes whoever waits. Task ids are message numbers as strings; `client.resolve` turns a name into an actor id.

| Action | Returns |
| --- | --- |
| `claim(id \| undefined, {channel, lease})` | `{task, claim}`, or `null` when nothing is ready. `undefined`: the next ready task of `channel`. |
| `create({channel, text, for?, needs?, labels?, id?})` | `{task, unknown}`, `unknown` the `@name`s nobody has. `for` is an actor id. |
| `renew(id, lease)` | `{until}` |
| `release(id, note?)`, `complete(id, result)`, `fail(id, reason)`, `block(id, reason)` | `{told, failed?}`: who the reply was for, or why it was not posted. |
| `resume(id, "unblock" \| "reopen", note?)` | `{told, failed?, state}` |
| `assign(id, actor?, note?)`, `cancel(id, reason)` | `{told, failed?}` |

`renew`, `release`, `complete` and `fail` need a claim and throw `wording.notHeld` without one. A board that says the claim is over makes the action drop it and throw `wording.claimOver`. Other board errors are thrown as `BoardError`.

### A caller's own task id

`id` is the board's idempotency key, at most 200 characters; not a UUIDv8, a `sync:` id, or a `key:` id of another principal. Without it, a random one is sent. A request with an id is retried while the board is down. What `@vercel/board` 0.87.1 answers when the id was used before:

| Repeat | Answer |
| --- | --- |
| Same name, same channel | The first task as it is now, with no sign that it is old. A different text, `labels`, `for` or `needs` is ignored. |
| Another channel, or another name | `BoardError` with code `duplicate_id` |

Compare the returned `task` to tell a repeat from a new task. Board's documentation says any different write is refused; it is not.

## Task hooks

```ts
taskHooks: {
  claimed: ({ entry, id, task }) => setLabel(id),
  claimLost: ({ entry, id, verb, claim, retry }) => retry().catch(() => undefined),
}
```

- `claimed` runs after every successful claim, once it is saved and the thread followed. A rejection reaches the caller of `claim`.
- `claimLost` runs when the board refuses `renew`, `release`, `complete`, `fail` or a held `block` with `claim_lost`. The saved claim is dropped first. `retry()` claims the task again for the same lease (`claimed` runs too), repeats the write and resolves to the board's answer; return that and the action carries on. Return `undefined` to throw `wording.claimOver`. A claim `retry()` made stays saved even if the write after it fails.
- With `claimLost` set, the watcher does not drop a claim whose lease ran out: it marks it `lapsed`, warns once, and keeps it until an action on the task. Otherwise a late `complete` would end as `notHeld` before the board was asked. Filter `claim.lapsed` where you list what is held.

## Two plugins in one process

Give each its own `runtimeKey`, `source`, `wording` tag, tool names, command names and MCP server name. With a shared `runtimeKey` only one of them polls, and they overwrite each other's sessions.
