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
import { discoveredConfig } from "../plugin/src/server.ts"
import { eventBus } from "./events.ts"

type Synthetic = {
  sessionID: string
  description?: string
  text: string
  resume?: boolean
  metadata?: Record<string, unknown>
}

type Command = {
  name: string
  description?: string
  execute: (input: { sessionID: string; prompt: { text: string }; delivery: string }) => Promise<{
    content: string
    metadata?: Record<string, unknown>
  }>
}

interface FakeShared {
  createCount: number
  configs: Array<{ url: string; token?: string }>
  tail: number
  oldest: number
  eventsByAgent: Map<string, Array<Record<string, unknown>>>
  inboxByAgent: Map<string, Array<Record<string, unknown>>>
  expiredOnce: Set<string>
  unreachable: Set<string>
  goneSessions: Set<string>
  calls: Array<{ tool: string; args: Record<string, unknown>; client: number }>
  clientSeq: number
  bus: ReturnType<typeof eventBus>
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
    unreachable: new Set(),
    goneSessions: new Set(),
    calls: [],
    clientSeq: 0,
    bus: eventBus(),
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
      const agentName = `Agent${this.shared.createCount}`
      return { id: agentName, name: agentName, program: args.program, model: args.model } as T
    }
    if (name === "fetch_inbox_events") {
      const agentName = String(args.agent_name)
      if (this.shared.unreachable.has(agentName)) throw new Error(`agent '${agentName}' not found`)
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
  onSynthetic?: (input: Synthetic) => void | Promise<void>,
  withCommand = true,
) {
  const synthetics: Synthetic[] = []
  const tools = new Map<string, { execute: (input: unknown, context: unknown) => Promise<unknown> }>()
  const commands = new Map<string, Command>()
  const ctx = {
    options: {
      projectKey: "/repo",
      pollIntervalMs: 20,
      _mailClientFactory: (config: { url: string; token?: string }) => { shared.configs.push({ url: config.url, token: config.token }); return new FakeClient(shared, ++shared.clientSeq) },
      ...options,
    },
    location: { directory: "/repo" },
    event: { subscribe: shared.bus.subscribe },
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
        if (shared.goneSessions.has((input as { sessionID: string }).sessionID))
          throw new Error(`Session not found: ${(input as { sessionID: string }).sessionID}`)
        return {
          data: {
            directory: "/repo",
            location: { directory: "/repo" },
            model: { providerID: "opencode", id: "test-model" },
          },
        }
      },
      hook: async () => ({ dispose: async () => {} }),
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
    ...(withCommand
      ? {
          command: {
            transform: async (transform: (editor: { add: (value: Command) => void }) => void) => {
              transform({ add: (value) => void commands.set(value.name, value) })
              return { dispose: async () => {} }
            },
          },
        }
      : {}),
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
            {
              cursor: number | null
              notified?: string[]
              watches?: Array<{ name: string; projectKey: string; cursor: number | null }>
            }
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
  const runCommand = async (name: string, sessionID: string, prompt = "") => {
    const command = commands.get(name)
    if (!command) throw new Error(`Unknown command ${name}`)
    return command.execute({ sessionID, prompt: { text: prompt }, delivery: "queue" })
  }
  return {
    shared,
    synthetics,
    tools,
    commands,
    stateInStorage,
    stop,
    runCommand,
    register: async (sessionID: string, input: Record<string, unknown> = {}) =>
      void (await tools.get("mail_register")!.execute(input, {
        sessionID,
        agent: "build",
        messageID: "msg_test",
        id: "call_test",
        progress: async () => {},
      })),
    callTool,
    waitCursor: async (sessionID: string, cursor: number) =>
      until(() => (stateInStorage()?.sessions?.[sessionID]?.cursor === cursor ? true : undefined)),
  }
}

test("mail_register creates identity once and mail_whoami returns it", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)

  await harness.register("ses_a")
  await harness.register("ses_a")
  const whoami = await harness.callTool("mail_whoami", "ses_a")
  await Bun.sleep(60)

  expect(shared.createCount).toBe(1)
  expect(whoami.content).toContain("You are Agent1 in project /repo.")
  expect(whoami.metadata).toMatchObject({ agent: "Agent1", project: "/repo" })
})

