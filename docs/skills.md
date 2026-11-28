# Skills

Skills split by what they do, not by how they are loaded. ⭐ marks the entry
points you or an agent load first.

Deploy links them flat as `skills/<name>/` into the config dir. Skill IDs are
path-derived, so the category directory never reaches the installed name.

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

- ⭐ **[orchestrate](../skills/orchestration/orchestrate/SKILL.md)**: Manage tasks, delegation, permissions, run mode, and subagent session reuse.
- ⭐ **[routing](../skills/orchestration/routing/SKILL.md)**: Route a prompt to the project and session that should own it, then dispatch an orchestrator.
- ⭐ **[workflows](../skills/orchestration/workflows/SKILL.md)**: Select the concrete workflow and subagent route for a task.
- **[session](../skills/orchestration/session/SKILL.md)**: Manage the feature session workspace, spec, tickets, deviations, context packet, and compaction checkpoint.
- ⭐ **[finish](../skills/orchestration/finish/SKILL.md)**: End a session, archive its workspace, summarize, and route closeout.
- **[self-improve](../skills/orchestration/self-improve/SKILL.md)**: Run the gated retrospective, then sweep the approved improvement backlog.
- **[long-horizon](../skills/orchestration/long-horizon/SKILL.md)**: Keep long-running agent work alive with supervisors and heartbeats.
- **[offload](../skills/orchestration/offload/SKILL.md)**: Move builds, checks, and agent batches to remote machines.
- **[scratch-finish](../skills/orchestration/scratch-finish/SKILL.md)**: Archive a completed `.scratch/` workspace.
- **[worktree](../skills/orchestration/worktree/SKILL.md)**: Isolate work on a branch, then finish or close its worktree.
- **[pr-to-close](../skills/orchestration/pr-to-close/SKILL.md)**: Take a finished worktree branch through PR creation, merge, issue closeout, and cleanup.

## Workflow

- **[branch-flow](../skills/workflow/branch-flow/SKILL.md)**: Route work between the unstable `main` and the stable `release`, using the `[no ci]` gate and the release trigger commit.
- **[changelog](../skills/workflow/changelog/SKILL.md)**: Create or update the changelog for the next version.
- **[codebase-audit](../skills/workflow/codebase-audit/SKILL.md)**: Sweep a repository for broken, inconsistent, inefficient, or dead material and report findings by severity.
- **[commit](../skills/workflow/commit/SKILL.md)**: Plan commit grouping and propose conventional commit messages.
- **[deep-research](../skills/workflow/deep-research/SKILL.md)**: Investigate a narrow external question and capture one cited findings file.
- **[issue-closeout](../skills/workflow/issue-closeout/SKILL.md)**: Link merged pull requests to resolved issues and close them where needed.
- **[pr-creator](../skills/workflow/pr-creator/SKILL.md)**: Create a pull request using the repository's standards and template.
- **[pr-watchmerge](../skills/workflow/pr-watchmerge/SKILL.md)**: Watch pull request checks, merge once they pass, then close out the issues the PR resolved.
- **[setup-dev-docs](../skills/workflow/setup-dev-docs/SKILL.md)**: Bootstrap, audit, or update durable `docs/dev/` documentation.

## Dev

- **[app-paths](../skills/dev/app-paths/SKILL.md)**: Resolve app config, data, cache, and state directories through one CLI > env > config file > platform ladder.
- **[terse](../skills/dev/terse/SKILL.md)**: Keep docs and comments terse: only what earns its place.
- **[commit-scopes](../skills/dev/commit-scopes/SKILL.md)**: Create and maintain the closed vocabulary for Conventional Commit scopes.
- **[design-tradeoffs](../skills/dev/design-tradeoffs/SKILL.md)**: Compare design options with structured tradeoffs.
- **[gui-test-guidelines](../skills/dev/gui-test-guidelines/SKILL.md)**: Write reliable GUI, browser, and accessibility tests.
- **[improve-architecture-oop](../skills/dev/improve-architecture-oop/SKILL.md)**: Apply the OOP vocabulary to architecture analysis and reports.
- **[logging-guidelines](../skills/dev/logging-guidelines/SKILL.md)**: Emit one wide event per unit of work, with high-cardinality context, redaction, injection-safe fields, trace correlation, and sampling.
- **[oop](../skills/dev/oop/SKILL.md)**: Use standard OOP and architecture vocabulary.
- **[readme](../skills/dev/readme/SKILL.md)**: Standardize README structure and house style.
- **[rust-idioms](../skills/dev/rust-idioms/SKILL.md)**: Apply type-driven Rust design patterns.
- **[rust-tea](../skills/dev/rust-tea/SKILL.md)**: Design Rust UIs with TEA/MVU architecture.
- **[secrets-argv](../skills/dev/secrets-argv/SKILL.md)**: Keep secrets out of process arguments, history, logs, and transcripts.
- **[test-guidelines](../skills/dev/test-guidelines/SKILL.md)**: Write focused, deterministic, meaningful tests.

