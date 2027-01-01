# GitHub Bot MCP

> Migration status: `gh-agent` replaces this server and `github-ro` for agent
> issue/PR work. Comments, reviews, and merges go through `gh-agent issue
> comment`, `gh-agent pr comment`, `gh-agent pr review`, and `gh-agent pr
> merge`; issue/PR reads, edits, labels, relations, and CI go through
> `gh-agent`. This server, its config, and its container are still present
> until migration step 5 removes them. Do not use it for operations
> `gh-agent` covers.

`github-bot-mcp` bridges an MCP client's stdio transport to one shared GitHub
MCP server container, authenticating every request as ZuBot Jr.

ZuBot Jr is only for issue and pull request messages (comments, reviews,
verification notes) and merges. Issue and PR creation goes through `gh-agent`
as FAZuH.

## Architecture

- The bridge reads newline-delimited JSON-RPC from stdin and POSTs each message
  to the shared MCP Streamable HTTP endpoint. JSON-RPC responses and SSE events
  are written back to stdout under a write lock.
- Requests are dispatched concurrently after the `initialize` response
  completes, so a slow call does not block notifications or other requests.
  Responses are matched by JSON-RPC id. HTTP requests have bounded timeouts
  (connect and read); a timed-out or unreachable request for an id returns a
  JSON-RPC `-32603` error instead of wedging the session.
- Redirects are never followed, so the bearer token is only ever sent to the
  configured endpoint. A malformed or empty 2xx response, or an SSE stream that
  closes without a response matching the request id, returns a JSON-RPC
  `-32603` error; notifications stay silent. A closed stdout exits 0 silently
  without waiting for stdin or in-flight workers.
- The `github-bot-mcp-server` container runs the official
  `ghcr.io/github/github-mcp-server:v2.3.0` image in `http` mode, mapped to a
  loopback host port. All sessions share this one container; the bridge reuses
  it when running, starts it when stopped, and creates it when missing. An
  existing container's image, command, and loopback port binding are validated
  before use, and a mismatch fails fast with a clear error. The readiness probe
  sends no token.
- The container receives no GitHub token. The bridge mints a ZuBot Jr
  installation token and sends it in `Authorization: Bearer ...` on every POST.
  The token is cached in process memory for under 55 minutes; an HTTP 401
  triggers one re-mint and one retry of the request.
- The container keeps the `issues,pull_requests` toolsets and the
  `mcp_apps_disable_form_deferral` feature.

## Authorship policy

The bridge denies ZuBot Jr creating issues or pull requests, enforced in the
stdio bridge before token mint or container POST:

- `tools/call` `create_pull_request` is denied unconditionally.
- `tools/call` `issue_write` is denied when `arguments.method` is `create`
  (case-insensitive, whitespace-trimmed; `create_*` and `create-*` values are
  also denied). The v2.3.0 `issue_write` schema defines only `create` and
  `update`.
- Denied calls return an MCP result with `isError: true` and text naming the
  blocked tool: ZuBot Jr must not create issues or PRs; create them with
  `gh-agent` as FAZuH, then use ZuBot Jr for messages (comments/reviews) and
  merges. No token is minted and no request reaches the shared container.
- A JSON-RPC batch containing any denied call is rejected whole: denied request
  ids receive the policy `isError` result, other request ids receive a
  `-32603` policy error naming the blocked tool, and notifications stay
  silent. A batch with only allowed calls is forwarded unchanged.

Allowed calls include `issue_write` with `method: update` (edits, closes,
labels), `add_issue_comment`, `update_issue_comment`,
`add_comment_to_pending_review`, `add_reply_to_pull_request_comment`,
`pull_request_review_write`, `issue_read`, `pull_request_read`, list/search
tools, `sub_issue_write`, `get_label`, `update_pull_request`,
`update_pull_request_branch`, and `merge_pull_request`. Merging still fails when
`zubot-token` gives a token without `contents: write`, which is what it should do
without `--merge`: merges go through `gh-agent pr merge` (compatibility alias `pr-land` remains
during migration), except an explicit direct-to-main request from FAZuH in
@ship. `issue_write` stays
listed by `tools/list` because updates and closes remain allowed.

In this repository a ruleset on `main`, when present, wants one approval of
the latest code and cancels the approval on a push; under
scheduled-only CI it requires no status checks. ZuBot Jr's approval counts.
ZuBot Jr and other non-admin tokens cannot bypass the ruleset; FAZuH's account
can, so agents pushing as that account merge directly to `main` only when
FAZuH's own request uses the `direct` keyword ("push to main", "no PR"). When
no ruleset is present, `gh-agent pr merge` is the merge gate (the `pr-land`
alias remains during migration).

## Prerequisites

- Docker
- `zubot-token` on `PATH`, or `ZUBOT_TOKEN_HELPER` pointing at the executable
  token mint helper. The helper prints the token on stdout.

## Environment overrides

| Variable | Default | Purpose |
| --- | --- | --- |
| `GITHUB_MCP_IMAGE` | `ghcr.io/github/github-mcp-server:v2.3.0` | Container image |
| `GITHUB_MCP_CONTAINER` | `github-bot-mcp-server` | Shared container name |
| `GITHUB_MCP_PORT` | `18082` | Loopback host port mapped to container port 8082 |
| `GITHUB_MCP_ENDPOINT` | derived from the host port | Full MCP endpoint URL; skips Docker when set |
| `GITHUB_MCP_HTTP_TIMEOUT` | `120` | Per-request HTTP connect/read timeout in seconds |
| `GITHUB_MCP_DOCKER_TIMEOUT` | `120` | Timeout in seconds for each `docker` command |
| `ZUBOT_TOKEN_HELPER` | `zubot-token` on `PATH` | Token mint helper executable (run with stdin closed) |

## Troubleshooting

- Inspect the shared container with
  `docker ps -a --filter name=^/github-bot-mcp-server$` and read its output with
  `docker logs github-bot-mcp-server`.
- If the container is stale (wrong image, wrong port mapping, wrong command, or
  a broken state), the bridge exits with a configuration mismatch error naming
  the container. Remove it and start the bridge again; the next invocation
  creates a fresh container:

  ```bash
  docker rm -f github-bot-mcp-server
  ```

  The container carries no state and no credentials. Replace the name with the
  `GITHUB_MCP_CONTAINER` value when overriding it.
- A 401 followed by a successful retry is normal token refresh. Repeated 401s
  mean the token helper is returning a rejected token; run it directly to check.
- A transport failure or timeout is reported as a JSON-RPC `-32603` error on
  that request; the session stays open for later requests.
- If the host port is already in use, stop the conflicting service or choose
  another `GITHUB_MCP_PORT` and remove the old container so the port mapping is
  recreated.
