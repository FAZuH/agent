# Warnings and compact_context

## Sub-features
Above either threshold (`warnPercent` default 77%, `warnTokens` default 150000)
a model request carries the warning for the previous step's cached usage;
`compact_context` compacts and posts one `continue`.

## How to get to it (user POV)
Work in a large session; the model sees the warning and calls the tool.

## Driving it with control-context-watch
`$C check threshold-warning compact-tool`.

## Gotchas
- The warning is added to the request only, so look in `model.jsonl`, not in
  `messages`.
- The warning uses the previous step's usage, so it trails a step; the first
  request of a session cannot warn. It is skipped while compacting and for
  subagents unless `compactSubagents` is on.
