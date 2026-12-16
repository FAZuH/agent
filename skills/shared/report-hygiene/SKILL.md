---
name: report-hygiene
description: >-
  Keep an artifact that leaves the device clear and free of private context.
  Triggers: writing or reviewing a commit, PR, issue, doc, comment, report,
  screenshot, or log for publication.
---

# report-hygiene

A report is any artifact that leaves the machine: a commit, PR, issue, doc,
comment, screenshot, or pasted log. It must read cleanly to a public reader
and must not expose the private circle: the agents, the user, and that machine.

## What is private

- Agent residue: session IDs, model/agent names, tool narration, the user's instruction, stash refs, branch state.
- User residue: mailbox addresses, client, course, or private-repo names, customer data, Discord IDs, unrelated projects.
- Device residue: username, home paths, hostnames, private IPs, tailnets, OS or hardware fingerprints, local logs.

A private detail stays only if it is the subject of the report.

## Replace, do not delete

Replace a load-bearing private detail with the least specific form that still reads cleanly: exact value → role ("the admin account") → class ("an account") → omit. E.g. `/home/alice/project` → `$HOME/project`. Quoted internal mail → `<mail-name> / thread_id <id> / <subject>`.

### Internal mail references

Public issues, PRs, comments, commits, and code may reference internal
mail only by identifier: `<mail-name> / thread_id <id> / <subject>`. Never copy, quote, or paraphrase its contents, internal addresses, or
fleet/topology; discussion stays in mail.

This carves out the residue rules above: message IDs and agent names are
cut generally. A mail identifier is the allowed reference form when
internal communication is the reference; contents never pass under this
carve-out.

## Mechanical scan

```bash
rg -n --hidden -g '!*.lock' -g '!vendor/**' -g '!node_modules/**' \
  -e '/home/[^/ ]+' -e 'C:\\Users\\[^\\ ]+' -e '\b10\.[0-9]+\.[0-9]+\.[0-9]+' \
  -e '\b192\.168\.[0-9]+\.[0-9]+' -e '\b172\.(1[6-9]|2[0-9]|3[01])\.[0-9]+\.[0-9]+' \
  -e '\b[a-z0-9-]+\.ts\.net\b' -e '\bses_[A-Za-z0-9]{16,}\b' -e 'stash@\{[0-9]+\}' \
  -e '\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b' \
  -e '(?i)(in|on) this (client|machine|host|laptop|desktop|device)' \
  -e '(?i)my (machine|setup|host|laptop|desktop|device)' \
  -e '(?i)the user (asked|said|wants|requested|told)' -e '(?i)(as|per) (instructed|requested)' \
  "$TARGET"
```

Candidates, not verdicts. Add repo-specific names when you know them. Never allowlist a pattern: one exact public value per line, with a reason. `admin@client-a.example` still fails: reserved domains pass the address patterns but can still leak private work by content.

## Check before publishing

1. Run the scan, then cold-read as a stranger: list every proper noun, path, host, ID, and first-person sentence; is each one the subject?
2. Confirm the floor: subject, behavior, reproduction or expected-vs-actual, evidence, impact, what was not tested; define every term at first use. A redacted report that makes no sense also fails. Screenshots: crop prompt and paths, check EXIF. Logs: keep the error, replace user, host, path, and token.
3. Publish only when both pass. A leak already pushed: remove it from HEAD and report the exposure; never rewrite public history without the owner.