test("mail_whoami creates nothing without an identity", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)

  const whoami = await harness.callTool("mail_whoami", "ses_a")
  await Bun.sleep(60)

  expect(shared.createCount).toBe(0)
  expect(whoami.content).toContain("mail_register")
})

test("mail_register starts at the tail and digests unread mail", async () => {
  const shared = makeShared()
  shared.eventsByAgent.set("Agent1", [makeEvent(99, "Old event")])
  shared.inboxByAgent.set("Agent1", [makeEvent(98, "Old unread")])
  const harness = await setupMail(shared)

  await harness.callTool("mail_register", "ses_a")
  await Bun.sleep(120)

  expect(harness.synthetics).toHaveLength(1)
  expect(harness.synthetics[0].text).toContain("Old unread")
  expect(harness.synthetics[0].text).not.toContain("Old event")
  expect(harness.stateInStorage()?.sessions?.ses_a?.cursor).toBe(100)
})

test("mail_register assigns generated identities in sequence", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)

  await harness.register("ses_a")
  await harness.register("ses_b")
  await harness.register("ses_c")

  expect(shared.createCount).toBe(3)
  expect((await harness.callTool("mail_whoami", "ses_a")).metadata).toMatchObject({ agent: "Agent1" })
  expect((await harness.callTool("mail_whoami", "ses_b")).metadata).toMatchObject({ agent: "Agent2" })
  expect((await harness.callTool("mail_whoami", "ses_c")).metadata).toMatchObject({ agent: "Agent3" })
})

test("two sessions get distinct identities", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)

  await harness.register("ses_a")
  await harness.register("ses_b")
  const first = (await harness.callTool("mail_whoami", "ses_a")).metadata?.agent
  const second = (await harness.callTool("mail_whoami", "ses_b")).metadata?.agent

  expect(first).toBe("Agent1")
  expect(second).toBe("Agent2")
  expect(first).not.toBe(second)
})

test("mail_register on a registered session keeps its identity", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")

  await harness.register("ses_a")
  expect(shared.createCount).toBe(1)
  expect((await harness.callTool("mail_whoami", "ses_a")).content).toContain("Agent1")
})

test("mail-watches command is registered", async () => {
  const harness = await setupMail(makeShared(), { pollIntervalMs: 60000 })

  expect([...harness.commands.keys()]).toEqual(["mail-watches"])
  expect(harness.commands.get("mail-watches")?.description).toContain("wake status")
})

test("mail-watches setup tolerates a host without command support", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared, { pollIntervalMs: 60000 }, new Map(), undefined, false)

  expect(harness.commands.size).toBe(0)
  expect(harness.tools.has("mail_register")).toBe(true)
  expect(shared.createCount).toBe(0)
})

test("mail-watches reports no identity without creating one or calling mail", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared, { pollIntervalMs: 60000 })
  const callsBefore = shared.calls.length

  const result = await harness.runCommand("mail-watches", "ses_a")

  expect(result.content).toBe("No mail identity for this session. Call mail_register to create one.")
  expect(harness.synthetics).toHaveLength(1)
  expect(harness.synthetics[0]).toMatchObject({
    sessionID: "ses_a",
    description: "Agent Mail watcher status",
    text: result.content,
    resume: false,
    metadata: { title: "Agent Mail watcher", source: "agent-mail", registered: false },
  })
  expect(shared.createCount).toBe(0)
  expect(shared.calls).toHaveLength(callsBefore)
  expect(harness.stateInStorage()).toBeUndefined()
})

test("mail-watches shows the primary identity and no extra watches", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared, { pollIntervalMs: 60000 })
  await harness.register("ses_a")
  await harness.register("ses_b")
  const callsBefore = shared.calls.length
  const stateBefore = JSON.stringify(harness.stateInStorage())

  const result = await harness.runCommand("mail-watches", "ses_a")

  expect(result.content).toBe(
    "Identity: Agent1 (primary, project /repo)\nWatches: no extra watches\nWake: enabled, wakes 0/3, can be woken",
  )
  expect(result.content).not.toContain("Agent2")
  expect(harness.synthetics).toHaveLength(1)
  expect(harness.synthetics[0]).toMatchObject({
    sessionID: "ses_a",
    description: "Agent Mail watcher status",
    text: result.content,
    resume: false,
    metadata: {
      title: "Agent Mail watcher",
      source: "agent-mail",
      agent: "Agent1",
      project: "/repo",
      watching: "",
      wakeEnabled: true,
      wakes: 0,
      maxWakes: 3,
      canWake: true,
    },
  })
  expect(shared.calls).toHaveLength(callsBefore)
  expect(JSON.stringify(harness.stateInStorage())).toBe(stateBefore)
})

