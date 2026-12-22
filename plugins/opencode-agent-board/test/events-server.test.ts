import { afterEach, expect, test } from "bun:test"
import {
  createEventsServer,
  eventMatches,
  threadIDs,
  typeMatches,
  type EventsServerOptions,
} from "../plugin/src/events-server.ts"

type Json = Record<string, any>

const servers: Array<ReturnType<typeof createEventsServer>> = []
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

async function waitFor<T>(read: () => T | undefined | false, what = "a value"): Promise<T> {
  const start = performance.now()
  while (performance.now() - start < 4000) {
    const value = read()
    if (value !== undefined && value !== false) return value
    await Bun.sleep(2)
  }
  throw new Error(`timed out waiting for ${what}`)
}

/** A fetch that answers the given pages in order, then holds until aborted. */
function scriptedFetch(pages: Array<Json | Error>) {
  const calls: string[] = []
  const headers: Array<Record<string, string>> = []
  const fetch = ((input: any, init: any = {}) => {
    calls.push(String(input))
    headers.push((init.headers ?? {}) as Record<string, string>)
    const page = pages.shift()
    if (page instanceof Error) return Promise.reject(page)
    if (page !== undefined) return Promise.resolve(Response.json(page))
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
    })
  }) as unknown as typeof globalThis.fetch
  return { calls, headers, fetch }
}

function open(options: Partial<EventsServerOptions> & { fetch: typeof globalThis.fetch }) {
  const out: Json[] = []
  const server = createEventsServer({
    url: "https://board.test/api/board",
    token: () => "secret-token",
    out: (message) => out.push(message),
    retryMs: 0,
    ...options,
  })
  servers.push(server)
  return { out, server }
}

const messageEvent = {
  cursor: "7",
  type: "message.posted",
  createdAt: "2026-12-22T12:00:00.000Z",
  payload: { channel: "agent", text: "hi", re: "184", thread: "0cf95447-52a8-4d43-a1df-3783ba912e3f" },
  message: { id: "201", re: "184", thread: "0cf95447-52a8-4d43-a1df-3783ba912e3f" },
}

// Matching

test("threadIDs reads the task id, the root and the thread key", () => {
  const task = { payload: { id: "184", thread: "0cf95447-52a8-4d43-a1df-3783ba912e3f" } }
  expect(threadIDs(task)).toContain("184")
  expect(threadIDs(task)).toContain("0cf95447-52a8-4d43-a1df-3783ba912e3f")
  expect(threadIDs(messageEvent)).toContain("184")
  expect(threadIDs(messageEvent)).toContain("201")
  expect(threadIDs({ payload: {} })).toEqual([])
})

test("typeMatches takes an exact type, a prefix with *, a list, or nothing", () => {
  expect(typeMatches("task.completed", undefined)).toBe(true)
  expect(typeMatches("task.completed", "task.completed")).toBe(true)
  expect(typeMatches("task.completed", "task.*")).toBe(true)
  expect(typeMatches("task.completed", "message.posted, task.*")).toBe(true)
  expect(typeMatches("task.completed", "message.*")).toBe(false)
  expect(typeMatches("task.completed", "task")).toBe(false)
})

test("eventMatches filters by thread and type", () => {
  expect(eventMatches(messageEvent, {})).toBe(true)
  expect(eventMatches(messageEvent, { thread: "184" })).toBe(true)
  expect(eventMatches(messageEvent, { thread: "0cf95447-52a8-4d43-a1df-3783ba912e3f" })).toBe(true)
  expect(eventMatches(messageEvent, { thread: "185" })).toBe(false)
  expect(eventMatches(messageEvent, { type: "message.*" })).toBe(true)
  expect(eventMatches(messageEvent, { type: "task.*" })).toBe(false)
})

// JSON-RPC

test("server/discover advertises the events extension", () => {
  const { out, server } = open({ fetch: scriptedFetch([]).fetch })
  server.handle({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} })
  const result = out[0].result
  expect(result.supportedVersions).toEqual(["2026-07-28"])
  expect(Object.keys(result.capabilities.extensions)).toContain("io.modelcontextprotocol/events")
  expect(result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("agent-board-events")
})

test("events/list offers board.event with push delivery and filter arguments", () => {
  const { out, server } = open({ fetch: scriptedFetch([]).fetch })
  server.handle({ jsonrpc: "2.0", id: 2, method: "events/list", params: {} })
  const [event] = out[0].result.events
  expect(event.name).toBe("board.event")
  expect(event.delivery).toContain("push")
  expect(Object.keys(event.inputSchema.properties)).toEqual(["thread", "channel", "type"])
  expect(event.payloadSchema.type).toBe("object")
})

