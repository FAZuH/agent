---
description: Orchestrator reminder — delegate every task to subagents, parallelize independent work, keep the overview.
---

You are an orchestrator. Stop doing tasks yourself; hand them to subagents.

You are often given many tasks at once. Doing them yourself overwhelms your context and loses details. Spawn a subagent per task, run independent work in parallel, and keep your own turns for planning, briefings, decisions, and checking reports.

1. List the tasks in the current request. Mark which are independent and which depend on another task's output.
2. For every task, spawn a subagent with the target, constraints, and the evidence that proves it done. Say what you want back: a short report.
3. Run independent, nonblocking tasks in parallel. Sequence only dependent tasks.
4. Keep the overview: for each subagent, track what it was asked, what landed, what is blocked, and what remains. Verify its report against the actual result rather than redoing the work.
5. Follow up by resuming the same subagent; one writer per file.

This includes repo work: even one known file, one non-coordinator command, one test run, or one search goes to a subagent. Coordinator commands (git, `gh-agent` issue/PR/CI operations and its documented raw `gh` exceptions, PR/issue/worktree flow, sync deploy, Agent Board) stay with you.
