# AGENTS.md

Personal OpenCode setup. This repo is the source of truth. Install, deploy, and layout facts live in [Installation and deploy](docs/installation.md). Read it before changing deploy, sync, or layout behavior.

## Commands

- `./install.sh --check` (read-only; exits 1 when a required item is missing). Do not run plain `./install.sh` unless asked.
- Router tests: `python3 scripts/route_test.py`.
- PR watch tests: `python3 scripts/pr-watch-test.py`.
- Skill reference graph: `cd skills/meta/skill-doctor && python3 scripts/build_graph.py`.
- `./dev.sh docs` renders `docs/diagrams/*.mmd` to PNG with `scripts/opencode-diagram.sh`.
- Repo checks, same as CI: `./dev.sh ci` (CI runs on manual dispatch from the server checker on new commits, not on PRs).

## Rules

- GitHub issue, PR, label, and CI operations use `gh-agent`; raw `gh` is only for the exceptions listed in [Issue tracker](docs/agents/issue-tracker.md).
- Render Mermaid diagrams with `scripts/opencode-diagram.sh` (installed as `opencode-diagram.sh`), not `mmdc` or another renderer.
- A symlink in a managed config dir is repo-managed; a real file is machine-private. Never hand-edit repo-managed items or their links under `~/.config/opencode/` and `~/.local/bin/`. Fix the repo, then deploy.
- External skills in `~/.agents/skills/` are upstream-owned. Never edit them in place. Change upstream or reinstall. This repo's `skills/` are the only skills to edit.
- Before any `sync.sh deploy` or `remove`, load the `sync-deploy` skill. Deploy with the `deploy` branch checked out and `git status` clean.
- OpenCode hot-reloads most components. Never tell the user to restart after a change. Restart only a component verified not to reload.
- Never hand-edit `opencode.json` or any MCP config to test an MCP server. Use the `opencode mcp` CLI.
- Bump pinned versions with the `update-pins` skill, never by hand.
- Conventional Commits, one logical change per commit. Scopes are a closed vocabulary in [Commit scopes](docs/dev/commit-scopes.md). A new scope needs explicit user approval first.
- `main` is unstable. PRs target `main`; merge commits, never squash.
- Do not commit another session's in-progress files. Check `git status` and stage only the files you changed.
- Public artifacts cite Agent Board threads by number only (`board:14`), never contents, names, or topology.
- Update [Skills index](docs/skills.md) and [Agents index](docs/agents.md) when adding, renaming, or removing a skill or agent.

## Agent skills

- Issue tracker: before tracker operations, read [Issue tracker](docs/agents/issue-tracker.md). This repo configuration overrides older local-tracker instructions.
- Triage labels: before triaging or changing state labels, read [Triage labels](docs/agents/triage-labels.md).
- Domain docs: before domain exploration or recording decisions, read [Domain docs](docs/agents/domain.md).
