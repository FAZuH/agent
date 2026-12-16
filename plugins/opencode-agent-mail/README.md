# opencode-agent-mail

OpenCode v2 plugin that binds each session to a persistent Agent Mail identity and wakes the session when new mail arrives. It calls the Agent Mail MCP server over Streamable HTTP; agents use the full Agent Mail MCP tools directly for reading, sending, and acknowledging mail.

## Options

All options are optional plugin options:

- `url` — Agent Mail MCP endpoint. Default: `AGENT_MAIL_URL` env, then `plugin.json`/`config.env` discovery, then `http://100.64.0.29:8765/mcp/`.
- `token` — bearer token. Default: `AGENT_MAIL_BEARER_TOKEN` env, then `plugin.json`/`config.env` token, then the default token file (see `tokenFile`).
- `tokenFile` — file holding the bearer token (read and trimmed at client init). Default: `AGENT_MAIL_BEARER_TOKEN_FILE` env. When no token source above is configured, `~/.config/mcp-agent-mail/http-token` is read and trimmed as a last resort; a missing or unreadable file means no token.
- `projectKey` — canonical Agent Mail project key. When set, it wins over project derivation. Otherwise the project is derived from the session directory, canonicalized through `git rev-parse --git-common-dir` so worktrees resolve to the main repository path.
- `pollIntervalMs` — watcher poll interval. Default: `5000`.
- `wake` — inject synthetic notices with `resume: true` (capped at 10 wakes between user prompts). Default: `true`.

State (session → agent name, project key, event cursor, wake count, and a bounded ring of already-notified message ids) is stored via `ctx.storage` under `state.v1`. Identities created before a plugin restart have no live MCP session binding, so they are polled through a dedicated unbound client; new identities are created on bound shard clients (up to 32 identities per MCP session).

## Tools

- `mail_whoami` — shows the session's Agent Mail identity and project. Creates the identity on first use.

Wake notices are short and fenced: sender, subject, importance, message ID, and thread ID only. The plugin never reads mail bodies into context and never acknowledges mail on the agent's behalf — use `fetch_inbox` to read and acknowledge mail after reading.