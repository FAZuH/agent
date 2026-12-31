# Idle auto-compaction

## Sub-features
A turn ending above the min-tokens setting (default 200,000) arms a timer; it
compacts once; new activity cancels it; other projects' plugin instances do
not compact it again.

The timer counts from when the request was sent. `"auto"` compacts at 90% of
the model's `cache.ttl`, or after 4 minutes when the model has no TTL. A turn
that outlasts the cache lifetime is not compacted; a turn that only outlasts
the timer compacts as soon as it ends. A running background shell or child
session does not block it.

## How to get to it (user POV)
Leave a large session idle for the configured minutes.

## Driving it with control-context-watch
`$C check idle-compacts small-context activity-cancels two-locations
counts-from-request overdue-turn auto-cache-ttl expired-cache background-shell
background-subagent`. By hand:
`launch`, `new`, `prompt S "x tokens=250000"`, wait 10 s, `model-log`.

## Gotchas
- The token floor is the `idleCompactMinTokens` setting (default 200,000); a
  smaller `tokens=` never arms.
- Plugins load per location; a new location needs a request before it exists.
- Every location's instance receives every session's events, but only one runs
  the `context` hook. A scenario about not compacting loads a second location.
- `mock-ttl` (10s) and `mock-short` (4s) carry a `cache.ttl`.
- Never sum input tokens across steps; one step's input is the whole context.
- Timers need absolute deadlines, drift-free re-arm, bounded delay for long
  timeouts, and re-arm on setting change.
- Re-read settings after awaits or serialize updates; capturing settings before
  awaits lets an older value win and fire below a raised floor.
- Per-session overrides: `ownerOf` must walk to a confirmed root before
  caching; a failed ancestor lookup must not cache a partial owner chain —
  cache only complete walks and retry.
- Rebased override PRs: check the resolution against new main's
  `effectiveSettingsFor` in both hooks; nothing lost, tests, scenarios, and
  override probes still pass.
