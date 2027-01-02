---
name: gh-deploy
description: >-
  Put a repo on GitHub and set it up the way the other skills expect: leak
  check, first push, labels, and app access. Works on an existing repo too.
  It does not create or manage branch rulesets. Triggers: deploy, publish or
  upload a repo to GitHub, set up a repo.
disable-model-invocation: true
---

# Put a repo on GitHub and set it up

| Asked for | Do |
| --- | --- |
| A new repo on GitHub | all steps |
| An existing repo set up | steps 5 to 6 |

`<repo>` below is `<owner>/<name>`. Commits and pushes in steps 2 to 4 are part
of the job: say what you push, do not ask for each one. This skill does not
create or manage branch rulesets or branch protection.

## 1. Preflight

- `gh auth status` shows the owner's account, `git status` is clean or has a
  commit plan. Git installs and CI see commits only.
- `LICENSE` and `README.md` exist (@readme).
- The user has chosen the visibility and the one-line description. Later they are
  needed only for leak findings, installing the review app, and secrets.

## 2. CI

Some repos run CI only on manual dispatch from a server-side checker, not on
pull requests: `ci-scheduled.yml` is `workflow_dispatch` only (no GitHub cron),
and `./dev.sh ci` runs the same checks locally. PRs have no checks; `gh-agent pr merge`
rejects only checks that exist. If this machine has a skill for syncing shared
workflows, load it: it owns those files. Otherwise add a dispatch-only workflow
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
| Shared status labels such as `ready-for-human`, `in-progress`, `needs-design` | `gh-agent pr merge`, @issue-create, @issue-lifecycle | Run `gh-agent labels sync <repo>` from a `FAZuH/agent` checkout; adds missing ones and updates outdated ones, leaves other labels alone |
| The review app is installed on the repo | reviews, `gh-agent pr merge` | the check below; only the user can install it |
| Merge commits are allowed | `gh-agent pr merge` | `gh repo edit <repo> --enable-merge-commit` |
| `docs/dev/commit-scopes.md` | commits, PR titles | @commit-scopes; without it, no scopes |
| `docs/dev/changelog.md` | @changelog | only for a hand-written changelog |

Commit the new files and push them, or open a PR when `main` is already protected.

The review app is installed when this prints the repo:

```sh
GH_TOKEN="$(zubot-token)" gh api --paginate installation/repositories \
  --jq '.repositories[].full_name' | grep -ix '<repo>'
```

## 6. Hand over and verify

- Compare `rg -oNI 'secrets\.\w+' .github/workflows | sort -u` with
  `gh secret list -R <repo>`. `GITHUB_TOKEN` is always there and never listed. Give the user a `gh secret set <NAME> -R <repo>` for each missing one, with
  what stops working without it. Values never go on the command line
  (@secrets-argv).
- `gh run list -R <repo>`: nothing ran for the first push; the server-side
  checker dispatches CI on a new `main` commit, and a dispatch runs full CI.
- Report the URL, what was set, and what the user still has to do.
