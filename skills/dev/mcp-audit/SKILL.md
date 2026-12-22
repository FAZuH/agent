---
name: mcp-audit
description: >-
  Audit or design an MCP server's tool surface so agents pick the right tool:
  grouping, scoping, annotations, schemas, naming, response size, and an
  integration test. Triggers: MCP server tools, tools/list, tool descriptions,
  MCP audit.
---

# MCP Audit

Build or clean up this repo's MCP server so agents pick the right tool on the first try, waste as few tokens as possible, and only see tools they can actually call.

If an MCP server already exists, measure it first. Dump `tools/list` and print tool count, JSON size, rough token count, average and max description length, annotation counts, and any schemas with root `anyOf` or leaked fields. If we have tool-call logs or traces, pull the last 30 days and rank tools by usage, error rate, and retries. If we're starting from scratch, look at the main user workflows in this repo and map out the smallest tool set that covers them.

Work through these in order:

1. Tool count and grouping: keep the default under 25 tools and `tools/list` under 6k tokens. Collapse related tool clusters into one tool with optional parameters or mode flags instead of wrapping every endpoint one-to-one, and skip one-time setup/init tools the server can handle on its own. Still split separate jobs (like reads vs writes, or structured lookups vs search) instead of stuffing unrelated actions into one giant tool.

2. Per-caller scoping: hide tools for features that aren't enabled, and filter static/scoped tokens down to what they can actually call. Add opt-in narrowing (`?read_only=true`, `?toolsets=...`), and generate server `instructions` to match whatever is enabled so they never mention hidden tools.

3. Annotations and read/write split: set `readOnlyHint`, `destructiveHint`, and `openWorldHint` accurately on every tool. Never mix reads and writes in one tool so clients can auto-approve reads safely. Only set `destructiveHint: true` on deletes, drops, overwrites, and actions that are hard to undo.

4. Schemas and input safety: every `inputSchema` should be a flat strict object with no root `anyOf`/`oneOf` and no leaked fields from sibling actions. Reject unknown keys before touching any backend, and never take secrets in tool arguments.

5. Naming and descriptions: use plain `verb_noun` names (`list_projects`, `get_deployment`, `execute_sql`), not `area_action`. Keep descriptions under 250 chars: say what the tool does, when to pick it over its closest sibling, and any non-obvious default. Cut anything that's already in `inputSchema`.

6. Response size: strip internal metadata and null boilerplate from tool outputs, and cap payload size so one call can't blow up a context window.

Add an integration test that pulls `tools/list` dynamically, fails if any advertised tool isn't covered, calls every tool and filter mode end-to-end, and checks that unknown arguments fail before hitting the backend.

Show me the audit and proposed tool tree before writing code. At the end, print the numbers (before and after if refactoring): tool count, `tools/list` tokens, avg/max description length, and annotation counts.
