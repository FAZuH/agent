<div align="center">

# agent

**My personal OpenCode setup: skills, agents, plugins, commands, and global instructions, installed with one script.**

</div>

<hr>

<div align="center">
● <a href="#installation">Installation</a> ﻿ ● <a href="#preview">Preview</a> ﻿ ● <a href="#usage">Usage</a> ﻿ ● <a href="#docs">Docs</a> ﻿ ● <a href="#license">License</a>
</div>

## Installation

Needs OpenCode v2 on your `PATH`, plus `git`, `curl`, `npx`, `python3`, `jq`, `gh`, `zele`, and `bun`. See [Installation and deploy](docs/installation.md) for the full requirements, server setup, bonus items, and uninstall.

```bash
./install.sh --check   # safe on a new machine: writes nothing, exits 1 if anything required is missing
git clone https://github.com/FAZuH/agent.git
cd agent
./install.sh
```

## Preview

### Context Watch plugin

<table>
<tr><td>Idle auto-compaction countdown in the Rune side panel</td><td><img src="docs/images/context-watch-idle-panel.png" width="100%"></td></tr>
<tr><td>Idle minutes set to "auto" in the settings page</td><td><img src="docs/images/context-watch-idle-auto.png" width="100%"></td></tr>
</table>

## Usage

```bash
./install.sh                 # once
git switch deploy            # local promotion branch, created by install.sh
./sync.sh deploy             # promote and link into ~/.config/opencode/
```

Commit reviewed work to the local `deploy` branch, then run `./sync.sh deploy`. It links skills, agents, plugins, commands, instructions, and scripts into your live OpenCode config. `./sync.sh list`, `diff`, and `remove` manage those links. Full details: [Installation and deploy](docs/installation.md).

## Docs

- [Installation and deploy](docs/installation.md): requirements, install, deploy, pins, and uninstall
- [Skills](docs/skills.md): repo, external, and bonus skills, one line each
- [Skill Guide](docs/skill-guide.md): which skills to load at each phase of a change
- [Agents](docs/agents.md): all 10 agent definitions, by role
- [GitHub Bot MCP](docs/github-bot-mcp.md): shared bot MCP container, token relay, creation guard, and troubleshooting
- [Plugins](plugins/): the OpenCode plugins, one README per plugin directory; command definitions live in `commands/`
- [Commit and Changelog](docs/dev/commit-changelog.md): how this repository writes commits and changelog entries
- [Commit Scopes](docs/dev/commit-scopes.md): the closed vocabulary of Conventional Commit scopes

## License

MIT
