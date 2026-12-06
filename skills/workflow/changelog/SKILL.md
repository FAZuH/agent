---
name: changelog
description: >-
  Create or update the changelog for the next version from the current commit,
  following the repo's own `docs/dev/changelog.md`. Without that file the repo
  has no manual changelog support: report and stop. Triggers: changelog,
  release notes.
---

# Create the next version's changelog

> **Load @following-procedures first:** live deviation logging and fixed post-run report.

## 1. Check changelog support

Glob `docs/dev/*`. Follow `docs/dev/changelog.md` and the commit, style, bump docs under `docs/dev/`.

No `docs/dev/changelog.md`: manual changelog unsupported. Report and stop;
do not write or edit a changelog.

## 2. Gather changes since the last version

Latest version commit or tag:

```bash
git describe --tags --abbrev=0
```

Commits since that version:

```bash
git log --oneline --no-decorate "$(git describe --tags --abbrev=0)..HEAD"
```

Per docs, decide next version and commits: user-visible changes only, no internal work.

## 3. Draft the changelog

Structure and wording:

- Add or keep a `## [Unreleased]` section at the top of `CHANGELOG.md`.
- Group entries per docs.
- One short, plain, past-tense statement per user-visible change. No commit
  hashes, no PR links, no implementation detail, unless the docs allow them.

Before step 4, load @report-hygiene and run its gate on drafted entries.

## 4. Verify

Re-read `CHANGELOG.md` against docs' rules/examples. Confirm version and date
formats match; report changes and next version number.

## Dependency graph

- 1. check changelog support
- 2. gather changes since the last version -> 1
- 3. draft the changelog -> 2
- 4. verify -> 3
