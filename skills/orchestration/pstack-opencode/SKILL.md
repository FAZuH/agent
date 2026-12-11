---
name: pstack-opencode
description: >-
  Run pstack skills and poteto-mode playbooks in OpenCode: maps Cursor tools,
  subagents, models, paths, and Cursor-only features to this harness, and says
  which rules win. Load before following any pstack skill (poteto-mode,
  architect, interrogate, swarm, arena, tdd, teach, principle-*, ...).
  Triggers: a pstack skill names Task, AskQuestion, poteto-agent, a model slug,
  .cursor/, Bugbot, or Automations.
---

# pstack in OpenCode

pstack skills are vendored unmodified in `skills/external/` (upstream
`cursor/plugins`, `pstack/skills`, MIT, Copyright (c) 2026 Lauren Tan). They
use Cursor names. Map each one with the tables below. A Cursor field with no
row: drop it and say so in one line.

## Precedence

pstack supplies method. This harness supplies rules. On conflict the harness
wins:

- @gate classes, @report-hygiene, and commit-only-on-request beat pstack's
  "just do it", "never block on the human", and worker.md's "never call a tool
  that shows a person a question". Reversible work still proceeds without
  asking.
- Questions and sign-offs go through `prompt_user` (prompt plugin).
- @orchestrate owns delegation, session reuse, and `.scratch/` (@session).
  @workflows decides which playbook step runs where.
- Branches, PRs, and merges follow @branch-flow and @pr-creator, not
  worker.md's PR rules.

## Loading pstack skills

59 of 60 pstack skills set `disable-model-invocation: true`, so they are
missing from the skill list but load by ID: `skill({ id: "architect" })`.
A missing catalog entry does not mean pstack is absent.

- "Run the **name** skill", `/name` → load skill `name`.
- poteto-mode's `playbooks/<title>.md`, `worker.md`, and `../<name>/SKILL.md`
  resolve against the poteto-mode skill's base directory, which the `skill`
  tool reports. Use that absolute path in subagent briefs.
- `/setup-pstack`, `/poteto-help`: not used here. Skip with the line below.

## Tools

| Cursor | OpenCode |
| --- | --- |
| `Task` | `subagent` |
| `AskQuestion` | `prompt_user` |
| Todolist tool | `todowrite` |
| `Grep`, `Glob` | `grep`, `glob` |
| Built-in PR tool | `gh` via @pr-creator |
| `/deslop` (cursor-team-kit) | @antislop-code on the diff |
| `control-ui`, `control-cli` (cursor-team-kit), "the control skill" | The repo's verification skill if one exists; else the @browser skill for web UI, @opencode-plugin-gui-verify for OpenCode plugin panels, @rune-ui-verify for Rune plugin UI, the real CLI for CLIs |

## Subagents

| Cursor | OpenCode `subagent` |
| --- | --- |
| `subagent_type: "poteto-agent"`, code-writing | `agent: "implement"` |
| `poteto-agent`, helper or judgment task | `agent: "general"` |
| `generalPurpose` | `agent: "general"` |
| `readonly: true` | `agent: "explore"`; brief says "do not edit files" |
| `comment-sicko` | `agent: "general"`, brief: apply @antislop-code to the scoped files or the diff against `main`, return findings only |
| `environment: "cloud"`, `cloud_base_branch` | @worktree on the named branch |
| `run_in_background`, `is_background`, `file_attachments` | Drop; list paths in the brief |
| `resume` | `sessionID` per @orchestrate session reuse |

Keep poteto-mode's kickoff rule: the first brief line is
`Read <poteto-mode dir>/worker.md before anything else.`, then the goal, the
task, and the poteto-mode `SKILL.md` absolute path. worker.md stays subordinate
to Precedence above; say so in the brief.

## Models

Never pass `model`. Ignore every `claude-*`, `gemini-*`, and
`pstack-models.mdc` instruction; each agent runs on its configured model. A
"multi-model panel" or "second opinion on another vendor" becomes N fresh
`general` subagents with the same brief; say the panel is single-vendor.

## Paths

| Cursor | OpenCode |
| --- | --- |
| `.cursor/skills/`, `~/.cursor/skills/` | `.opencode/skills/`, `~/.config/opencode/skills/` (repo-owned: this repo's `skills/`, deployed by `sync.sh`) |
| `.cursor/rules/*.mdc`, always-applied rules | `AGENTS.md` |
| `.cursor/mcp.json`, `.cursor/hooks.json` | `opencode.json` `mcp`; hooks are plugins (`plugins/`) |
| `~/.cursor/projects/<slug>/agent-transcripts/` | Session history via the OpenCode API (@opencode-guideline) and Hindsight `recall` |
| `https://github.com/cursor/plugins/blob/main/pstack/<path>` | Link only; `docs/` is not vendored |

## Automations and wakes

| Cursor | OpenCode |
| --- | --- |
| Cursor Automations routine, `/loop`, a routine wake, a heartbeat | `automation.create` (code mode; `search({ namespace: "automation" })` for the schema). Triggers: `at`, `every`, `cron`, or `event` from a connected MCP server. Actions: `prompt` to a session or subagent, `code`, or `shell` |
| Watcher subagent that wakes you on CI, a merge, or a ref moving | `automation` with an `event` trigger when an MCP server pushes that event; otherwise an `every` trigger whose `code` action checks the condition and returns `send` only when it holds |
| `update_state` routine calls | `automation.list`, `pause`, `resume`, `delete` |
| Webhook routines, `api2.cursor.sh/automations/webhook`, `X-Automation-Key` | No equivalent: skip with the line below |

Automations live in this session's project and show in the Desktop
Automations view. Creating one is an unattended action: name its trigger,
action, and expiry in the reply, and set `expires` on every heartbeat. A job
that must outlive OpenCode or run on the machine without a session belongs to
@scheduled-task (systemd), not an automation.

## Cursor-only features

Bugbot is Cursor's PR review bot. A step that starts, waits for, or
configures Bugbot: skip it when the PR has no Bugbot check or comment.
Comments from any review bot (Bugbot, Copilot, CodeRabbit, ...) are ordinary
GitHub review threads: triage them with poteto-mode's
`references/bugbot-triage.md` through `gh`.

Cloud-agent dashboards and anything else Cursor-only: write
`Skipped in OpenCode: <step>. <reason>.` and continue.
