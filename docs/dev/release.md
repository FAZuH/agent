# Release

Releases are manual: run the Release workflow (Actions -> Release -> Run
workflow) from `main` and choose the bump (`patch`, `minor` or `major`). A
dispatch from any other ref does nothing. There is no push trigger and no
`release` branch.

The workflow does not build anything. It:

1. runs the repository's CI (`ci.yml`) as a reusable workflow on the same
   commit; a failure stops the release;
2. computes the next `vX.Y.Z` tag and changelog from the commits since the
   last `v*` tag, bumped by the chosen input;
3. commits `CHANGELOG.md` and the version files as
   `chore(release): vX.Y.Z [skip ci]`, tags the commit and pushes only the
   tag;
4. publishes the GitHub Release and the Discord post;
5. pushes a `chore/release-vX.Y.Z` branch and opens a PR back to `main`.

The ruleset rejects direct pushes to `main`, so the release commit reaches
`main` through that PR. Merge it with a merge commit: a squash or rebase
leaves the tagged commit out of `main`'s history, and the next release refuses
to start while the latest tag is not reachable from `main`. The same guard
blocks a second dispatch while the release PR is still open.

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

## ZuBot Jr app token

The release workflow needs a GitHub App token to push the release branch and
open the PR back to `main`: a PR opened with the workflow token does not start
CI, so its required checks would never run. The repository needs both
secrets:

- `APP_ID` - the App ID. ZuBot Jr is `6260445`.
- `APP_PRIVATE_KEY` - the app private key.

```sh
gh secret set APP_ID --body 6260445
gh secret set APP_PRIVATE_KEY < zubot-jr.private-key.pem
```

The app must be installed on the repository with contents and pull requests
write access. The workflow fails when either secret is missing. The release
never pushes `main` directly, so the app needs no ruleset bypass.
