---
name: prompt-user
description: >-
  Anything the user must read or act on goes in a `prompt_user` tool call:
  numbered ❓ questions or 🏁 procedures, one kind per call. The Prompts view
  renders it and the Desktop panel reports procedure outcomes; the reply does
  not repeat it. Triggers: asking the user, sign-off, recovering stored
  questions, procedures, answers and outcomes with `prompt_list`.
---

# prompt-user

Anything the user must decide or run goes in a `prompt_user` tool call. The
tool stores it and lists it in the Prompts view: the sidebar section in the
TUI, the Prompts panel in Desktop. A question also opens as a native question
card on every client (TUI, Desktop, mobile web). The reply carries the answer,
not the prompts. `/prompt-latest` reopens the latest unanswered question card
on any client.

One kind per call:

- **Procedure** (`🏁 P1`): the user has to *do* something. Steps, numbered.
  The user reports what happened from the Desktop Prompts panel, optionally
  with **Worked as expected**, **Hit an issue**, or **Couldn't run it** plus
  notes; that report reaches you as a new message. The TUI, web, and mobile
  have no procedure report control.
- **Question** (`❓ Q1`): the user has to *decide* something. Options in the
  body; `recommendation` is your pick and the reason, so they can reply with
  one word.

## Call

```json
{
  "description": "short slot label, max 35 chars",
  "procedures": [
    { "title": "procedure title", "description": "one line", "steps": ["first step", "second step"] }
  ]
}
```

```json
{
  "description": "short slot label, max 35 chars",
  "questions": [
    { "title": "question title", "body": "the options and context", "recommendation": "your pick and why" }
  ]
}
```

- `description` is required and at most 35 characters: the label the Prompts
  slot shows.
- Send exactly one of `procedures` or `questions`. Sending both is refused,
  even when one is empty. A call may list several items of the same kind.
- Calls are non-blocking by default: the tool returns immediately and the
  answer or outcome arrives as a new message. Set `block: true` only when the
  user explicitly asks you to wait for the answer in the same turn. It needs
  at least one question, and the tool result then carries the answer.
- A simple question whose answer is prose: answer it, and call `prompt_user`
  only for what the user must act on.
- The user answers in the Prompts view; Enter steers the answer, Ctrl+Enter
  queues it, and an empty answer stays unanswered. The answer arrives
  as a new message unless a blocking call was explicitly requested; with
  `block` steer and queue do not apply. Do not ask which one they picked or
  repeat the answers in chat.
- A procedure outcome is not an answer and grants no approval.

## Recover a stored prompt

Call `prompt_list` before asking again after an interruption or lost context.
It reads only the caller's session and changes no records or cards.

```json
{ "promptID": "stored-prompt-id", "status": "pending", "limit": 10, "offset": 0 }
```

All fields are optional. Omit filters to include every status. `status` accepts
`pending`, `answered`, `dismissed`, `deferred`, `reported`, or `unconfirmed`;
`promptID` selects one record. Results are newest first. `limit` defaults to 10
(maximum 50); pass the returned `nextOffset` as `offset` until it is `null`.
Offsets apply after filtering. Pages contain at most 64,000 UTF-8 bytes. A
record over 60,000 bytes returns only its ID (up to 200 characters), status,
kind, and `contentOmitted: true`. Omitted content is not evidence of an answer.

`unconfirmed` means the user attempted an outcome and its delivery is unknown:
the Desktop panel holds the claim until the user marks it sent or retries, and
`prompt_list` never resolves it on its own. Do not treat it as sent, and do not
ask for a resend. Such a record also carries `pendingOutcome`, the draft being
reconciled; no other record exposes it, and the internal claim token is stripped
from this output.

Normal records include a derived `kind` (`question`, `procedure`, or `mixed`
for an old record that carried both), stored questions, procedures, timestamps,
status and `answers` keyed by zero-based question index. A procedure outcome is
kept apart as `outcome: { choice?, comment, at }`; `choice` is `worked`,
`issue`, or `couldnt-run` when one was picked. `reported` means that outcome
reached the agent and is not a question answer. `answered` means an answer was
submitted, not that every question has an answer. Use the actual answer text
for the matching question and scope. Pending, deferred, dismissed, missing,
empty, omitted, or unconfirmed answers grant no approval; recommendations grant
none. A `reported` outcome grants no approval either. Deferrals recorded before
this tool was added appear pending because no deferral timestamp was stored.

For a pending or deferred matching question, keep the existing prompt rather
than posting a duplicate; `/prompt-latest` can reopen its card. Dismissal is
not consent. An empty result means no matching retained record, not approval:
the store retains at most 50 prompts per session.

## Rules

- The call is your end of turn (EOT) for that ask. Do not repeat the
  prompts in the reply, and do not announce that they were saved.
- One pointed item per entry. A one-word question gets no tool call, just ask.
- One kind per call: procedures or questions, never both. Several items of the
  same kind are fine.
- Numbering runs across the call (`P1`, `P2`, `Q1`, `Q2`); the view numbers
  them for you.
- Never decide for the user. A question they must answer is not a choice you
  write into the reply.

## Fallback

Only when `prompt_user` is unavailable (an older host, or a session without
the plugin), print one block at the bottom of the reply. Print only the kind
that call would have sent: a procedure block or a question block, never both.

```markdown
🏁 **P1** - **<procedure title>**: <short procedure description>
1. <first step of the procedure>
2. <second step>
```

```markdown
❓ **Q1** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>
```
