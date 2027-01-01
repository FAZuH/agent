# Feature map

One file per user-facing feature. Read the matching one before driving.

| Feature | Changed paths | Needs server |
| --- | --- | --- |
| [Agent Board](agent-board.md) | `plugins/opencode-agent-board/`, `skills/orchestration/agent-board/` | yes |
| [Reviewer home](reviewer-home.md) | `scripts/reviewer-home`, `scripts/reviewer-home-test.py`, `scripts/reviewer-home-load-test.py`, `agents/primary/repo-reviewer.md`, `skills/orchestration/reviewer-home/` | yes (private server for loading) |
| [Sync deploy](sync-deploy.md) | `sync.sh`, `configs/tags.conf`, `tests/sync-smoke.sh`, `scripts/sync-services.py` | no |
| [Skills, agents, commands](skills-agents-commands.md) | `skills/`, `.agents/skills/`, `agents/`, `commands/` | yes |
| [Prompts](prompt.md) | `plugins/prompt/`, `plugins-rune/prompt/` | yes |
| [Offline provider](offline-provider.md) | `scripts/fake-provider`, `tests/fixtures/` | yes (fake provider) |
| [Rune settings GUI](rune-settings-gui.md) | `plugins-rune/`, `skills/ocv2/rune-ui-verify/` | no (script server for RPC) |
| [Status labels](status-labels.md) | `scripts/status-labels`, `scripts/status-labels-test.py`, `scripts/gh-agent`, `scripts/gh-agent-test.py`, `scripts/gh-agent-model-test.py`, `scripts/issue-create`, `scripts/issue-create-test.py`, `scripts/pr-land`, `scripts/pr-land-test.py`, `scripts/pr-watch`, `scripts/pr-watch-test.py`, `scripts/github-bot-review`, `scripts/github-bot-review-test.py`, `docs/agents/triage-labels.md`, `docs/agents/issue-tracker.md`, `docs/diagrams/issue-lifecycle.mmd`, `docs/skills.md`, `docs/agents.md`, `docs/skill-guide.md`, `instructions/global-instruction.md`, `AGENTS.md`, `skills/workflow/gh-deploy/`, `skills/workflow/issue-create/`, `skills/workflow/issue-lifecycle/`, `skills/workflow/pr-watchmerge/`, `skills/orchestration/agent-board/` | no |
| [Local CI](local-ci.md) | `.github/workflows/ci.yml`, `.github/workflows/ci-scheduled.yml`, `dev.sh` | no |
| [Worktree cleanup](worktree-cleanup.md) | `scripts/gh-agent`, `scripts/gh-agent-test.py`, `scripts/gh-agent-worktree-test.py`, `scripts/pr-land`, `dev.sh`, `skills/orchestration/worktree/`, `skills/orchestration/ship/`, `skills/workflow/pr-watchmerge/`, `agents/primary/repo-reviewer.md` | no |

Not mapped: `dispatch`, `tell`, `announce`, `desktop-ask`, `instructions/`
(the sandbox loads none); Rune panels and dialogs other than settings pages.

Every `control-agent` recipe group starts with `$C launch && $C doctor` and
ends with `$C stop`, where `C` is defined in [SKILL.md](../SKILL.md); sections
that share one run say so. The Rune settings GUI recipe starts its own isolated
server instead.

## Review memory

This feature map is the repo's review memory. The `review` subagent reads it
from the default branch (`main`, else `origin/main`), never the PR head, so a PR
cannot change what judges it. `Gotchas` sections hold appended review lessons;
append, no cap. Correct the rest of the map when features change. The repo's
review session (`repo-reviewer`, one per repo) maintains the map through small
batched PRs, opened with `gh-agent pr create` as FAZuH, each
reviewed by a fresh `review` subagent that did not write the map, posted as
ZuBot Jr, and merged with `gh-agent pr merge`; never a direct-to-main merge, no lock tool.
