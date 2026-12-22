---
name: agentsmd
description: >-
  Write, trim, or audit an AGENTS.md so it holds only agent rules and
  pointers, with code docs moved to docs/. Triggers: AGENTS.md, CLAUDE.md,
  agent instructions file, too-long AGENTS.md.
---

# agentsmd

AGENTS.md is the agent's rulebook, not a description of the code. It loads into every session, so every line must change what an agent does or point at where the detail lives.

Load @terse before trimming and @writing-for-agents before restructuring.

## What belongs

- Rules the code cannot state: never hand-edit a deployed file, bump pins with the skill, one logical change per commit, where new work goes.
- Commands the agent runs: check, test, lint, build. One block.
- Read-first pointers: architecture doc, domain model, ADRs, per-area docs, each saying when to read it.
- Pointers to branching skills: issue tracker, triage labels, domain docs.

The test for every line: does it change what an agent does, versus its default? If not, cut it.

## What does not

Move it, do not shorten it:

- How the code works: architecture, runtime facts, event ordering, API shapes, module maps → `docs/dev/architecture.md`.
- Setup, install, deploy, repository layout → `docs/installation.md`.
- Settings, keys, defaults → `docs/configuration.md`.
- Anything `docs/` already says: link it, never repeat it.

## Workflow

1. Sort every line: rule, fact, or pointer.
2. Move each fact into the right `docs/` file first, so nothing is lost.
3. Keep rules and pointers. Delete the rest.
4. Check every pointer resolves and says when to read it.

## Done when

- [ ] Every rule names an action, not a history or a rationale.
- [ ] No line repeats what `docs/` says.
- [ ] Pointers name the file and the branch that triggers reading it.
- [ ] The file reads like a rulebook, not like the codebase.
