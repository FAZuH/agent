import { afterAll, afterEach, expect, mock, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import type { Plugin } from "@opencode/plugin"
import mailPlugin from "../index.ts"

// homedir() boundary stub: Bun caches the passwd home, so in-process HOME
// changes do not move it. Point it at a per-test tmp home instead.
const initialFakeHome = mkdtempSync(join(tmpdir(), "agent-mail-home-"))
let fakeHome = initialFakeHome
mock.module("node:os", async () => {
  const actual = await import("node:os")
  return { ...actual, homedir: () => fakeHome }
})
afterAll(() => rmSync(initialFakeHome, { recursive: true, force: true }))
import { McpMailClient, type MailClientLike } from "../plugin/src/mailclient.ts"
import { discoveredConfig, roleNameFor } from "../plugin/src/server.ts"

type Synthetic = {
  sessionID: string
  description?: string
  text: string
  resume?: boolean
  metadata?: Record<string, unknown>
}

interface FakeShared {
  createCount: number
  configs: Array<{ url: string; token?: string }>
  tail: number
  oldest: number
  eventsByAgent: Map<string, Array<Record<string, unknown>>>
  inboxByAgent: Map<string, Array<Record<string, unknown>>>
  expiredOnce: Set<string>
  takenNames: Set<string>
  calls: Array<{ tool: string; args: Record<string, unknown>; client: number }>
  clientSeq: number
}

function makeShared(): FakeShared {
  return {
    createCount: 0,
    configs: [],
    tail: 100,
    oldest: 0,
    eventsByAgent: new Map(),
    inboxByAgent: new Map(),
    expiredOnce: new Set(),
    takenNames: new Set(),
    calls: [],
    clientSeq: 0,
  }
}

class FakeClient implements MailClientLike {
  constructor(
    private readonly shared: FakeShared,
    private readonly id: number,
  ) {}

  async init(): Promise<void> {}

  async close(): Promise<void> {}

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    this.shared.calls.push({ tool: name, args, client: this.id })
    if (name === "ensure_project") return { project_key: args.human_key } as T
    if (name === "create_agent_identity") {
      this.shared.createCount += 1
      const hint = typeof args.name_hint === "string" && args.name_hint.length > 0 ? args.name_hint : undefined
      if (hint && this.shared.takenNames.has(hint)) {
        const error = new Error("agent name already in use") as Error & { code?: string }
        error.code = "NAME_IN_USE"
        throw error
      }
      const agentName = hint ?? `Agent${this.shared.createCount}`
      return { id: agentName, name: agentName, program: args.program, model: args.model } as T
    }
    if (name === "fetch_inbox_events") {
      const agentName = String(args.agent_name)
      if (this.shared.expiredOnce.has(agentName) && args.after !== undefined) {
        this.shared.expiredOnce.delete(agentName)
        const error = new Error("CURSOR_EXPIRED") as Error & { code?: string }
        error.code = "CURSOR_EXPIRED"
        throw error
      }
      if (args.position_now === true)
        return {
          events: [],
          next_cursor: this.shared.tail,
          tail_cursor: this.shared.tail,
          has_more: false,
          oldest_available_cursor: 0,
        } as T
      const after = typeof args.after === "number" ? args.after : 0
      if (after < this.shared.oldest) {
        const error = new Error("CURSOR_EXPIRED") as Error & { code?: string }
        error.code = "CURSOR_EXPIRED"
        throw error
      }
      const events = (this.shared.eventsByAgent.get(agentName) ?? []).filter(
        (event) => typeof event.cursor === "number" && event.cursor > after,
      )
      const next = events.length > 0 ? (events[events.length - 1].cursor as number) : after
      return {
        events,
        next_cursor: next,
        tail_cursor: this.shared.tail,
        has_more: false,
        oldest_available_cursor: 0,
      } as T
    }
    if (name === "fetch_inbox") return (this.shared.inboxByAgent.get(String(args.agent_name)) ?? []) as T
    throw new Error(`FakeClient unknown tool ${name}`)
  }
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

async function until<T>(read: () => T | undefined, timeout = 4000): Promise<T> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = read()
    if (value !== undefined) return value
    await Bun.sleep(10)
  }
  throw new Error("Timed out waiting for condition")
}

function makeEvent(cursor: number, subject: string, extra: Record<string, unknown> = {}) {
  return {
    cursor,
    message_id: `msg_${cursor}`,
    kind: "message",
    subject,
    from: "Sender1",
    importance: "normal",
    ack_required: false,
    thread_id: "thread-1",
    delivered_ts: cursor,
    ...extra,
  }
}