test("mail-watches lists extra watches and excludes other sessions", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared, { pollIntervalMs: 60000 })
  await harness.register("ses_a")
  await harness.callTool("mail_watch", "ses_a", { identities: ["QuietSeal", "Ghost"] })
  await harness.register("ses_b")
  await harness.callTool("mail_watch", "ses_b", { identities: ["OtherWatch"] })
  const callsBefore = shared.calls.length
  const stateBefore = JSON.stringify(harness.stateInStorage())

  const result = await harness.runCommand("mail-watches", "ses_a")

  expect(result.content).toBe(
    "Identity: Agent1 (primary, project /repo)\nWatches: QuietSeal (extra, project /repo), Ghost (extra, project /repo)\nWake: enabled, wakes 0/3, can be woken",
  )
  expect(result.content).not.toContain("Agent2")
  expect(result.content).not.toContain("OtherWatch")
  expect(harness.synthetics.at(-1)).toMatchObject({
    sessionID: "ses_a",
    text: result.content,
    resume: false,
    metadata: {
      title: "Agent Mail watcher",
      source: "agent-mail",
      agent: "Agent1",
      project: "/repo",
      watching: "QuietSeal,Ghost",
      canWake: true,
    },
  })
  expect(shared.calls).toHaveLength(callsBefore)
  expect(JSON.stringify(harness.stateInStorage())).toBe(stateBefore)
})

test("mail-watches shows the wake cap and combined busy status", async () => {
  const { shared, harness, mail } = await mailer()
  for (let index = 0; index < 4; index++) await mail()
  await shared.bus.emit("started", "ses_a")
  await harness.stop()
  const stateBefore = JSON.stringify(harness.stateInStorage())

  const result = await harness.runCommand("mail-watches", "ses_a")

  expect(result.content).toBe(
    "Identity: Agent1 (primary, project /repo)\nWatches: no extra watches\nWake: enabled, wakes 3/3, busy (notice queued, not resumed), wake cap reached",
  )
  expect(result.metadata).toMatchObject({ source: "agent-mail", wakes: 3, maxWakes: 3, canWake: false })
  expect(JSON.stringify(harness.stateInStorage())).toBe(stateBefore)
})

test("mail-watches shows a busy session without resuming it", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared, { pollIntervalMs: 60000 })
  await harness.register("ses_a")
  await shared.bus.emit("started", "ses_a")
  const callsBefore = shared.calls.length
  const stateBefore = JSON.stringify(harness.stateInStorage())

  const busy = await harness.runCommand("mail-watches", "ses_a")
  expect(busy.content).toBe(
    "Identity: Agent1 (primary, project /repo)\nWatches: no extra watches\nWake: enabled, wakes 0/3, busy (notice queued, not resumed)",
  )
  expect(busy.metadata).toMatchObject({ wakes: 0, maxWakes: 3, canWake: false })
  expect(harness.synthetics.at(-1)?.resume).toBe(false)

  await shared.bus.emit("succeeded", "ses_a")
  const idle = await harness.runCommand("mail-watches", "ses_a")
  expect(idle.content).toContain("Wake: enabled, wakes 0/3, can be woken")
  expect(idle.metadata).toMatchObject({ canWake: true })
  expect(shared.calls).toHaveLength(callsBefore)
  expect(JSON.stringify(harness.stateInStorage())).toBe(stateBefore)
})

test("mail-watches reports wakes disabled", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared, { pollIntervalMs: 60000, wake: false })
  await harness.register("ses_a")

  const result = await harness.runCommand("mail-watches", "ses_a")

  expect(result.content).toBe(
    "Identity: Agent1 (primary, project /repo)\nWatches: no extra watches\nWake: disabled, wakes 0/3, cannot be woken",
  )
  expect(result.metadata).toMatchObject({ source: "agent-mail", wakeEnabled: false, canWake: false })
})

