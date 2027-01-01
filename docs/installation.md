# Installation and deploy

## Requirements

- OpenCode v2 on your `PATH`.
- `git`, `curl`, `npx`, `python3`, `jq`, `gh`, `zele`, and `bun`. The `jq` scripts back the OpenCode v2 skills; `gh-agent` (Python 3, wrapping `gh` and `zubot-token`) backs issue, PR, CI, and release skills; `zele` backs the email skill; `bun` installs the plugin dependencies, so a deploy stops without it.
- `ffmpeg` only for the bonus install.
- `zubot-token` backs ZuBot Jr comments, reviews, and merges through `gh-agent`. Docker is only for the `github-bot` MCP server, which `gh-agent` replaces and migration step 5 removes. See [GitHub Bot MCP](github-bot-mcp.md).

`install.sh` checks these commands. It never installs operating-system packages and never calls `sudo`. Install anything missing first and rerun it.

It also reports tools that skills call on some paths only (`pandoc`, `pdflatex`, `xelatex`, `pdftotext`, `pdftoppm`, `pdfinfo`, `rga`, `uv`, `clamscan`, `opencode2`), with the package that provides each. Those are notes, not failures, so the install continues. Every skill that uses one has a documented fallback except for `opencode2`; the OpenCode v2 scripts call it directly and fail without it.

The OpenCode v2 installer writes `~/.opencode/bin/opencode` and the `opencode2` shim `~/.opencode/bin/opencode2` (a wrapper that runs `opencode`). The background service `PATH` contains `~/.local/bin` but not `~/.opencode/bin`. `scripts/route.py` and the `opencode-guideline` scripts (`skills/ocv2/opencode-guideline/scripts/`) call `opencode2` directly; `plugins/announce` uses `resolveCli`, which tries `opencode2` and falls back to `opencode`. The shim execs `opencode` from its own directory, so both links must sit in `~/.local/bin`:

```bash
mkdir -p "$HOME/.local/bin"
ln -sfn "$HOME/.opencode/bin/opencode" "$HOME/.local/bin/opencode"
ln -sfn "$HOME/.opencode/bin/opencode2" "$HOME/.local/bin/opencode2"
```

An OpenCode upgrade recreates `~/.opencode/bin/opencode` and `~/.opencode/bin/opencode2` at those paths; links targeting them survive the upgrade. The repository's install and sync scripts do not create these links.

## Before you deploy

`./sync.sh deploy` needs a local `deploy` branch. `install.sh` creates it from `HEAD` when it is missing. Without `install.sh`, run `git branch deploy`.

Server addresses are private to your machine, so the repository holds none.

| Server | What to have ready | With no address |
| --- | --- | --- |
| Papercuts MCP | URL and token file | deploy adds a local `papercuts mcp` server |
| Agent Board | API URL and token file | the plugin's settings are left alone |

Put each token in its own file that only you can read:

```bash
mkdir -p ~/.config/fazuh-agent/secrets/mcp
(umask 077; read -rs t; printf %s "$t" > ~/.config/fazuh-agent/secrets/mcp/papercuts_token)
```

The first deploy at a terminal asks for the addresses and saves them in `~/.config/fazuh-agent/sync.conf`. A deploy with no terminal never asks. Run `./sync.sh setup` to change the answers, or copy [`configs/sync.conf.example`](../configs/sync.conf.example) there by hand.

## Check first

```bash
./install.sh --check
```

Prints every required command, optional package, and installed artifact as `[ok]` or `[MISSING]`, then exits. Installs nothing, writes nothing, and exits `1` when a required item is missing. Safe to run on a new machine before installing.

## Install

```bash
git clone https://github.com/FAZuH/agent.git
cd agent
./install.sh
```

Add `--no-mcp` to leave OpenCode's MCP config alone.

From this repository, with no upstream:

- `skills/`, `agents/`, `plugins/`, `commands/`, and `instructions/` as symlinks in `~/.config/opencode/` pointing into the deployed clone.
- Every executable file in `scripts/` into `${XDG_DATA_HOME:-$HOME/.local/share}/fazuh-agent/bin/`, then symlinked into `~/.local/bin/`.
- `plugins-rune/<name>/` as symlinks into Rune's plugin dir (`~/.local/share/rune-opencode/plugins/` on Linux), pointing into the deployed clone.

