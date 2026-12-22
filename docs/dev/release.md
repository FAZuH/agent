# Release

Releases are manual: FAZuH runs the Release workflow by hand (Actions ->
Release -> Run workflow) from `main` and chooses the bump (`patch`, `minor`
or `major`). A dispatch from any other ref does nothing. There is no push
trigger and no `release` branch.

The workflow does not build anything. It:

1. runs the repository's CI (`ci.yml`) as a reusable workflow on the same
   commit; a failure stops the release;
2. computes the next `vX.Y.Z` tag and changelog from the commits since the
   last `v*` tag, bumped by the chosen input;
3. commits `CHANGELOG.md` and the version files as
   `chore(release): vX.Y.Z`, tags the commit and pushes only the tag;
4. publishes the GitHub Release;
5. pushes a `chore/release-vX.Y.Z` branch and opens a PR back to `main` as
   `github-actions[bot]`;
6. posts to Discord when `DISCORD_RELEASE_WEBHOOK_URL` is set.

The ruleset rejects direct pushes to `main`, so the release commit reaches
`main` through that PR. Merge it with a merge commit: a squash or rebase
leaves the tagged commit out of `main`'s history, and the next release refuses
to start while the latest tag is not reachable from `main`. The same guard
blocks a second dispatch while the release PR is still open.

## Running a release

Only a login in `RELEASE_ACTORS` (top of `.github/workflows/_release.yml`,
currently `FAZuH`) may dispatch or re-run the workflow. The check reads
`github.triggering_actor` at the start of both the preview and publish jobs
(so a partial re-run is covered too) and fails with a clear error otherwise.
Agents never dispatch this workflow from their own accounts: they use FAZuH's
`gh` login, so the actor check cannot stop an agent acting as FAZuH.

After the run, open the release PR. It is opened by `github-actions[bot]`, so
its CI runs wait in an approval-required state: press **Approve workflows to
run** on the PR, wait for the required checks, then approve the PR and merge
it with a merge commit.

`release-preview.cjs` without `--bump` uses `.github/.config.cjs` `whatBump`
instead: a `chore!(minor)` commit makes a minor release, `chore!(major)` a
major one, and everything else is a patch. The preview script is documented in
`docs/dev/commit-changelog.md`.

## Version files

Some files outside the package manifests also carry a version string. A
repository opts in by listing them in `.github/version-files`, one
repo-relative path per line. Blank lines and lines starting with `#` are
ignored, duplicates collapse, and absolute paths or paths outside the
repository are rejected. A listed file that does not exist is an error. A
repository without the list is unaffected, so migration is gradual.

```sh
# .github/version-files
compose.yaml
README.md
fixtures/version.sh
src/version.ts
```

A line containing `x-release-version` has one semver token replaced with the
release version, normalized without a leading `v`. The last semver token
before the marker wins; if there is none before it, the first one after it is
used. A marked line with no semver token is an error. Examples:

```yaml
image: registry.example/app:1.0.0 # x-release-version
```

```markdown
Current release: 1.0.0 <!-- x-release-version -->
```

```sh
VERSION="1.0.0" # x-release-version
```

```ts
export const VERSION = "1.0.0"; // x-release-version
```

The release workflow runs `--write` with `--paths-output` pointing at a
temporary paths file, then stages every path it lists with the patched
manifests:

```sh
node .github/scripts/version-files.cjs --write --version 1.2.3 --paths-output "$RUNNER_TEMP/version-files.txt"
if [ -s "$RUNNER_TEMP/version-files.txt" ]; then
  while IFS= read -r f; do git add -- "$f"; done < "$RUNNER_TEMP/version-files.txt"
fi
```

`--check` never writes and lists each stale `file:line` as `old -> new`
with exit 1, for CI:

```sh
node .github/scripts/version-files.cjs --check --version 1.2.3
```

Both modes default to the current directory as root and
`.github/version-files` as the list; `--root <dir>` and `--list <path>`
override them. `--paths-output <file>` writes the resolved repo-relative
paths, one per line in list order (empty when the list is missing). A
missing list prints a notice and exits 0.

## Workflow token

The release uses the workflow `GITHUB_TOKEN` for the tag push, the release
branch and the PR back to `main`. The caller grants `contents: write` and
`pull-requests: write`; the publish job requests the same. The repository
must allow Actions to create pull requests: Settings -> Actions -> General ->
Workflow permissions -> **Allow GitHub Actions to create and approve pull
requests** on (`can_approve_pull_request_reviews: true`), with the default
workflow permissions left at **Read repository contents and packages
permissions** (`read`). The API equivalent:

```sh
printf '%s' '{"default_workflow_permissions":"read","can_approve_pull_request_reviews":true}' \
  | gh api --method PUT repos/<owner>/<repo>/actions/permissions/workflow --input -
```

The PR is opened by `github-actions[bot]`. Events caused by the workflow token
do not start workflows normally; the PR's `pull_request` runs wait as
approval-required until a maintainer presses **Approve workflows to run**. The
ruleset keeps its approval and required checks and has no bypass; a maintainer
reviews and merges the PR with a merge commit. The old `APP_ID` and
`APP_PRIVATE_KEY` secrets are not used by this workflow and stay in the
repository.
