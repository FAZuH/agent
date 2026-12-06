---
name: finish
description: >-
  End a working session: update docs, load @commit, archive the `.scratch/`
  workspace, summarize, suggest next steps, load @self-improve. Triggers: wrap
  up, finish or commit the session. Never runs git add or commit.
---

# Finish a session

Order: docs, commit, archive, summary, next steps, self-improvement.

> **Load @following-procedures skill first.** It owns deviation logging and the post-run report.

Gates live in the loaded skills: GATE `commit-approval` in @commit and GATE
`offer-sweep` in @self-improve (vocabulary: the @gate skill). `/finish auto`
grants `commit-approval`. This skill declares no gates and never runs
`git add`, `git commit`, or `git push`: it returns proposed groups to the
primary agent for user approval.

## 1. Update relevant docs

Scour `docs/` (ADRs, plan docs, `.scratch/` workspaces) plus `README.md`,
`CONTRIBUTING.md`, `CHANGELOG.md`, `AGENTS.md`, `CONTEXT.md`, `CLAUDE.md`.
Build on them, never duplicate or contradict. Update agent docs when the
session changed a convention, command, workflow, tooling, or architecture.
Nothing needs a change: say so and skip.

## 2. File session friction

File all unfiled session friction in Hindsight now, per the global friction
contract and @self-improve format. Nothing carries past this step unfiled;
this is not a bug tracker: one or two sentences each.

The `/finish` invocation is the approval to file: retain these directly, with
no further gate. GATE `friction-file` in @self-improve covers only a
standalone retro, where no `/finish` preceded it.

## 3. Commit changes

Before loading @commit, load @report-hygiene and run its gate on the session's
artifacts: proposed commit messages, docs, the summary, and any PR or issue
text.

Load @commit and follow it exactly. Return its proposed groups unchanged. Do not
duplicate its steps here.

If a PR merged during this session and @issue-closeout has not run, run it here.
@pr-watchmerge normally does this at merge time; this is the safety net for
direct merges.

## 4. Archive a completed `.scratch/` workspace

Repo uses `.scratch/` (see the @scratch skill): load the @scratch-finish skill
and follow it. Open items, or work unmerged or unconfirmed: leave the
workspace in place and note it in the summary.

## 5. Summarize the session

Review the conversation. Summarize files changed or created, problems solved
or features added, decisions made. If hindsight MCP tools are present, `retain`
the summary; absent → skip.

## 6. Suggest next steps

Deferred tasks first (sub-tasks, unstarted phases, postponed work), then
follow-ups (cleanup, testing, docs, adjacent features). Two or three at most.

## 7. Run self-improvement

Load the @self-improve skill and follow it exactly. Do not duplicate its steps
here.

## Dependency graph

- step1
- step2 -> step1
- step3 -> step1
- step4 -> step3
- step5 -> step2, step4
- step6 -> step5
- step7 -> step6
