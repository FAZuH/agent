---
name: scratch
description: >-
  The `.scratch/` workspace mechanics: date-prefixed slug, directory layout,
  spec, execute, archive lifecycle. Triggers: creating, resuming, or
  completing a workspace. Content in @session, closeout in @scratch-finish.
---

# scratch

Non-trivial work: one date-prefixed `.scratch/` directory per feature. Survives
forks/compactions; recover decisions, layout, deviations, status from workspace
and code.

## Does the repo use `.scratch/`?

Verify: `ls .scratch/` or glob `.scratch/*/spec.md`. No `.scratch/`: use repo
plan/spec docs instead.

## Slug format

`<YYYY-MM-DD>_<feature-slug>`, e.g. `2026-08-09_opencode-voice`. Use the
creation date, not completion date; never change it.

## Layout

```
.scratch/
├── <YYYY-MM-DD>_<feature-slug>/    # one dir per feature
│   ├── spec.md         # plan/spec doc: canonical source of truth
│   ├── map.md          # [wayfinder](https://github.com/mattpocock/skills/blob/main/skills/engineering/wayfinder/SKILL.md) map (only for oversized efforts)
│   ├── issues/         # [mattpocock](https://github.com/mattpocock/skills) tickets, one file each
│   │   └── <NN>-<slug>.md
│   └── checkpoint.md   # last pre-compaction resume checkpoint
└── complete/           # archive for shipped features
    └── <YYYY-MM-DD>_<feature-slug>.md
```

## Lifecycle

`.scratch/<YYYY-MM-DD>_<feature-slug>/spec.md` → execute →
`.scratch/complete/<YYYY-MM-DD>_<feature-slug>.md`

1. **Plan**: spec before implementation (@session owns sections/templates).
2. **Split**: too big for one session → tracer-bullet tickets under `.../issues/`.
3. **Execute**: work plan; log deviations as they happen.
4. **Complete**: shipped → archive (next section).

## Completing / archiving a feature

Load and follow @scratch-finish for checklist/steps. Workspace moves from
`.scratch/<slug>/` to `.scratch/complete/<slug>.md`; do not duplicate steps here.
