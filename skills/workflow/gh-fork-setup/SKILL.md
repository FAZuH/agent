---
name: gh-fork-setup
description: >-
  Fork a GitHub repo and wire the local clone: keep the source as `upstream`,
  set your fork as `origin`, and make `origin` the default remote for branch
  tracking and pushes. Accepts a local clone path or a GitHub owner/repo URL.
  Use when asked to fork a repo, add a fork remote, or fix origin/upstream
  defaults after `gh repo fork`.
---

# Fork a repo and wire the remotes

End state checked before this skill reports done:

| Item | Required value |
| --- | --- |
| `upstream` | clone URL of the source repo |
| `origin` | clone URL of your fork |
| `branch.<current>.remote` | `origin` |
| `branch.<current>.merge` | `refs/heads/<current branch>` |
| `remote.pushDefault` | `origin` |

Scope: fork and remote wiring only. Other instructions in the same prompt own
work after these checks pass. Fork, remote, and auth setup are outside
`gh-agent`; raw `gh` is the documented exception here.

## 1. Resolve the source repo

- Local path: verify `git -C <path> rev-parse --is-inside-work-tree`, then read
  the source with `gh repo view --json nameWithOwner -q .nameWithOwner` from
  that directory.
- GitHub URL or `owner/repo`: read it with
  `gh repo view <owner/repo> --json nameWithOwner -q .nameWithOwner`. If there
  is no local clone, clone the source into `~/Projects/<repo>` and work there.
  Stop if that path already exists.

Done when the working directory is a clone and `<owner>/<repo>` is known.

## 2. Fork without gh remote wiring

Get your login from `gh api user --jq .login`. If the source owner equals your
login, stop: GitHub does not fork a repo you own.

Check the fork exists with `gh repo view <your-login>/<repo> --json nameWithOwner`. Create it when missing:

```sh
gh repo fork <owner>/<repo> --remote=false --clone=false
```

`--remote=false` matters. Plain `gh repo fork` already renames `origin` to
`upstream`, adds the fork as `origin`, and sets `upstream` as the default
remote. Doing the wiring here keeps reruns safe.

Done when `gh repo view <your-login>/<repo>` resolves.

## 3. Wire the remotes

Read `git remote -v`. Get clone URLs from:

```sh
gh api repos/<owner>/<repo> --jq .clone_url
gh api repos/<your-login>/<repo> --jq .clone_url
```

- `origin` points at the source and `upstream` is absent: `git remote rename origin upstream`.
- `origin` points at the source and `upstream` exists: `git remote remove origin`.
- No `upstream`: `git remote add upstream <source clone URL>`.
- `upstream` points at the fork: `git remote set-url upstream <source clone URL>`.
- No `origin`: `git remote add origin <fork clone URL>`.

Never run `git remote rename origin upstream` unconditionally. After an
automatic gh fork, `origin` is the fork and that command overwrites `upstream`.

Done when the remote table at the top matches `git remote -v`.

## 4. Set origin as the default

```sh
git fetch origin
git branch --set-upstream-to=origin/$(git branch --show-current) $(git branch --show-current)
git config remote.pushDefault origin
```

When `origin/<branch>` does not exist on the fork, run
`git push -u origin <branch>` first. The push creates the branch and sets
tracking. An unborn branch has no tracking target, so commit before this step.

`remote.pushDefault` is the key here. `push.default` is a separate setting
(`simple`, `current`, `matching`) and stays untouched.

Done when `git branch -vv` shows the current branch tracking `origin` and
`git config --get remote.pushDefault` prints `origin`.

## 5. Verify

Run all three and compare with the table:

```sh
git remote -v
git branch -vv
git config --get remote.pushDefault
```

Report the source, the fork, and the current branch. Report any check that
does not match instead of claiming success.
