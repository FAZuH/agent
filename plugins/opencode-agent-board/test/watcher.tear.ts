/**
 * tear model test: the Agent Board watcher.
 *
 * The app is the real plugin, driven through the same seams a running OpenCode
 * server uses: a small model of Board's inbox behind `_fetch`, and a fake
 * session that takes or rejects notices. Timers run on tear's virtual clock, so
 * each "sweep" is one poll and every trial replays exactly.
 *
 * Invariants:
 *   news-arrives               five sweeps announce everything unread, even
 *                              when the session rejects notices
 *   read-is-no-news            a thread read before the poll is not announced
 *   told-once                  one message is announced at most once, across
 *                              restarts and lost positions
 *   nothing-skipped            the stored position never passes an unread
 *                              thread whose latest message was not announced
 *   advances-on-abort          a rejected notice still moves the position past
 *                              the message it was for
 *   resume-cap                 at most MAX_WAKES resuming notices until the
 *                              session finishes a run or the plugin restarts
 *   no-resume-while-busy       a running session is never resumed
 */
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt"
import type { Plugin } from "@opencode/plugin"
import plugin from "../index.ts"
import { MAX_WAKES } from "../plugin/src/settings.ts"
import { eventBus } from "./events.ts"

const SESSION_ID = "ses_1"
const OWNER = "fleet:user:tester"
const EPOCH = Date.UTC(2026, 0, 1)

interface ThreadRecord {
  id: number
  last: number
  unread: number
  // Position of its latest change.
  cursor: number
}

interface Announced {
  // Latest message of each thread the notice named, as last served.
  messages: number[]
  // One of them had been read when it was served.
  old: boolean
  resume: boolean
  aborted: boolean
  busy: boolean
  epoch: number
}

interface Shared {
  threads: ThreadRecord[]
  nextID: number
  cursor: number
  // Positions at or before this one are refused.
  oldest: number
  // Changes when the board is restored: a quiet inbox then answers another position.
  life: number
  polls: number
  served: Map<number, { last: number; unread: number }>
  // Unread when a run of sweeps began and still not announced after it.
  overdue: number[]
  announced: Announced[]
  epoch: number
  bus: ReturnType<typeof eventBus>
  busy: boolean
  abort: boolean
  store: Map<string, unknown>
}

interface Clock {
  advanceToNextTimer(): Promise<number | null>
}

interface App {
  shared: Shared
  clock: Clock
  register?: () => Promise<unknown>
  cleanup?: () => Promise<void>
  start(): Promise<void>
  stop(): Promise<void>
}

type Act = {
  op: "deliver" | "reply" | "read" | "sweep" | "sweeps" | "abort-notices" | "allow-notices" | "busy" | "idle" | "fail" | "restart" | "expire" | "restore"
}

interface Snapshot {
  announced: Announced[]
  threads: ThreadRecord[]
  position: number | null
  overdue: number[]
}

const message = (id: number, thread: number) => ({
  id: String(id),
  channel: "work",
  text: `Message ${id}`,
  re: id === thread ? null : String(thread),
  by: { actor: `${OWNER}+boss` },
  createdAt: new Date(EPOCH + id * 1000).toISOString(),
})

const itemOf = (shared: Shared, thread: ThreadRecord) => {
  shared.served.set(thread.id, { last: thread.last, unread: thread.unread })
  return {
    thread: String(thread.id),
    first: message(thread.id, thread.id),
    last: message(thread.last, thread.id),
    unread: thread.unread,
    unreadTask: null,
  }
}

function boardAnswer(shared: Shared, method: string, url: URL): { status: number; body: unknown } {
  const ok = (body: unknown) => ({ status: 200, body })
  const path = url.pathname
  const at = (cursor: number) => `${shared.life}.${cursor}`
  if (path === "/me") return ok({ principal: OWNER, handle: "fleet/x" })
  if (path === "/actors") return ok({ actors: [] })
  if (path === "/messages" && method === "POST") return ok({ message: { id: "1" } })
  if (path.startsWith("/me/inbox")) shared.polls += 1
  if (path === "/me/inbox")
    return ok({ items: shared.threads.filter((thread) => thread.unread > 0).map((thread) => itemOf(shared, thread)), cursor: at(shared.cursor) })
  if (path === "/me/inbox/events") {
    const [life, after] = url.searchParams.get("after")!.split(".").map(Number)
    // A restored board does not know the position and does not say so.
    if (life !== shared.life) return ok({ events: [], cursor: at(shared.cursor) })
    if (after < shared.oldest) return { status: 400, body: { error: { code: "invalid_cursor", message: "too old" } } }
    const changed = shared.threads.filter((thread) => thread.cursor > after).sort((a, b) => a.cursor - b.cursor)
    return ok({
      // Board says "arrived" even when the thread was read since.
      events: changed.map((thread) => ({ type: "inbox.item", change: "arrived", cursor: at(thread.cursor), item: itemOf(shared, thread) })),
      cursor: at(shared.cursor),
    })
  }
  throw new Error(`model board: no route ${method} ${path}`)
}

