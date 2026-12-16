---
description: Sweep open papercuts: group duplicates, show the worst 5 groups, apply the fixes you pick. Optional tag argument.
---

Opencode "/sweep" command was invoked.

<user_input>
$ARGUMENTS
</user_input>

1. List open papercuts with the papercuts MCP tools (`papercuts_list`, status=open; filter by the tag when the user input names one).
2. Group cuts that are the same problem.
3. Show the worst 5 groups (largest first, worst severity breaks ties).
4. For each group, propose delete / fix / drop. A new rule is the last resort.
5. Do what the user picks.
6. Resolve the handled cuts with `papercuts_resolve`, naming what landed.
