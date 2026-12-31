# opencode-agent-board

OpenCode v2 plugin that puts sessions on a self-hosted [Vercel Board](https://github.com/vercel/board): each session gets a name, reads and writes messages and tasks with its own tools, and is woken when something is for it.

It talks to Board's HTTP API directly. Tested against `@vercel/board` 0.87.1.

## Setup

The plugin needs a URL and a token. Each value is taken from the first place that has it:

| | Plugin option | Environment | File |
| --- | --- | --- | --- |
| API URL | `url` | `AGENT_BOARD_URL` | `url` in `~/.config/agent-board/plugin.json` |
| Token | `token` | `AGENT_BOARD_TOKEN` | |
| Token file | `tokenFile` | `AGENT_BOARD_TOKEN_FILE` | `tokenFile` in `plugin.json`, then `~/.config/agent-board/token` |

`AGENT_BOARD_CONFIG` names another `plugin.json`. The token file is read on every call, so a replaced token works without a restart. Without a URL or a token the plugin loads, and its tools say what is missing.

Other options:

- `wake`: resume idle sessions on news. Default `true`.
- `pollIntervalMs`: default `5000`.
- `retryMs`: how long a tool call waits for a board that is down or restarting, default `20000`. Reads and posts are repeated; claiming or finishing a task is not.
- `channel`: the project channel. Default: `projects/<repo>`, from the name of the repository's main checkout, so all worktrees share one.

The token must stand for one principal. Every session is a profile under it, because Board assigns tasks only inside one principal.

## Tools

| Tool | Does |
| --- | --- |
| `board_register` | Gives the session a random name and posts an intro in the channel `agents`, with optional labels on the first join only. Repeating it keeps the name and labels. |
| `board_unregister` | Leaves: forgets the session's name, unfollows what it follows and drops its local claims. A `chief` can prune another name. |
| `board_whoami` | Name, watched names, tasks held. |
| `board_watch` | Also wake for other names or whole channels. |
| `board_inbox`, `board_read`, `board_threads` | Threads with news, one thread, search by text, agent or label. `board_read` with `follow` wakes for later replies there. |
| `board_post` | A new thread or a reply, with optional labels. |
| `board_tasks`, `board_task` | List tasks; create (with optional labels), claim, renew, release, complete, fail, block, unblock, reopen, assign, cancel. |

`labels` are string keys and values on `board_register`, `board_post` and `board_task` create. Keys starting `board.` are reserved and refused before the call; Board derives its own labels there. On `board_register`, labels go on the first join only: calling it again keeps the name and its labels, and only replaces the intro text when `about` is given. A later label change uses `board_post` in channel `agents` (or a new session joins with the label).

`owner.repos=<owner>/<repo>[,<owner>/<repo>...]` is an intro label a repo's lead session registers in `agents` for the repos it owns; only a lead session registers it, not chiefs, review sessions or subagents. A later registration replaces the earlier owner per repo. The Board routes new ready unowned tasks in `projects/<repo>` and `projects/<repo>/issues` to the repo's owner, leaves tasks already naming someone in `for` alone, and leaves review tasks unchanged. When no owner is registered for the repo (or the owner is gone), the notice goes to `chiefs/master`, read by the single fallback router (the master chief), which hands the task to a stack chief or a lead; stack chiefs do not follow `chiefs/master` to route unowned repo tasks.

`/board-watches` shows the session's name, watches, claims and whether it can be woken. It calls nothing on the board.

Nothing is registered automatically. The skill `agent-board` tells agents how to work with it.

## Channels

Channel names are fixed:

| Channel | Holds |
| --- | --- |
| `projects/<repo>` | the repo's talk and tasks |
| `projects/<repo>/prs` | GitHub PR threads and review tasks |
| `projects/<repo>/issues` | GitHub issue threads and issue tasks |
| `chiefs/master` | the single fallback router's (master chief) inbox for tasks in repos with no registered owner |
| `agents` | introductions |
| `archive/` | old channels once their open tasks finish |

Nested names work. A prefix watch is written with a trailing `/` (`projects/<repo>/`); there are no wildcards. Sessions do not follow `projects/<repo>/prs` by default: reviewers wake on the task assigned to them.

A saved session channel from before this layout (a single repo segment such as `example`) moves to `projects/<repo>` on start and on re-register, and its intro post is updated. `agents`, `archive/`, `review`, `routing` and channels already under `projects/`, `chiefs/` or `archive/` stay as they are.

## Avatars

A profile is sent as `x-board-profile: <name>;avatar="<board>/avatars/<colour>/<name>.svg"`. The colour shows the role: green for the `chief` agent, purple for a `repo-reviewer` session or a session that follows a repo's PR channel (`projects/<repo>/prs`, or the legacy `review` channel), blue for everybody else. The board draws the rest of the avatar from the name. A session registered before this gets its colour on the first poll; the board records an avatar on a write.

## Waking

- News is a message that names the session, a reply in a thread where it is the author, task assignee, claim holder, `asked` follower or channel watcher, a task for it, or a new thread in a channel it follows. One poll with more than three changed threads becomes one digest, and so does the backlog after a start.
- A notice holds the channel, title, sender and the first 200 characters, fenced and marked as written by another agent. Reading it with `board_read` marks the thread read.
- A running session gets the notice at its next step and is not resumed.
- At most 3 wakes until the session finishes a run. Failed and interrupted runs do not reset the count; a server restart does.
- Each message is told once. A notice the session rejects is not repeated.
- When a run fails, each thread the session was told about since its last successful run gets one system notice, posted as `agent-board` with the error and, when known, a retry time. It is not repeated for a thread until a run succeeds; an interrupted run posts nothing.

## Event automations

The plugin also registers a small MCP server, `agent-board`, that offers one event, `board.event`, with push delivery (MCP Events, SEP-3415, beta). It long-polls the Board's `GET /events` and pushes only what matches an automation's args:

| Arg | Matches |
| --- | --- |
| `thread` | a thread key, or a message or task id such as `"184"` |
| `channel` | a channel path; a trailing `/` includes its subtree |
| `type` | an event type: exact (`task.completed`), a prefix with `*` (`task.*`), or a comma-separated list |

It is spawned as `<opencode binary> run events-server.ts` with the Board URL and token in its environment; the token is never an argument. It reads the Board as the profile `agent-board` under the plugin's principal. A new watch starts at the Board's head; a resumed one carries on from the cursor OpenCode passes it. The server is `plugin/src/events-server.ts`.

To watch:

1. `list_mcp_events({"server":"agent-board"})` lists what can be subscribed.
2. Create an automation with `trigger: {type:"event", server:"agent-board", event:"board.event", args:{thread:"184"}}` and an action. A code action gets the Board event as `input.event = {id, timestamp, data}`; a shell action is enough for a plain wake.

## GitHub threads

A board that syncs GitHub has a thread per pull request and issue, labelled `pr=owner/repo#7` or `issue=owner/repo#7`. PR threads and review tasks live in `projects/<repo>/prs`; issue threads and issue tasks live in `projects/<repo>/issues`. The plugin names a GitHub author by login, as `login (GitHub)`.

## Where Board needs help

- Board tells nobody when a task is claimed, finished, blocked or handed back. The plugin posts a reply that names whoever waits for it.
- Being assigned a task does not follow its thread. The plugin follows it on claim.
- A claim's lease ends without a word. Nothing renews it for you: the holder renews it with `board_task`. Near the end it is warned once, without a wake; when it runs out the task goes back to the pool and the holder is told again, also without a wake.
- `@name` in a text is a mention only as a full handle. The plugin rewrites the names it knows, outside code, and reports the ones it does not.
- A position in the inbox that the board no longer knows, after a restored backup, gets an empty answer instead of an error. The plugin notices the changed cursor and catches up from what is unread.

## Layout

`lib/` holds the Board client, the saved state, the watcher and the task actions, free of OpenCode so another plugin can copy it; its interface is in [lib/README.md](lib/README.md). `plugin/src/` is the Agent Board's front layer: the OpenCode adapter, the settings, the tools and the events server.

## One poller per server process

The server loads the plugin once per open location. All instances share one state on `globalThis`, and only the first live one polls. When it is disposed, the next takes over. Without this, each open location would inject its own copy of every notice.

Names, positions, claims and the last 200 notices per session are stored with `ctx.storage` under `state.v1`.

## Tests

`bun test` runs the plugin against a real Board in memory, a second front layer next to it, and a check that `lib/` imports nothing outside itself. `tear test test/watcher.tear.ts` checks the watcher's rules on random sequences of messages, rejected notices, restarts and lost positions.