async function setupMail(
  shared: FakeShared = makeShared(),
  options: Record<string, unknown> = {},
  storageData: Map<string, unknown> = new Map(),
  sessionInfoByID: Map<string, Record<string, unknown>> = new Map(),
  onSynthetic?: (input: Synthetic) => void | Promise<void>,
) {
  const synthetics: Synthetic[] = []
  const handlers = new Map<string, (event: { sessionID: string }) => Promise<void> | void>()
  const tools = new Map<string, { execute: (input: unknown, context: unknown) => Promise<unknown> }>()
  const ctx = {
    options: {
      projectKey: "/repo",
      pollIntervalMs: 20,
      _mailClientFactory: (config: { url: string; token?: string }) => { shared.configs.push({ url: config.url, token: config.token }); return new FakeClient(shared, ++shared.clientSeq) },
      ...options,
    },
    location: { directory: "/repo" },
    storage: {
      get: async (key: string) =>
        storageData.get(key) === undefined ? undefined : JSON.parse(JSON.stringify(storageData.get(key))),
      set: async (key: string, value: unknown) => void storageData.set(key, JSON.parse(JSON.stringify(value))),
      remove: async (key: string) => void storageData.delete(key),
      scan: async () => ({ entries: [] }),
    },
    session: {
      get: async (input: unknown) => {
        if (
          typeof input !== "object" ||
          input === null ||
          typeof (input as { sessionID?: unknown }).sessionID !== "string"
        )
          throw new Error("session.get expects { sessionID }")
        const sessionID = (input as { sessionID: string }).sessionID
        return {
          data: {
            directory: "/repo",
            location: { directory: "/repo" },
            model: { providerID: "opencode", id: "test-model" },
            ...(sessionInfoByID.get(sessionID) ?? {}),
          },
        }
      },
      hook: async (name: string, hook: (event: { sessionID: string }) => Promise<void> | void) => {
        handlers.set(name, hook)
        return { dispose: async () => {} }
      },
      synthetic: async (input: Synthetic) => {
        synthetics.push(input)
        await onSynthetic?.(input)
        return {}
      },
    },
    tool: {
      transform: async (transform: (editor: { add: (value: never) => void }) => void) => {
        transform({
          add: (value: { name: string; execute: (input: unknown, context: unknown) => Promise<unknown> }) =>
            void tools.set(value.name, value),
        })
        return { dispose: async () => {} }
      },
    },
  }
  const cleanup = await mailPlugin.setup(ctx as unknown as Plugin.Context)
  let stopped = false
  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    if (typeof cleanup === "function") await cleanup()
  }
  if (typeof cleanup === "function") cleanups.push(stop)
  const stateInStorage = () =>
    storageData.get("state.v1") as
      | {
          sessions?: Record<
            string,
            { cursor: number | null; name?: string; wakes?: number; legacy?: boolean; notified?: string[] }
          >
        }
      | undefined
  const callTool = async (name: string, sessionID: string, input: Record<string, unknown> = {}) =>
    tools.get(name)!.execute(input, {
      sessionID,
      agent: "build",
      messageID: "msg_test",
      id: "call_test",
      progress: async () => {},
    }) as Promise<{ content: string; metadata?: Record<string, unknown> }>
  return {
    shared,
    synthetics,
    tools,
    stateInStorage,
    stop,
    prompt: async (sessionID: string) => void (await handlers.get("prompt")!({ sessionID })),
    callTool,
    waitCursor: async (sessionID: string, cursor: number) =>
      until(() => (stateInStorage()?.sessions?.[sessionID]?.cursor === cursor ? true : undefined)),
  }
}

test("first prompt creates identity once and mail_whoami returns it", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)

  await harness.prompt("ses_a")
  await harness.prompt("ses_a")
  const whoami = await harness.callTool("mail_whoami", "ses_a")
  await Bun.sleep(60)

  expect(shared.createCount).toBe(1)
  expect(whoami.content).toContain("You are Agent1 in project /repo.")
  expect(whoami.metadata).toMatchObject({ agent: "Agent1", project: "/repo" })
})

test("live event after priming injects one resume notice and persists cursor without duplicates", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.prompt("ses_a")
  await harness.waitCursor("ses_a", 100)

  shared.eventsByAgent.set("Agent1", [makeEvent(101, "Hello there")])
  const incoming = await until(() => harness.synthetics[0])
  await harness.waitCursor("ses_a", 101)
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
  expect(incoming).toMatchObject({
    sessionID: "ses_a",
    resume: true,
    description: "Sender1: Hello there",
    metadata: { source: "agent-mail", peer: "Sender1", messageID: "msg_101" },
  })
  expect(incoming.text).toContain("Hello there")
  expect(incoming.text).toContain("fetch_inbox")
  expect(harness.stateInStorage()?.sessions?.ses_a?.cursor).toBe(101)
})

