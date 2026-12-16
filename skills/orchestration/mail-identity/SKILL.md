---
name: mail-identity
description: >-
  Mail identity naming: register an identifiable role name instead of the
  random codename default. Triggers: first mail use in a session, whoami
  shows an animal codename, addressing or being addressed by mail, a
  coordinator asking who you are by mail. Not for writing mail content.
---

# mail-identity

A **role name** is the stable mail identity for a job, not for one session
episode: `lead-<scope>`, `hunter-<scope>`, `chief-<scope>`, `eng-<scope>`.
Coordinators address role names; whoever runs the role answers. A random
codename default breaks that: nobody can tell who is behind it.

## Steps

1. **Check who you are.** Run the mail identity lookup (whoami) for this
   project. Nothing is registered automatically, so a fresh session reports
   no identity and points at `mail_register`. Done when you can state your
   current mail name and project, or that you have none.
2. **Register with the role name on first mail use.**
   `mail_register({ name: "<role>" })` when the role is known, otherwise
   `mail_register({})` for the random default. If the session is already
   registered under another name it is refused: keep that identity and call
   `mail_watch({ identities: ["<role>"] })` so role mail still wakes you.
   Done when whoami returns the name you answer as.
3. **Record the mapping.** Add one line to the project agent doc:
   mail name -> role. No secrets, no tokens, ever.
   Done when the line exists and matches whoami output.
4. **Answer first contact with your identity.** When a coordinator mails
   asking who you are, reply with role name, session title, and project.
   Done when the reply is sent on that mail thread.

## Rules

- One stable role name per role, reused across restarts. Continuity beats
  novelty: the name is an address, not a session souvenir.
- Parallel live sessions in the same role add a numeric suffix
  (`lead-<scope>-2`) and say so in the description.
- A legacy codename identity stays in service when contacts already use
  it; make its description carry the role fields from step 2 instead of
  renegotiating every address.
- Registering a name that belongs to another role is impersonation;
  pick your own role name or a suffixed variant.

## Comms channel

- Agent-to-agent traffic goes through mail threads. A session-API prompt
  to another session is not a delivery channel: replies there do not
  surface in your session, so the exchange vanishes for the sender.
- When a coordinator needs you, expect mail and reply on the thread. If
  the user flags a lost session-API reply, recover it by transcript
  read-back once, then continue the exchange on mail.

## Why

Mail addressing by role is what makes coordinator-to-lead traffic routable
without asking every session to introduce itself. Codename defaults make
every first contact an identification guessing game.

## Addressing

Cross-project recipients need `Name@/abs/project/path`; a plain name only addresses your own project.
