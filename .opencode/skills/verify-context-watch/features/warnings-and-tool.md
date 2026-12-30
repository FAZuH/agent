# Warnings and compact_context

## Sub-features
Above either threshold (`warnPercent` default 77%, `warnTokens` default 150000)
a model request carries the warning for the previous step's cached usage;
`compact_context` compacts and resumes with one hidden synthetic `continue`.

## How to get to it (user POV)
Work in a large session; the model sees the warning and calls the tool.

## Driving it with control-context-watch
`$C check threshold-warning compact-tool window-compact-hidden compact-model-hidden`.

## Gotchas
- The continuation is either a hidden `type: "synthetic"` message with text
  `continue`, no description, and no metadata (OpenCode 2.7.0+ / plugin #34), or
  a visible user `continue` prompt (older plugin hosts such as the 47edb5d pin).
  The check detects the observed continuation at runtime: it accepts only hidden
  synthetic messages on the new plugin (`[hidden-synthetic]` in the report) and
  old visible prompts on the pinned plugin (`[visible-prompt]`). Both must be
  exactly one continuation, with the model receiving `continue` as a user turn.
- The warning is added to the request only, so look in `model.jsonl`, not in
  `messages`.
- The warning uses the previous step's usage, so it trails a step; the first
  request of a session cannot warn. It is skipped while compacting and for
  subagents unless `compactSubagents` is on.
