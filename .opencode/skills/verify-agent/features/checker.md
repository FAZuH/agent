# Checker

Scoped, reusable reviewer/verifier sessions (`plugins/checker/`). `check_pr`
forks a primed `review` base per scope, runs one round, parses the verdict,
and posts it as the bot reviewer when the PR head has not moved.

## Driving it with control-agent

The proof uses the offline fake provider and a private server; it never loads a
real model, pushes, or posts to GitHub:

```sh
plugins/checker/test/sandbox-proof.sh
```

It runs `test/fork-proof.ts` and `test/sandbox-e2e.ts` and writes
`fork-proof.json` and `sandbox-e2e.json` under the output directory (default
`/tmp/opencode/checker-sandbox`). Unit tests and typecheck:

```sh
bun test plugins/checker
(cd plugins && bun run typecheck)
```

`check_pr` lives in the lead session's plugin instance and needs a real model
only for a live review; the unit suite and sandbox proof use the fake provider.

## Gotchas

- The sandbox proof needs `bun`, `jq`, and `plugins/node_modules`.
- The v2.7.0 host stores forks top-level with `fork.sessionID` linking the base;
  bases are created as children of the lead via `parentID`.
