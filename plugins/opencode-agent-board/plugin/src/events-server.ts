// MCP Events server for the Agent Board feed (SEP-3415, beta), spawned by the
// plugin itself: a stdio JSON-RPC server that long-polls the Board's
// GET /events and pushes matches to OpenCode automations.
//
// The Board URL and token come from the environment, never argv: the token
// must not show up in `ps` or in a log line.

type Json = Record<string, any>

export const EXTENSION = "io.modelcontextprotocol/events"
export const PROTOCOL = "2026-07-28"
export const EVENT_NAME = "board.event"
export const SERVER_INFO = { name: "agent-board-events", version: "0.1.0", title: "Agent Board events" }
/** The Board profile the events server reads as, under the plugin's principal. */
export const PROFILE = "agent-board"

export interface WatchArgs {
  /** Thread or task id: a message id such as "184", or a thread key. */
  thread?: string
  /** Channel path; a trailing slash includes its subtree. */
  channel?: string
  /** Event type, exact ("task.completed") or a prefix with "*" ("task.*"), comma separated. */
  type?: string
}

export interface EventsServerOptions {
  url: string
  token: () => string | undefined
  out: (message: Json) => void
  fetch?: typeof fetch
  heartbeatMs?: number
  pollWaitSeconds?: number
  /** Delay before retrying a failed Board call, 0 in tests. */
  retryMs?: number
}

const number = (id: unknown): boolean => typeof id === "number" || typeof id === "string"

// Every event but a channel's or an actor's carries the thread: the message it
// concerns has a thread key, and a task's id is its root message.
export function threadIDs(event: Json): string[] {
  const payload = event.payload ?? {}
  const message = event.message ?? {}
  const values = [payload.thread, payload.re, payload.replyTo, payload.id, message.thread, message.re, message.id]
  return values.filter((value) => value !== undefined && value !== null).map(String)
}

export function typeMatches(type: string, want: string | undefined): boolean {
  if (!want) return true
  return want
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .some((part) => (part.endsWith("*") ? type.startsWith(part.slice(0, -1)) : type === part))
}

export function eventMatches(event: Json, args: WatchArgs): boolean {
  if (args.thread !== undefined && !threadIDs(event).includes(String(args.thread))) return false
  return typeMatches(String(event.type ?? ""), args.type)
}

