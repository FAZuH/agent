# Warnings and compact_context

## Sub-features
Above the threshold each model request carries the warning;
`compact_context` compacts and posts one `continue`.

## How to get to it (user POV)
Work in a large session; the model sees the warning and calls the tool.

## Driving it with control-context-watch
`$C check threshold-warning compact-tool`.

## Gotchas
- The warning is added to the request only, so look in `model.jsonl`, not in
  `messages`.
- The first request of a session cannot warn: there is no usage sample yet.
