---
name: mail-identity
description: >-
  Mail identity registration: call mail_register on first mail use for a
  server-generated identity; do not pick or record role names. Triggers:
  first mail use in a session, whoami shows no identity, addressing or being
  addressed by mail, a coordinator asking who you are by mail. Not for
  writing mail content.
---

# mail-identity

Agent Mail assigns each session its own generated identity. Sessions do not
pick mail names or map them to roles.

## Steps

1. **Check who you are.** Run the mail identity lookup (whoami) for this
   project. Nothing is registered automatically, so a fresh session reports
   no identity and points at `mail_register`. Done when you can state your
   current mail name and project, or that you have none.
2. **Register on first mail use.** Call `mail_register({})`. The server
   generates the identity; repeating the call keeps the session's existing
   identity. Done when whoami returns your identity.
3. **Answer first contact with your identity.** When a coordinator mails
   asking who you are, reply with your mail name, session title, and project.
   Done when the reply is sent on that mail thread.

## Rules

- Do not pick, request, or record role names in a project agent doc. The
  generated identity whoami reports is your mail address.
- One identity per session; never claim another session's or agent's name.
- A registered session keeps its identity; `mail_register` never replaces it.

## Comms channel

- Agent-to-agent traffic goes through mail threads. A session-API prompt
  to another session is not a delivery channel: replies there do not
  surface in your session, so the exchange vanishes for the sender.
- When a coordinator needs you, expect mail and reply on the thread. If
  the user flags a lost session-API reply, recover it by transcript
  read-back once, then continue the exchange on mail.

## Addressing

Cross-project recipients need `Name@/abs/project/path`; a plain name only addresses your own project.
