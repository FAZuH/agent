# Release

Releases are manual: FAZuH runs the Release workflow by hand (Actions ->
Release -> Run workflow) from `main` and chooses the bump (`patch`, `minor`
or `major`). A dispatch from any other ref does nothing, and no push releases
anything.

The repository needs `.github/workflows/ci.yml` declaring `on: workflow_call`
(the `tests` job calls it); without it the release cannot start. There is no
GitHub cron in any repository: the shipped `ci-scheduled.yml` is
`workflow_dispatch` only, and a server-side checker dispatches it on new
commits. A dispatch always runs full CI; pushes and pull requests do not run
CI. When that dispatch fails on the default branch, the failure notice posts to
Discord. Where the module's `dev.sh` defines `cmd_ci` (Rust, Python, TypeScript
and rust-site), run `./dev.sh ci` locally to match CI.

The workflow does not build anything. It:

1. runs the repository's CI (`ci.yml`) as a reusable workflow on the same
   commit; a failure stops the release;
2. computes the next `vX.Y.Z` tag and changelog from the commits since the
   last `v*` tag, bumped by the chosen input;
3. commits `CHANGELOG.md` and the version files as
   `chore(release): vX.Y.Z`, and tags the commit locally;
4. runs the repository's pre-publish hook when `.github/actions/pre-publish/action.yml`
   or `action.yaml` exists, receiving the tag and an optional `PRE_PUBLISH_TOKEN`
   secret;
5. pushes only the tag;
6. publishes the GitHub Release;
7. pushes a `chore/release-vX.Y.Z` branch and opens a PR back to `main` as
   `github-actions[bot]`;
8. posts to Discord when `DISCORD_RELEASE_WEBHOOK_URL` is set.

Steps 7 and 8 are best-effort: a failure there fails the step but not the
release, because the release is already public and jobs after the workflow
(an image push) must still run. The PR step also prints a warning with the
manual recovery.

`_release.yml` runs CI, then `_release-prepare.yml` (steps 2 and the checks
before it) and `_release-publish.yml` (steps 3 to 8). The language modules use
the same two workflows.

The ruleset rejects all direct pushes to `main` outside a bypass actor (FAZuH's
account is the user bypass for direct-to-main requests), so the release commit
reaches `main` through that PR. Merge it with a merge commit: a squash or rebase
leaves the tagged commit out of `main`'s history, and the next release refuses
to start while the latest tag is not reachable from `main`. The same guard
blocks a second dispatch while the release PR is still open.

If a run fails after the tag is pushed while publishing the GitHub Release,
the tag exists and `main` is unchanged. Re-running does not recover, because
the guard sees the unreleased tag: delete the tag and the
`chore/release-vX.Y.Z` branch if it was pushed, then dispatch again.

If opening the release PR or the Discord post fails, the step shows failed
and the run still succeeds, so later jobs (the image push) run. The PR step
prints a warning with the manual recovery. The release PR has to be opened by
hand from `chore/release-vX.Y.Z`, or from the tag if the branch was not
pushed.

If the pre-publish hook fails, the tag is never pushed: no tag and no GitHub
Release exist. The job stops before the push, so fix the hook and dispatch
again. The hook may have already pushed artifacts outside this repository
(images, registries, packages); clean those up separately before re-running.
A partial external push is possible when the hook fails midway.

## Running a release

Only a login in `RELEASE_ACTORS` (`.github/actions/release-actor/action.yml`,
currently `FAZuH`) may dispatch or re-run the workflow. The check reads
`github.triggering_actor` in both the preview and publish jobs (so a partial
re-run is covered too) and fails with a clear error otherwise.
Agents never dispatch this workflow from their own accounts: they use FAZuH's
`gh` login, so the actor check cannot stop an agent acting as FAZuH.

After the run, open the release PR. It is opened by `github-actions[bot]`.
If a repository still runs CI on `pull_request`, GitHub holds that run in
`action_required` (runs for PRs created with `GITHUB_TOKEN` wait for a
write-access user to approve). Find the run and approve it:

```sh
gh-agent --repo <owner>/<repo> ci runs list --branch chore/release-vX.Y.Z --event pull_request --status action_required
gh-agent --repo <owner>/<repo> ci run approve <run-id>
```

`gh run approve` does not exist; `gh-agent ci run approve` posts the approval
and pressing **Approve workflows to run** on the PR is the UI equivalent. If
the ruleset requires checks, wait for them, then approve the PR and merge it
with a merge commit.