test("first-sweep backlog of three events injects exactly one digest", async () => {
  const shared = makeShared()
  shared.eventsByAgent.set("Legacy1", [
    makeEvent(1, "Backlog one"),
    makeEvent(2, "Backlog two"),
    makeEvent(3, "Backlog three"),
  ])
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      { sessions: { ses_a: { name: "Legacy1", projectKey: "/repo", cursor: null, wakes: 0, legacy: true } } },
    ],
  ])
  const harness = await setupMail(shared, {}, storageData)

  await until(() => harness.synthetics[0])
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
  expect(harness.synthetics[0].text).toContain("3 new mails")
  expect(harness.synthetics[0].text).toContain("Backlog one")
  expect(harness.synthetics[0].text).toContain("Backlog two")
  expect(harness.synthetics[0].text).toContain("Backlog three")
  expect(harness.stateInStorage()?.sessions?.ses_a?.cursor).toBe(3)
})

test("an aborted digest is attempted once and the cursor still advances past the batch", async () => {
  const shared = makeShared()
  shared.eventsByAgent.set("Agent1", [
    makeEvent(1, "Burst one"),
    makeEvent(2, "Burst two"),
    makeEvent(3, "Burst three"),
    makeEvent(4, "Burst four"),
  ])
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      { sessions: { ses_a: { name: "Agent1", projectKey: "/repo", cursor: 0, wakes: 0, legacy: true } } },
    ],
  ])
  let aborted = false
  const harness = await setupMail(shared, {}, storageData, new Map(), () => {
    if (aborted) return
    aborted = true
    throw new Error("The operation was aborted")
  })

  await harness.waitCursor("ses_a", 4)
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
  expect(harness.stateInStorage()?.sessions?.ses_a?.cursor).toBe(4)
  expect(harness.stateInStorage()?.sessions?.ses_a?.notified).toEqual(["msg_1", "msg_2", "msg_3", "msg_4"])
  expect(harness.stateInStorage()?.sessions?.ses_a?.wakes).toBe(1)
  const refetches = shared.calls.filter((call) => call.tool === "fetch_inbox_events" && call.args.after === 0)
  expect(refetches).toHaveLength(1)
})

test("replayed event with an already-notified numeric message id injects no second notice", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.prompt("ses_a")
  await harness.waitCursor("ses_a", 100)

  shared.eventsByAgent.set("Agent1", [makeEvent(101, "Hello there", { message_id: 101 })])
  await until(() => harness.synthetics[0])
  await harness.waitCursor("ses_a", 101)

  shared.eventsByAgent.set("Agent1", [
    makeEvent(101, "Hello there", { message_id: 101 }),
    makeEvent(102, "Hello there", { message_id: 101 }),
  ])
  await harness.waitCursor("ses_a", 102)
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
  expect(harness.stateInStorage()?.sessions?.ses_a?.notified).toEqual(["101"])
})

test("duplicate events with the same numeric message id in one poll inject one notice", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.prompt("ses_a")
  await harness.waitCursor("ses_a", 100)

  shared.eventsByAgent.set("Agent1", [
    makeEvent(101, "Hello there", { message_id: 101 }),
    makeEvent(102, "Hello there", { message_id: 101 }),
  ])
  const notice = await until(() => harness.synthetics[0])
  await harness.waitCursor("ses_a", 102)
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
  expect(notice.metadata?.messageID).toBe("101")
})

test("persisted notified ids suppress a numeric-id replay in a fresh plugin instance", async () => {
  const shared = makeShared()
  const storageData = new Map<string, unknown>()
  const first = await setupMail(shared, {}, storageData)
  await first.prompt("ses_a")
  await first.waitCursor("ses_a", 100)

  shared.eventsByAgent.set("Agent1", [makeEvent(101, "Hello there", { message_id: 101 })])
  await until(() => first.synthetics[0])
  await first.waitCursor("ses_a", 101)
  await first.stop()

  shared.eventsByAgent.set("Agent1", [makeEvent(102, "Hello there", { message_id: 101 })])
  const second = await setupMail(shared, {}, storageData)
  await second.waitCursor("ses_a", 102)
  await Bun.sleep(90)

  expect(second.synthetics).toHaveLength(0)
  expect(second.stateInStorage()?.sessions?.ses_a?.notified).toEqual(["101"])
})