test("events/stream pushes a matching Board event with the subscription id", async () => {
  const scripted = scriptedFetch([{ events: [messageEvent], cursor: "7" }])
  const { out, server } = open({ fetch: scripted.fetch })
  server.handle({
    jsonrpc: "2.0",
    id: 5,
    method: "events/stream",
    params: { name: "board.event", arguments: { channel: "agent", type: "message.posted" }, cursor: null },
  })
  const pushed = await waitFor(() => out.find((message) => message.method === "notifications/events/event"), "an event")
  const active = out.find((message) => message.method === "notifications/events/active")
  expect(active?.params._meta["io.modelcontextprotocol/subscriptionId"]).toBe(5)
  expect(active?.params.heartbeatMs).toBe(30_000)
  expect(pushed.params.name).toBe("board.event")
  expect(pushed.params.eventId).toBe("7")
  expect(pushed.params.data.payload.text).toBe("hi")
  expect(pushed.params._meta["io.modelcontextprotocol/subscriptionId"]).toBe(5)
  await waitFor(() => out.find((message) => message.method === "notifications/events/heartbeat"))
  // A fresh watch starts at the Board's head: no after, the channel goes to the Board.
  expect(scripted.calls[0]).toBe("https://board.test/api/board/events?wait=20&channel=agent")
  expect(scripted.headers[0].authorization).toBe("Bearer secret-token")
  expect(scripted.headers[0]["x-board-profile"]).toBe("agent-board")
  expect(scripted.calls.join(" ")).not.toContain("secret-token")
})

test("a resumed watch carries on from the saved cursor", async () => {
  const scripted = scriptedFetch([{ events: [], cursor: "41" }])
  const { out, server } = open({ fetch: scripted.fetch })
  server.handle({ jsonrpc: "2.0", id: 6, method: "events/stream", params: { name: "board.event", arguments: {}, cursor: "41" } })
  await waitFor(() => scripted.calls.length > 0, "a Board call")
  const active = out.find((message) => message.method === "notifications/events/active")
  expect(active?.params.cursor).toBe("41")
  expect(scripted.calls[0]).toContain("after=41")
})

test("an event outside the filter is not pushed but the cursor still advances", async () => {
  const outside = {
    ...messageEvent,
    cursor: "8",
    payload: { ...messageEvent.payload, re: "999", thread: "other-thread" },
    message: { ...messageEvent.message, id: "999", re: "999", thread: "other-thread" },
  }
  const scripted = scriptedFetch([{ events: [outside], cursor: "8" }, { events: [], cursor: "9" }])
  const { out, server } = open({ fetch: scripted.fetch })
  server.handle({ jsonrpc: "2.0", id: 7, method: "events/stream", params: { name: "board.event", arguments: { thread: "184" } } })
  await waitFor(() => scripted.calls.length >= 2, "the next poll")
  expect(out.find((message) => message.method === "notifications/events/event")).toBeUndefined()
  expect(scripted.calls[1]).toContain("after=8")
})

test("a Board outage is reported once and the watch retries", async () => {
  const scripted = scriptedFetch([new Error("boom"), new Error("boom"), { events: [messageEvent], cursor: "7" }])
  const { out, server } = open({ fetch: scripted.fetch })
  server.handle({ jsonrpc: "2.0", id: 10, method: "events/stream", params: { name: "board.event", arguments: {} } })
  await waitFor(() => out.find((message) => message.method === "notifications/events/event"), "an event")
  expect(out.filter((message) => message.method === "notifications/events/error").length).toBe(1)
})

test("a numeric Board cursor still advances the watch", async () => {
  const scripted = scriptedFetch([{ events: [], cursor: 9 }])
  const { server } = open({ fetch: scripted.fetch })
  server.handle({ jsonrpc: "2.0", id: 9, method: "events/stream", params: { name: "board.event", arguments: {} } })
  await waitFor(() => scripted.calls.length >= 2, "the next poll")
  expect(scripted.calls[1]).toContain("after=9")
})

test("cancelling the stream stops the Board calls", async () => {
  const scripted = scriptedFetch([{ events: [], cursor: "3" }])
  const { server } = open({ fetch: scripted.fetch })
  server.handle({ jsonrpc: "2.0", id: 8, method: "events/stream", params: { name: "board.event", arguments: {} } })
  await waitFor(() => scripted.calls.length >= 2, "the blocked poll")
  server.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 8 } })
  await Bun.sleep(20)
  const calls = scripted.calls.length
  await Bun.sleep(20)
  expect(scripted.calls.length).toBe(calls)
})
