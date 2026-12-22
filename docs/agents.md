# Agents

Agent definitions live in `agents/<category>/<name>.md` and install flat as
`agents/<name>.md`. IDs are path-derived, so the flat install keeps the names
the orchestrator and the subagent tool reference. ⭐ marks the agents the
orchestrator routes work to.

## Primary

- ⭐ **[router](../agents/primary/router.md)**: routes a prompt with no named project to the project and session that should own it, then dispatches an orchestrator.
- ⭐ **[orchestrator](../agents/primary/orchestrator.md)**: routes work to the subagents below.
- ⭐ **[chief](../agents/primary/chief.md)**: coordinates several projects from its own workspace: hands tasks to the sessions that own them, and keeps backlog, roster and memory.
- **[autocommit](../agents/primary/autocommit.md)**: commits pending changes, auto-discovering the repository's commit convention.
- **[chat](../agents/primary/chat.md)**: exploration and general discussion.

## Build

- ⭐ **[implement](../agents/build/implement.md)**: implementation, test/lint/typecheck suites, and dev servers. Never finishes or commits.

## Review

- ⭐ **[review](../agents/review/review.md)**: Standards/Spec review with the method inline. Reads everything, writes only the handoff. On a PR it runs the change and posts the verdict as ZuBot Jr.
- **[malware-check](../agents/review/malware-check.md)**: scans repositories for malware and malicious code patterns.
- **[pii-check](../agents/review/pii-check.md)**: scans repositories for PII, leaked secrets, and provenance leaks.
- **[advisor](../agents/review/advisor.md)**: strong-model design advisor for direction, ideas, and UI prototypes. Direction, not a plan; never edits repo files. Its model comes from the `advisor` entry in live `opencode.json`, not from frontmatter.
- **[critique](../agents/review/critique.md)**: fresh-context critic that applies a brief's checklist to an artifact. Findings only, no fixes; no model override, so it inherits the session model.

## Research

- ⭐ **[research-discovery](../agents/research/research-discovery.md)**: maps repository code to file:line pointers, or writes one cited findings file.
- **[research-synthesis](../agents/research/research-synthesis.md)**: searches several web sources and returns a cited brief in chat.

## Document

- ⭐ **[document](../agents/document/document.md)**: writes ADRs, glossaries, runbooks, README sections, and changelogs. Never touches source code.

See [skills](skills.md) for the skills these agents load.
