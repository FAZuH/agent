# Idle auto-compaction

## Sub-features
A turn ending above 200k tokens arms a timer; it compacts once; new activity
cancels it; other projects' plugin instances do not compact it again.

## How to get to it (user POV)
Leave a large session idle for the configured minutes.

## Driving it with control-context-watch
`$C check idle-compacts small-context activity-cancels two-locations`. By hand:
`launch`, `new`, `prompt S "x tokens=250000"`, wait 10 s, `model-log`.

## Gotchas
- 200k is fixed; a smaller `tokens=` never arms.
- Plugins load per location; a new location needs a request before it exists.
