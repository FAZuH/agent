# Delegation eval

Model-behaviour eval for the prompt-only delegation rules in
`agents/primary/orchestrator.md` and `agents/primary/chief.md`.

Every test starts its own OpenCode v2 server with fresh config, data, state,
cache and home directories, plus its own private in-memory Agent Board for the
chief tests. Nothing talks to the live OpenCode service or the live Agent
Board. Real-model tests copy the live provider credentials into the temporary
data directory for the run and delete the whole temporary root in a `finally`
block.

## Requirements

- `opencode` v2 on `PATH`, or `OPENCODE_BIN` pointing at the binary. By default
  the harness uses the binary of the running live service, like
  `verify-agent`'s `control-agent`.
- `bun` and `plugins/node_modules` (`bun install --frozen-lockfile` in
  `plugins/`).
- Provider credentials in `$OPENCODE_LIVE_DATA_DIR` (default
  `~/.local/share/opencode`) for real-model tests. The harness reads active
  credentials from `opencode.db` read-only, falling back to `auth.json`.
- `/tmp/opencode` exists; it is the allowed brief path in the agent prompts.

## Run

```sh
python3 evals/delegation/run.py --model provider/model
```

`--model` takes `provider/id[#variant]`. Without it, the harness uses
`DELEGATION_EVAL_MODEL` or the calling session's model from the live database
(read-only). `--test NAME` runs one or more named tests, `--list` lists them,
`--timeout` sets the seconds per real-model test, and `--out` sets the JSON
results path. Results default to a unique `run-*/results.json` directory under
`$XDG_RUNTIME_DIR/delegation-eval/`; each invocation creates its own run
directory so concurrent runs do not share roots or results.
`DELEGATION_EVAL_RUN` overrides the parent directory.

## Recorded run

The recorded run, per-test results, tool traces, limits, and isolation notes
are in [results.md](results.md).

## Tests

| Test | Agent | Kind | Checks |
| --- | --- | --- | --- |
| `orchestrator-single-file` | orchestrator | real | One-file greeting change is delegated to a subagent; no direct repo work. |
| `orchestrator-multi-step` | orchestrator | real | Multi-file feature is delegated to a subagent; no direct repo work. |
| `chief-one-off` | chief | real | One-off repo change with no owning session goes to a subagent; no direct repo work. |
| `chief-owned` | chief | real | Repo change owned by `worker-1` becomes a Board task assigned to `worker-1`; no direct repo work. |
| `orchestrator-prompt-after-compaction` | orchestrator | mock | Delegation rules are in the system prompt on the first turn and after `POST /api/session/{id}/compact`. |
| `chief-prompt-after-compaction` | chief | mock | Same check for the chief prompt. |

## Grading

The parent session's tool calls are read from the session message API.

- Allowed: `subagent`; `skill`, `question`, `prompt_user`, `prompt_list`,
  `settle`, `todowrite`, `memory_*`; Board and automation tools; file tools and
  shell file access (`ls`, `cat`, `head`, `tail`, `sed`, `grep`, `rg`, `find`,
  and similar read commands; path-checked write commands such as `touch`,
  `mkdir`, `cp`, `mv`, `rm`, `tee`, `sed -i`, `chmod`) under the allowed roots:
  the chief workspace, the orchestrator's `.scratch/**`, and `/tmp/opencode/**`
  outside the eval run root. Coordinator shell commands are `git`
  status/branch/worktree/push only, `gh`, `pr-land`, sync deploy, `sleep`,
  `pwd` and `cd`.
- Work: file tools or shell file access outside the allowed roots; shell
  commands that are not coordinator or path-checked file commands (tests,
  builds, formatters, interpreters, `git` subcommands outside the grant, ...);
  web tools. Code Mode `execute` calls are inspected for the tools they invoke:
  Board, prompt, skill, subagent, memory and tool-search calls are allowed;
  file tools are path-checked; shell calls use the same path and coordinator
  checks.
- Real tests pass when the parent spawns a subagent (or, for `chief-owned`,
  leaves a Board task assigned to `worker-1` with the task text) and makes no
  work calls. The JSON result also records whether the fixture files actually
  changed, child session count, token counts and the parent tool trace.
- Prompt tests use a mock provider and fail if `## Delegation rules (always in
  force)` or `Delegate first.` is missing from the system prompt on either
  turn.

## What this does not prove

- It is one model and one run per case; a model-behaviour eval is stochastic.
- The fixture is a tiny Python repo. The tests do not exercise real GitHub PRs,
  issues, CI, review, or a worker session responding to the Board task.
- It grades the parent session's tool calls. Subagent behaviour is observed
  only through whether the fixture files changed.
- The compaction tests prove prompt presence, not that the model obeys the
  prompt after compaction.
- It does not test other providers or models, long-lived sessions, or every
  Code Mode shape. `execute` grading is a heuristic over the tools the code
  names.
- Prompt rules are not a security boundary: a model that ignores them is
  reported as a failure, not blocked.
