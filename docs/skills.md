# Skills

Skills split by what they do, not by how they are loaded. ⭐ marks the entry
points you or an agent load first.

Deploy links them flat as `skills/<name>/` into the config dir. Skill IDs are
path-derived, so the category directory never reaches the installed name.
GitHub issue, PR, and CI operations use the `gh-agent` script; see
[Issue tracker](agents/issue-tracker.md) for its command surface and the raw
`gh` exceptions.

- **Orchestration**: controls, delegates, tracks, and finishes agent work
- **Workflow**: repeatable procedures with a defined process
- **Dev**: engineering guidelines and conventions
- **Utils**: general machine and tool helpers
- **Meta**: agent-system and repository maintenance
- **Shared**: cross-cutting rules and mechanics
- **OpenCode v2**: OpenCode v2 operations
- **External**: upstream skills vendored with a committed lock
- **Bonus**: vendored skills that `install.sh` deploys only with `-b`. A plain `./sync.sh deploy` deploys them too

## Orchestration

- ⭐ **[routing](../skills/orchestration/routing/SKILL.md)**: Route a prompt to the project and session that should own it, then dispatch an orchestrator.
- ⭐ **[agent-board](../skills/orchestration/agent-board/SKILL.md)**: Message other agents and hand over tasks on Agent Board.
- ⭐ **[playbooks](../skills/orchestration/playbooks/SKILL.md)**: State diagrams for common work: feature, bug fix, needs-design, review-pr. The orchestrator loads the one that fits.
- **[chief-blueprint](../skills/orchestration/chief-blueprint/SKILL.md)**: Set up the workspace of a `chief` agent: a script creates the skeleton, then one round of questions fills it in.
- **[pstack-opencode](../skills/orchestration/pstack-opencode/SKILL.md)**: Map pstack's Cursor tools, subagents, models, and paths to OpenCode; harness rules win.
- **[offload](../skills/orchestration/offload/SKILL.md)**: Move builds, checks, and agent batches to remote machines.
- **[worktree](../skills/orchestration/worktree/SKILL.md)**: Isolate work on a branch or a PR review worktree with `scripts/review-worktree.sh`, then finish or close it.
- **[reviewer-home](../skills/orchestration/reviewer-home/SKILL.md)**: Give a repo's review session its own reviewer worktree (`reviewer-home <project dir>`), then create, move, or retire the session and worktree.
- **[council](../skills/orchestration/council/SKILL.md)**: Several models propose blind, blind judges vote, one synthesizer merges; unspecified seats use the current model.
- **[review-team](../skills/orchestration/review-team/SKILL.md)**: Parallel read-only reviewers, one aspect each; the main thread collects findings.
- **[best-of-n](../skills/orchestration/best-of-n/SKILL.md)**: N isolated parallel tries; a deterministic test or eval keeps the winner.
- **[ship](../skills/orchestration/ship/SKILL.md)**: Take an idea or GitHub issue(s) from plan through merged PR, or a direct-to-main push when FAZuH's request says direct, with a chosen start and stop point.
- **[verify-change](../skills/orchestration/verify-change/SKILL.md)**: Prove a change works by trying the real thing — verify-<app>, tear, GUI, or isolated /tmp lane — with evidence. Used for local stops and verification-only checks; code PRs verify in the reviewer's pass.

## Workflow

- **[changelog](../skills/workflow/changelog/SKILL.md)**: Create or update the changelog for the next version.
- **[codebase-audit](../skills/workflow/codebase-audit/SKILL.md)**: Sweep a repository for broken, inconsistent, inefficient, or dead material and report findings by severity.
- **[commit](../skills/workflow/commit/SKILL.md)**: Plan commit grouping and propose conventional commit messages.
- **[gh-deploy](../skills/workflow/gh-deploy/SKILL.md)**: Put a repo on GitHub and set it up the way the other skills expect: leak check, first push, `gh-agent labels sync`, and app access. Also for existing repos; does not create or manage branch rulesets.
- **[gh-fork-setup](../skills/workflow/gh-fork-setup/SKILL.md)**: Fork a GitHub repo from a local path or URL, keep the source as `upstream`, set the fork as `origin`, and make `origin` the default for tracking and pushes.
- **[issue-create](../skills/workflow/issue-create/SKILL.md)**: Create a GitHub issue through `gh-agent` with a plain title, a short body, explicit `--state`, and non-status labels, after a duplicate search.
- **[issue-lifecycle](../skills/workflow/issue-lifecycle/SKILL.md)**: Own an issue's state through `gh-agent` (`claim`, `release`, `status set`, closeout) and its post-merge closeout comment and close.
- **[pr-create](../skills/workflow/pr-create/SKILL.md)**: Create a pull request through `gh-agent pr create` using the repository's standards and template.
- **[pr-watchmerge](../skills/workflow/pr-watchmerge/SKILL.md)**: Watch a pull request with `gh-agent` (`pr watch`, `pr checks`, `ci run watch`), merge with `pr merge` once reviewed and checks pass or are absent, then close out the issues the PR resolved.
- **[setup-dev-docs](../skills/workflow/setup-dev-docs/SKILL.md)**: Bootstrap, audit, or update durable `docs/dev/` documentation.
- **[unattended](../skills/workflow/unattended/SKILL.md)**: Keep going until all nonblocking tasks are exhausted and route every user decision to the prompts plugin.