test("mail-watches needs a session", async () => {
  const harness = await setupMail(makeShared(), { pollIntervalMs: 60000 })

  await expect(harness.runCommand("mail-watches", "")).rejects.toThrow(/no session/)
})

test("mail_watch needs a registration first", async () => {
  const harness = await setupMail(makeShared())

  await expect(harness.callTool("mail_watch", "ses_a", { identities: ["X"] })).rejects.toThrow(/mail_register first/)
})

test("mail_watch refuses an identity the server cannot reach", async () => {
  const shared = makeShared()
  shared.unreachable.add("Gone")
  const harness = await setupMail(shared)
  await harness.register("ses_a")

  await expect(harness.callTool("mail_watch", "ses_a", { identities: ["Gone"] })).rejects.toThrow()
  expect(harness.stateInStorage()?.sessions?.ses_a?.watches ?? []).toEqual([])
})

test("a watch that keeps failing is dropped", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
  await harness.callTool("mail_watch", "ses_a", { identities: ["Flaky"] })
  shared.unreachable.add("Flaky")

  await until(
    () => (harness.stateInStorage()?.sessions?.ses_a?.watches?.length === 0 ? true : undefined),
  )
})

test("a stale session entry is pruned so its identity can be watched", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
  await harness.register("ses_b")
  shared.goneSessions.add("ses_a")

  const result = await harness.callTool("mail_watch", "ses_b", { identities: ["Agent1"] })

  expect(result.content).toContain("Watching: Agent1")
  expect(Object.keys(harness.stateInStorage()?.sessions ?? {})).toEqual(["ses_b"])
})

test("a new watch does not replay events from before it started", async () => {
  const shared = makeShared()
  shared.eventsByAgent.set("Ghost", [makeEvent(99, "Before watch")])
  const harness = await setupMail(shared)
  await harness.register("ses_a")
  await harness.callTool("mail_watch", "ses_a", { identities: ["Ghost"] })

  shared.eventsByAgent.set("Ghost", [makeEvent(99, "Before watch"), makeEvent(101, "After watch")])
  await until(() => harness.synthetics.find((item) => item.text.includes("After watch")))
  await Bun.sleep(120)

  expect(harness.synthetics.map((item) => item.text).join("\n")).not.toContain("Before watch")
})

test("clearing the watches stops their notices", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
  await harness.callTool("mail_watch", "ses_a", { identities: ["Ghost"] })
  shared.eventsByAgent.set("Ghost", [makeEvent(101, "While watched")])
  await until(() => harness.synthetics.find((item) => item.text.includes("While watched")))

  await harness.callTool("mail_watch", "ses_a", { identities: [] })
  shared.eventsByAgent.set("Ghost", [makeEvent(101, "While watched"), makeEvent(102, "After clear")])
  await Bun.sleep(150)

  expect(harness.synthetics.map((item) => item.text).join("\n")).not.toContain("After clear")
})

test("mail_watch delivers new mail for the watched identity", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
  await harness.callTool("mail_watch", "ses_a", { identities: ["QuietSeal"] })

  shared.eventsByAgent.set("QuietSeal", [makeEvent(101, "For quiet")])
  const notice = await until(() => harness.synthetics.find((item) => item.text.includes("Mail for QuietSeal")))

  expect(notice.metadata).toMatchObject({ identity: "QuietSeal" })
  expect(notice.text).toContain("For quiet")
})

test("mail_watch refuses a name another session holds or watches", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
  await harness.register("ses_b")
  await harness.register("ses_c")
  await harness.callTool("mail_watch", "ses_b", { identities: ["FreeName"] })

  await expect(harness.callTool("mail_watch", "ses_b", { identities: ["Agent1"] })).rejects.toThrow(/already used/)
  await expect(harness.callTool("mail_watch", "ses_c", { identities: ["FreeName"] })).rejects.toThrow(
    /already used/,
  )
})

