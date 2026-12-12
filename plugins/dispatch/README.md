# dispatch (`fazuh.dispatch`)

`/dispatch <task>` spawns a `general` subagent bound to the current session
(`parentID`) and returns immediately. The child runs in the background, same
as ctrl+b, with the parent's model. Its id is in the reply for follow-up.
The child is marked in its session metadata (`dispatch` key), the only link
between a parent and its dispatches.

Tests: `bun test plugins/dispatch`.
