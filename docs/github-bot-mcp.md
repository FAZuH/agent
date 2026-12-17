# GitHub Bot MCP

`github-bot-mcp` bridges an MCP client's stdio transport to one shared GitHub
MCP server container, authenticating every request as ZuBot Jr.

ZuBot Jr is only for issue and pull request messages (comments, reviews,
verification notes) and merges. Issue and PR creation goes through `gh` as
FAZuH.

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
