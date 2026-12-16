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

Replace a load-bearing private detail with the least specific form that still reads cleanly: exact value → role ("the admin account") → class ("an account") → omit. E.g. `/home/alice/project` → `$HOME/project`.

## Mechanical scan

```bash
rg -n --hidden -g '!*.lock' -g '!vendor/**' -g '!node_modules/**' \
  -e '/home/[^/ ]+' -e '\b10\.[0-9]+\.[0-9]+\.[0-9]+' \
  -e '\b192\.168\.[0-9]+\.[0-9]+' -e '\bses_[A-Za-z0-9]{16,}\b' \
  -e '\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b' \
  -e '(?i)(in|on) this (client|machine|host)' -e '(?i)the user (asked|said|wants)' \
  "$TARGET"
```

Candidates, not verdicts. Add repo-specific names when you know them. Never allowlist a pattern: one exact public value per line, with a reason. Reserved fixtures (`example.com`, `192.0.2.0/24`) pass the patterns but can still leak by content.

## Check before publishing

1. Run the scan, then cold-read as a stranger: list every proper noun, path, host, ID, and first-person sentence; is each one the subject?
2. Confirm the floor: subject, behavior, evidence, impact, what was not tested. A redacted report that makes no sense also fails.
3. Publish only when both pass. A leak already pushed: remove it from HEAD and report the exposure; never rewrite public history without the owner.
