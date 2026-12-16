# Feature map

One file per user-facing feature. Read the matching one before driving.

| Feature | Changed paths | Needs server |
| --- | --- | --- |
| [Mail notices](mail-notices.md) | `plugins/opencode-agent-mail/` | yes |
| [Sync deploy](sync-deploy.md) | `sync.sh`, `configs/tags.conf`, `tests/sync-smoke.sh` | no |
| [Skills, agents, commands](skills-agents-commands.md) | `skills/`, `agents/`, `commands/` | yes |
| [Prompts](prompt.md) | `plugins/prompt/` | yes |

Not mapped: `dispatch`, `tell`, `announce`, `desktop-ask`, `plugins-rune/`,
`instructions/` (the sandbox loads none).

Every server recipe starts with `$C launch && $C doctor` and ends with
`$C stop`, where `C` is defined in [SKILL.md](../SKILL.md).
