---
name: verify-agent
description: Prove a change to this repo works by driving a private OpenCode server that loads this checkout's plugins, skills, agents, and commands, or by running sync.sh against a throwaway home. Use before calling a change to plugins/, skills/, agents/, commands/, or sync.sh done, and to reproduce a bug in them without touching the live config.
---

# Verify agent

What a user touches: OpenCode sessions running this repo's items, and
`sync.sh`, which puts them there. `control-agent` covers the first;
[sync-deploy](features/sync-deploy.md) needs no server.

Read [features/README.md](features/README.md) and drive the matching feature.
Rune plugin settings pages use the isolated offscreen capture in
[Rune settings GUI](features/rune-settings-gui.md):
`skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh`.
Run every command from the repo root:

```sh
C=.opencode/skills/verify-agent/scripts/control-agent
```

Code under test is the **working tree**, uncommitted edits included.

## Launch

Needs `bun`, `jq`, and `plugins/node_modules`
(`bun install --frozen-lockfile` in `plugins/`).

```sh
$C launch
```

Starts a private server (own config, data, state, port) on the live service's
binary, plus a private Agent Board: a real `@vercel/board` in memory. It returns once the model is listed and
every agent and skill is loaded, after about 15 s, and prints the evidence
directory.

Restart (`stop`, `launch`) after editing a plugin, so the run is on known code.

For a second concurrent run, set `VERIFY_AGENT_RUN` to another directory.

### Model

- Omit `--model`: the calling session's model.
- Named: `--model provider/id#variant`, copied exactly from
  `$C get /api/model --dir <any dir>` or `tools.opencode.models`. Never guess
  a slug.
- No spend: `new --no-model` gives that one session `none/none`, so a wake
  fails instead of calling a model. `launch --model none/none` does it for all.
- Offline: [Offline provider](features/offline-provider.md) starts
  `scripts/fake-provider` and points the sandbox at its `baseURL` and dummy
  key. No network, credentials, or spend; proves the plumbing only.
- Credentials: `scripts/isolated-service` copies the live provider definitions
  and active credentials into the sandbox: the credential store from
  `$XDG_DATA_HOME/opencode/opencode.db`, falling back to
  `$XDG_DATA_HOME/opencode/auth.json`. No extra connect step is needed for key
  or OAuth providers; `claude-agent` (external login) is connected on launch.

A real model spends the user's quota. Use `--no-model` whenever the proof does
not need a reply.

## Doctor

```sh
$C doctor
```

Exit 0 means: server up, model listed, every agent and skill loaded. Read the
other lines too: `checkout` is the tree under test, `listed` must name every
plugin in `asked`, and `log` shows server errors. A plugin that failed to load
still exits 0 and shows only there.

## Drive

| Command | Does |
| --- | --- |
| `new [--no-model] [--dir D]` | Create a session, print its ID. A new directory is a new location, with its own plugin instances. |
| `prompt S TEXT [--no-resume]` | Send a user message. `--no-resume` records it without a model turn. |
| `command S NAME [ARGS]` | Run a slash command. |
| `wait S` | Block until the session is idle. |
| `messages S` | One JSON message per line, newest first. |
| `get PATH [--dir D]` | GET any server route, after the location has loaded; `/openapi.json` lists them. |
| `board-push [--only NAME]` | Post one thread that names every agent on the private board. |
| `board METHOD PATH [JSON] [--as NAME]` | Any Board API call as a peer, default `verifier`: answer, edit, create tasks. |
| `reload` | Dispose all plugin instances. A location loads again when next used. |

## Evidence

Each command appends to `drive.log` in the evidence directory
(`~/.local/state/verify-agent/<time>/`); `stop` adds the server logs.

- Drive the path a user takes: prompt, command, incoming message. Do not call
  plugin functions directly.
- Record the state before the action and after it, with `messages`, so both
  land in `drive.log`.
- For a fix, show the failure on the old code too: `git stash`, or a second
  worktree at the base commit with its own `VERIFY_AGENT_RUN`.
- The private board is the real software without the production server's token
  checks and ingress. A pass says nothing about those.

## Cleanup

```sh
$C stop
```

Run it after failed attempts too. It stops only the processes this run started,
deletes the run directory, including the copies of `auth.json` and provider
settings, and keeps the evidence.

## Helpers

- `scripts/control-agent`: the harness. `$C <command> -h` for flags.
- `scripts/private-board.ts`: the private Agent Board, started and stopped by the harness.
- `skills/ocv2/rune-ui-verify/scripts/isolated-settings-screenshot.sh`: isolated
  offscreen capture for Rune plugin settings pages; see
  [Rune settings GUI](features/rune-settings-gui.md) and
  `skills/ocv2/rune-ui-verify/SKILL.md`.
- [`scripts/isolated-service`](../../../scripts/isolated-service): the private server underneath.
- [`scripts/fake-provider`](../../../scripts/fake-provider): offline
  OpenAI-compatible provider with record and replay; see
  [Offline provider](features/offline-provider.md).

## Limits

- The sandbox also loads `~/.agents/skills`, so a skill listed there is not proof
  this checkout provides it.
- MCP servers from the live config are not loaded.
- `announce`: do not drive. It shells out to `opencode2 api`, which may reach the
  live server.
- `desktop-ask`: do not drive. It acts on the real desktop.
- Rune plugin settings pages are covered by the isolated offscreen capture
  ([Rune settings GUI](features/rune-settings-gui.md)); other panels and GUI
  are not covered.
- The offline provider returns a canned fixture; it proves the provider map,
  auth path, and prompt flow, not the real provider's auth, quota, or model
  name.