test("mail_watch replaces the list and an empty list clears it", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
  const watchNames = () => harness.stateInStorage()?.sessions?.ses_a?.watches?.map((watch) => watch.name)

  await harness.callTool("mail_watch", "ses_a", { identities: ["One", "Two"] })
  expect(watchNames()).toEqual(["One", "Two"])
  await harness.callTool("mail_watch", "ses_a", { identities: ["Two"] })
  expect(watchNames()).toEqual(["Two"])
  await harness.callTool("mail_watch", "ses_a", { identities: [] })
  expect(watchNames()).toEqual([])
})

test("an id-less event is not re-notified after a cursor reset", async () => {
  const shared = makeShared()
  const storage = new Map<string, unknown>()
  shared.eventsByAgent.set("Agent1", [makeEvent(101, "No id mail", { message_id: undefined })])
  const first = await setupMail(shared, {}, storage)
  await first.register("ses_a")
  await first.waitCursor("ses_a", 101)
  expect(first.synthetics).toHaveLength(1)
  await first.stop()

  // A reset cursor replays the log; the ring is what suppresses the notices.
  first.stateInStorage()!.sessions!.ses_a.cursor = null
  const reloaded = await setupMail(shared, {}, storage)
  await Bun.sleep(150)

  expect(reloaded.synthetics).toHaveLength(0)
})

test("duplicate id-less events in one poll inject one notice", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
  await harness.waitCursor("ses_a", 100)
  await Bun.sleep(80) // one empty poll primes the session, so the pair is not digested

  shared.eventsByAgent.set("Agent1", [
    makeEvent(101, "No id mail", { message_id: undefined }),
    makeEvent(101, "No id mail", { message_id: undefined }),
  ])
  await until(() => harness.synthetics[0])
  await Bun.sleep(90)

  expect(harness.synthetics).toHaveLength(1)
})

test("watches survive a full reload", async () => {
  const shared = makeShared()
  const storage = new Map<string, unknown>()
  const first = await setupMail(shared, {}, storage)
  await first.register("ses_a")
  await first.callTool("mail_watch", "ses_a", { identities: ["QuietSeal"] })
  await first.stop()

  const reloaded = await setupMail(shared, {}, storage)
  shared.eventsByAgent.set("QuietSeal", [makeEvent(101, "After reload")])
  const notice = await until(() => reloaded.synthetics.find((item) => item.text.includes("After reload")))

  expect(notice.metadata).toMatchObject({ identity: "QuietSeal" })
})

