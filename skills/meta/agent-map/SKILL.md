---
name: agent-map
description: >-
  Pick the installed skill, agent, agent-facing plugin, or CLI for a task, and
  search outside the install when nothing fits. Inventories what a full install
  deploys, minus user-only commands and plugins. Triggers: routing a task, what
  to load, is there a tool for X.
---

# Agent Map

Routing only: installed tools, their uses, and outward search. The roster
assumes a full install: `install.sh -b` plus every `configs/tags.conf` tag.

## Pick for the task

1. **Read the skill list.** The loaded catalog contains installed skill names
   and descriptions. Load the narrowest match with the `skill` tool.
2. **Check agent plugins first** — they need no skill load:
   - `prompt_user` records a prompt in the Prompts view.
   - `desktop_ask_arm` / `desktop_ask_disarm` pick the screenshot target.
3. **Delegation is its own decision.** `@orchestrate` and `@workflows` own
   subagent routing and workflow selection; load them when the task is control,
   tracking, or multi-agent work rather than doing.
4. **Nothing fits?** Go to [Search outward](#search-outward).

## Installed inventory

### Repo skills (`~/.config/opencode/skills`)

**Orchestration** — control, delegate, track, finish agent work:
`orchestrate`, `routing` (project/session router and dispatch),
`workflows` (routing table and procedures), `pstack-opencode` (run pstack
skills here), `session`
(spec, context packet, checkpoints in `.scratch/`), `finish`, `scratch-finish`,
`self-improve` (retro and sweep), `long-horizon` (overnight runs), `offload`
(remote machines), `worktree` (branch work), `pr-to-close`.

**Workflow** — repeatable procedures:
`branch-flow` (main/release lines), `commit` (grouping and messages),
`changelog`, `codebase-audit` (whole-repo defect sweep), `pr-creator`,
`pr-watchmerge`, `issue-closeout`, `setup-dev-docs`,
`deep-research` (one cited findings file).

**Dev** — engineering guidelines:
`test-guidelines`, `gui-test-guidelines`, `rust-idioms`, `rust-tea`,
`oop`, `improve-architecture-oop`, `design-tradeoffs`, `logging-guidelines`,
`secrets-argv`, `app-paths`, `commit-scopes`, `readme`, `terse`.

**Utils** — machine and tool helpers:
`pdf-read`, `pdf-write`, `plan-confirm`,
`scheduled-task` (octask/systemd timers), `scheduled-agent` (unattended runs),
`omarchy-plugin-install`.

Personal-private skills (`fazuh-*`, including `fazuh-workspace-maintenance`) are tracked in @fazuh-agent, not listed here.

**Meta** — the agent system itself:
`agent-map` (this skill), `update-fazuh-agent` (pull, deploy, verify),
`external-skills` (manage upstream skills), `skill-doctor` (skill-graph
drift).

**Shared** — loaded only when referenced: `report-hygiene`,
`prompt-user`, `following-procedures`, `gate`, `scratch`.

Global rules are not a skill: global config loads `instructions/` every session.

**OpenCode v2**: `opencode-guideline` (the HTTP API, models, sessions, plugin
authoring, plugin loading).

### External skills (`skills/external/` and `skills/bonus/`)

Upstream-owned, vendored with a committed lock; refresh with `@external-skills`.
Never hand-edit a vendored copy. `sync.sh` deploys them flat under
`~/.config/opencode/skills`; `install.sh` fetches nothing at install time.

- **Default, pstack (60)**: method skills, hidden from the skill list but
  loadable by ID; load `pstack-opencode` first. `poteto-mode` (22 playbooks:
  feature, bug-fix, refactoring, investigation, prototype, multi-phase-plan,
  shipping, ...), `architect` (types and signatures before code),
  `interrogate` (adversarial review), `blast-radius` (what a change breaks
  elsewhere), `swarm` / `arena` (parallel workers, bakeoffs), `tdd`, `teach`,
  `how` / `why` (code walkthrough, design rationale), `figure-it-out`,
  `show-me-your-work`, `benchmark-checklist`, `statechart` (TLA+/Lean),
  `create-verification-skill`, `create-formal-verification-skill`, `unslop`,
  `technical-writing`, and 24 `principle-*` leaves.
- **Default, Matt Pocock (4)**: `grilling` (stress-test a plan), `handoff`,
  `domain-modeling` (glossary and ADRs), `writing-for-agents`.
- **Default, anti-slop (3)**: `antislop`, `antislop-code`,
  `antislop-copywriting`.
- **Default, other**: `simple-english`, `bgrun` (background systemd jobs),
  `hindsight-docs` (memory-bank docs).
- **Bonus (`install.sh -b`)**: `security-audit` (vendored under `skills/bonus/`).
- **Bonus, not vendored**: `ffmpeg-skill` (edit video/audio, pinned manual clone
  with a doctor gate), `reverse-engineer-anything` (REA, binaries, managed code,
  browser targets, npm installer plus MCP registration).

`resolving-merge-conflicts` was removed upstream and is not vendored. A stale
global copy can be removed with `uninstall.sh --external-skills`.

### Agents (subagents)

- **primary**: `router` (project/session route and dispatch), `orchestrator`,
  `chat`, `autocommit` — conversation, delegation, unattended commits.
- **build**: `implement` — implementation and verification.
- **review**: `review` (standards+spec), `malware-check`, `pii-check`.
- **research**: `research-discovery` (codebase pointers),
  `research-synthesis` (web brief).
- **document**: `document` — ADRs, runbooks, README, changelog.

Route with `subagent` or `@orchestrate`; subagents report blockers instead of
silently changing scope.

### Plugins

Agent-facing plugins only; user-only plugins and user-invoked commands are not
agent tools and are omitted.

- **prompt**: the `prompt_user` tool; a prompt renders in the TUI sidebar and
  the Desktop Prompts panel, not in the reply.
- **desktop-ask**: `desktop_ask_arm` and `desktop_ask_disarm` pick the session
  that receives the screenshot keybind.

### CLIs

`bgrun` (background jobs), `octask` (schedules),
`opencode2` (v2 HTTP API), `npx skills` (vendored skill refresh),
`pdf-build`, `skill-graph`, `zele` (mail/calendar CLI).

Optional tools each degrade one skill, never the install: `ffmpeg`
(ffmpeg-skill), `mmdc` (pdf-write), `pandoc`/`pdflatex`/
`xelatex` (pdf-write), `pdftotext`/`pdftoppm`/`pdfinfo` (pdf-read/write),
`rga` (pdf-read), `uv` (pdf-read), `clamscan` (malware-check), `bun`
(pluginhealth), `gh` (every PR/issue skill), `jq` (ocv2).

## Search outward

When the inventory above does not cover the task:

1. **`@find-skills`** — the ecosystem search skill. It runs
   `npx skills find <query>`, checks the [skills.sh](https://skills.sh)
   leaderboard, and verifies quality before recommending: prefer 1K+ installs,
   reputable owners (`vercel-labs`, `anthropics`, `microsoft`), 100+ repo
   stars. Add it to the helper's source list and refresh, or let
   `@external-skills` manage it.
2. **Web** — the `websearch` tool for current facts, `webfetch` to read a URL.
   For a question that needs cited synthesis, spawn the `researcher` or
   `research-synthesis` subagent; for one narrow external fact with a recorded
   answer, `@deep-research`.
3. **None found is a valid answer** — do the task with general capability, or
   author a skill with `npx skills init` (structure per
   `@writing-for-agents`; register it via `@external-skills` or this repo's
   `skills/` tree).

Do not add an MCP server or a dependency for what one of the above covers in a
few lines; reach for new machinery only when the gap is permanent and
recurring.
