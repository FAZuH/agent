# Idle countdown RPC

## Sub-features
`idleStatus` reports the armed deadline; `idleChanged` follows arm, cancel and
fire; saving a timeout of 0 drops armed timers.

## How to get to it (user POV)
The Auto Compact panel's Session page, opened by `Context Watch countdown`,
shows the armed timer through `snapshot`.

## Driving it with control-context-watch
`$C check idle-status disable-disarms`. By hand: after a large turn,
`rpc idleStatus '{"sessionID":"S"}'`.

## Gotchas
- A plugin without these methods answers `rpc.method_not_found`.
- Settings are one file per server, so a scenario that changes one must restore it.
