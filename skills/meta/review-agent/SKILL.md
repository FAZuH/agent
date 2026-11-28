---
name: review-agent
description: >-
  Review a diff, file, or agent definition on Standards, Spec, and
  Publication, then hand off the fixes. Runs in the read-only `review`
  subagent. Triggers: review since X, review this branch, PR, agent, or
  workflow.
---

# review-agent

The review **method**. The `review` subagent is the **permission scope** it runs
inside: read, glob, grep, `git`, `gh`, subagents, and one write to the OS temp
directory. Method changes often, permissions
almost never.

`review` subagent: you already have the scope. Run the procedure
below on the target from your prompt. Orchestrator or main
session: spawn the `review` subagent with the target. Never review
there yourself; the scope is the point.

## Targets

| Target | Pinned by | Spec source |
|---|---|---|
| Diff | a fixed point (commit, branch, tag, merge-base). Ask if none was given. | issue refs in the commit log, a user-supplied path, a PRD or spec under `docs/` or `.scratch/` |
| One file | the path | the file's own docs plus the siblings it has to agree with |
| An agent definition | the path | its `description` against what the body is actually asked to do |

Ask for the target when the request names none. "Review everything" is no
target.

## Before spawning anything

- Resolve the fixed point and capture `git diff <fixed-point>...HEAD` and `git log <fixed-point>..HEAD --oneline`. Non-empty diff is a precondition.
- Fixed point inside an in-progress merge or rebase conflict: stop. @resolving-merge-conflicts owns it; review is for resolved diffs.
- Name the standards sources (`CODING_STANDARDS.md`, `CONTRIBUTING.md`, `AGENTS.md`) plus the @code-review smell baseline. Surgical-change discipline is a useful second lens: no overcomplication, surface the assumptions.
- Name the spec source, or state that there is none. `docs/agents/issue-tracker.md` missing is not a blocker; the Spec axis reports "no spec available" instead.

## The axes

Spawn the Standards and Spec sub-agents in parallel, using the built-in
`general` type for each (@code-review says `general-purpose`, which does not
exist in this config). Aggregate under `## Standards` and `## Spec`, side by
side, plus `## Publication` when that axis applies. Never merge or rerank
across axes, and never edit the target.

Then over the same target:

- @antislop for UI or copy, @antislop-code for code comments. Report only the
  rules they break.

## The publication axis

Applies when the target can leave the device: a commit range, PR body, doc,
issue, agent definition, or report. Skip it only for a private code-only diff;
say so.

Spawn a third `general` sub-agent with the artifact and @report-hygiene. Give it
no session context. It returns two lists: comprehension gaps and provenance
hits. Aggregate under `## Publication`.

## When the target is an agent definition

The axes still apply, with these as the Standards checklist:

- Frontmatter parses, and every key is one the harness knows.
- The `description` says *when to route*, not what the agent is. Routing text is
  the only part the orchestrator reads before choosing.
- The permission scope covers every tool the body calls, and nothing it does
  not. A grant nobody uses is a liability; a call nobody granted is a wall.
- Every skill and agent it references resolves to something installed.
- `docs/agents.md` describes what it can actually do today.
- `mode: subagent` is set if it is meant to be delegated to.

## Rules

- A finding is reliable about the defect, not about the fix. Falsify a proposed fix against the tool's real semantics (`--exclude` gates transfer as well as deletion) before handing it off as the fix.
- An integration that fails open needs positive evidence that it engaged: its own stat or log line, named in the acceptance criteria. A 200 and a green healthcheck prove nothing; the fail-open path returns them too.
- Do only what you were told. No sidetracking: findings go in the report, not in
  the working tree.
- Never edit or commit. If you spot a bug, describe it precisely; someone else
  fixes it.
- The handoff document is the one file you write.

## Handoff (end of turn)

At end of turn (EOT), hand the fixes to the next agent:

- Invoke the @handoff skill and write its document to the OS temp directory,
  never into the repo.
- If the `handoff` skill is unavailable, write the document yourself with the
  same shape. Deliver the report as your final in-session message; never use
  `branch_report` for it: in a session tree under a fork, that tool resolves
  its target through the fork chain and misdelivers to the fork-origin
  session instead of the spawner.
- Name the fixed point or target path, the branch, the spec source, and
  every finding under its own heading with file path, line, and
  reason.
- Tell the receiving agent to call the Skill tool for `handoff` first, so it
  works from the same method instead of a paraphrase.
- List the skills the fixes need: `antislop` or `antislop-code`, plus whatever
  the fix touches (`implement`, `tdd`, `test-guidelines`, a domain skill).
- The next agent starts from the handoff, not the transcript: anything
  it needs goes in the document.
