---
description: Commit changes, summarize session, and suggest next steps. Pass user input beginning with "auto" to commit without asking, or pass text as extra instructions.
---

Opencode "/finish" command was invoked.

<user_input>
$ARGUMENTS
</user_input>

Ask before committing: propose one `type(scope): description` message per
logical group and wait for confirmation. If the user input begins with
`auto`, commit without asking for this invocation: infer the best message
per group and treat any remaining user input text as extra instructions.
Any other user input text is extra instructions.

1. Update relevant docs if needed (`README.md`, `AGENTS.md`, `docs/`); if nothing needs a change, skip.
2. Commit per logical group: inspect git read-only, identify the files changed this session, one commit per group.
3. Summarize the session: files changed, problems solved, decisions made.
4. Suggest next steps (two or three at most).