test("live event after priming injects one resume notice and persists cursor without duplicates", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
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
  const harness = await setupMail(shared, {}, storageData, () => {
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
  await harness.register("ses_a")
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
  await harness.register("ses_a")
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
  await first.register("ses_a")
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
  await harness.register("ses_a")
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
  await harness.register("ses_a")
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

const mailer = async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
  await harness.waitCursor("ses_a", 100)
  let cursor = 100
  const events: Array<Record<string, unknown>> = []
  // Deliver one mail and return the notice it produced.
  const mail = async () => {
    const seen = harness.synthetics.length
    events.push(makeEvent(++cursor, `Mail ${cursor}`))
    shared.eventsByAgent.set("Agent1", [...events])
    const notice = await until(() => harness.synthetics[seen])
    await harness.waitCursor("ses_a", cursor)
    return notice
  }
  return { shared, harness, mail }
}

test("wake cap allows three resumes and re-arms only when the session goes idle", async () => {
  const { shared, harness, mail } = await mailer()
  for (let index = 0; index < 3; index++) expect((await mail()).resume).toBe(true)
  expect((await mail()).resume).toBe(false)

  await harness.register("ses_a")
  expect((await mail()).resume).toBe(false)
  await shared.bus.emit("failed", "ses_a")
  expect((await mail()).resume).toBe(false)
  await shared.bus.emit("interrupted", "ses_a")
  expect((await mail()).resume).toBe(false)

  await shared.bus.emit("succeeded", "ses_a")
  expect((await mail()).resume).toBe(true)
})

test("a busy session gets the notice without resume", async () => {
  const { shared, mail } = await mailer()
  await shared.bus.emit("started", "ses_a")
  expect((await mail()).resume).toBe(false)
  await shared.bus.emit("succeeded", "ses_a")
  expect((await mail()).resume).toBe(true)
  await shared.bus.emit("started", "ses_b")
  expect((await mail()).resume).toBe(true)
})

test("a restart re-arms a spent wake budget", async () => {
  const shared = makeShared()
  const harness = await setupMail(
    shared,
    {},
    new Map<string, unknown>([
      ["state.v1", { sessions: { ses_a: { name: "Legacy1", projectKey: "/repo", cursor: 100, wakes: 10 } } }],
    ]),
  )
  shared.eventsByAgent.set("Legacy1", [makeEvent(101, "Re: earlier mail")])
  expect((await until(() => harness.synthetics[0])).resume).toBe(true)
})

test("cursor expired recovers to tail and digests unread inbox subjects", async () => {
  const shared = makeShared()
  const harness = await setupMail(shared)
  await harness.register("ses_a")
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
  const harness = await setupMail(shared, {}, storageData, () => {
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
  await harness.register("ses_a")
  await harness.register("ses_b")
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
  await harness.register(sessionID)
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

// The server loads the plugin once per open location; all loads share storage.
const threeSetups = async (shared: FakeShared, storageData: Map<string, unknown>) => [
  await setupMail(shared, {}, storageData),
  await setupMail(shared, {}, storageData),
  await setupMail(shared, {}, storageData),
]

const oneSession = () =>
  new Map<string, unknown>([
    ["state.v1", { sessions: { ses_a: { name: "Legacy1", projectKey: "/repo", cursor: 100, wakes: 0 } } }],
  ])

test("several plugin instances inject one mail once", async () => {
  const shared = makeShared()
  const instances = await threeSetups(shared, oneSession())
  await Bun.sleep(60)

  shared.eventsByAgent.set("Legacy1", [makeEvent(101, "Only once")])
  await until(() => instances.find((instance) => instance.synthetics.length > 0))
  await Bun.sleep(120)

  expect(instances.flatMap((instance) => instance.synthetics)).toHaveLength(1)
})

test("another instance takes over when the polling one is disposed", async () => {
  const shared = makeShared()
  const [first, second, third] = await threeSetups(shared, oneSession())
  await Bun.sleep(60)
  await first.stop()

  shared.eventsByAgent.set("Legacy1", [makeEvent(101, "After handoff")])
  await until(() => second.synthetics[0] ?? third.synthetics[0])
  await Bun.sleep(120)

  expect(first.synthetics).toHaveLength(0)
  expect([...second.synthetics, ...third.synthetics]).toHaveLength(1)
})

test("sessions registered through different instances are all kept and polled", async () => {
  const shared = makeShared()
  const [first, second, third] = await threeSetups(shared, new Map())
  await first.register("ses_a")
  await second.register("ses_b")
  await first.waitCursor("ses_a", 100)
  await first.waitCursor("ses_b", 100)

  shared.eventsByAgent.set("Agent1", [makeEvent(101, "For a")])
  shared.eventsByAgent.set("Agent2", [makeEvent(101, "For b")])
  const all = () => [...first.synthetics, ...second.synthetics, ...third.synthetics]
  await until(() => (all().length >= 2 ? true : undefined))
  await Bun.sleep(120)

  expect(all().map((input) => input.sessionID).sort()).toEqual(["ses_a", "ses_b"])
  expect(Object.keys(first.stateInStorage()?.sessions ?? {}).sort()).toEqual(["ses_a", "ses_b"])
})

test("sessions registered through different instances survive a full reload", async () => {
  const shared = makeShared()
  const storage = new Map<string, unknown>()
  const instances = await threeSetups(shared, storage)
  await instances[0].register("ses_a")
  await instances[1].register("ses_b")
  await instances[0].waitCursor("ses_a", 100)
  await instances[0].waitCursor("ses_b", 100)
  for (const instance of instances) await instance.stop()

  const reloaded = await setupMail(shared, {}, storage)
  shared.eventsByAgent.set("Agent1", [makeEvent(101, "For a")])
  shared.eventsByAgent.set("Agent2", [makeEvent(101, "For b")])
  await until(() => (reloaded.synthetics.length >= 2 ? true : undefined))
  await Bun.sleep(120)

  expect(reloaded.synthetics.map((input) => input.sessionID).sort()).toEqual(["ses_a", "ses_b"])
})
