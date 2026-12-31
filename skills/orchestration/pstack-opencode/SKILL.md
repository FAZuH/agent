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

- @report-hygiene and commit-only-on-request beat pstack's
  "just do it", "never block on the human", and worker.md's "never call a tool
  that shows a person a question". Reversible work still proceeds without
  asking.
- Questions and sign-offs go through `prompt_user` (prompt plugin). Its
  shape differs from AskQuestion's; translate fields per Tools below.
- The orchestrator agent owns delegation and subagent reuse; follow-up
  work resumes the same subagent.
- Branches, PRs, and merges follow @pr-create, not worker.md's PR rules.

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
| `AskQuestion` | `prompt_user` (Code Mode: `tools.prompt_user({...})`); translate fields, see below |
| Todolist tool | `todowrite` |
| `Grep`, `Glob` | `grep`, `glob` |
| Built-in PR tool | `gh` via @pr-create |
| `control-ui`, `control-cli` (cursor-team-kit), "the control skill" | The repo's project-local verification skill `verify-<app>` in `.agents/skills/verify-<app>/` (load by ID; its `scripts/control-<app>` helper is the control surface). `control-cli` = CLI/TUI/MCP/service surface, `control-ui` = web/Electron UI surface. If the repo has none, generate one with `create-verification-skill` (see Verification & control skills) before falling back to @opencode-plugin-gui-verify (OpenCode plugin panels), @rune-ui-verify (Rune plugin UI), or the real CLI invoked ad hoc |

### AskQuestion → `prompt_user`

AskQuestion fields do not carry over. `prompt_user` wants `description`
(required, at most 35 characters) plus exactly one kind. The Code Mode
catalog may show its signature as `unknown`; the tool description carries
the shape and an example — read it there, and send the canonical shape:

```js
await tools.prompt_user({
  description: "PR base", // ≤35 chars; the AskQuestion header fits here too
  questions: [{
    title: "PR base", // AskQuestion header
    body: "How should the PR be based?", // AskQuestion question
    recommendation: "Rebase onto origin/main", // the "(Recommended)" option, suffix dropped
  }],
})
```

Field map: `header` → `title`, `question` → `body`. Options have no
clickable equivalent: list the other options (label + description) in
`body`, and put the `(Recommended)` one in `recommendation` — the card
shows it as the first option with free text still allowed. `multiple` and
`custom`: drop, and say so in one line. The plugin also accepts the
AskQuestion/`question` fields (`header`, `question`, `options`) as aliases
and its empty-call error names the expected shape, but translate anyway:
the canonical shape is what every client renders.

Procedures (steps the user must run) are the other kind:
`procedures: [{title, steps, description?}]` — never mix both kinds in one
call. Omit `block` unless the user explicitly asks to wait in this turn.

## Verification & control skills

`setup-pstack` is skipped only for its model-rule file (see Models). Its
step 7–8 offers still apply, translated:

- Live lane: load `create-verification-skill` by ID. Where it says
  `.cursor/skills/verify-<app>/`, write `.agents/skills/verify-<app>/`
  (Paths table): `SKILL.md`, `features/` map, and usually a
  `scripts/control-<app>` helper. That skill is what `control-cli` /
  `control-ui` resolve to after generation.
- Formal lane: load `create-formal-verification-skill` by ID; same path
  translation (`.agents/skills/verify-<app>-formal/`, or the name the
  generator chooses for the verified area).
- Upkeep loads by ID too: `maintain-verification-skill` locates
  `.agents/skills/verify-*/` (not `.cursor/skills/verify-*/`);
  `maintain-formal-verification-skill` finds the formal check by what it
  does, sync commit first.

- Video evidence: a playbook step that screenshots variants or verifies on
  the matching surface (prototype, visual-parity) over a recording →
  @contact-sheet: run its script, read `report.md`, and attach
  `diff-contact-sheet.png` or the triptychs as the visual evidence.

A repo that already has a `verify-<app>` skill (e.g. papercuts:
`.agents/skills/verify-papercuts/`, with `verify-papercuts-formal` as its
formal lane) needs no generation: load it and drive. A playbook step that
says "verify via the control skill" is never satisfied by `cargo test`
alone, and never by a markdown record of someone having verified once.

## Subagents

| Cursor | OpenCode `subagent` |
| --- | --- |
| `subagent_type: "poteto-agent"`, code-writing | `agent: "implement"` |
| `poteto-agent`, helper or judgment task | `agent: "general"` |
| `generalPurpose` | `agent: "general"` |
| `readonly: true` | `agent: "explore"`; brief says "do not edit files" |
| `comment-sicko` | `agent: "general"`, brief: pass over the scoped files or the diff against `main` for generic AI-slop comments, return findings only |
| `environment: "cloud"`, `cloud_base_branch` | @worktree on the named branch |
| `run_in_background`, `is_background`, `file_attachments` | Drop; list paths in the brief |
| `resume` | `sessionID` of the same subagent |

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
| `.cursor/skills/`, `~/.cursor/skills/` | `.agents/skills/` (project), `~/.config/opencode/skills/` (user/global; repo-owned: this repo's `skills/`, deployed by `sync.sh`; `~/.agents/skills/` is installed). Precedence: `.opencode/skills` wins over `.agents/skills`; config (`~/.config/opencode/skills`) wins over project `.agents/skills`; project `.opencode/skills` wins over config |
| `.cursor/rules/*.mdc`, always-applied rules | `AGENTS.md` |
| `.cursor/mcp.json`, `.cursor/hooks.json` | `opencode.json` `mcp`; hooks are plugins (`plugins/`) |
| `~/.cursor/projects/<slug>/agent-transcripts/` | Session history via the OpenCode API (@opencode-guideline) |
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
the host's own scheduler (systemd user timers), not an automation.

## Cursor-only features

Bugbot is Cursor's PR review bot. A step that starts, waits for, or
configures Bugbot: skip it when the PR has no Bugbot check or comment.
Comments from any review bot (Bugbot, Copilot, CodeRabbit, ...) are ordinary
GitHub review threads: triage them with poteto-mode's
`references/bugbot-triage.md` through `gh`.

Cloud-agent dashboards and anything else Cursor-only: write
`Skipped in OpenCode: <step>. <reason>.` and continue.
