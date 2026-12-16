# Sync deploy

`sync.sh` links this repo's items into the live OpenCode config.

## Sub-features

- `sync-plan`: `deploy -n` lists what would change.
- `sync-redeploy`: a second deploy changes nothing.
- `sync-prune`: only items deleted from the ref are unlinked.

## How to get to it (user POV)

- Run `./sync.sh deploy -n`, then `./sync.sh deploy`, from the repo root.

## Driving it with control-agent

No server: `control-agent` is not used.

```sh
bash tests/sync-smoke.sh          # working-tree sync.sh, throwaway HOME and repo
./sync.sh deploy -n               # working-tree script, real config, read only
```

Pass: the smoke test exits 0, and every plan row that is not `keep` is explained
by the commits being deployed. To show the plan wrote nothing, compare this
before and after:

```sh
find ~/.config/opencode/{skills,agents,plugins,commands} ~/.local/bin \
  -maxdepth 1 -type l -printf '%p %l\n' | sort | sha256sum
```

A new plan or prune path needs a smoke case that deploys twice.

## Gotchas

- A real `deploy` is not verification: it changes the config under every running
  agent. Follow [sync-deploy](../../../../.agents/skills/sync-deploy/SKILL.md),
  and only when asked.
- The plan reads content from the `deploy` ref, not the working tree.