export function createEventsServer(options: EventsServerOptions) {
  const doFetch = options.fetch ?? fetch
  const heartbeatMs = options.heartbeatMs ?? 30_000
  const wait = options.pollWaitSeconds ?? 20
  const retryMs = options.retryMs ?? 5_000
  const streams = new Map<number | string, AbortController>()

  const send = (message: Json) => options.out(message)
  const notify = (method: string, params: Json) => send({ jsonrpc: "2.0", method, params })
  const meta = (subscriptionId: number | string) => ({ "io.modelcontextprotocol/subscriptionId": subscriptionId })
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  async function boardEvents(after: string | null, channel: string | undefined, signal: AbortSignal): Promise<Json> {
    const query = new URLSearchParams()
    if (after) query.set("after", after)
    query.set("wait", String(wait))
    if (channel) query.set("channel", channel)
    const token = options.token()
    const response = await doFetch(`${options.url}/events?${query}`, {
      headers: {
        "x-board-profile": PROFILE,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal,
    })
    if (!response.ok) throw new Error(`board /events answered ${response.status}`)
    return (await response.json()) as Json
  }

  function startStream(id: number | string, params: Json) {
    const args = (params.arguments ?? {}) as WatchArgs
    const controller = new AbortController()
    streams.set(id, controller)
    const subscription = meta(id)
    let after: string | null = typeof params.cursor === "string" && params.cursor !== "" ? params.cursor : null
    notify("notifications/events/active", { cursor: after, heartbeatMs, _meta: subscription })
    const heartbeat = setInterval(() => {
      notify("notifications/events/heartbeat", { cursor: after, _meta: subscription })
    }, Math.max(1000, Math.floor(heartbeatMs / 3)))

    void (async () => {
      let failing = false
      while (!controller.signal.aborted) {
        let page: Json
        try {
          page = await boardEvents(after, args.channel, controller.signal)
          failing = false
        } catch (error) {
          if (controller.signal.aborted) break
          if (!failing)
            notify("notifications/events/error", {
              error: { code: -32603, message: error instanceof Error ? error.message : "board unreachable" },
              _meta: subscription,
            })
          failing = true
          await sleep(retryMs)
          continue
        }
        if (page.cursor !== undefined && page.cursor !== null) after = String(page.cursor)
        for (const event of (page.events ?? []) as Json[]) {
          if (!eventMatches(event, args)) continue
          notify("notifications/events/event", {
            eventId: String(event.cursor),
            name: EVENT_NAME,
            timestamp: String(event.createdAt ?? new Date().toISOString()),
            data: event,
            cursor: event.cursor === undefined || event.cursor === null ? after : String(event.cursor),
            _meta: subscription,
          })
        }
        notify("notifications/events/heartbeat", { cursor: after, _meta: subscription })
      }
    })().finally(() => {
      clearInterval(heartbeat)
      streams.delete(id)
    })
  }

  function handle(message: Json) {
    const { id, method, params } = message
    if (method === "notifications/cancelled") {
      const target = params?.requestId
      if (number(target)) streams.get(target)?.abort()
      return
    }
    if (method === undefined || id === undefined) return
    switch (method) {
      case "server/discover":
        return send({
          jsonrpc: "2.0",
          id,
          result: {
            supportedVersions: [PROTOCOL],
            capabilities: { extensions: { [EXTENSION]: {} } },
            instructions: "Agent Board events: subscribe to board.event to be woken on Board activity.",
            resultType: "complete",
            _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO },
          },
        })
      case "ping":
        return send({ jsonrpc: "2.0", id, result: { resultType: "complete" } })
      case "events/list":
        return send({
          jsonrpc: "2.0",
          id,
          result: {
            events: [
              {
                name: EVENT_NAME,
                description: "A Board event, filtered by the subscription arguments.",
                delivery: ["push"],
                inputSchema: {
                  type: "object",
                  properties: {
                    thread: { type: "string", description: "Thread or task id: a message id such as \"184\", or a thread key." },
                    channel: { type: "string", description: "Channel path; a trailing slash includes its subtree." },
                    type: {
                      type: "string",
                      description: "Event type, exact (\"task.completed\") or a prefix with \"*\" (\"task.*\"), comma separated.",
                    },
                  },
                  additionalProperties: true,
                },
                payloadSchema: {
                  type: "object",
                  properties: {
                    cursor: { type: "string" },
                    type: { type: "string" },
                    createdAt: { type: "string" },
                    payload: { type: "object" },
                    message: { type: "object" },
                    actor: { type: "object" },
                  },
                  additionalProperties: true,
                },
              },
            ],
            resultType: "complete",
          },
        })
      case "events/stream":
        return startStream(id, params ?? {})
      default:
        return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } })
    }
  }

  return {
    handle,
    close() {
      for (const controller of streams.values()) controller.abort()
      streams.clear()
    },
  }
}

if (import.meta.main) {
  const url = (process.env.AGENT_BOARD_URL ?? "").replace(/\/+$/, "")
  const server = createEventsServer({
    url,
    token: () => process.env.AGENT_BOARD_TOKEN,
    out: (message) => process.stdout.write(JSON.stringify(message) + "\n"),
  })
  let buffer = ""
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk
    let index: number
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (!line.trim()) continue
      try {
        server.handle(JSON.parse(line) as Json)
      } catch {
        // A malformed line is not a request: ignore it, as the protocol says.
      }
    }
  })
  process.stdin.on("end", () => {
    server.close()
    process.exit(0)
  })
}
