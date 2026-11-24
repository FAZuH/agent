---
name: agent-map
description: >-
  Pick the installed skill, agent, agent-facing plugin, or CLI for a task, and
  search outside the install when nothing fits. Inventories what a full install
  deploys, minus user-only commands and plugins. Triggers: routing a task, what
  to load, is there a tool for X.
---

# Agent Map

Routing only. What is installed, what it is for, and how to search when the
answer is "none of it". The roster below assumes a full install: `install.sh -b
--digest` plus every `tags.conf` tag.

## Pick for the task

1. **Read the skill list.** Every installed skill's name and description is in
   your loaded skill catalog. The narrowest matching skill wins; load it with
   the `skill` tool.
2. **The jev hook advises on every prompt.** When the `hook_skill_pick` feature is
   on, the fazuh.jev-skillpick plugin asks Jev which skill fits and injects one advisory
   system line (`Jev routing: consider loading skill @…`). Weigh it, load the
   skill if it fits, ignore it when your own reading disagrees.
3. **Check agent plugins first** — they need no skill load:
   - Jev: the `hook_skill_pick` picker hook (advises a skill per prompt) and the
     `hook_risk` gate on bash/edit/write. No jev tools exist.
   - `branch_ask` forks this session to answer a side question; `branch_subagent`
     forks a finished subagent in this session's tree; `branch_report` sends the
     answer back.
   - `prompt_user` records a prompt in the Prompts view.
4. **Delegation is its own decision.** `@orchestrate` and `@workflows` own
   subagent routing and workflow selection; load them when the task is control,
   tracking, or multi-agent work rather than doing.
5. **Nothing fits?** Go to [Search outward](#search-outward).

## Installed inventory

### Repo skills (`~/.config/opencode/skills`)

**Orchestration** — control, delegate, track, finish agent work:
`orchestrate`, `routing` (project/session router and dispatch),
`workflows` (routing table and procedures), `session`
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

**Meta** — the agent system itself:
`agent-map` (this skill), `update-fazuh-agent` (pull, deploy, verify),
`external-skills` (manage upstream skills), `skill-doctor` (skill-graph
drift), `review-agent` (three-axis review).

**Shared** — loaded only when referenced: `report-hygiene`,
`prompt-user`, `following-procedures`, `gate`, `scratch`.

The global rules are not a skill: they sit in `instructions/` and the global
config loads them in every session.

**OpenCode v2**: `opencode-guideline` (the HTTP API, models, sessions, plugin
authoring, plugin loading).

### External skills (`skills/external/` and `skills/bonus/`)

Upstream-owned and vendored with a committed lock. Refresh with
`@external-skills`. Never hand-edit a vendored copy. `sync.sh` deploys them flat
under `~/.config/opencode/skills`. `install.sh` fetches nothing at install time.

- **Default, Matt Pocock engineering (17)**: `ask-matt` (which skill fits),
  `code-review`, `codebase-design`, `diagnosing-bugs`, `domain-modeling`,
  `grill-with-docs` (stress-test a plan), `implement`,
  `improve-codebase-architecture`, `prototype`, `research`,
  `setup-matt-pocock-skills`, `tdd`, `to-spec`, `to-tickets`, `triage`,
  `wayfinder` (huge-work maps), `wizard` (human-in-loop setup).
- **Default, Matt Pocock productivity (7)**: `grill-me`, `grilling`, `handoff`,
  `teach`, `to-questionnaire`, `wait-what` (re-pitch), `writing-for-agents`.
- **Default, anti-slop (4)**: `antislop`, `antislop-code`,
  `antislop-copywriting`, `antislop-layoutmobile`.
- **Default, other**: `simple-english`, `bgrun` (background systemd jobs),
  `board` (channels, tasks, waits), `hindsight-docs` (memory-bank docs).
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

Route with the `subagent` tool or `@orchestrate`; subagents report blockers
instead of silently changing scope.

### Plugins

Agent-facing plugins only. User-only plugins and user-invoked commands are not
agent tools and are not listed here.

- **jev**: automatic Jev decisions — skill-picker hook (advises a skill per
  prompt) and risk hook (gates bash/edit/write, the only blocking path);
  settings in `jev-state.json`, logs in `jev-calls.jsonl`.
- **branch**: `branch_ask` forks this session for a side task (primary sessions
  only); `branch_subagent` forks a finished subagent in this session's tree;
  `branch_report` sends the answer back. A fork keeps the source's agent, model,
  and history.
- **prompt**: the `prompt_user` tool; a prompt renders in the TUI sidebar and
  the Desktop Prompts panel, not in the reply.
- **desktop-ask**: `desktop_ask_arm` and `desktop_ask_disarm` pick the session
  that receives the screenshot keybind.

### CLIs

`bgrun` (background jobs), `octask` (schedules),
`opencode2` (v2 HTTP API), `npx skills` (vendored skill refresh),
`pdf-build`, `skill-graph`, `mail-digest`/`phone-digest` (opt-in digests),
`zele` (mail/calendar CLI).

Optional tools each degrade one skill, never the install: `ffmpeg`
(ffmpeg-skill), `mmdc` (pdf-write), `pandoc`/`pdflatex`/
`xelatex` (pdf-write), `pdftotext`/`pdftoppm`/`pdfinfo` (pdf-read/write),
`rga` (pdf-read), `uv` (pdf-read), `clamscan` (malware-check), `bun` (jev,
pluginhealth), `jegrep` (jev semantic grep, not installed by default),
`gh` (every PR/issue skill), `jq` (ocv2).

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