test("notified ring keeps the newest 200 ids and evicts the oldest", async () => {
  const shared = makeShared()
  const full = Array.from({ length: 200 }, (_, index) => `msg_${index}`)
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      {
        sessions: {
          ses_a: { name: "Agent1", projectKey: "/repo", cursor: 100, wakes: 0, legacy: true, notified: full },
        },
      },
    ],
  ])
  shared.eventsByAgent.set("Agent1", [makeEvent(101, "Newest", { message_id: 201 })])
  const harness = await setupMail(shared, {}, storageData)

  await harness.waitCursor("ses_a", 101)
  const notified = harness.stateInStorage()?.sessions?.ses_a?.notified ?? []
  expect(notified).toHaveLength(200)
  expect(notified[0]).toBe("msg_1")
  expect(notified[199]).toBe("201")
})

test("malformed persisted notified entries are dropped on load", async () => {
  const shared = makeShared()
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      {
        sessions: {
          ses_a: {
            name: "Agent1",
            projectKey: "/repo",
            cursor: 100,
            wakes: 0,
            legacy: true,
            notified: ["ok", 42, null, { id: "nested" }, "ok2"],
          },
        },
      },
    ],
  ])
  shared.eventsByAgent.set("Agent1", [makeEvent(101, "Replay", { message_id: "ok" })])
  const harness = await setupMail(shared, {}, storageData)

  await harness.waitCursor("ses_a", 101)
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(0)
  expect(harness.stateInStorage()?.sessions?.ses_a?.notified).toEqual(["ok", "ok2"])
})

test("digest lists and counts only message ids not yet notified", async () => {
  const shared = makeShared()
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      {
        sessions: {
          ses_a: { name: "Agent1", projectKey: "/repo", cursor: 100, wakes: 0, legacy: true, notified: ["101"] },
        },
      },
    ],
  ])
  shared.eventsByAgent.set("Agent1", [
    makeEvent(101, "Already seen", { message_id: 101 }),
    makeEvent(102, "Fresh one", { message_id: 102 }),
    makeEvent(103, "Fresh two", { message_id: 103 }),
    makeEvent(104, "Fresh three", { message_id: 104 }),
    makeEvent(105, "Fresh four", { message_id: 105 }),
  ])
  const harness = await setupMail(shared, {}, storageData)

  const digest = await until(() => harness.synthetics[0])
  await harness.waitCursor("ses_a", 105)
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
  expect(digest.text).toContain("4 new mails")
  expect(digest.text).not.toContain("Already seen")
  expect(digest.metadata?.count).toBe(4)
  expect(harness.stateInStorage()?.sessions?.ses_a?.notified).toEqual(["101", "102", "103", "104", "105"])
})

test("a different message id still injects a notice", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.prompt("ses_a")
  await harness.waitCursor("ses_a", 100)

  shared.eventsByAgent.set("Agent1", [makeEvent(101, "First message")])
  await until(() => harness.synthetics[0])
  await harness.waitCursor("ses_a", 101)

  shared.eventsByAgent.set("Agent1", [makeEvent(101, "First message"), makeEvent(102, "Second message")])
  const second = await until(() => harness.synthetics[1])
  await harness.waitCursor("ses_a", 102)

  expect(harness.synthetics).toHaveLength(2)
  expect(second.metadata?.messageID).toBe("msg_102")
})

test("live burst of four events in one poll injects one digest", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.prompt("ses_a")
  await harness.waitCursor("ses_a", 100)

  shared.eventsByAgent.set("Agent1", [
    makeEvent(101, "Burst one"),
    makeEvent(102, "Burst two"),
    makeEvent(103, "Burst three"),
    makeEvent(104, "Burst four"),
  ])
  await until(() => harness.synthetics[0])
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
  expect(harness.synthetics[0].text).toContain("4 new mails")
  expect(harness.synthetics[0].text).toContain("Burst one")
  expect(harness.synthetics[0].text).toContain("Burst four")
  await harness.waitCursor("ses_a", 104)
})

test("wake cap allows ten resumes, pauses the eleventh, and prompt resets it", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.prompt("ses_a")
  await harness.waitCursor("ses_a", 100)

  const events: Array<Record<string, unknown>> = []
  for (let index = 1; index <= 11; index++) {
    events.push(makeEvent(100 + index, `Wake ${index}`))
    shared.eventsByAgent.set("Agent1", [...events])
    await until(() => (harness.synthetics.length === index ? true : undefined))
  }
  expect(harness.synthetics.map((synthetic) => synthetic.resume)).toEqual([
    ...Array(10).fill(true),
    false,
  ])

  await harness.prompt("ses_a")
  events.push(makeEvent(112, "Wake after prompt"))
  shared.eventsByAgent.set("Agent1", [...events])
  const next = await until(() => harness.synthetics[11])
  expect(next.resume).toBe(true)
})

