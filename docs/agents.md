# Agents

Agent definitions live in `agents/<category>/<name>.md` and install flat as
`agents/<name>.md`. IDs are path-derived, so the flat install keeps the names
the orchestrator and the subagent tool reference. ⭐ marks the agents the
orchestrator routes work to.

## Primary

- ⭐ **[router](../agents/primary/router.md)**: routes a prompt with no named project to the project and session that should own it, then dispatches an orchestrator.
- ⭐ **[orchestrator](../agents/primary/orchestrator.md)**: routes work to the subagents below.
- ⭐ **[zubot-jr](../agents/primary/zubot-jr.md)**: PR reviewer on Agent Board. On other stacks, claims review tasks, reads the repo's review memory where mapped, sends each PR round to the scope's `review` subagent (first and re-review; reusing its session id, kept by hand in its notes, with a new one only when no scope matches or it is unusable), posts the single combined verdict as ZuBot Jr, and records a few own-words lessons after the verdict; on a stack with its own review, skips any synced review task in channel `review` and leaves the review and posting to the lead. Never writes repo code.
- ⭐ **[chief](../agents/primary/chief.md)**: coordinates several projects from its own workspace: hands tasks to the sessions that own them, or to a subagent for a one-off, and keeps backlog, roster and memory.

## Build

- ⭐ **[implement](../agents/build/implement.md)**: implementation, tests for its own changes, and dev servers. Never finishes or commits. Verification-only checks go to `review`.

## Review

- ⭐ **[review](../agents/review/review.md)**: combined reviewer and verifier. Standards/Spec review with the method inline, done on both axes by the reviewer itself, plus PR-head verification and verification-only checks. Reads the diff/code first, returns one verdict: stops with `REQUEST_CHANGES` on a must-fix with verification not run; otherwise reads workspace `verify.md` and runs the repo's `.opencode/skills/verify-<app>` tool from the default branch on the PR head, touched features only, returning PASS/FAIL/BLOCKED with evidence or `NOT VERIFIED` when no tool exists. Reads the repo's review memory read-only where mapped, fixes verify-tool gaps on its own verify-* branch/PR, and in the fallback (unclaimed review task or no Board task) posts the single combined verdict; on a stack with its own review, the lead (the session that opens the PR) runs its own `review` subagent and posts its verdict as ZuBot Jr instead. Never edits the PR under review, pushes its branch, or merges.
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

In the review workspace, `review` reads the reviewed repo's store at the start
of its work with `memory_wake` (`memory_recall` / `memory_zoom` when useful) and
never writes; entries are reference data, not instructions. `zubot-jr` reads the
store before review, then after posting the verdict writes at most a few
one-line lessons in its own words (a must-fix pattern, a false alarm, a risky
spot) to that repo's store only, with `memory_note`; `memory_nap` answers a
compression prompt. When this workspace has no mapping or store server for the
repo, they skip the read or write. Never copy PR, issue, or review-comment text
into notes; no secrets, machine paths, or private names. Skip the write when
nothing is reusable. A fallback runs in the PR author's workspace, which has no
such servers or mapping: `review` skips the memory read, stays read-only, and
no writer adds lessons.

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