In these managed directories a symlink belongs to the repository and a real file or directory belongs to this machine. Never hand-edit a deployed copy in the live config. Change the repository and deploy again.

The install also adds `~/.config/opencode/instructions/*.md` to the `instructions` array in `~/.config/opencode/opencode.json`, so every file in `instructions/` loads in every session, on any project. The glob is the entry: a new instruction file needs no config change, only a deploy. No other file is preloaded by default. To preload extra instructions, list their paths in `configs/extra-instructions.conf` and run `./install.sh --extra-instructions`.

External skills are vendored under `skills/external/` and `skills/bonus/`. Each category has a committed `skills-lock.json`, and `sync.sh` deploys the vendored copies. The install fetches nothing from upstream. Refresh with `scripts/update-external-skills refresh [external|bonus|all]` and check that each directory and lock entry agrees with `scripts/update-external-skills check`. A refresh takes upstream `HEAD`. The committed lock records what was vendored. Never hand-edit a vendored copy.

Vendored upstreams:

- [cursor/plugins pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT, Lauren Tan): all 60 skills, including `poteto-mode` and its playbooks. The repo-owned `pstack-opencode` skill maps their Cursor names to OpenCode.
- [mattpocock/skills](https://github.com/mattpocock/skills): `domain-modeling`, `grilling`, `handoff`, `writing-for-agents`.
- [FAZuH/bgrun](https://github.com/FAZuH/bgrun): the `bgrun` skill and the `bgrun` CLI, which runs a command as a systemd user unit.
- [FAZuH/papercuts](https://github.com/FAZuH/papercuts): the `papercuts` CLI and MCP friction log, installed by `install.sh` at a pinned revision.
- [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill): `security-audit`, bonus only.

Add `-b` to also deploy the bonus items: `security-audit`, `ffmpeg-skill` for editing media locally, and REA for reverse engineering:

```bash
./install.sh -b
```

`ffmpeg-skill` keeps its own install path. It is cloned from [kajisho5/ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) at a pinned commit and checked with its doctor script. The CLI can install it, but the manual path keeps a 13 MB copy and an install-time doctor gate.

REA is an npm package with its own installer, so the bonus install runs `rea setup --client opencode --yes` at the pinned version. Setup registers REA's local MCP server in OpenCode's config and installs the `reverse-engineer-anything` skill into `~/.agents/skills`. The MCP entry lives in OpenCode's config, which `sync.sh` does not manage; `uninstall.sh --external-skills` reverses setup with `rea uninstall`. Native binary analysis additionally needs an existing Hopper, Ghidra, or IDA install; static JavaScript, Electron, and .NET inspection need none of them.

- [morluto/rea](https://github.com/morluto/rea): reverse engineer binaries, apps, and runtime behavior through a local MCP server. Guides and case studies: [rea.tools](https://rea.tools/).

### Pinned versions

Pins live with the tool that fetches each item. `SKILLS_CLI_VERSION` sits at the top of `scripts/update-external-skills`. `uninstall.sh` mirrors it to remove legacy global copies. `REA_AGENTS_VERSION`, `BGRUN_VERSION`/`BGRUN_SHA256`, `PAPERCUTS_VERSION`/`PAPERCUTS_SHA256`, and `FFMPEG_SKILL_REV` sit in the pin block at the top of `install.sh`. `uninstall.sh` mirrors `REA_AGENTS_VERSION`. Load the `update-pins` skill to move one. It checks each remote, shows the diff, and edits only after you approve. `uninstall.sh` mirrors the npm pins because a newer CLI cannot remove what it did not write.

## Deploy

```bash
git switch deploy            # local promotion branch, created by install.sh
./sync.sh deploy             # promote and link
./sync.sh setup              # optional: change the server addresses
./install.sh --extra-instructions  # optional: preload paths in configs/extra-instructions.conf
```

Commit reviewed work to the local `deploy` branch, then run `./sync.sh deploy`. The tool fetches that branch into a clone at `${XDG_DATA_HOME:-$HOME/.local/share}/fazuh-agent/config`. The clone's origin is this checkout, so no remote push is needed. `main` is not the promotion source.

`sync.sh` updates the clone and reconciles links in the global config. It also links `plugins-rune/<name>/` into Rune's plugin dir from the same deployed clone, so Rune runs deployed content too. `list` shows managed links beside private entries, `diff` compares the clone with the promoted branch, and `remove` unlinks managed items. Use `-t` to filter by `configs/tags.conf`, `-x` to exclude tagged items, `-n` for a dry run, and `-f` to adopt colliding real entries. Run `./sync.sh --help` for the full command set.

`deploy` also makes sure the global OpenCode config has the papercuts MCP server. It creates a missing entry with `opencode mcp add` and keeps a matching one. An entry that differs from `sync.conf` is a collision: deploy writes nothing until you pass `-f`. `-f` replaces the whole entry, and the plan row names the fields that are lost, such as `disabled`. If `opencode mcp add` itself fails, deploy finishes everything else and warns. With an Agent Board address set, deploy writes it to `~/.config/agent-board/plugin.json` the same way. Use `--no-mcp` for one run, or `mcp=off` in `sync.conf`, to leave `opencode.json` alone. `list`, `diff`, `remove`, and `uninstall.sh` do not touch these entries.

`sync.sh deploy -n` materializes the promoted `deploy` ref in a temporary tree. Its table shows what promotion ships, not what the working tree holds. A collision makes the dry run exit non-zero.

When `plugins/package.json` exists, deploy runs `bun install --frozen-lockfile` in the clone's `plugins/` directory. A missing bun or a failed install stops deploy before any plugin is linked. With no `package.json`, deploy skips this step.

On a real deploy, the tool checks `${XDG_DATA_HOME:-$HOME/.local/share}/fazuh-agent/backups/`. If that directory holds no `opencode-*.tar.gz`, the tool creates one tar of `~/.config/opencode` there before any config, bin, or pointer write. A dry run creates no tar. To roll back, restore that archive:

```bash
tar -C ~/.config -xzf <archive>
```

The tool also moves displaced entries under `backups/<timestamp>/`. Those files are a secondary aid. Use the tar for rollback.

The config directory keeps a `.agent-repo` pointer to this editable checkout for update tooling. The tool records the clone path under the XDG data directory.

No deploy step restarts OpenCode. Two limits remain:

- A new instruction link is not in a running server's glob snapshot until the config changes next.
- Plugin `setup()` re-runs on edit without a restart, but old closures keep firing until restart.

## Repository layout

- `skills/<category>/<name>/SKILL.md` installs flat as `skills/<name>/`. The category never reaches the skill ID.
- `agents/<role>/<name>.md` installs flat as `agents/<name>.md`.
- `instructions/*.md` loads in every session through the `instructions` glob in `~/.config/opencode/opencode.json`. A normal install preloads nothing else. `./install.sh --extra-instructions` links the paths in `configs/extra-instructions.conf` into that directory on request.
- `plugins/<name>/` are OpenCode v2 plugins sharing `plugins/package.json`. `node_modules/` is gitignored, so run `bun install --frozen-lockfile` in `plugins/` after a fresh clone.
- `scripts/` holds Python helpers and repo-owned tooling. Each executable is copied into `${XDG_DATA_HOME:-$HOME/.local/share}/fazuh-agent/bin/` and linked from `~/.local/bin/`. Executables in `.github/scripts/` deploy the same way.
- `plugins-rune/<name>/` holds Rune plugins (Luau or JavaScript; some folders are git submodules). Deploy links them into Rune's data dir. On Linux Rune reads `~/.local/share/rune-opencode/plugins`.

## Uninstall

```bash
./uninstall.sh --dry-run   # preview the cleanup
./uninstall.sh
```

The default removes the sync-managed skills, agents, plugins, commands, instructions, scripts, and vendored skills. It keeps OpenCode, operating-system packages, and the checkout. It also keeps the global config's `instructions` entry, so a reinstall needs no re-wiring. Add `--external-packages` to remove `bgrun` too, `--external-skills` to remove legacy global copies that an older installer wrote (plus the REA registration), or `--instructions` to drop the entry.