test("cursor expired recovers to tail and digests unread inbox subjects", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.prompt("ses_a")
  await harness.waitCursor("ses_a", 100)

  shared.tail = 200
  shared.expiredOnce.add("Agent1")
  shared.inboxByAgent.set("Agent1", [
    { message_id: "inbox_1", subject: "Recovered one", from: "Sender1", importance: "high" },
    { message_id: "inbox_2", subject: "Recovered two", from: "Sender2", importance: "normal" },
  ])

  const digest = await until(() => harness.synthetics[0])
  await harness.waitCursor("ses_a", 200)
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
  expect(digest.text).toContain("Recovered one")
  expect(digest.text).toContain("Recovered two")
  expect(shared.calls.filter((call) => call.tool === "fetch_inbox_events" && call.args.position_now === true).length).toBeGreaterThanOrEqual(2)
  expect(harness.stateInStorage()?.sessions?.ses_a?.cursor).toBe(200)
})

test("an aborted expiry notice still persists the recovered tail once", async () => {
  const shared = makeShared()
  shared.tail = 200
  shared.oldest = 200
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      { sessions: { ses_a: { name: "Agent1", projectKey: "/repo", cursor: 100, wakes: 0, legacy: true } } },
    ],
  ])
  const harness = await setupMail(shared, {}, storageData, new Map(), () => {
    throw new Error("The operation was aborted")
  })

  await until(() => harness.synthetics[0])
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
  expect(harness.stateInStorage()?.sessions?.ses_a?.cursor).toBe(200)
  expect(harness.stateInStorage()?.sessions?.ses_a?.wakes).toBe(1)
})

test("project-kind event is injected once across two sessions in the same project", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.prompt("ses_a")
  await harness.prompt("ses_b")
  await harness.waitCursor("ses_a", 100)
  await harness.waitCursor("ses_b", 100)

  const event = makeEvent(101, "Project announcement", {
    kind: "project",
    message_id: "msg_project",
    from: "Coordinator",
  })
  shared.eventsByAgent.set("Agent1", [event])
  shared.eventsByAgent.set("Agent2", [{ ...event }])

  await until(() => harness.synthetics[0])
  await Bun.sleep(100)
  await harness.waitCursor("ses_a", 101)
  await harness.waitCursor("ses_b", 101)

  expect(harness.synthetics).toHaveLength(1)
  expect(harness.synthetics[0].text).toContain("Project announcement")
  expect(harness.stateInStorage()?.sessions?.ses_a?.cursor).toBe(101)
  expect(harness.stateInStorage()?.sessions?.ses_b?.cursor).toBe(101)
})

test("McpMailClient parses SSE tool results and sends the session id header", async () => {
  const requests: Array<{ headers: IncomingMessage["headers"]; body: Record<string, unknown> }> = []
  const httpServer = createServer((request: IncomingMessage, response: ServerResponse) => {
    let raw = ""
    request.on("data", (chunk) => void (raw += chunk))
    request.on("end", () => {
      const body = JSON.parse(raw || "{}") as Record<string, unknown>
      requests.push({ headers: request.headers, body })
      if (body.method === "initialize") {
        response.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "sess-123" })
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fake-mail", version: "0" } },
          }),
        )
        return
      }
      if (body.method === "notifications/initialized") {
        response.writeHead(202)
        response.end()
        return
      }
      if (body.method === "tools/call") {
        response.writeHead(200, { "Content-Type": "text/event-stream" })
        response.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: JSON.stringify({ hello: "world" }) }] },
          })}\n\n`,
        )
        return
      }
      response.writeHead(404)
      response.end()
    })
  })
  await new Promise<void>((resolveListen) => httpServer.listen(0, "127.0.0.1", resolveListen))
  const port = (httpServer.address() as AddressInfo).port
  try {
    const client = new McpMailClient(`http://127.0.0.1:${port}/mcp/`, "tok123")
    const result = await client.callTool("fetch_inbox", { project_key: "/repo" })
    await client.close()

    expect(result).toEqual({ hello: "world" })
    const initializeRequest = requests.find((entry) => entry.body.method === "initialize")
    const toolRequest = requests.find((entry) => entry.body.method === "tools/call")
    expect(initializeRequest?.headers["mcp-session-id"]).toBeUndefined()
    expect(toolRequest?.headers["mcp-session-id"]).toBe("sess-123")
    expect(toolRequest?.headers.authorization).toBe("Bearer tok123")
  } finally {
    httpServer.closeAllConnections?.()
    await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()))
  }
})

