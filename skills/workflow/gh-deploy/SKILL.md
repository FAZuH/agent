---
name: gh-deploy
description: >-
  Put a repo on GitHub and set it up the way the other skills expect: leak
  check, first push, labels, app access, and a rule that lets only reviewed,
  green PRs into `main`. Works on an existing repo too, whole or only the rule.
  Triggers: deploy, publish or upload a repo to GitHub, set up a repo, protect
  main, enforce reviews.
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
- The user has chosen the visibility and the one-line description. This and the
  secrets in step 7 are the only two things to ask.

## 2. CI

`pr-land` waits for checks and step 6 can require them, so the repo needs at
least one workflow on `pull_request`. If this machine has a skill for syncing
shared workflows, load it: it owns those files. Otherwise write the smallest
workflow that builds and tests.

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
gh repo create <repo> --public --description "<text>" --source . --remote origin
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
| Labels such as `ready-for-human`, `in-progress`, `needs-design` | `pr-land`, @issue-create, @issue-lifecycle | `gh label clone FAZuH/agent -R <repo>`; adds missing ones, changes none |
| The review app is installed on the repo | reviews, `pr-land` | the check below; installing is the user's step |
| Merge commits are allowed | `pr-land` | `gh repo edit <repo> --enable-merge-commit` |
| `docs/dev/commit-scopes.md` | commits, PR titles | @commit-scopes; without it, no scopes |
| `docs/dev/changelog.md` | @changelog | only for a hand-written changelog |

```sh
GH_TOKEN="$(zubot-token)" gh api --paginate installation/repositories \
  --jq '.repositories[].full_name' | grep -ix '<repo>'
```

## 6. Protect `main`

[`scripts/protect-main`](scripts/protect-main) makes GitHub refuse a merge
without an approval of the latest code, and any direct push. An approval by the
review app counts. Do this last: from here on every change needs a PR.

1. Look first. This writes nothing and lists the checks of the last PRs:

   ```sh
   scripts/protect-main <repo> --dry-run
   ```

2. Choose the checks to require: those that ran on **every** PR. One that is
   skipped by a path filter would block each PR it skips, forever. A new repo has
   no PR yet: apply the rule without checks, and again after the first PR.
3. Does a workflow push to `main`, such as a release that commits the changelog?
   `rg -n 'git push' .github/workflows`. If so, let the app it pushes as skip the
   rule, or the release breaks: `--bypass-app <app id>`. `pr-land` still asks for
   the review, and the owner's own `gh` still cannot go around it.
4. Apply. The flags are the whole rule, so a second run replaces the first:

   ```sh
   scripts/protect-main <repo> --check "Tests" --check "Lint"
   ```

Exit 3 means GitHub enforces no rules on this repo: a private one on a free plan.
Tell the user that `pr-land` is then the only gate.

Done when the script prints the rules GitHub applies, and the next PR shows
`REVIEW_REQUIRED`:

```sh
gh pr view <pr> -R <repo> --json reviewDecision,mergeStateStatus
```

## 7. Hand over and verify

- Compare `rg -no 'secrets\.\w+' .github/workflows` with `gh secret list -R <repo>`.
  Give the user a `gh secret set <NAME> -R <repo>` for each missing one, with
  what stops working without it. Values never go on the command line
  (@secrets-argv).
- `gh run list -R <repo>`: nothing ran for the first push.
- Report the URL, what was set, and what the user still has to do.
