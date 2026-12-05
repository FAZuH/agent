# Interrupted delegation recovery

Aborted spawn ("Tool execution interrupted", "Endpoint is unavailable") or
mid-flight server restart → inspect session/landed work before retrying unknown
dispatch. Never re-spawn blindly; apply signatures only after inspection.

## Transient signatures

- `Agent not found: <name>` after restart with agent file on disk
  (`~/.config/opencode/agents/<name>.md`) → registry not reloaded. No child
  started → retry once before calling it a routing error.
- `context deadline exceeded` or `UNKNOWN_CERTIFICATE_VERIFICATION_ERROR` →
  inspect for child; resume if started, else retry dispatch once.
- DNS (`ENOTFOUND <provider-host>`) → provider router may use private network;
  check path first.
- Silent child completion → **check tree first**. Work landed → alive, report
  lost; resume with delta brief (@orchestrate). Nothing landed → confirm session
  id via API before declaring dead; resume if it resolves, else spawn same brief
  once fresh. Second silent completion is not transient.
- NOT transient: provider `BadRequest` deserialize on large prompt → shrink it;
  resumed session sends images to text-only model → vision model or fresh session.

## Procedure

1. **Assess landed state before respawning:** `git status --short`, repo's fast
   compile/check equivalent, agent's `.scratch` artifacts. Stop/isolate live old
   writer before replacement. @orchestrate owns task/attempt IDs.
2. **Classify:**
   - *Nothing landed* → resume original if usable; replacement keeps scope/context,
     gets new attempt ID.
   - *Partial* → resume-brief below.
   - *Looks complete but no report* → run acceptance gates yourself; green →
     mark ticket done from evidence.
3. **Resume-brief**: replacement spawn must start with:
   - "You are CONTINUING an interrupted job. Do NOT start over."
   - Previous work (git status + checks).
   - Remaining frontier as concrete steps.
   - Anomalies (new files not in spec, moved tests): resolve-or-justify.
   - Original gates + concise-report requirements.
4. **Two consecutive kills without progress** → stop re-spawning; report.
   Direct execution is user's call, never default.
5. **Log:** one deviation-log line per kill + recovery path; retain infra
   errors to Hindsight friction store.

## Rules

- Disk state outranks transcript: never assume fresh spawn means clean slate.
- Prefer resuming same unit; prefer smaller units when infra is flaky, so kills lose less.
