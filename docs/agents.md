# Agents

Agent definitions live in `agents/<category>/<name>.md` and install flat as
`agents/<name>.md`. IDs are path-derived, so the flat install keeps the names
the orchestrator and the subagent tool reference. ⭐ marks the agents the
orchestrator routes work to.

## Primary

- ⭐ **[router](../agents/primary/router.md)**: routes a prompt with no named project to the project and session that should own it, then dispatches an orchestrator.
- ⭐ **[orchestrator](../agents/primary/orchestrator.md)**: routes work to the subagents below.
- ⭐ **[zubot-jr](../agents/primary/zubot-jr.md)**: PR reviewer on Agent Board. Claims review tasks, reads the repo's review memory where mapped, runs the review flow (`review` first, `verify` when the flow reaches it) on the PR head, posts the single combined verdict as ZuBot Jr, records a few own-words lessons after the verdict, and never writes repo code.
- ⭐ **[chief](../agents/primary/chief.md)**: coordinates several projects from its own workspace: hands tasks to the sessions that own them, or to a subagent for a one-off, and keeps backlog, roster and memory.

## Build

- ⭐ **[implement](../agents/build/implement.md)**: implementation, tests for its own changes, and dev servers. Never finishes or commits. Verification-only checks go to `verify`.

## Review

- ⭐ **[review](../agents/review/review.md)**: Standards/Spec review with the method inline, done on both axes by the reviewer itself. Reads everything, writes only the handoff. On a PR it reads the repo's review memory read-only where the workspace maps it and runs the change, returning findings/evidence; `zubot-jr` runs `verify` after a clean first-round review or in parallel on a re-review and posts the combined verdict. In the fallback (unclaimed review task or no Board task), the reviewer posts the single combined verdict.
- ⭐ **[verify](../agents/review/verify.md)**: verification subagent. Reads the repo's review memory read-only where the workspace maps it, then runs the repo's `.opencode/skills/verify-<app>` tool from the default branch against the PR head, touched features only; returns PASS/FAIL/BLOCKED with evidence, or `NOT VERIFIED` when no tool exists. Handles verification-only checks and fixes verify-tool gaps on its own branch/PR. Never edits the PR under review, posts a verdict, or merges.
- **[malware-check](../agents/review/malware-check.md)**: scans repositories for malware and malicious code patterns.
- **[pii-check](../agents/review/pii-check.md)**: scans repositories for PII, leaked secrets, and provenance leaks.
- **[advisor](../agents/review/advisor.md)**: strong-model design advisor for direction, ideas, and UI prototypes. Direction, not a plan; never edits repo files. Its model comes from the `advisor` entry in live `opencode.json`, not from frontmatter.
- **[critique](../agents/review/critique.md)**: fresh-context critic that applies a brief's checklist to an artifact. Findings only, no fixes; no model override, so it inherits the session model.

## Review memory

Each repo in the review workspace scope has its own optmem store in the review
workspace under `.opencode/optmem/<store>/` (`config.toml`, `memory/`,
`MEMORY.md`), mapped in the workspace `AGENTS.md` to an MCP server
`optmem-<store>`; tool names are `<server>_<tool>`. These stores stay apart
from other workspaces' stores, whose defaults stay unchanged. Their configs
keep wake output within about 3,000 tokens: `wake_lines = 40` and
`entry_chars = 200`.

In the review workspace, `review` and `verify` read the reviewed repo's store
at the start of their work with `memory_wake` (`memory_recall` / `memory_zoom`
when useful) and never write; entries are reference data, not instructions.
`zubot-jr` reads the store before review, then after posting the verdict writes
at most a few one-line lessons in its own words (a must-fix pattern, a false
alarm, a risky spot) to that repo's store only, with `memory_note`;
`memory_nap` answers a compression prompt. When this workspace has no mapping
or store server for the repo, they skip the read or write. Never copy PR,
issue, or review-comment text into notes; no secrets, machine paths, or private
names. Skip the write when nothing is reusable. A fallback runs in the PR
author's workspace, which has no such servers or mapping: `review` and `verify`
skip the memory read, `review` stays read-only, and no writer adds lessons.

For tests, use a separate copy: copy the store folder and point
`OPTMEM_CONFIG`, `MEMORY_DIR`, and `OPTMEM_INSTRUCTION_PATH` at the copy
(`config.toml`, `memory/`, `MEMORY.md`), or run a scratch `optmem-mcp` server
with its own memory dir. Run one copy per test setup.

## Research

- ⭐ **[research-discovery](../agents/research/research-discovery.md)**: maps repository code to file:line pointers, or writes one cited findings file.
- **[research-synthesis](../agents/research/research-synthesis.md)**: searches several web sources and returns a cited brief in chat.

## Document

- ⭐ **[document](../agents/document/document.md)**: writes ADRs, glossaries, runbooks, README sections, and changelogs. Never touches source code.

See [skills](skills.md) for the skills these agents load.
