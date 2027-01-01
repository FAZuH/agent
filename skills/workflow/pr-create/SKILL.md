---
name: pr-create
description: >-
  Create a pull request that follows the repo's own template, or Luke
  Parker's PR body format (Summary, What changed, Verification, Before/After)
  when none exists. Triggers:
  create, open, draft, or submit a PR, make a PR for this. Not for reviewing
  PRs or resolving conflicts.
license: MIT
metadata:
  author: >-
    FAZuH (adapted from google-gemini/gemini-cli pr-creator; body format from
    Luke Parker's PRs in rune and opencode-rune)
  version: "1.1.0"
  category: git-workflow
---

# Pull Request Creator

## Workflow

### 1. Branch Management (CRITICAL safety)

Never open a PR from the default branch: it reads as a direct push and skips review. Work on a dedicated, descriptively named branch. A FAZuH direct-to-main request (`direct`, "push to main", "no PR") goes through @ship and makes no PR; never infer it or carry it as standing permission.

Detect the default branch first, never hardcode `main`:

```bash
# Primary: ask GitHub directly, authoritative for PR base and merge behavior
gh-agent --json repo view | jq -r .data.defaultBranch
# Fallback A: resolve the remote's HEAD ref, e.g. "refs/remotes/origin/main"
git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null
# Fallback B: the remote's advertised HEAD
git remote show origin 2>/dev/null | grep "HEAD branch"
```

Strip `refs/remotes/origin/` for the branch name. `gh` beats a local `symbolic-ref` (stale cache; refresh with `git remote set-head origin -a`). No remote: try `main`, then `master`.

Then check where you are:

```bash
git branch --show-current
```

On the default branch, cut a new branch before anything else:

```bash
git checkout -b <new-branch-name>
```

Name it for the work, e.g. `feat/user-auth`, `fix/crash-on-parse`.

### 2. Commit Changes

```bash
git status
```

Uncommitted work: stage and commit it in [Conventional Commits](https://www.conventionalcommits.org/) format (e.g. `feat(ui): add new button`). NEVER commit to the default branch.

### 3. Locate Template

- `.github/pull_request_template.md`
- `.github/PULL_REQUEST_TEMPLATE.md`
- `.github/PULL_REQUEST_TEMPLATE/` (e.g. `bug_fix.md`, `feature.md`). Several templates: ask the user or pick from context.

Several templates: pick the most appropriate from context and note the choice in the PR. Never guess silently.

No template in the repo: fall back to the bundled `reference/pr-template.md`.

### 4. Read Template

Read the chosen template; follow its structure.

### 5. Draft Description

- **Repo template headings**: keep them all. **Checklists**: `[x]` only what is
  genuinely done, `[ ]` the rest. Never check a box for undone work.
- **Bundled template**: the skeleton in `reference/pr-template.md` — first-line
  issue link, `## Summary`, `## What changed`, `## Verification`, then
  `### Before / After` when evidence applies. Omit parts that do not apply.
- **Related issues**: link them (e.g. `Fixes #123`).
- **Auto-close**: `Closes #N`, one per line, only for issues the PR genuinely resolves (`Closes`, not `Fixes`; never merely-related or tracking issues).

Non-applicable sections: follow the template's own guidance. The bundled template says omit, never "N/A".

Content rules, applied inside whatever sections the template has:

- **Short and plain.** Write the title and body with @short-simple.

- **Show, don't assert.** Verification holds evidence, not claims: one bullet
  per check giving the command, its PASS result, and the counts, plus new
  tests/scenes by name.
  Never a bare "ran lint and tests". If real-app capture is pending, say where
  it will run.
- **Visual change** (direct or indirect, incl. CLI output, layout, generated
  artifacts): `### Before / After` with uploaded media, one of:
  - **Static UI**: stacked captioned screenshots from the real app — a
    `**Before** — ...` image, then `**After** — ...` image. Or numbered
    annotation boxes/pins drawn on the pair, legend mapping each number below.
  - **Animation, timing, layout jump**: annotated keyframes — a contact sheet
    from the same scene/crop, each frame labelled timestamp + state/verdict
    (`BEFORE +130ms (BUG - yanked back to 0px!)`), framing identical
    before/after. Produce it from the before/after recordings with
    @contact-sheet (run its `scripts/contact_sheet.mjs`, read `report.md`,
    attach `diff-contact-sheet.png` or the triptychs) instead of hand-tiling frames.
- **No visual change**: a text `| Area | Before | After |` table instead.
- **Benchmark**: a before/after table, baseline from the base branch, candidate from this PR branch.
- **No intermediate archaeology**: line-count deltas, "refactored across N commits", WIP history. Describe only the final result that lands.
- **Risky, wide, or hard change**: the body may expand into a short technical
  post: context, code samples, before/after diagrams or media. Not a bullet list.
- Diagrams and code snippets beat prose for structure and behavior. Code refs welcome.

Before you finish the body, load @report-hygiene and run its gate on the body
and the diff. The body states behavior and evidence, not the session or the
device.

### 6. Preflight Checks

Run the repo's own checks (build, lint, tests). Discover, don't assume:

- `./dev.sh ci` when the repo has it: the same checks as CI, and the only CI
  evidence under scheduled-only CI (PRs have no checks)
- `package.json` scripts (`lint`, `test`, `typecheck`, `build`, `check`, …)
- `justfile` / `Makefile` targets
- `Cargo.toml` (`cargo test`, `cargo clippy`, `cargo fmt --check`)
- `pyproject.toml` / `uv.lock` (e.g. `uv run pytest`, `ruff check`)
- CI workflows (`.github/workflows/`) for the canonical commands

No checks defined: note it in the PR and proceed.

Then confirm the PR holds only this branch's work. A local base ahead of remote rides along silently:

```bash
git fetch origin
git log --oneline origin/<base>..HEAD   # every commit here lands in the PR
```

Foreign commits in that list: stop and ask. Push, rebase, or re-target is the user's call.

### 7. Push Branch

Verify the name first: pushing the default branch is irreversible.

```bash
# Verify the current branch is NOT the default branch
git branch --show-current
# Push non-interactively
git push -u origin HEAD
```

### 8. Create PR

`gh-agent pr create` as FAZuH, description via temp file (never inline Markdown through the shell):

```bash
# 1. Write the drafted description to a FRESH temp file, never a fixed path
body=$(mktemp -t pr-body-XXXXXX.md)
# 2. Assert the file has content before handing it to a flag that replaces the body
test -s "$body" || { echo "PR body file is empty: $body" >&2; exit 1; }
# 3. Create the PR using the --body-file flag
gh-agent --repo <owner/repo> pr create --title "type(scope): succinct description" --body-file "$body"
# 4. Remove the temporary file
rm "$body"
```

- **Never pass an unverified path to `--body-file`.** The flag replaces the body with the file's contents, so a missing or empty file silently wipes it. `mktemp` in the same command, `test -s` before the call, never `>>` onto a path that may not exist (it recreates the file as empty). Cross-session drafts go under `/tmp/opencode/`, not bare `/tmp/`. Same guard for `gh-agent issue edit --body-file`.
- **Title**: [Conventional Commits](https://www.conventionalcommits.org/) if the repo uses it (match recent commits when in doubt).
- **Labels**: `--label` takes non-status labels the repo has; a status label there is refused. `pr create` adds the `ready-for-human` hold automatically when a linked issue is `needs-design`; add a hold with `gh-agent pr hold <pr>` otherwise. Use `--draft` for a draft PR.

## Dependency graph

- 1. branch management
- 2. commit changes
- 3. locate template -> 1
- 4. read template -> 3
- 5. draft description -> 4
- 6. preflight checks -> 2
- 7. push branch -> 1, 6
- 8. create PR -> 5, 7

## References

- `reference/pr-template.md`: bundled template after Luke Parker's PRs in
  rune and opencode-rune, used only when the repository has no template.
