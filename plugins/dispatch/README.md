# dispatch (`fazuh.dispatch`)

`/dispatch <task>` spawns a `general` subagent bound to the current session
(`parentID`) and returns immediately. The child runs in the background, same
as ctrl+b, with the parent's model. Its id is in the reply for follow-up.
The child is marked in its session metadata (`dispatch` key), the only link
between a parent and its dispatches.

On OpenCode Desktop its `./gui-experimental` half reads those markers. A
dispatch from the session on screen opens the child's tab in the background
and toasts with a **View subagent** action, and the composer shows a pill
with every dispatch of the session, its status, and a click to switch to
it. Rebuild with `bun run build:gui` (or `./dev.sh gui`); tests:
`bun test plugins/dispatch`.
