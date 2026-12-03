<div align="center">

# agent

**My personal OpenCode setup: skills, agents, plugins, commands, and global instructions, installed with one script.**

</div>

<hr>

<div align="center">
● <a href="#installation">Installation</a> ﻿ ● <a href="#usage">Usage</a> ﻿ ● <a href="#docs">Docs</a> ﻿ ● <a href="#license">License</a>
</div>

## Installation

### Requirements

- OpenCode v2 on your `PATH`.
- `git`, `cargo`, `npx`, `python3`, `jq`, and `gh`. The `jq` scripts
  back the OpenCode v2 skills; `gh` backs every PR, issue, and release skill.
- `ffmpeg` only for the bonus install.

`install.sh` checks these commands. It never installs operating-system packages
and never calls `sudo`, so install anything missing first and rerun it.

It also reports the tools a skill calls on some paths only (`mmdc`,
`pandoc`, `pdflatex`, `xelatex`, `pdftotext`, `pdftoppm`,
`pdfinfo`, `rga`, `uv`, `clamscan`, `bun`, `opencode2`), with the package that
provides each. Those are notes, not failures: every skill that uses one has a
documented fallback, so the install continues.

### Check first

```bash
./install.sh --check
```

Prints every required command, optional package, and installed artifact as
`[ok]` or `[MISSING]`, then exits. Installs nothing, writes nothing, and exits
`1` when a required item is missing, so it is safe to run on a new machine
before installing.

### Install

```bash
git clone https://github.com/FAZuH/agent.git
cd agent
./install.sh
```

It installs every item below.

From this repository, with no upstream:

- `skills/`, `agents/`, `plugins/`, `commands/`, and `instructions/` as symlinks
  in `~/.config/opencode/` that point into the deployed clone.
- Every executable file in `scripts/` into
  `${XDG_DATA_HOME:-$HOME/.local/share}/fazuh-agent/bin/`, then symlinked into
  `~/.local/bin/`.
- `plugins-rune/<name>/` as symlinks into Rune's plugin dir
  (`~/.local/share/rune-opencode/plugins/` on Linux), pointing at this checkout.
- The Rust package `agent`, giving you `octask`.

In these managed directories a symlink belongs to the repository and a real file
or directory belongs to this machine. Never hand-edit a deployed copy in the
live config. Change the repository and deploy again.

The install also adds `~/.config/opencode/instructions/*.md` to the
`instructions` array in `~/.config/opencode/opencode.json`, so every file in
`instructions/` loads in every session, on any project. The glob is the entry:
a new instruction file needs no config change, only a deploy. No other file is
preloaded by default. To preload extra instructions, list their paths in
`configs/extra-instructions.conf` and run `./install.sh --extra-instructions`. That
links each path into `instructions/` and exits; a normal install leaves session
context at its default size.

From an upstream, vendored under `skills/external/` and `skills/bonus/`. Each
category has a committed `skills-lock.json`. `sync.sh` deploys the vendored
copies. The install fetches nothing from upstream. Refresh with
`scripts/update-external-skills refresh [external|bonus|all]` and check that
each directory and lock entry agrees with `scripts/update-external-skills
check`. A refresh takes upstream `HEAD`. The committed lock records what was
vendored. Never hand-edit a vendored copy.

