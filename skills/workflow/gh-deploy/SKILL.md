---
name: gh-deploy
description: >-
  Put a repo on GitHub and set it up the way the other skills expect: leak
  check, first push, labels, app access, and a rule that lets only reviewed
  PRs into `main` (status checks only where PRs run them). Works on an existing
  repo too, whole or only the rule. Triggers: deploy, publish or upload a repo
  to GitHub, set up a repo, protect main, enforce reviews.
disable-model-invocation: true
---

# Put a repo on GitHub and set it up

| Asked for | Do |
| --- | --- |
| A new repo on GitHub | all steps |
| An existing repo set up | steps 5 to 7 |
| Only the review rule | step 6 |

`<repo>` below is `<owner>/<name>`. Commits and pushes in steps 2 to 4 are part
of the job: say what you push, do not ask for each one.

## 1. Preflight

- `gh auth status` shows the owner's account, `git status` is clean or has a
  commit plan. Git installs and CI see commits only.
- `LICENSE` and `README.md` exist (@readme).
- The user has chosen the visibility and the one-line description. Later they are
  needed only for leak findings, installing the review app, and secrets.

## 2. CI

Some repos run CI on a schedule, not on pull requests:
`ci-scheduled.yml` calls `ci.yml` hourly on `main` when there is a new commit,
and `./dev.sh ci` runs the same checks locally. PRs have no checks; `pr-land`
rejects only checks that exist. If this machine has a skill for syncing shared
workflows, load it: it owns those files. Otherwise add a scheduled workflow
whose steps match the repo's local CI command.

Done when every `uses: ./` in `.github/workflows` points to a file that exists
and accepts every `with:` key it is sent. GitHub checks both before any job
starts, also for skipped jobs. A mistake gives `startup_failure` with no log.

## 3. Leak check

Before anything is public, spawn the `pii-check` subagent on the tracked files
and the history. It must pass, or the user accepts each finding.

## 4. First push

```sh
gh repo view <repo> --json name,visibility    # an interrupted create can leave it half done
git commit --allow-empty -m "chore: initial publish [no ci]"
gh repo create <repo> --<public|private> --description "<text>" --source . --remote origin
git push -u origin main
```

- `[no ci]` stops every workflow from firing on the import.
- The repo exists already: `git remote add origin <url>` instead of creating it.
- The repo releases from a `release` branch: create it from `main` and push it
  after `main`. Later releases merge `main` into it by hand.
- The repo publishes packages: [references/publishing.md](references/publishing.md).

## 5. What the other skills expect

| Expected | By | Set it with |
| --- | --- | --- |
| Shared status labels such as `ready-for-human`, `in-progress`, `needs-design` | `pr-land`, @issue-create, @issue-lifecycle | Run `scripts/status-labels sync <repo>` from a `FAZuH/agent` checkout; adds missing ones and updates outdated ones, leaves other labels alone |
| The review app is installed on the repo | reviews, `pr-land` | the check below; only the user can install it |
| Merge commits are allowed | `pr-land` | `gh repo edit <repo> --enable-merge-commit` |
| `docs/dev/commit-scopes.md` | commits, PR titles | @commit-scopes; without it, no scopes |
| `docs/dev/changelog.md` | @changelog | only for a hand-written changelog |

Commit the new files and push them, or open a PR when `main` is already protected.

The review app is installed when this prints the repo:

```sh
GH_TOKEN="$(zubot-token)" gh api --paginate installation/repositories \
  --jq '.repositories[].full_name' | grep -ix '<repo>'
```

## 6. Protect `main`

[`scripts/protect-main`](scripts/protect-main) makes GitHub refuse a merge
without an approval of the latest code, and direct pushes outside a ruleset
bypass. An approval by the review app counts. Do this last: from here on every
change follows the PR flow, except a FAZuH direct-to-main request in @ship
(`direct`, "push to main", "no PR").

1. **The review app is installed.** Run the check in step 5. No output: stop and
   ask the user to install it. Nobody can approve their own PR, so without the app
   no PR of the owner could merge.
2. Look first. This writes nothing, and shows the rule in place and the checks of
   the last PRs:

   ```sh
   scripts/protect-main <repo> --dry-run
   ```

3. Choose the checks to require: those that ran on **every** PR. Under
   scheduled-only CI no PR checks run, so require none. One that is skipped by a
   path filter would block each PR it skips, forever. A new repo has no PR yet:
   apply the rule without checks, and again after the first PR only if the repo
   runs PR checks.
4. **Does a workflow push to `main`**, such as a release that commits the
   changelog? `rg -n 'git push' .github/workflows`, then see whose token it uses:
   - A GitHub App's (`create-github-app-token`): add `--bypass-app <app id>`. The
     id is on the app's settings page; ZuBot Jr's is `6260445`. `pr-land` still
     asks for the review.
   - `GITHUB_TOKEN` or a personal token: stop. GitHub cannot let the first skip
     the rule; a token acting as FAZuH inherits FAZuH's user bypass, so that
     workflow could skip the rule too. Move the push to an app token first, or
     leave the repo without the rule and say so.
   FAZuH's account is a User bypass actor so an explicit direct-to-main request
   in @ship can push; the apply command below adds it with `--bypass-user FAZuH`.
   ZuBot Jr and other non-admin tokens cannot bypass.
5. Apply. The flags are the whole rule: a second run replaces the first, so repeat
   the checks and every bypass you want to keep.

   ```sh
   scripts/protect-main <repo> --bypass-user FAZuH
   ```
   Add `--check <name>` only for a check the repo runs on every PR; a check that
   never runs blocks every PR forever. Add `--bypass-app <app id>` when a
   workflow pushes with an app token.

Exit 3 means GitHub enforces no rules on this repo: a private one on a free plan.
Tell the user that `pr-land` is then the only gate for PRs; a FAZuH `direct`
request still goes through @ship.

Done when the script prints the rules GitHub applies, and the next PR shows
`REVIEW_REQUIRED`:

```sh
gh pr view <pr> -R <repo> --json reviewDecision,mergeStateStatus
```

**Undo**, when the rule blocks something it should not. The script prints the id:

```sh
gh api --method DELETE repos/<repo>/rulesets/<id>
```

## 7. Hand over and verify

- Compare `rg -oNI 'secrets\.\w+' .github/workflows | sort -u` with
  `gh secret list -R <repo>`. `GITHUB_TOKEN` is always there and never listed. Give the user a `gh secret set <NAME> -R <repo>` for each missing one, with
  what stops working without it. Values never go on the command line
  (@secrets-argv).
- `gh run list -R <repo>`: nothing ran for the first push; scheduled CI waits
  for its schedule and runs only when `main` has a new commit.
- Report the URL, what was set, and what the user still has to do.
