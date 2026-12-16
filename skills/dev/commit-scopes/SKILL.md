---
name: commit-scopes
description: >-
  Create or update docs/dev/commit-scopes.md, the closed Conventional Commit
  scope vocabulary. Triggers: commit scopes, define scopes, scaffold commit
  conventions.
---

# commit-scopes

Create `docs/dev/commit-scopes.md`: closed vocabulary for `type(scope): subject`.
Each commit uses a listed scope or none; never invent one.

## 1. Inspect the codebase

Map repo before proposing:

```bash
git ls-files | cut -d/ -f1 | sort -u   # top-level dirs and files, ignores generated dirs
cat Cargo.toml 2>/dev/null | grep -E "members|name"
```

Group by **top-level component**, not file:

- Binary/crate/workspace member or top-level domain module (`src/schedule/`, `src/slcm/`) → one scope.
- Cross-cutting concerns (CI, deploy, config) are types, not scopes: rule 3.

## 2. Draft scopes

Propose 3–8 scopes; each names a **real directory or crate**, not topic.

### Rules (non-negotiable)

1. **Singular, never plural:** `plugin` not `plugins`, `skill` not `skills`,
   `component` → `comp`. No trailing `s` unless singular ends in `s` (e.g. `status`).

2. **Real slice:** top-level directory/crate/domain module, roughly ≥10% of
   codebase or distinct deployable unit. Reject single-file/single-concern scopes:
   `changelog` (use `docs:` or no scope), `license`, `deps`, `readme`, `contributing`.

3. **Never collide with a type.** These are types, not scopes:
   `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`,
   `chore`, `revert`. A CI workflow change is `ci: update release workflow`,
   never `feat(ci):` or `fix(ci):`. Same for `docs:`, `build:`, `test:`,
   `chore:`.

4. **Abbreviate long names, 7–8 chars max.** Prefer codebase abbreviation;
   otherwise shorten predictably:

   | Long name        | Use    |
   |------------------|--------|
   | `authentication` | `auth` |
   | `components`     | `comp` |
   | `infrastructure` | `infra`|
   | `configuration`  | `config` (6, ok as-is) |
   | `service`        | `svc` if needed |

   Lowercase, alphanumeric + hyphen only; no underscores/caps.

Additional conventions:

- One scope per commit; two-scope change → two commits; no scope only if unsplittable.
- Scope by WHAT changed, not why.
- Omit scope when no single scope owns change (`feat: restructure repo`,
  `docs: add changelog guide`).

## 3. Write the file

`docs/dev/commit-scopes.md` preferred. No `docs/dev/` and repo uses
`docs/commit-scopes.md` (e.g. `faz-lab`) → use that; neither exists → create `docs/dev/`.

Adapt this table; keep rules/examples.

```md
# Commit scopes

Closed vocabulary. Every commit picks a scope from this table, or takes no
scope. Do not invent one on your own.

**GATE new-scope (always → never skipped; propose name + definition + example
subject and wait for explicit approval):** committing with a scope outside
this closed vocabulary is a convention change, so the gate fires in every run
mode, including auto. When nothing fits, propose the new scope to the user
with a one-line definition and **wait for explicit approval** before
committing with it. (Vocabulary: the @gate skill.)

Format: `type(scope): summary` or `type: summary`.

## Scopes

| Scope | Covers |
|-------|--------|
| `agent` | `agents/**` |
| `skill` | `skills/**` |
| `plugin` | `plugins/**` |
| `script` | `sync.sh`, `configs/` |

No scope = repo-wide: README, `docs/`, `.github/`, `dev.sh`, and any change
that genuinely spans several components.

## Rules

- Types: `feat`, `fix`, `refactor`, `docs`, `chore`.
- Pick the scope by WHAT changed, not by why.
- One logical change per commit. A change spanning two scopes becomes two
  commits; only fall back to no scope when splitting is impossible.
- New scopes require user approval first: propose name + definition + example
  subject, then wait. Never commit with an unapproved scope.
- Old commit subjects are never rewritten to match this list. The vocabulary
  applies from its introduction onward.

## Examples

\`\`\`
feat(skill): add issue-lifecycle skill
fix(plugin): branch fork notice fires before the fork starts
docs(script): document the deploy command set
feat: restructure repo into skill/agent/plugin/command
docs: add commit scopes reference
\`\`\`
```

Tailor to repo: `Covers` cells → real paths; 3–8 rows; extras likely too narrow.

## 4. Verify

Before finishing, verify rules above: singular; real top-level dir/crate/module;
no type collisions; ≤8 chars; 3–8 rows without `changelog`/`license`/`deps`;
correct path; file requires user approval for new scopes.