## Dev

- **[app-paths](../skills/dev/app-paths/SKILL.md)**: Resolve app config, data, cache, and state directories through one CLI > env > config file > platform ladder.
- **[terse](../skills/dev/terse/SKILL.md)**: Keep docs and comments terse: only what earns its place.
- **[commit-scopes](../skills/dev/commit-scopes/SKILL.md)**: Create and maintain the closed vocabulary for Conventional Commit scopes.
- **[design-tradeoffs](../skills/dev/design-tradeoffs/SKILL.md)**: Compare design options with structured tradeoffs.
- **[logging-guidelines](../skills/dev/logging-guidelines/SKILL.md)**: Emit one wide event per unit of work, with high-cardinality context, redaction, injection-safe fields, trace correlation, and sampling.
- **[mcp-audit](../skills/dev/mcp-audit/SKILL.md)**: Audit or design an MCP server's tool surface so agents pick the right tool.
- **[agentsmd](../skills/dev/agentsmd/SKILL.md)**: Keep AGENTS.md to agent rules and pointers, with code docs in docs/.
- **[readme](../skills/dev/readme/SKILL.md)**: Standardize README structure and house style, user-only content.
- **[secrets-argv](../skills/dev/secrets-argv/SKILL.md)**: Keep secrets out of process arguments, history, logs, and transcripts.
- **[test-guidelines](../skills/dev/test-guidelines/SKILL.md)**: Write focused, deterministic, meaningful tests.
- **[antislop-copywriting](../skills/dev/antislop-copywriting/SKILL.md)**: Copy and text: headlines, tone, CTAs, and anti-AI-writing patterns.

## Utils

- **[omarchy-plugin-install](../skills/utils/omarchy-plugin-install/SKILL.md)**: Install an Omarchy shell plugin end to end, including malware review and dotfiles persistence.
- **[plan-confirm](../skills/utils/plan-confirm/SKILL.md)**: Present large plans or audits for grouped confirmation.
- **[pdf-read](../skills/utils/pdf-read/SKILL.md)**: Read PDFs and extract text, tables, images, and structured data.
- **[pdf-write](../skills/utils/pdf-write/SKILL.md)**: Build a PDF from Markdown with Pandoc and LaTeX, or assemble and merge existing PDFs and scans to a matching page width, then verify the output visually.

## Meta

- ⭐ **[update-fazuh-agent](../skills/meta/update-fazuh-agent/SKILL.md)**: Update the installed setup from the agent repository: pull, promote, deploy, verify.
- **[sync-deploy](../.agents/skills/sync-deploy/SKILL.md)**: Deploy with `sync.sh` safely: read the whole plan, stop on an unexplained prune, verify with a second plan.
- **[verify-agent](../.agents/skills/verify-agent/SKILL.md)**: Prove a change to plugins, skills, agents, commands, or `sync.sh` on a private OpenCode server with a private Agent Board.
- **[verify-context-watch](../.agents/skills/verify-context-watch/SKILL.md)**: Prove a Context Watch change end to end on a private OpenCode server with a mock model, and check the Rune settings page and side panel offscreen in an isolated profile.
- **[update-pins](../.agents/skills/update-pins/SKILL.md)**: Move pinned versions forward after checking each remote: the `skills` CLI in `scripts/update-external-skills` and `uninstall.sh`, plus bgrun, ffmpeg, and REA in `install.sh`.
- **[external-skills](../skills/meta/external-skills/SKILL.md)**: Vendor upstream-owned skills under `skills/external/` and `skills/bonus/` with committed locks. Refresh and check them with the pinned CLI helper.
- ⭐ **[skill-doctor](../skills/meta/skill-doctor/SKILL.md)**: Audit skill references, names, collisions, and source drift.

