# Warnings and compact_context

## Sub-features
Above either threshold (`warnPercent` default 77% of the model context window,
`warnTokens` default 150000) a model request carries the warning for the
previous step's cached usage; `compact_context` compacts and resumes with one
hidden synthetic `continue`. `windowTokens` overrides only the auto-compaction
threshold (blank uses the model window); it does not change the warning percent
or the status percent. Status and snapshot carry `compactAt` as well as the
model `window`. Window threshold auto-compaction checks at the `session.step.ended`
boundary, so a long single execution compacts mid-turn at the next step boundary
without waiting for turn end; the execution terminal event is the fallback.

## How to get to it (user POV)
Work in a large session; the model sees the warning and calls the tool, or stays
above the threshold through a long multi-step execution and the plugin compacts
while the execution is still running.

## Driving it with control-context-watch
`$C check threshold-warning compact-tool window-compact-hidden window-compact-long-turn compact-model-hidden window-split`.

## Gotchas
- The continuation is either a hidden `type: "synthetic"` message with text
  `continue`, no description, and no metadata (OpenCode 2.7.0+ / plugin #34), or
  a visible user `continue` prompt (older plugin hosts such as the 47edb5d pin).
  The check infers the expected mode from the plugin source (`postContinue` or
  `session.synthetic` => hidden-synthetic, else visible-prompt) or accepts
  `--expect hidden-synthetic|visible-prompt`. It asserts the observed mode
  equals the expected one and fails on mismatch, printing `[hidden-synthetic]`
  or `[visible-prompt]` in the report. Both must be exactly one continuation,
  with the model receiving `continue` as a user turn.
- The warning is added to the request only, so look in `model.jsonl`, not in
  `messages`.
- The warning uses the previous step's usage, so it trails a step; the first
  request of a session cannot warn. It is skipped while compacting and for
  subagents unless `compactSubagents` is on.
- The threshold warning is transient and re-appended on every above-threshold
  request; it is not one-shot.
- Hooks must not call `ctx.session.context` per invocation and must add no
  runtime `@opencode/*` dependency; widen `types.ts` only from a live probe.
- Event-loop handlers must never reject into the session; keep RPC and type
  shapes additive and pin them in tests.
- `thresholdCompact` PRs: check config/settings/RPC schema consistency,
  status/snapshot null fields when off, the `compact_context` disabled
  message, and that idle compaction is untouched.
- A synthetic continue can enqueue an extra model step; check `events.jsonl`
  and `model.jsonl` for extra requests (compare base vs head counts).
- Placeholder PRs: check both warning call sites use effective per-session
  settings and render null as off; run bun test, tsc, biome, the scenario
  check, and a harness probe with `setSessionOverride`.
- Multi-instance dedupe PRs: a process-wide claim registry keyed by settings
  file, namespace, and session, with owned cleanup and one continue per
  compaction; run bun test, tsc, biome, scenario check, and a two-location
  probe.
- `window-compact-long-turn` drives one execution with `tokens=250000 loop=8`
  and `windowTokens` 100000. It asserts one compaction request, exactly one
  `session.compaction.started` before the first `session.execution.succeeded`,
  one execution end, and one hidden `continue`. The base plugin (execution-end
  trigger only) fails with `compaction ran only after the execution ended`; the
  mid-turn build passes with one execution. The mock's `loop` directive counts
  `tool` role messages, so `tokens=` persists across tool-result steps, and the
  post-compaction summary loses the directive so the loop stops.
- Scenario PRs default to the pinned submodule plugin; assertions for an
  unmerged companion PR fail on the pin until the gitlink is bumped.
- A verify scenario must fail on the old behavior: an assertion that accepts
  both old and new modes passes on the old pin and enforces nothing; require
  the expected mode.
- Window-vs-threshold PRs: a 300k `windowTokens` on a 1M model must not move
  the 77% warning to 231k; status `window`/`percent` stay the model window and
  `compactAt` holds `windowTokens`. `window-split` checks status, no warning at
  23.1%, warning at 30%, and auto-compaction at the threshold. The mock model
  (`mock/mock-1`) is not in the plugin's setup-time model catalog, so the split
  check uses a built-in catalog model (`opencode/big-pickle`, 200,000 window)
  whose provider is routed to the mock endpoint; keep its numbers proportional
  to the 200,000 window. OpenCode v2.6.7 auto-compacts at 75% of the model
  window (150k for the 200k model) regardless of the plugin's `windowTokens`,
  which beats a higher warning threshold; keep every scenario sample and
  threshold below that 75% (for example warnPercent 0.30, windowTokens 80k) so
  the plugin's warning and threshold assertions run first.
