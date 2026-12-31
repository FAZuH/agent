# Sync deploy

`sync.sh` links this repo's items into the live OpenCode config.

## Sub-features

- `sync-plan`: `deploy -n` lists what would change.
- `sync-redeploy`: a second deploy changes nothing.
- `sync-prune`: only items deleted from the ref and still selected by tags are
  unlinked; a tag-filtered stale link can remain.
- `sync-services`: `deploy` ensures the papercuts MCP entry (when configured or
  installed) and the Agent Board address (when `board_url` is set), and `setup`
  saves them. Smoke case 10 drives both with stub CLIs on a pseudo-terminal.

## How to get to it (user POV)

- Run `./sync.sh deploy -n`, then `./sync.sh deploy`, from the repo root.

## Driving it with control-agent

No server: `control-agent` is not used.

```sh
bash tests/sync-smoke.sh          # working-tree sync.sh, throwaway HOME and repo
./sync.sh deploy -n               # working-tree script, real config, read only
```

Pass: the smoke test exits 0, and every plan row that is not `keep` is explained
by the commits being deployed. The exceptions are `mcp/papercuts` and
`board/plugin.json`: they follow this machine's `sync.conf` and service config. To show the plan wrote nothing, compare this
before and after:

```sh
find ~/.config/opencode/{skills,agents,plugins,commands,instructions,lib} \
  "${AGENT_BIN_DIR:-$HOME/.local/bin}" \
  "${XDG_DATA_HOME:-$HOME/.local/share}/rune-opencode/plugins" \
  -type l -printf '%p %l\n' 2>/dev/null | sort | sha256sum
```

This covers every link target `sync.sh` manages: the config tops (including
nested command links), bin links, and Rune plugin links. For the service
config, compare `sha256sum` of `opencode.json`, `opencode.jsonc`,
`agent-board/plugin.json`, and `sync.conf` too.

A new plan or prune path needs a smoke case that deploys twice.

## Gotchas

- A real `deploy` is not verification: it changes the config under every running
  agent. Follow [sync-deploy](../../../../.agents/skills/sync-deploy/SKILL.md),
  and only when asked.
- The plan reads content from the `deploy` ref, not the working tree.
- New root files in plugin dirs and dropped submodules change sync.sh linking
  and pruning; test from a deployed clone with a fresh HOME.
- Preflight values reject leading zeros and out-of-range numbers; test
  adversarial values.