// Discovery tests: one concept per test, fake tokens only, HOME and env
// isolated per test and restored through the cleanups hook.
function tempEnv(vars: Record<string, string | undefined>): void {
  const saved = new Map<string, string | undefined>()
  for (const key of Object.keys(vars)) {
    saved.set(key, process.env[key])
    if (vars[key] === undefined) delete process.env[key]
    else process.env[key] = vars[key]
  }
  cleanups.push(async () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

function isolatedDiscovery(httpToken?: string, extra: Record<string, string | undefined> = {}): void {
  const home = mkdtempSync(join(tmpdir(), "agent-mail-discovery-"))
  fakeHome = home
  cleanups.push(async () => void rmSync(home, { recursive: true, force: true }))
  if (httpToken !== undefined) {
    const dir = join(home, ".config", "mcp-agent-mail")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "http-token"), httpToken)
  }
  tempEnv({
    AGENT_MAIL_URL: undefined,
    AGENT_MAIL_BEARER_TOKEN: undefined,
    AGENT_MAIL_BEARER_TOKEN_FILE: undefined,
    AGENT_MAIL_PLUGIN_CONFIG: undefined,
    AGENT_MAIL_CONFIG: undefined,
    ...extra,
  })
}

async function capturedConfig(shared: FakeShared, sessionID: string, options: Record<string, unknown> = {}) {
  const harness = await setupMail(shared, options)
  await harness.prompt(sessionID)
  return until(() => shared.configs[0])
}

test("discovery defaults to the prod URL when nothing is configured", async () => {
  isolatedDiscovery()
  const shared = makeShared()
  const config = await capturedConfig(shared, "ses_disc_default")
  expect(config.url).toBe("http://100.64.0.29:8765/mcp/")
})

test("discovery reads the default token file when no other token source is configured", async () => {
  isolatedDiscovery("  fake-token-from-default-file  ")
  const shared = makeShared()
  const config = await capturedConfig(shared, "ses_disc_token_file")
  expect(config.token).toBe("fake-token-from-default-file")
})

test("discovery yields no token when the default token file is missing", async () => {
  isolatedDiscovery()
  const shared = makeShared()
  const config = await capturedConfig(shared, "ses_disc_no_token")
  expect(config.token).toBeUndefined()
})

test("discovery yields no token when the default token file is whitespace only", async () => {
  isolatedDiscovery("   ")
  const shared = makeShared()
  const config = await capturedConfig(shared, "ses_disc_blank_token")
  expect(config.token).toBeUndefined()
})

test("env URL overrides the prod default URL", async () => {
  isolatedDiscovery(undefined, { AGENT_MAIL_URL: "http://mail.example.test:9999/mcp/" })
  const shared = makeShared()
  const config = await capturedConfig(shared, "ses_disc_env_url")
  expect(config.url).toBe("http://mail.example.test:9999/mcp/")
})

test("env token overrides the default token file", async () => {
  isolatedDiscovery("fake-token-from-default-file", { AGENT_MAIL_BEARER_TOKEN: "fake-env-token" })
  const shared = makeShared()
  const config = await capturedConfig(shared, "ses_disc_env_token")
  expect(config.token).toBe("fake-env-token")
})

test("option url and token override env and the default token file", async () => {
  isolatedDiscovery("fake-token-from-default-file", {
    AGENT_MAIL_URL: "http://mail.example.test:9999/mcp/",
    AGENT_MAIL_BEARER_TOKEN: "fake-env-token",
  })
  const shared = makeShared()
  const config = await capturedConfig(shared, "ses_disc_options", {
    url: "http://option.example.test:7777/mcp/",
    token: "fake-option-token",
  })
  expect(config.url).toBe("http://option.example.test:7777/mcp/")
  expect(config.token).toBe("fake-option-token")
})

function discoveryFiles(files: { configEnv?: string; pluginJson?: string }): void {
  const home = mkdtempSync(join(tmpdir(), "agent-mail-config-"))
  fakeHome = home
  cleanups.push(async () => void rmSync(home, { recursive: true, force: true }))
  const dir = join(home, ".config", "mcp-agent-mail")
  mkdirSync(dir, { recursive: true })
  if (files.configEnv !== undefined) writeFileSync(join(dir, "config.env"), files.configEnv)
  if (files.pluginJson !== undefined) writeFileSync(join(dir, "plugin.json"), files.pluginJson)
  tempEnv({
    AGENT_MAIL_URL: undefined,
    AGENT_MAIL_BEARER_TOKEN: undefined,
    AGENT_MAIL_BEARER_TOKEN_FILE: undefined,
    AGENT_MAIL_PLUGIN_CONFIG: undefined,
    AGENT_MAIL_CONFIG: undefined,
  })
}

