---
name: workflows
description: >-
  The task-to-subagent routing table and per-workflow procedures for the
  orchestrator, as state machines in `reference/`. Triggers: orchestrator
  routing, a task that fits no named workflow. Delegation rules in
  @orchestrate.
---

# workflows

Skill selection: @agent-map inventories installed skills; load as needed.

Method comes from @poteto-mode playbooks (`playbooks/<title>.md` in its base
directory); load @pstack-opencode first. Each `reference/` file below names
the playbook steps it runs and adds this harness's states (memory, subagents,
gates, finish). A reference file wins over its playbook on order and gates.

## Subagent routing

| Task | Subagent |
|---|---|
| Ticket/spec/plan implementation; suites; dev servers | `implement` |
| Diff/branch/PR review (Standards + Spec, read-only) | `review` |
| ADRs/docs/changelogs | `document` |
| Codebase map to file:line pointers or one cited findings file | `research-discovery` |
| Multiple web sources → cited brief | `research-synthesis` |
| Codebase exploration/investigation | `general` / `explore` |
| Malicious-code scan | `malware-check` |
| PII/secret scan | `pii-check` |

## Workflows at a glance

| Workflow | What it does | When to use | Load |
|---|---|---|---|
| Feature implementation / bug fixes | Plan → grill → research → implement → verify → review → finish | Feature, refactor, ticket/spec/plan, bug fix | `reference/feature-development.md` |
| Unit & integration tests | Plan with guidelines → trim tautologies → test-first → iterate | Write/run suite | `reference/testing.md` |
| Hard-bug diagnosis | Reproduce → binary-search cause → fix + regression test | Resists quick fix | `reference/bug-diagnosis.md` |
| Read-only question | Trace → cited answer, no code change | How/why does X work, are we sure | poteto `playbooks/investigation.md`; motivation → @why |
| Throwaway prototype | Scope the decision → build variants in scratch → recommend | A fork a run can settle | poteto `playbooks/prototype.md` |
| Multi-session or multi-PR plan | Plan file with PR order, dependencies, live checks | Work larger than one session | poteto `playbooks/multi-phase-plan.md`, written to the @session `spec.md` |
| Documentation / decisions | ADRs/glossary/runbooks via `document`; ADR trail | Docs/architectural decisions | `reference/documentation.md` |
| Parallel lanes | Scope → dispatch every lane (subagent) → gate shared files → collect → verify once | Units touching different files | `reference/parallel-lanes.md` |
| Interrupted subagent spawn | yourself | Spawn aborted/server restarted mid-task | `reference/interrupted-delegation.md` |
| Batch requests validity check | yourself, before grilling | N items, unverified claims | `reference/claim-audit-intake.md` |

## Loading rules

- Workflow → load and follow its reference.
- Subagent handoff → @orchestrate delegation: assignment contract, task/attempt correlation, session reuse. Unknown dispatch outcome → inspect before retry.
- Non-trivial ticket → @session context packet before first delegation; each worker gets role projection + packet path, never raw research transcripts.