- [mattpocock/skills](https://github.com/mattpocock/skills): 17 engineering
  skills: `ask-matt`, `code-review`, `codebase-design`, `diagnosing-bugs`,
  `domain-modeling`, `grill-with-docs`, `implement`,
  `improve-codebase-architecture`, `prototype`, `research`,
  `setup-matt-pocock-skills`, `tdd`, `to-spec`, `to-tickets`, `triage`,
  `wayfinder`, `wizard`.
- [mattpocock/skills](https://github.com/mattpocock/skills): 7 productivity
  skills: `grill-me`, `grilling`, `handoff`, `teach`, `to-questionnaire`,
  `wait-what`, `writing-for-agents`.
- [AminBlg/SimpleEnglish](https://github.com/AminBlg/SimpleEnglish):
  `simple-english`.
- [FAZuH/bgrun](https://github.com/FAZuH/bgrun): the `bgrun` skill and the
  `bgrun` CLI, which runs a command as a systemd user unit.
- [vercel/board](https://github.com/vercel/board): the `board` skill for
  channels, threads, tasks, and waits. Loaded on demand, not in every session.
- [miqdadbadjuber/anti-slop](https://github.com/miqdadbadjuber/anti-slop): 4
  skills: `antislop`, `antislop-code`, `antislop-copywriting`,
  `antislop-layoutmobile`.
- [vectorize-io/hindsight](https://github.com/vectorize-io/hindsight):
  `hindsight-docs`.

Add `-b` to also deploy the bonus items: `security-audit` for security review,
`ffmpeg-skill` for editing media locally, and REA for reverse engineering and
authorized security work:

```bash
./install.sh -b
```

`security-audit` is vendored from
[cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill).
The other two keep their own install paths:

- [kajisho5/ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill):
  `ffmpeg-skill`, cloned at a pinned commit and checked with its doctor script.
  The CLI can install it, but the manual path keeps a 13 MB copy and an
  install-time doctor gate. Moving it into `skills/bonus/` is a separate change.

REA is an npm package with its own installer, so the bonus install runs
`rea setup --client opencode --yes` at the pinned version. Setup registers
REA's local MCP server in OpenCode's config and installs the
`reverse-engineer-anything` skill into `~/.agents/skills`. The MCP entry lives
in OpenCode's config, which `sync.sh` does not manage; `uninstall.sh
--external-skills` reverses setup with `rea uninstall`. Native binary analysis
additionally needs an existing Hopper, Ghidra, or IDA install; static
JavaScript, Electron, and .NET inspection need none of them.

- [morluto/rea](https://github.com/morluto/rea): reverse engineer binaries,
  apps, and runtime behavior through a local MCP server. Guides and case
  studies: [rea.tools](https://rea.tools/).

### Pinned versions

Pins live with the tool that fetches each item. `SKILLS_CLI_VERSION` sits at the
top of `scripts/update-external-skills`. `uninstall.sh` mirrors it to remove
legacy global copies. `REA_AGENTS_VERSION`, `BGRUN_REV`, and `FFMPEG_SKILL_REV`
sit in the pin block at the top of `install.sh`. `uninstall.sh` mirrors
`REA_AGENTS_VERSION`. Load the `update-pins` skill to move one. It checks each
remote, shows the diff, and edits only after you approve. `uninstall.sh` mirrors
the npm pins because a newer CLI cannot remove what it did not write.

### Uninstall

```bash
./uninstall.sh --dry-run   # preview the cleanup
./uninstall.sh
```

The default removes the sync-managed skills, agents, plugins, commands,
instructions, scripts, and vendored skills, and uninstalls the local `agent`
Cargo package. It keeps OpenCode, operating-system packages, and the checkout.
It also keeps the global config's `instructions` entry, so a reinstall needs no
re-wiring. Add `--external-packages` to remove `bgrun` too, `--external-skills`
to remove legacy global copies that an older installer wrote (plus the REA
registration), or `--instructions` to drop the entry.

## Usage

```bash
./install.sh                 # once
git switch deploy            # local promotion branch
./sync.sh deploy             # promote and link
./install.sh --extra-instructions  # optional: preload paths in configs/extra-instructions.conf
```

Commit reviewed work to the local `deploy` branch, then run `./sync.sh deploy`.
The tool fetches that branch into a clone at
`${XDG_DATA_HOME:-$HOME/.local/share}/fazuh-agent/config`. The clone's origin is
this checkout, so no remote push is needed. `main` is not the promotion source.

`sync.sh` updates the clone and reconciles links in the global config. It also
links `plugins-rune/<name>/` into Rune's plugin dir; unlike config items, those
links point at this checkout, so edits land on reload. `list` shows managed
links beside private entries, `diff` compares the clone with the promoted
branch, and `remove` unlinks managed items. Use `-t` to filter by
`configs/tags.conf`, `-x` to exclude tagged items, `-n` for a dry run, and `-f` to adopt
colliding real entries. Run `./sync.sh --help` for the full command set.

`sync.sh deploy -n` materializes the promoted `deploy` ref in a temporary tree.
Its table shows what promotion ships, not what the working tree holds. A
collision makes the dry run exit non-zero.

When `plugins/package.json` exists, deploy runs `bun install --frozen-lockfile`
in the clone's `plugins/` directory. A missing bun or a failed install stops
deploy before any plugin is linked. With no `package.json`, deploy skips this
step.

On a real deploy, the tool checks
`${XDG_DATA_HOME:-$HOME/.local/share}/fazuh-agent/backups/`. If that directory
holds no `opencode-*.tar.gz`, the tool creates one tar of `~/.config/opencode`
there before any config, bin, or pointer write. A dry run creates no tar. To
roll back, restore that archive:

```bash
tar -C ~/.config -xzf <archive>
```

The tool also moves displaced entries under `backups/<timestamp>/`. Those files
are a secondary aid. Use the tar for rollback.

The live `~/.config/opencode/commands/imagescan` directory has no repository
copy and no manifest entry, so link pruning leaves it in place. Remove it once
during migration:

```bash
rm -rf ~/.config/opencode/commands/imagescan
```

`plugins/prompt/src/settings-wiring.test.ts` needs no removal. It is tracked and
byte-identical, so deploy adopts it by hash match.

The config directory keeps a `.agent-repo` pointer to this editable checkout for
update tooling. The tool records the clone path under the XDG data directory.

No deploy step restarts OpenCode. Two limits remain:

- A new instruction link is not in a running server's glob snapshot until the
  config changes next.
- Plugin `setup()` re-runs on edit without a restart, but old closures keep
  firing until restart.

## Docs

- [Skills](docs/skills.md): repo, external, and bonus skills, one line each
- [Skill Guide](docs/skill-guide.md): which skills to load at each phase of a change
- [Agents](docs/agents.md): all 10 agent definitions, by role
- [Plugins](docs/plugins.md): the OpenCode plugins, plus the command definitions in `commands/`
- [Jev](docs/jev.md): the decision-model plugin: what it guarantees, what it costs, how to point it at another provider
- [Commit and Changelog](docs/dev/commit-changelog.md): how this repository writes commits and changelog entries
- [Commit Scopes](docs/dev/commit-scopes.md): the closed vocabulary of Conventional Commit scopes
- [Gate Classes and Auto Mode](docs/adr/0001-gate-classes-and-auto-mode.md): why approval gates are split into classes
- [Jev Port Notes](docs/dev/jev-port-notes.md): the jev build record: live results, the v2 plugin contract, what is still unproven

## License

MIT
