# Release

Releases are manual: FAZuH runs the Release workflow by hand (Actions ->
Release -> Run workflow) from `main` and chooses the bump (`patch`, `minor`
or `major`). A dispatch from any other ref does nothing. There is no push
trigger and no `release` branch.

The repository needs `.github/workflows/ci.yml` declaring `on: workflow_call`
(the `tests` job calls it); without it the release cannot start.

The workflow does not build anything. It:

1. runs the repository's CI (`ci.yml`) as a reusable workflow on the same
   commit; a failure stops the release;
2. computes the next `vX.Y.Z` tag and changelog from the commits since the
   last `v*` tag, bumped by the chosen input;
3. commits `CHANGELOG.md` and the version files as
   `chore(release): vX.Y.Z`, and tags the commit locally;
4. runs the repository's pre-publish hook when `.github/actions/pre-publish/action.yml`
   exists, receiving the tag and an optional `PRE_PUBLISH_TOKEN` secret;
5. pushes only the tag;
6. publishes the GitHub Release;
7. pushes a `chore/release-vX.Y.Z` branch and opens a PR back to `main` as
   `github-actions[bot]`;
8. posts to Discord when `DISCORD_RELEASE_WEBHOOK_URL` is set.

The ruleset rejects direct pushes to `main`, so the release commit reaches
`main` through that PR. Merge it with a merge commit: a squash or rebase
leaves the tagged commit out of `main`'s history, and the next release refuses
to start while the latest tag is not reachable from `main`. The same guard
blocks a second dispatch while the release PR is still open.

If a run fails after the tag is pushed (for example publishing the GitHub
Release or opening the PR), the tag exists and `main` is unchanged. Re-running
does not recover, because the guard sees the unreleased tag: delete the tag
and the `chore/release-vX.Y.Z` branch if it was pushed, then dispatch again.

If the pre-publish hook fails, the tag is never pushed: no tag and no GitHub
Release exist. The job stops before the push, so fix the hook and dispatch
again. The hook may have already pushed artifacts outside this repository
(images, registries, packages); clean those up separately before re-running.
A partial external push is possible when the hook fails midway.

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

## CI on release commits

The release commit only changes generated files: `CHANGELOG.md`, the
`manifest.json` version stamp, a deleted `version.json`, the paths listed in
`.github/version-files` (version token on marker lines only), and for a Rust
workspace `Cargo.toml` (the `[workspace.package]` version only) with the
matching workspace package versions in every changed `Cargo.lock`. To avoid
running the full CI three times per release (the release workflow's `tests`
job on pre-release `main`, the release PR, and the push to `main` after the
merge), the repository's `ci.yml` can detect a generated-only diff and skip
its test jobs. A job skipped by `if:` reports success, so the required
checks still satisfy the ruleset on the release PR; the workflow itself must
still start (a workflow skipped by a path filter leaves required checks
pending). The release workflow's `tests` job calls `ci.yml` via `workflow_call`
and never takes the fast path, so the pre-release commit always runs full CI.

The helper `release-changes.cjs` prints and writes `generated_only=true` only
when every changed path is release-produced. Any other path, a mode-only edit,
a manifest version-key add/remove, a missing base or head, a merge-base/diff
error, a non-version edit in a listed file, or a `Cargo.toml`/lock edit that is
not exactly the workspace version bump reports `false`. The helper runs
from the trusted base (PR base SHA) or before (push before SHA) commit, not the
PR checkout, so a PR that edits the helper cannot make its own tests skip; if
the helper is missing or the detection fails there, the step reports
`generated_only=false` and the tests run.

Add a `changes` job to `ci.yml` and gate every test job on it:

```yaml
jobs:
  changes:
    name: Detect Release Changes
    runs-on: ubuntu-latest
    permissions:
      contents: read
    outputs:
      generated_only: ${{ steps.detect.outputs.generated_only }}
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - id: detect
        env:
          EVENT: ${{ github.event_name }}
          BASE_PR: ${{ github.event.pull_request.base.sha }}
          BEFORE: ${{ github.event.before }}
          HEAD: ${{ github.sha }}
        run: |
          if [ "$EVENT" != "pull_request" ] && [ "$EVENT" != "push" ]; then
            echo "generated_only=false" >> "$GITHUB_OUTPUT"
            echo "event $EVENT: running full CI"
            exit 0
          fi
          if [ "$EVENT" = "pull_request" ]; then
            BASE="$BASE_PR"
          else
            BASE="$BEFORE"
          fi
          trusted="$(mktemp -d)"
          if [ -z "$BASE" ] || ! git cat-file -e "${BASE}^{commit}" 2>/dev/null \
            || ! git show "$BASE:.github/scripts/release-changes.cjs" > "$trusted/release-changes.cjs" 2>/dev/null \
            || ! git show "$BASE:.github/scripts/version-files.cjs" > "$trusted/version-files.cjs" 2>/dev/null; then
            echo "generated_only=false" >> "$GITHUB_OUTPUT"
            echo "trusted helper not available at $BASE: running full CI"
            exit 0
          fi
          detect() {
            if [ "$EVENT" = "pull_request" ]; then
              node "$trusted/release-changes.cjs" --root "$GITHUB_WORKSPACE" --base "$BASE" --head "$HEAD" --github-output "$GITHUB_OUTPUT"
            else
              node "$trusted/release-changes.cjs" --root "$GITHUB_WORKSPACE" --base "$BASE" --head "$HEAD" --direct --github-output "$GITHUB_OUTPUT"
            fi
          }
          if ! detect; then
            echo "generated_only=false" >> "$GITHUB_OUTPUT"
            echo "release-changes failed: running full CI"
            exit 0
          fi

  # each test job keeps its required name and gains:
  plugin-tests:
    needs: changes
    if: ${{ always() && (needs.changes.result != 'success' || needs.changes.outputs.generated_only != 'true') }}
```

The PR diff uses `merge-base(base, head)..head`; the push diff uses
`--direct` (`before..head`), so a non-fast-forward push compares the old and
new trees as they are. The fail-closed `always()` condition runs the tests
whenever the `changes` job failed, was skipped, or did not report
`generated_only=true`; a generated-only diff skips the job and reports success
for its required context.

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
`pull-requests: write`; the publish job requests the same. `packages: write`
is not requested there and not forced on callers: a repository that publishes
a package or image opts into it in its own caller or override workflow, so
ordinary consumers keep the minimum token.

The optional pre-publish hook reads its own auth from the repository secret
`PRE_PUBLISH_TOKEN`, exposed to the hook step as an environment variable. The
secret is optional (`required: false`) so repositories without a hook need not
define it, and the hook step is skipped unless the repository ships
`.github/actions/pre-publish/action.yml`. The workflow token keeps only
`contents: write` and `pull-requests: write`; hook credentials stay under the
repository's control and are not implied by the workflow token. The repository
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
