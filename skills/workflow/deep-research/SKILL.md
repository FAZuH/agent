---
name: deep-research
description: >-
  Investigate one external fact against primary sources and write one cited
  Markdown file under `docs/research/`. Triggers: a decision awaits a library,
  API, or version fact, or reading legwork should be delegated. Replaces
  @research.
---

Deep research delegated to the `research-discovery` **subagent**. Keep working while it reads; it reports back only the file path.

The subagent's job:

1. Investigate the question against **primary sources** (official docs, source code, specs, first-party APIs), never a secondary write-up. Trace every claim to the source that owns it.
2. Write the findings to a single Markdown file, citing each claim's source.
3. Save it to `docs/research/` (create the dir if needed); don't scatter files elsewhere.

## Invocation

Tell the subagent:
- The specific, narrow question: one API, one behaviour, one version claim. "Research X" is too broad and comes back shallow; scope is on the caller.
- That it should just start: no approval gate, never ask for a plan first.
- It writes exactly one Markdown file and returns only its path.

## After it returns

The file records facts as of its writing, not a decision. Quote it into @grilling or @grill-with-docs, or point @to-spec at it. Archive or delete it once its decision is made; stale findings mislead. Never treat it as durable architecture context.

## Pitfalls to watch for

- The subagent is read-only except for the single findings file, and it cannot nest another research run (no `task` tool). If the output comes back with the subagent having *spawned* more agents, that is the known bug; stop the duplicates.
- If the subagent reports it cannot write (no repo notes convention, permission denied), take its findings in chat instead of forcing a file.