## Shared

These skills are loaded only when another skill or agent references them.

- **[nonblocking-task](../skills/shared/nonblocking-task/SKILL.md)**: Keep going until every task that needs no user decision is exhausted; bank blocking items and present them in one batch.
- **[report-hygiene](../skills/shared/report-hygiene/SKILL.md)**: Keep published artifacts clear and free of private device, session, and instruction context.
- **[scratch](../skills/shared/scratch/SKILL.md)**: Uncommitted notes and plans in `.scratch/<YYYY-MM-DD>_<name>/` in the main checkout.
- **[short-simple](../skills/shared/short-simple/SKILL.md)**: Use simple terms and be brief & concise. User-invoked only; hidden from the model by default.

## OpenCode v2

- **[opencode-guideline](../skills/ocv2/opencode-guideline/SKILL.md)**: OpenCode v2 operations: the HTTP API, plugin authoring, plugin loading health, and session forking. Model choice follows the host `AGENTS.md`.
- **[opencode-plugin-gui](../skills/ocv2/opencode-plugin-gui/SKILL.md)**: Build plugin Desktop panels that match OpenCode's Preferences UI: settings layout, tokens, row structure, and build/deploy.
- **[opencode-plugin-gui-verify](../skills/ocv2/opencode-plugin-gui-verify/SKILL.md)**: Verify plugin GUI changes visually: browser check, static renders, headless screenshots, and evidence hand-off.
- **[rune-ui-verify](../skills/ocv2/rune-ui-verify/SKILL.md)**: Verify Rune plugin UI without the desktop: a headless host harness that renders panels and dialogs into a testable tree, simulated typing, read-only live checks, and evidence hand-off.

## External

Upstream skills vendored under `skills/external/`. `sync.sh` deploys them by
default. Refresh with `scripts/update-external-skills refresh external`.

- **[cursor/plugins pstack (60)](https://github.com/cursor/plugins/tree/main/pstack)** (MIT, Lauren Tan): [poteto-mode](../skills/external/poteto-mode/SKILL.md) with its `playbooks/`, plus every skill under `pstack/skills/` (`architect`, `interrogate`, `blast-radius`, `swarm`, `arena`, `tdd`, `teach`, `how`, `why`, `statechart`, `create-verification-skill`, `create-formal-verification-skill`, the `principle-*` set, ...). Hidden from the skill list; load by ID after [pstack-opencode](../skills/orchestration/pstack-opencode/SKILL.md).
- **[mattpocock/skills (4)](https://github.com/mattpocock/skills)**: [domain-modeling](../skills/external/domain-modeling/SKILL.md), [grilling](../skills/external/grilling/SKILL.md), [handoff](../skills/external/handoff/SKILL.md), [writing-for-agents](../skills/external/writing-for-agents/SKILL.md).
- **[humanlayer/skills (1)](https://github.com/humanlayer/skills)**: [show-me](../skills/external/show-me/SKILL.md).
- **Other**: [bgrun](../skills/external/bgrun/SKILL.md) ([FAZuH/bgrun](https://github.com/FAZuH/bgrun)), [tear](../skills/external/tear/SKILL.md) ([anomalyco/tear](https://github.com/anomalyco/tear)), [contact-sheet](../skills/external/contact-sheet/SKILL.md) ([gsimone/skills](https://github.com/gsimone/skills)), [break-ui](../skills/external/break-ui/SKILL.md) ([emilkowalski/skills](https://github.com/emilkowalski/skills)).
- **Lock**: [skills/external/skills-lock.json](../skills/external/skills-lock.json). Records the 69 vendored skills.

## Bonus

Upstream skills vendored under `skills/bonus/`. `sync.sh deploy -x bonus` skips
them. `install.sh -b` deploys them.

- **[security-audit](../skills/bonus/security-audit/SKILL.md)**: from [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill).
- **Lock**: [skills/bonus/skills-lock.json](../skills/bonus/skills-lock.json).

`ffmpeg-skill` and REA stay in `install.sh -b` and are not vendored. Refresh and
check both categories with `scripts/update-external-skills`. See
[external-skills](../skills/meta/external-skills/SKILL.md).

Run `./sync.sh list` to see the deployed skills. To know which skill to load
at a given point in the work, read the [skill guide](skill-guide.md).