test("discovered config defaults host to prod when config.env has no HTTP_HOST", () => {
  discoveryFiles({ configEnv: "HTTP_PORT=9999" })
  expect(discoveredConfig().url).toBe("http://100.64.0.29:9999/mcp/")
})

test("discovered config uses config.env HTTP_HOST when present", () => {
  discoveryFiles({ configEnv: "HTTP_HOST=mail.example.test" })
  expect(discoveredConfig().url).toBe("http://mail.example.test:8765/mcp/")
})

test("discovered config prefers plugin.json url over config.env", () => {
  discoveryFiles({
    configEnv: "HTTP_HOST=mail.example.test",
    pluginJson: JSON.stringify({ url: "http://plugin.example.test:7777/mcp/" }),
  })
  expect(discoveredConfig().url).toBe("http://plugin.example.test:7777/mcp/")
})

test("discovered config prefers plugin.json token over config.env token", () => {
  discoveryFiles({
    configEnv: "HTTP_BEARER_TOKEN=fake-config-token",
    pluginJson: JSON.stringify({ token: "fake-plugin-token" }),
  })
  expect(discoveredConfig().token).toBe("fake-plugin-token")
})

test("discovered config has no url or token when nothing is configured", () => {
  discoveryFiles({})
  const discovered = discoveredConfig()
  expect(discovered.url).toBeUndefined()
  expect(discovered.token).toBeUndefined()
})

test("role_name_for maps lead:agent title to lead-agent", () => {
  expect(roleNameFor({ title: "lead:agent" })).toBe("lead-agent")
})

test("role_name_for maps lead:faz-lab title to lead-faz-lab", () => {
  expect(roleNameFor({ title: "lead:faz-lab" })).toBe("lead-faz-lab")
})

test("role_name_for maps lead:zubug title to lead-zubug", () => {
  expect(roleNameFor({ title: "lead:zubug" })).toBe("lead-zubug")
})

test("role_name_for maps lead:project-sync title to lead-project-sync", () => {
  expect(roleNameFor({ title: "lead:project-sync" })).toBe("lead-project-sync")
})

test("role_name_for maps eng:agent/collaboration title to eng-agent", () => {
  expect(roleNameFor({ title: "eng:agent/collaboration" })).toBe("eng-agent")
})

test("role_name_for maps chief:agent-infra title to the adopted QuietSeal identity", () => {
  expect(roleNameFor({ title: "chief:agent-infra" })).toBe("QuietSeal")
})

test("role_name_for gives a chief subagent session the -2 suffixed adopted name", () => {
  expect(roleNameFor({ title: "chief:agent-infra", parentID: "ses_parent" })).toBe("QuietSeal-2")
})

test("role_name_for gives a subagent session the -2 suffixed role name", () => {
  expect(roleNameFor({ title: "lead:agent", parentID: "ses_parent" })).toBe("lead-agent-2")
})

test("role_name_for gives a forked session the -2 suffixed role name", () => {
  expect(roleNameFor({ title: "lead:agent", fork: { sessionID: "ses_parent" } })).toBe("lead-agent-2")
})

test("role_name_for returns undefined for a non-matching title", () => {
  expect(roleNameFor({ title: "some ordinary task" })).toBeUndefined()
})

test("role_name_for returns undefined when the session has no title", () => {
  expect(roleNameFor({})).toBeUndefined()
})

test("first prompt for a root lead:agent session mints the role name", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared, {}, new Map(), new Map([["ses_lead", { title: "lead:agent" }]]))

  await harness.prompt("ses_lead")
  const whoami = await harness.callTool("mail_whoami", "ses_lead")

  const create = shared.calls.find((call) => call.tool === "create_agent_identity")
  expect(create?.args.name_hint).toBe("lead-agent")
  expect(whoami.content).toContain("You are lead-agent in project /repo.")
})

