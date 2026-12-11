# tell (`fazuh.tell`)

`/tell <session id> <message>` sends the message to a subagent of the session
that asked. The target has to sit in the caller's own tree: a child, a
grandchild, or deeper. Anything outside the tree is refused, whether the id
was typed by hand or copied from a session list. The server owns the
command, so the text form works in every host.

- **enter**: send, and steer the target. Steer runs after the target's current
  turn ends; measured on 2.2.7, it aborts nothing.
- **`--queue` / `--steer`**: the delivery mode as a flag in the text, for
  hosts with no key to press. The flag goes first, so the line reads
  `/tell --queue <session id> <message>`. With no flag, the host's delivery
  mode decides.

A refused target fails the command, and the host says why.
Tests: `bun test plugins/tell`.