## Utils

- **[omarchy-plugin-install](../skills/utils/omarchy-plugin-install/SKILL.md)**: Install an Omarchy shell plugin end to end, including malware review and dotfiles persistence.
- **[plan-confirm](../skills/utils/plan-confirm/SKILL.md)**: Present large plans or audits for grouped confirmation.
- **[pdf-read](../skills/utils/pdf-read/SKILL.md)**: Read PDFs and extract text, tables, images, and structured data.
- **[pdf-write](../skills/utils/pdf-write/SKILL.md)**: Build a PDF from Markdown with Pandoc and LaTeX, or assemble and merge existing PDFs and scans to a matching page width, then verify the output visually.
- **[scheduled-agent](../skills/utils/scheduled-agent/SKILL.md)**: Schedule restricted unattended agents with systemd user timers.
- **[scheduled-task](../skills/utils/scheduled-task/SKILL.md)**: Manage scheduled tasks with `octask` and systemd user timers.

## Meta

- ⭐ **[agent-map](../skills/meta/agent-map/SKILL.md)**: Pick the installed skill, agent, agent-facing plugin, or CLI for a task; search outward when nothing fits.
- ⭐ **[update-fazuh-agent](../skills/meta/update-fazuh-agent/SKILL.md)**: Update the installed setup from the agent repository: pull, promote, deploy, verify.
- **[update-pins](../.agents/skills/update-pins/SKILL.md)**: Move pinned versions forward after checking each remote: the `skills` CLI in `scripts/update-external-skills` and `uninstall.sh`, plus bgrun, ffmpeg, and REA in `install.sh`.
- **[external-skills](../skills/meta/external-skills/SKILL.md)**: Vendor upstream-owned skills under `skills/external/` and `skills/bonus/` with committed locks. Refresh and check them with the pinned CLI helper.
- ⭐ **[skill-doctor](../skills/meta/skill-doctor/SKILL.md)**: Audit skill references, names, collisions, and source drift.
- **[review-agent](../skills/meta/review-agent/SKILL.md)**: Three-axis review of a diff, a file, or another agent definition on Standards, Spec, and Publication, run inside the permission-scoped `review` subagent.

## Shared

These skills are loaded only when another skill or agent references them.

- **[following-procedures](../skills/shared/following-procedures/SKILL.md)**: Run numbered procedures without skipping steps.
- **[report-hygiene](../skills/shared/report-hygiene/SKILL.md)**: Keep published artifacts clear and free of private device, session, and instruction context.
- **[prompt-user](../skills/shared/prompt-user/SKILL.md)**: The shape of the bottom-of-message prompts: 🏁 procedures with steps, ❓ questions with a recommended answer.
- **[gate](../skills/shared/gate/SKILL.md)**: Define approval gates, run modes, and the `GATE` tag format.
- **[scratch](../skills/shared/scratch/SKILL.md)**: Define the `.scratch/` workspace lifecycle and layout.

## OpenCode v2

