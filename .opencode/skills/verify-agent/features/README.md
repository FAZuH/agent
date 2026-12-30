# Feature map

One file per user-facing feature. Read the matching one before driving.

| Feature | Changed paths | Needs server |
| --- | --- | --- |
| [Agent Board](agent-board.md) | `plugins/opencode-agent-board/`, `skills/orchestration/agent-board/` | yes |
| [Sync deploy](sync-deploy.md) | `sync.sh`, `configs/tags.conf`, `tests/sync-smoke.sh`, `scripts/sync-services.py` | no |
| [Skills, agents, commands](skills-agents-commands.md) | `skills/`, `agents/`, `commands/` | yes |
| [Prompts](prompt.md) | `plugins/prompt/`, `plugins-rune/prompt/` | yes |
| [Checker](checker.md) | `plugins/checker/` | yes (fake provider) |
| [Offline provider](offline-provider.md) | `scripts/fake-provider`, `tests/fixtures/` | yes (fake provider) |
| [Rune settings GUI](rune-settings-gui.md) | `plugins-rune/`, `skills/ocv2/rune-ui-verify/` | no (script server for RPC) |

Not mapped: `dispatch`, `tell`, `announce`, `desktop-ask`, `instructions/`
(the sandbox loads none); Rune panels and dialogs other than settings pages.

Every `control-agent` recipe group starts with `$C launch && $C doctor` and
ends with `$C stop`, where `C` is defined in [SKILL.md](../SKILL.md); sections
that share one run say so. The Rune settings GUI recipe starts its own isolated
server instead.
