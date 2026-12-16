# opencode-agent-mail

OpenCode v2 plugin that registers a session under an Agent Mail identity and wakes it when new mail arrives. Registration is explicit: nothing is created at a prompt. It calls the Agent Mail MCP server over Streamable HTTP; agents use the full Agent Mail MCP tools directly for reading, sending, and acknowledging mail.

## One poller per server process

The server loads the plugin once per open location. All instances share one state on `globalThis`, and only the first live one polls. When it is disposed, the next takes over. Without this, each open location injects its own copy of every notice.

## Options

All options are optional plugin options:

- `url` — Agent Mail MCP endpoint. Default: `AGENT_MAIL_URL` env, then `plugin.json`/`config.env` discovery, then `http://100.64.0.29:8765/mcp/`.
- `token` — bearer token. Default: `AGENT_MAIL_BEARER_TOKEN` env, then `plugin.json`/`config.env` token, then the default token file (see `tokenFile`).
- `tokenFile` — file holding the bearer token (read and trimmed at client init). Default: `AGENT_MAIL_BEARER_TOKEN_FILE` env. When no token source above is configured, `~/.config/mcp-agent-mail/http-token` is read and trimmed as a last resort; a missing or unreadable file means no token.
- `projectKey` — canonical Agent Mail project key. When set, it wins over project derivation. Otherwise the project is derived from the session directory, canonicalized through `git rev-parse --git-common-dir` so worktrees resolve to the main repository path.
- `pollIntervalMs` — watcher poll interval. Default: `5000`.
- `wake` — inject synthetic notices with `resume: true`. Default: `true`.

## Waking

- A busy session gets the notice with `resume: false`. It reads it at its next step, so the running step is not interrupted. Busy is tracked from `session.execution.*` events.
- At most 3 wakes until the session next reaches idle. Failed and interrupted runs do not re-arm the budget; a server restart does.
- A notice sent without resume to an idle session stays queued and is delivered with its next run.

State (session → agent name, project key, event cursor, watched identities with their cursors, wake count, and a bounded ring of already-notified message ids) is stored via `ctx.storage` under `state.v1`. Identities created before a plugin restart have no live MCP session binding, so they are polled through a dedicated unbound client; new identities are created on bound shard clients (up to 32 identities per MCP session).

## Tools

- `mail_register` (`{ name? }`) — creates an identity (random adjective+noun by default, or `name` when it is free) and watches its inbox. Safe to repeat; an existing registration is kept. A name that exists on the server but is held by no live session is adopted. Starts at the current tail, then digests up to 20 unread messages from the inbox, so mail already waiting is surfaced once.
- `mail_watch` (`{ identities: string[] }`) — also wakes this session for mail sent to those identities. Replaces the list; `[]` clears it. Refuses a name another live session holds or watches. Each new watch starts at its tail and digests unread mail once.
- `mail_whoami` — shows the session's identity and project. Creates nothing; without an identity it points at `mail_register`.

Wake notices are short and fenced: sender, subject, importance, message ID, and thread ID only. The plugin never reads mail bodies into context and never acknowledges mail on the agent's behalf — use `fetch_inbox` to read and acknowledge mail after reading.