- **[opencode-guideline](../skills/ocv2/opencode-guideline/SKILL.md)**: OpenCode v2 operations: the HTTP API, plugin authoring, plugin loading health, and session forking. Model choice follows the host `AGENTS.md`.
- **[opencode-plugin-gui](../skills/ocv2/opencode-plugin-gui/SKILL.md)**: Build plugin Desktop panels that match OpenCode's Preferences UI: settings layout, tokens, row structure, and build/deploy.
- **[opencode-plugin-gui-verify](../skills/ocv2/opencode-plugin-gui-verify/SKILL.md)**: Verify plugin GUI changes visually: browser check, static renders, headless screenshots, and evidence hand-off.

## External

Upstream skills vendored under `skills/external/`. `sync.sh` deploys them by
default. Refresh with `scripts/update-external-skills refresh external`.

- **[mattpocock/skills, engineering (17)](https://github.com/mattpocock/skills)**: [ask-matt](../skills/external/ask-matt/SKILL.md), [code-review](../skills/external/code-review/SKILL.md), [codebase-design](../skills/external/codebase-design/SKILL.md), [diagnosing-bugs](../skills/external/diagnosing-bugs/SKILL.md), [domain-modeling](../skills/external/domain-modeling/SKILL.md), [grill-with-docs](../skills/external/grill-with-docs/SKILL.md), [implement](../skills/external/implement/SKILL.md), [improve-codebase-architecture](../skills/external/improve-codebase-architecture/SKILL.md), [prototype](../skills/external/prototype/SKILL.md), [research](../skills/external/research/SKILL.md), [setup-matt-pocock-skills](../skills/external/setup-matt-pocock-skills/SKILL.md), [tdd](../skills/external/tdd/SKILL.md), [to-spec](../skills/external/to-spec/SKILL.md), [to-tickets](../skills/external/to-tickets/SKILL.md), [triage](../skills/external/triage/SKILL.md), [wayfinder](../skills/external/wayfinder/SKILL.md), [wizard](../skills/external/wizard/SKILL.md).
- **[mattpocock/skills, productivity (7)](https://github.com/mattpocock/skills)**: [grill-me](../skills/external/grill-me/SKILL.md), [grilling](../skills/external/grilling/SKILL.md), [handoff](../skills/external/handoff/SKILL.md), [teach](../skills/external/teach/SKILL.md), [to-questionnaire](../skills/external/to-questionnaire/SKILL.md), [wait-what](../skills/external/wait-what/SKILL.md), [writing-for-agents](../skills/external/writing-for-agents/SKILL.md).
- **[miqdadbadjuber/anti-slop (4)](https://github.com/miqdadbadjuber/anti-slop)**: [antislop](../skills/external/antislop/SKILL.md), [antislop-code](../skills/external/antislop-code/SKILL.md), [antislop-copywriting](../skills/external/antislop-copywriting/SKILL.md), [antislop-layoutmobile](../skills/external/antislop-layoutmobile/SKILL.md).
- **Other**: [simple-english](../skills/external/simple-english/SKILL.md) ([AminBlg/SimpleEnglish](https://github.com/AminBlg/SimpleEnglish)), [bgrun](../skills/external/bgrun/SKILL.md) ([FAZuH/bgrun](https://github.com/FAZuH/bgrun)), [board](../skills/external/board/SKILL.md) ([vercel/board](https://github.com/vercel/board)), [hindsight-docs](../skills/external/hindsight-docs/SKILL.md) ([vectorize-io/hindsight](https://github.com/vectorize-io/hindsight)).
- **Lock**: [skills/external/skills-lock.json](../skills/external/skills-lock.json). Records the 32 vendored skills.

## Bonus

Upstream skills vendored under `skills/bonus/`. `sync.sh deploy -x bonus` skips
them. `install.sh -b` deploys them.

- **[security-audit](../skills/bonus/security-audit/SKILL.md)**: from [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill).
- **Lock**: [skills/bonus/skills-lock.json](../skills/bonus/skills-lock.json).

`ffmpeg-skill` and REA stay in `install.sh -b` and are not vendored. Refresh and
check both categories with `scripts/update-external-skills`. See
[external-skills](../skills/meta/external-skills/SKILL.md).

Run `./sync.sh list` to see the deployed skills, and
[agent-map](../skills/meta/agent-map/SKILL.md) for what is installed and how to
pick or search for the right one. To know which skill to load at a given point
in the work, read the [skill guide](skill-guide.md).