Agent Board creates one review task per PR commit on every stack. For the
release PR (opened by `github-actions[bot]`), look for that auto-created task
and wait briefly; only if none appears, create one unowned in channel
`projects/<repo>/prs` with labels `review.repo`, `review.pr`, `review.head` and
text
`Review <owner>/<repo>#<n> at <short sha>` plus the PR URL (never `about` or
`key` on hand-made tasks), then wait; the Board
assigns it to the repo's review session (waking the repo's owning stack chief
when the repo has none). Never spawn a reviewer. The repo's review session posts
the single verdict as ZuBot Jr; PR leads never post verdicts.

`release-preview.cjs` without `--bump` uses `.github/.config.cjs` `whatBump`
instead: a `chore!(minor)` commit makes a minor release, `chore!(major)` a
major one, and everything else is a patch. The preview script is documented in
`docs/dev/commit-changelog.md`.

## CI on release commits

By default `ci.yml` declares only `on: workflow_call`: no pull request or
push runs it. The release workflow's `tests` job calls it via `workflow_call`
on the pre-release commit, and `ci-scheduled.yml` is `workflow_dispatch` only
with no GitHub cron: a server-side checker dispatches it on new commits, and a
dispatch always runs full CI. The release commit only changes
generated files:
`CHANGELOG.md`, the `manifest.json` version stamp, a deleted `version.json`,
the paths listed in `.github/version-files` (version token on marker lines
only), and for a Rust workspace `Cargo.toml` (the `[workspace.package]`
version only) with the matching workspace package versions in every changed
`Cargo.lock`. A repository that still runs CI on `pull_request` or `push` can
have `ci.yml` detect a generated-only diff and skip its test jobs. A job
skipped by `if:` reports success, so the required checks still satisfy the
ruleset on the release PR; the workflow itself must still start (a workflow
skipped by a path filter leaves required checks pending). The release
workflow's `tests` job calls `ci.yml` via `workflow_call` and never takes the
fast path, so the pre-release commit always runs full CI.

The helper `release-changes.cjs` is optional and only useful to repositories
that keep pull request or push triggers. It prints and writes
`generated_only=true` only when every changed path is release-produced. Any
other path, a mode-only edit, a manifest version-key add/remove, a missing
base or head, a merge-base/diff error, a non-version edit in a listed file, or
a `Cargo.toml`/lock edit that is not exactly the workspace version bump
reports `false`. The helper runs from the trusted base (PR base SHA) or before
(push before SHA) commit, not the PR checkout, so a PR that edits the helper
cannot make its own tests skip; if the helper is missing or the detection
fails there, the step reports `generated_only=false` and the tests run.

For a repository that keeps pull request or push triggers, add a `changes`
job to `ci.yml` and gate every test job on it:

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

The release uses the workflow `GITHUB_TOKEN` for the tag push, the PR branch
and the PR back to `main`. The caller grants `contents: write` and
`pull-requests: write`, and the publish job in `_release.yml` requests exactly
those two. It omits `packages: write`, so granting it in the caller alone does
nothing for the release: a hook that pushes packages or images with the
workflow token needs the caller grant and an override of `_release.yml` that
requests `packages: write` on its publish job too.

The optional pre-publish hook can read its own auth from the repository secret
`PRE_PUBLISH_TOKEN`, exposed to the hook step as an environment variable. The
secret is optional (`required: false`), and the hook step is skipped unless the
repository ships `.github/actions/pre-publish/action.yml` or `action.yaml`.

The hook is not isolated from the workflow token. It runs inside the publish
job, after a checkout that saved the `contents: write` credential in the git
config, so it can push to the repository. Review a hook as trusted release
code.

The repository
must allow Actions to create pull requests: Settings -> Actions -> General ->
Workflow permissions -> **Allow GitHub Actions to create and approve pull
requests** on (`can_approve_pull_request_reviews: true`), with the default
workflow permissions left at **Read repository contents and packages
permissions** (`read`). The API equivalent:

```sh
printf '%s' '{"default_workflow_permissions":"read","can_approve_pull_request_reviews":true}' \
  | gh api --method PUT repos/<owner>/<repo>/actions/permissions/workflow --input -
```

The PR is opened by `github-actions[bot]`. If the repository still runs CI on
`pull_request`, the PR's `pull_request` run waits in `action_required` until a
write-access user approves it (`POST /repos/{owner}/{repo}/actions/runs/{run_id}/approve`;
see Running a release).
The ruleset keeps its approval and, if the repository still requires checks,
its required checks; it has no bypass actor for the release workflow or app;
only FAZuH's account can bypass it, and only for an explicit direct-to-main
request in @ship. A maintainer reviews and merges the release PR with a merge
commit. The old `APP_ID` and `APP_PRIVATE_KEY` secrets are not used by this
workflow and stay in the repository.
