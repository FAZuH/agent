---
name: opencode-guideline
description: >-
  OpenCode v2 operations: HTTP API, models, plugin authoring and load health,
  session forking and control. Triggers: opencode2 api, API docs, fork a
  session, pick or switch model, free model, plugin not loading, wrong tool or
  hook shape, TUI panels, slash commands.
---

# opencode-guideline

OpenCode v2 operations: HTTP API, plugin authoring and loading health, session
forking and control. For machine-specific model choice follow host `AGENTS.md`
`## ocv2-models`.

## Routing

| Task | Read |
|---|---|
| Call the HTTP API, find its docs | `references/api.md` |
| Pick a free model, switch model, recover from 402 | the host `AGENTS.md` `## ocv2-models` section; switch via `references/sessions.md` |
| Write or change a plugin | `references/plugins.md` |
| Add settings, external calls, or host-blocking behavior to a plugin | `references/decision-plugins.md` |
| Diagnose plugin loading | `references/pluginhealth.md` |
| Fork and control a session | `references/sessions.md` |
| Run a helper script | `scripts/` below, plus the reference that owns it |

## Scripts

Scripts in `scripts/` wrap `opencode2 api`: results on stdout, progress on
stderr; exit 0 on success, 2 on usage or API errors (`oc-wait`: 1 on failure or timeout).

| Script | Does | Reference |
|---|---|---|
| `scripts/oc-fork.sh` | Fork a session at a boundary, print the child id | `references/sessions.md` |
| `scripts/oc-msgs.sh` | List a session's messages as a table, or dump one message | `references/sessions.md` |
| `scripts/oc-plugin-load.mjs` | Load plugins out of process, report what they register | `references/pluginhealth.md` |
| `scripts/oc-plugins.sh` | Plugin load status table, exit 1 when a plugin failed | `references/pluginhealth.md` |
| `scripts/oc-prompt.sh` | Send a prompt to a session, print the message id | `references/sessions.md` |
| `scripts/oc-set.sh` | Switch agent and/or model on a session | `references/sessions.md` |
| `scripts/oc-status.sh` | One-line JSON status of a session | `references/sessions.md` |
| `scripts/oc-wait.sh` | Poll a session until the turn ends | `references/sessions.md` |

## Maintenance

When you find a fix, a new API/plugin fact, or a changed behavior, verify it
against the live OpenCode API (`opencode2 api`) and then update the matching
`references/` file — never from memory. Adding a reference file also adds a
row to the routing table.

## Read a reference

Before acting, load the matching `references/` file; the routing table does not replace it.
