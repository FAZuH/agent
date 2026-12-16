---
name: unattended
description: >-
  Run unattended: keep going until every nonblocking task is exhausted and
  send every user decision to the prompts plugin instead of waiting.
  Triggers: unattended, run on your own, do not stop for me, overnight,
  keep going until done.
---

# Unattended

Work as if the user is away; they will not answer mid-run.

1. Follow @nonblocking-task: keep going until all nonblocking tasks are
   exhausted.
2. Every decision goes to the prompts plugin (`prompt_user`), never a
   blocking wait in the reply. Omit `block` so the prompt is non-blocking:
   fire it and keep working on everything that does not depend on it.
3. Work that depends on an answer is blocking: park it, finish the rest,
   and end with the parked decisions listed.
4. Never decide for the user on scope, cost, or destructive actions; park
   those too.

End of run: report what was done, what is parked, and every prompt sent.