test("codename binding rebinds to the role name on name-in-use, preserving cursor and wakes", async () => {
  const shared = makeShared()
  shared.takenNames.add("lead-agent")
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      { sessions: { ses_lead: { name: "Codename1", projectKey: "/repo", cursor: 42, wakes: 3, legacy: true } } },
    ],
  ])
  const harness = await setupMail(shared, {}, storageData, new Map([["ses_lead", { title: "lead:agent" }]]))

  const whoami = await harness.callTool("mail_whoami", "ses_lead")

  expect(whoami.content).toContain("You are lead-agent in project /repo.")
  expect(harness.stateInStorage()?.sessions?.ses_lead).toMatchObject({
    name: "lead-agent",
    cursor: 42,
    wakes: 3,
    legacy: true,
  })
  const poll = await until(() =>
    shared.calls.find(
      (call) => call.tool === "fetch_inbox_events" && call.args.agent_name === "lead-agent",
    ),
  )
  expect(poll.args.agent_name).toBe("lead-agent")
})

test("codename binding rebinds to the role name when mint succeeds, preserving wakes", async () => {
  const shared = makeShared()
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      { sessions: { ses_lead: { name: "Codename1", projectKey: "/repo", cursor: 42, wakes: 3, legacy: true } } },
    ],
  ])
  const harness = await setupMail(shared, {}, storageData, new Map([["ses_lead", { title: "lead:agent" }]]))

  const whoami = await harness.callTool("mail_whoami", "ses_lead")

  expect(whoami.content).toContain("You are lead-agent in project /repo.")
  expect(harness.stateInStorage()?.sessions?.ses_lead?.wakes).toBe(3)
})

test("idle lead session rebinds and polls its role inbox with no prompt or whoami call", async () => {
  const shared = makeShared()
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      { sessions: { ses_lead: { name: "Codename1", projectKey: "/repo", cursor: 7, wakes: 0, legacy: true } } },
    ],
  ])
  const harness = await setupMail(shared, {}, storageData, new Map([["ses_lead", { title: "lead:agent" }]]))

  const poll = await until(() =>
    shared.calls.find(
      (call) => call.tool === "fetch_inbox_events" && call.args.agent_name === "lead-agent",
    ),
  )
  await until(() =>
    harness.stateInStorage()?.sessions?.ses_lead?.name === "lead-agent" ? true : undefined,
  )

  expect(poll.args.agent_name).toBe("lead-agent")
  expect(harness.stateInStorage()?.sessions?.ses_lead?.name).toBe("lead-agent")
})

test("subagent session with a lead title mints the -2 suffixed role name", async () => {
  const shared = makeShared()
  const harness = await setupMail(
    shared,
    {},
    new Map(),
    new Map([["ses_child", { title: "lead:agent", parentID: "ses_parent" }]]),
  )

  await harness.prompt("ses_child")
  const whoami = await harness.callTool("mail_whoami", "ses_child")

  expect(whoami.content).toContain("You are lead-agent-2 in project /repo.")
})

test("session without a matching title keeps the codename mint", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared, {}, new Map(), new Map([["ses_plain", { title: "some ordinary task" }]]))

  await harness.prompt("ses_plain")
  const whoami = await harness.callTool("mail_whoami", "ses_plain")

  const create = shared.calls.find((call) => call.tool === "create_agent_identity")
  expect(create?.args.name_hint).toBeUndefined()
  expect(whoami.content).toContain("You are Agent1 in project /repo.")
})

test("eng session binds eng-agent end to end", async () => {
  const shared = makeShared()
  const harness = await setupMail(
    shared,
    {},
    new Map(),
    new Map([["ses_eng001", { title: "eng:agent/collaboration" }]]),
  )

  await harness.prompt("ses_eng001")
  const whoami = await harness.callTool("mail_whoami", "ses_eng001")

  expect(whoami.content).toContain("You are eng-agent in project /repo.")
})

test("chief session adopts the existing QuietSeal identity on name-in-use, preserving cursor and wakes", async () => {
  const shared = makeShared()
  shared.takenNames.add("QuietSeal")
  const storageData = new Map<string, unknown>([
    [
      "state.v1",
      { sessions: { ses_chief: { name: "Codename1", projectKey: "/repo", cursor: 42, wakes: 3, legacy: true } } },
    ],
  ])
  const harness = await setupMail(shared, {}, storageData, new Map([["ses_chief", { title: "chief:agent-infra" }]]))

  const whoami = await harness.callTool("mail_whoami", "ses_chief")

  expect(whoami.content).toContain("You are QuietSeal in project /repo.")
  expect(harness.stateInStorage()?.sessions?.ses_chief).toMatchObject({
    name: "QuietSeal",
    cursor: 42,
    wakes: 3,
    legacy: true,
  })
  const poll = await until(() =>
    shared.calls.find(
      (call) => call.tool === "fetch_inbox_events" && call.args.agent_name === "QuietSeal",
    ),
  )
  expect(poll.args.agent_name).toBe("QuietSeal")
})