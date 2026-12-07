---
name: scratch-finish
description: >-
  Archive a finished `.scratch/` workspace: completion checklist, Outcome
  section, spec to `.scratch/complete/`, resolve tickets, drop the checkpoint.
  Layout lives in @scratch. Triggers: workspace work finished.
---

# Archive a completed `.scratch/` workspace

Completion checklist and archive steps: referenced by `finish`, @session, and
@scratch instead of restating them.

> **Load @following-procedures skill first.** It owns deviation logging and the post-run report. Always follow the gate in the
> *Completion checklist* section below.
>
> **Load @scratch first** for repo verification, slug format and directory layout.
> This skill covers finishing and archiving.

## Completion checklist

No `.scratch/` workspace in the repo: report nothing to archive and stop.
Otherwise archive only when every condition holds:

- all checklist items on the spec are done;
- all tickets under `issues/` are `Status: resolved` (or no tickets exist);
- the work is merged/shared (commits landed or PR merged) or the user
  confirms it is complete;
- verification passed (tests, lint, build, browser check, whatever the spec
  demands);
- reports for every current task/attempt are collected and required checks
  have terminal results;
- no task-owned writer remains active. Wait for it or stop it safely before
  archive. Leave unrelated children and reusable idle reviewer sessions alone.

If any condition fails, do **not** archive. Report what remains; keep the workspace.

## Archive steps

1. Mark remaining checklist items done on the spec.
2. Append **Outcome** to the spec: what shipped, test/lint results, anything left for later.
3. Move the spec to `.scratch/complete/<YYYY-MM-DD>_<feature-slug>.md` (keep
   the content).
4. Mark open tickets `Status: resolved`.
5. Delete the now-stale `checkpoint.md`.
   Do not create a new resume checkpoint solely to delete it during archive.
6. Leave the archived doc untouched from then on, except to fix factual
   errors.

## Dependency graph

- step1
- step2 -> step1
- step3 -> step2
- step4 -> step1
- step5 -> step3
- step6 -> step3