function pluginContext(app: App): unknown {
  const { shared } = app
  return {
    options: {
      url: "http://board.test",
      token: "t",
      pollIntervalMs: 1000,
      _fetch: async (url: string, init: RequestInit) => {
        const { status, body } = boardAnswer(shared, init.method ?? "GET", new URL(url))
        // Not a real Response: reading its body takes real time, which the
        // virtual clock does not wait for.
        return { ok: status < 400, status, text: async () => JSON.stringify(body) }
      },
    },
    location: { directory: "/repo" },
    event: { subscribe: shared.bus.subscribe },
    storage: {
      get: async (key: string) => structuredClone(shared.store.get(key)),
      set: async (key: string, value: unknown) => void shared.store.set(key, structuredClone(value)),
    },
    session: {
      get: async () => ({ data: { location: { directory: "/repo" } } }),
      synthetic: async (input: { text: string; resume: boolean; metadata: Record<string, unknown> }) => {
        const single = input.metadata.threadID
        const named = typeof single === "string" ? [single] : [...input.text.matchAll(/^- #(\d+) in/gm)].map((match) => match[1])
        const served = named.map((id) => shared.served.get(Number(id))!)
        shared.announced.push({
          messages: served.map((thread) => thread.last),
          old: served.some((thread) => thread.unread === 0),
          resume: input.resume,
          aborted: shared.abort,
          busy: shared.busy,
          epoch: shared.epoch,
        })
        if (shared.abort) throw new Error("The operation was aborted")
      },
    },
    tool: {
      transform: async (change: (editor: { add: (tool: any) => void }) => void) =>
        change({
          add: (tool) => {
            if (tool.name === "board_register") app.register = () => tool.execute({}, { sessionID: SESSION_ID })
          },
        }),
    },
    mcp: {
      transform: async (change: (editor: { set: (name: string, config: unknown) => void }) => void) =>
        change({ set: () => {} }),
    },
  }
}

const storedPosition = (shared: Shared): number | null => {
  const state = shared.store.get("state.v1") as { sessions: Record<string, { cursor: string | null }> } | undefined
  const cursor = state?.sessions[SESSION_ID]?.cursor
  return cursor ? Number(cursor.split(".")[1]) : null
}

// Request timeouts are timers too, so one timer is not always one poll.
async function sweep({ shared, clock }: App): Promise<void> {
  const before = shared.polls
  while (shared.polls === before) if ((await clock.advanceToNextTimer()) === null) throw new Error("the watcher stopped polling")
}

async function run(app: App, { op }: Act): Promise<{ op: string }> {
  const { shared } = app
  switch (op) {
    case "deliver": {
      const id = shared.nextID++
      shared.threads.push({ id, last: id, unread: 1, cursor: ++shared.cursor })
      break
    }
    case "reply": {
      const thread = shared.threads.at(-1)!
      Object.assign(thread, { last: shared.nextID++, unread: thread.unread + 1, cursor: ++shared.cursor })
      break
    }
    case "read":
      Object.assign(shared.threads[0], { unread: 0, cursor: ++shared.cursor })
      break
    case "sweep":
      await sweep(app)
      break
    case "sweeps": {
      const due = shared.threads.filter((thread) => thread.unread > 0).map((thread) => thread.last)
      for (let i = 0; i < 5; i++) await sweep(app)
      const told = new Set(shared.announced.flatMap((notice) => notice.messages))
      shared.overdue = shared.threads.filter((thread) => thread.unread > 0 && due.includes(thread.last) && !told.has(thread.last)).map((thread) => thread.last)
      break
    }
    case "abort-notices":
      shared.abort = true
      break
    case "allow-notices":
      shared.abort = false
      break
    // The flag flips only once the plugin has seen the event, or before it
    // hears the run ended, so a concurrent sweep cannot fail a correct gate.
    case "busy":
      await shared.bus.emit("started", SESSION_ID)
      shared.busy = true
      break
    case "idle":
      shared.busy = false
      await shared.bus.emit("succeeded", SESSION_ID)
      shared.epoch += 1
      break
    case "fail":
      shared.busy = false
      await shared.bus.emit("failed", SESSION_ID)
      break
    case "restart":
      await app.stop()
      shared.busy = false
      await app.start()
      shared.epoch += 1
      break
    case "expire":
      shared.oldest = shared.cursor + 1
      shared.cursor += 1
      break
    case "restore":
      shared.life += 1
      break
  }
  return { op }
}

const watcher = host<App, Act, { op: string }, Snapshot>({
  clock: "virtual",
  async open(cx) {
    const app: App = {
      shared: {
        threads: [],
        nextID: 100,
        cursor: 1,
        oldest: 0,
        life: 0,
        polls: 0,
        served: new Map(),
        overdue: [],
        announced: [],
        epoch: 0,
        bus: eventBus(),
        busy: false,
        abort: false,
        store: new Map(),
      },
      clock: cx.clock as Clock,
      async start() {
        app.cleanup = (await plugin.setup(pluginContext(app) as Plugin.Context)) as () => Promise<void>
      },
      async stop() {
        await app.cleanup?.()
        app.cleanup = undefined
      },
    }
    await app.start()
    await app.register!()
    await sweep(app)
    return app
  },
  act: run,
  async round(app, actions) {
    // A restart replaces the whole plugin, and an epoch boundary has to be
    // unambiguous, so a round holding either runs its actions in order.
    if (actions.some(({ op }) => op === "restart" || op === "idle")) {
      const replies = []
      for (const action of actions) replies.push(await run(app, action))
      return replies
    }
    return Promise.all(actions.map((action) => run(app, action)))
  },
  observe: ({ shared }) => ({
    announced: structuredClone(shared.announced),
    threads: structuredClone(shared.threads),
    position: storedPosition(shared),
    overdue: shared.overdue,
  }),
  close: (app) => app.stop(),
})

function check({ announced, threads, position, overdue }: Snapshot): void {
  assert(overdue.length === 0, "news-arrives", `messages ${overdue} were still not announced after five sweeps`)
  assert(!announced.some((notice) => notice.old), "read-is-no-news", "a thread that was already read was announced")

  const told = announced.flatMap((notice) => notice.messages)
  const twice = told.find((id, index) => told.indexOf(id) !== index)
  assert(twice === undefined, "told-once", `message ${twice} was announced twice`)

  for (const thread of threads) {
    if (position === null || thread.cursor > position) continue
    if (thread.unread > 0) assert(told.includes(thread.last), "nothing-skipped", `position ${position} passed message ${thread.last}, never announced`)
  }

  for (const notice of announced.filter((notice) => notice.aborted)) {
    for (const thread of threads.filter((thread) => notice.messages.includes(thread.last) && thread.unread > 0))
      assert(position !== null && position >= thread.cursor, "advances-on-abort", `position ${position} is before rejected message ${thread.last}`)
  }

  const resumes = Map.groupBy(announced.filter((notice) => notice.resume), (notice) => notice.epoch)
  for (const [epoch, { length }] of resumes) assert(length <= MAX_WAKES, "resume-cap", `${length} resuming notices in epoch ${epoch}`)

  assert(!announced.some((notice) => notice.resume && notice.busy), "no-resume-while-busy", "a running session was resumed")
}

const model = (id: string, maxSteps: number, concurrency: number | undefined, weights: Partial<Record<Act["op"], number>>) =>
  test<Act, undefined, { watcher: typeof watcher }>({
    id,
    maxSteps,
    ...(concurrency ? { concurrency } : {}),
    hosts: { watcher },
    act: (w, action) => void w.hosts.watcher.send(action),
    choices: (w) =>
      Object.entries(weights).flatMap(([op, weight]): Choice<Act>[] => {
        const none = w.snapshots.watcher.threads.length === 0
        return none && (op === "reply" || op === "read") ? [] : [choice<Act>({ op: op as Act["op"] }, weight)]
      }),
    check: (w) => check(w.snapshots.watcher),
  })

export default model("watcher-notices", 18, 2, {
  deliver: 4,
  reply: 2,
  read: 1,
  sweep: 3,
  sweeps: 2,
  "abort-notices": 2,
  "allow-notices": 1,
  idle: 1,
  fail: 1,
  restart: 1,
  expire: 1,
  restore: 1,
})

// One action at a time: "busy" must not race the sweep it is meant to gate.
export const busyWatcher = model("watcher-busy", 12, undefined, {
  busy: 2,
  idle: 2,
  deliver: 2,
  sweep: 2,
  "abort-notices": 1,
  "allow-notices": 1,
})
