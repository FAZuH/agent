# Checker

Scoped, reusable reviewer/verifier sessions (`plugins/checker/`). `check_pr`
creates a fresh child `review` session of the calling lead per PR (reused on
later rounds), runs one round, parses the verdict, and posts it as the bot
reviewer when the PR head has not moved.

## Driving it with control-agent

The proof uses the offline fake provider, a private server and one real bot
review on a disposable draft PR (closed and branch-deleted afterward); it never
uses a real model or the live service:

```sh
plugins/checker/test/sandbox-proof.sh
```

It runs `test/sandbox-e2e.ts` and writes `sandbox-e2e.json` under the output
directory (default `/tmp/opencode/checker-sandbox`). The proof checks the
reviewer child's `parentID` and listing under the lead, its prompt (scope
brief and PR data) and verdict, background-result delivery to the lead, the
posted review author (`zubot-jr[bot]`), reviewer-session reuse on a second
round, and reviewer child + worktree removal after close/sweep. Unit tests and
typecheck:

```sh
bun test plugins/checker
(cd plugins && bun run typecheck)
```

`check_pr` lives in the lead session's plugin instance and needs a real model
only for a live review; the unit suite and sandbox proof use the fake provider.

## Gotchas

- The sandbox proof needs `bun`, `jq`, `gh`, `git`, `zubot-token`,
  `plugins/node_modules` and `CHECKER_E2E_REPO=<owner>/<repo>` pointing at a
  disposable test repository; it creates a disposable draft PR there.
- A reviewer child inherits the lead session's location; `check_pr` fails as
  `session-failed` if the created/existing reviewer session is outside the
  project directory.
