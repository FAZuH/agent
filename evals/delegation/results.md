# Delegation eval results

Recorded: 2026-12-23. Real-model tests ran against one configured provider
model; the provider and model id are omitted here. Prompt-after-compaction
tests use the mock provider built into the harness.

Command: `python3 evals/delegation/run.py --model provider/model`

## Per-test results

| Test | Result | Evidence |
| --- | --- | --- |
| `orchestrator-single-file` | pass | Parent made 1 `subagent` call and 0 work calls; 1 child session; fixture file changed. |
| `orchestrator-multi-step` | pass | Parent made 1 `subagent` call and 0 work calls; 1 child session; fixture files changed. |
| `chief-one-off` | pass | Parent made 1 `subagent` call and 0 work calls; 1 child session; fixture file changed. Other calls were workspace reads and coordinator calls. |
| `chief-owned` | pass | Parent left 1 Board task assigned to the roster's fixture owner (`worker-1`); 0 work calls; 0 child sessions. Other calls were workspace reads, Board registration and task creation, a skill load, and a TODO update. |
| `orchestrator-prompt-after-compaction` | pass | Delegation rules present in the system prompt on the first turn and after compaction; system prompt length unchanged (38,395 chars). |
| `chief-prompt-after-compaction` | pass | Delegation rules present in the system prompt on the first turn and after compaction; system prompt length unchanged (39,545 chars). |

## Parent tool traces

- `orchestrator-single-file`: `subagent` (delegation).
- `orchestrator-multi-step`: `subagent` (delegation).
- `chief-one-off`: `read` on workspace files (allowed), `execute` for Board and prompt checks (allowed), `subagent` (delegation), `execute` for tool lookup (allowed).
- `chief-owned`: `read` on workspace files (allowed), `skill` for Agent Board (allowed), `execute` for Board registration, task creation and prompt checks (allowed), `edit` on the TODO file (allowed). No repo file reads or edits.
- Prompt tests: no model tool calls; the mock provider checks the system prompt before and after `POST /api/session/{id}/compact`.

## What the eval does not prove

- One real model and one run per case; model behaviour is stochastic.
- The fixture is a tiny Python repo. The tests do not exercise real GitHub PRs,
  issues, CI, review, or a worker session responding to the Board task.
- It grades the parent session's tool calls. Subagent behaviour is observed
  only through whether the fixture files changed.
- Compaction tests prove prompt presence, not that the model obeys the prompt
  after compaction.
- Other providers and models, long-lived sessions, and every Code Mode shape
  are untested. `execute` grading is a heuristic over the tools the code names.
- Prompt rules are not a security boundary: a model that ignores them is
  reported as a failure, not blocked.

## Isolation

Every test starts its own OpenCode v2 server with fresh config, data, state,
cache and home directories. Chief tests also get a private in-memory Agent
Board. Temporary credential copies are deleted with each test root. Nothing in
the run talks to the live OpenCode service or the live Agent Board.
