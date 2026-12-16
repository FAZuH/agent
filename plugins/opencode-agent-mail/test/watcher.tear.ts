/**
 * tear model test: the Agent Mail watcher's resume loop.
 *
 * The app is the real plugin, driven through the same seams a running
 * OpenCode session uses: a fake Agent Mail client (the event source) and a
 * fake session (the synthetic-injection host, plus the prompt hook). Timers
 * run on tear's virtual clock, so each "sweep" action fires exactly one
 * watcher poll and every trial replays exactly.
 *
 * Invariants that must hold:
 *   notified-once              one message id is attempted at most once per
 *                              session, across restarts (the notified ring)
 *   cursor-advances-on-abort   an aborted injection still moves the cursor
 *                              past the event it was for
 *   resume-cap                 at most MAX_WAKES resuming injections per
 *                              idle epoch (a successful run or a restart starts
 *                              a new one; prompts and failures do not)
 *   no-resume-while-busy       no resume:true injection while the session runs
 */
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt"
import type { Plugin } from "@opencode/plugin"
import mailPlugin, { MAX_WAKES } from "../index.ts"
import type { MailClientLike } from "../plugin/src/mailclient.ts"
import { eventBus } from "./events.ts"

const SESSION_ID = "ses_1"
const POLL_MS = 1000

interface MailEvent {
  cursor: number
  message_id: string
  kind: string
  subject: string
  from: string
}

interface SyntheticRecord {
  messageID?: string
  resume: boolean
  aborted: boolean
  busy: boolean
  epoch: number
  cursor?: number
}

interface Shared {
  events: MailEvent[]
  tail: number
  oldest: number
  synthetics: SyntheticRecord[]
  fetches: Array<{ after: number; ids: string[] }>
  epoch: number
  bus: ReturnType<typeof eventBus>
  busy: boolean
  abort: boolean
  stores: Map<string, unknown>
  handlers: Map<string, (event: { sessionID: string }) => Promise<void> | void>
  identities: number
}

interface Clock {
  advanceToNextTimer(): Promise<number | null>
  pendingTimers(): Array<{ kind: string; dueMs: number; refd: boolean }>
}

interface App {
  shared: Shared
  clock: Clock
  cleanup?: () => Promise<void>
  start(): Promise<void>
  stop(): Promise<void>
}

type Act =
  | { op: "deliver" }
  | { op: "replay" }
  | { op: "sweep" }
  | { op: "sweeps" }
  | { op: "abort-injects" }
  | { op: "allow-injects" }
  | { op: "busy" }
  | { op: "idle" }
  | { op: "fail" }
  | { op: "prompt" }
  | { op: "restart" }
  | { op: "expire" }

interface Snapshot {
  synthetics: SyntheticRecord[]
  cursor: number | null
  wakes: number
  notified: string[]
  pending: number
  events: number
}

function makeShared(): Shared {
  return {
    events: [],
    tail: 100,
    oldest: 0,
    synthetics: [],
    fetches: [],
    epoch: 0,
    bus: eventBus(),
    busy: false,
    abort: false,
    stores: new Map(),
    handlers: new Map(),
    identities: 0,
  }
}

function storedEntry(shared: Shared): { cursor?: number | null; wakes?: number; notified?: string[] } {
  const raw = shared.stores.get("state.v1") as
    | { sessions?: Record<string, { cursor?: number | null; wakes?: number; notified?: string[] }> }
    | undefined
  return raw?.sessions?.[SESSION_ID] ?? {}
}

class FakeMail implements MailClientLike {
  constructor(private readonly shared: Shared) {}

  async init(): Promise<void> {}

  async close(): Promise<void> {}

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    const shared = this.shared
    if (name === "ensure_project") return { project_key: args.human_key } as T
    if (name === "create_agent_identity") {
      shared.identities += 1
      const agent = "Agent" + shared.identities
      return { id: agent, name: agent } as T
    }
    if (name === "fetch_inbox_events") {
      if (args.position_now === true)
        return { events: [], next_cursor: shared.tail, tail_cursor: shared.tail, has_more: false } as T
      const after = typeof args.after === "number" ? args.after : 0
      if (after < shared.oldest) {
        const error = new Error("CURSOR_EXPIRED") as Error & { code?: string }
        error.code = "CURSOR_EXPIRED"
        throw error
      }
      const events = shared.events.filter((event) => event.cursor > after)
      shared.fetches.push({ after, ids: events.map((event) => event.message_id) })
      return {
        events,
        next_cursor: events.length > 0 ? events[events.length - 1].cursor : after,
        tail_cursor: shared.tail,
        has_more: false,
      } as T
    }
    if (name === "fetch_inbox") return [] as T
    throw new Error("FakeMail: unknown tool " + name)
  }
}

function makePluginCtx(shared: Shared): Record<string, unknown> {
  return {
    options: {
      projectKey: "/repo",
      pollIntervalMs: POLL_MS,
      _mailClientFactory: () => new FakeMail(shared),
    },
    location: { directory: "/repo" },
    event: { subscribe: shared.bus.subscribe },
    storage: {
      get: async (key: string) =>
        shared.stores.get(key) === undefined ? undefined : JSON.parse(JSON.stringify(shared.stores.get(key))),
      set: async (key: string, value: unknown) => void shared.stores.set(key, JSON.parse(JSON.stringify(value))),
      remove: async (key: string) => void shared.stores.delete(key),
      scan: async () => ({ entries: [] }),
    },
    session: {
      get: async () => ({
        data: {
          directory: "/repo",
          location: { directory: "/repo" },
          model: { providerID: "opencode", id: "test-model" },
        },
      }),
      hook: async (name: string, hook: (event: { sessionID: string }) => Promise<void> | void) => {
        shared.handlers.set(name, hook)
        return { dispose: async () => {} }
      },
      synthetic: async (input: {
        sessionID: string
        description?: string
        text: string
        resume?: boolean
        metadata?: Record<string, unknown>
      }) => {
        const messageID = typeof input.metadata?.messageID === "string" ? input.metadata.messageID : undefined
        const record: SyntheticRecord = {
          messageID,
          resume: input.resume === true,
          aborted: false,
          busy: shared.busy,
          epoch: shared.epoch,
          cursor: messageID === undefined ? undefined : shared.events.find((event) => event.message_id === messageID)?.cursor,
        }
        shared.synthetics.push(record)
        if (shared.abort) {
          record.aborted = true
          throw new Error("The operation was aborted")
        }
        return {}
      },
    },
    tool: {
      transform: async (transform: (editor: { add: (value: never) => void }) => void) => {
        transform({ add: () => {} })
        return { dispose: async () => {} }
      },
    },
  }
}

async function runAction(app: App, action: Act): Promise<{ op: string }> {
  const shared = app.shared
  switch (action.op) {
    case "deliver": {
      shared.tail += 1
      shared.events.push({
        cursor: shared.tail,
        message_id: "msg_" + shared.tail,
        kind: "message",
        subject: "Subject " + shared.tail,
        from: "Sender1",
      })
      break
    }
    case "replay": {
      const last = shared.events[shared.events.length - 1]
      shared.tail += 1
      shared.events.push({ ...last, cursor: shared.tail, subject: last.subject + " (replayed)" })
      break
    }
    case "sweep": {
      await app.clock.advanceToNextTimer()
      break
    }
    case "sweeps": {
      for (let index = 0; index < 5; index++) {
        if ((await app.clock.advanceToNextTimer()) === null) break
      }
      break
    }
    case "abort-injects":
      shared.abort = true
      break
    case "allow-injects":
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
    case "prompt":
      await shared.handlers.get("prompt")!({ sessionID: SESSION_ID })
      break
    case "restart": {
      await app.stop()
      shared.busy = false
      await app.start()
      shared.epoch += 1
      break
    }
    case "expire": {
      const cursor = storedEntry(shared).cursor ?? 0
      shared.oldest = Math.max(shared.oldest, cursor + 1)
      shared.tail = Math.max(shared.tail, shared.oldest + 5)
      break
    }
  }
  return { op: action.op }
}

const watcher = host<App, Act, { op: string }, Snapshot>({
  clock: "virtual",
  async open(ctx) {
    const shared = makeShared()
    const app: App = {
      shared,
      clock: ctx.clock as Clock,
      async start() {
        app.cleanup = (await mailPlugin.setup(makePluginCtx(shared) as unknown as Plugin.Context)) as
          | (() => Promise<void>)
          | undefined
      },
      async stop() {
        await app.cleanup?.()
        app.cleanup = undefined
      },
    }
    await app.start()
    await shared.handlers.get("prompt")!({ sessionID: SESSION_ID })
    await app.clock.advanceToNextTimer()
    return app
  },
  act: runAction,
  async round(app, actions) {
    // A restart replaces the whole plugin, and an epoch boundary has to be
    // unambiguous, so a round holding either runs its actions in order.
    if (actions.some((action) => action.op === "restart" || action.op === "idle")) {
      const replies = []
      for (const action of actions) replies.push(await runAction(app, action))
      return replies
    }
    return Promise.all(actions.map((action) => runAction(app, action)))
  },
  observe(app) {
    const entry = storedEntry(app.shared)
    const cursor = entry.cursor ?? null
    return {
      synthetics: app.shared.synthetics.map((record) => ({ ...record })),
      cursor,
      wakes: entry.wakes ?? 0,
      notified: entry.notified ?? [],
      pending: app.shared.events.filter((event) => event.cursor > (cursor ?? -1)).length,
      events: app.shared.events.length,
    }
  },
  async close(app) {
    await app.stop()
  },
})

function ringCheck(snapshot: Snapshot): void {
  const attempted = snapshot.synthetics.flatMap((record) =>
    record.messageID === undefined ? [] : [record.messageID],
  )
  const duplicate = attempted.find((id, index) => attempted.indexOf(id) !== index)
  assert(duplicate === undefined, "notified-once", "message id " + duplicate + " was injected twice")
}

function cursorCheck(snapshot: Snapshot): void {
  for (const record of snapshot.synthetics) {
    if (!record.aborted || record.cursor === undefined) continue
    assert(
      snapshot.cursor !== null && snapshot.cursor >= record.cursor,
      "cursor-advances-on-abort",
      "cursor " + snapshot.cursor + " did not advance past aborted event " + record.messageID + " at " + record.cursor,
    )
  }
}

function resumeCapCheck(snapshot: Snapshot): void {
  const perEpoch = new Map<number, number>()
  for (const record of snapshot.synthetics) {
    if (!record.resume) continue
    perEpoch.set(record.epoch, (perEpoch.get(record.epoch) ?? 0) + 1)
  }
  for (const [epoch, count] of perEpoch) {
    assert(count <= MAX_WAKES, "resume-cap", "epoch " + epoch + " made " + count + " resuming injections")
  }
}

export default test<Act, undefined, { watcher: typeof watcher }>({
  id: "watcher-resume-loop",
  maxSteps: 18,
  concurrency: 2,
  hosts: { watcher },
  act(w, action) {
    w.hosts.watcher.send(action)
  },
  choices(w): Choice<Act>[] {
    const snapshot = w.snapshots.watcher
    const actions: Choice<Act>[] = [
      choice<Act>({ op: "sweep" }, 3),
      choice<Act>({ op: "sweeps" }, 2),
      choice<Act>({ op: "abort-injects" }, 2),
      choice<Act>({ op: "allow-injects" }, 1),
      choice<Act>({ op: "prompt" }, 1),
      choice<Act>({ op: "idle" }, 1),
      choice<Act>({ op: "fail" }, 1),
      choice<Act>({ op: "restart" }, 1),
    ]
    if (snapshot.pending === 0) {
      actions.push(choice<Act>({ op: "deliver" }, 3))
      if (snapshot.events > 0) actions.push(choice<Act>({ op: "replay" }, 1))
    }
    if (snapshot.cursor !== null) actions.push(choice<Act>({ op: "expire" }, 1))
    return actions
  },
  check(w) {
    const snapshot = w.snapshots.watcher
    ringCheck(snapshot)
    cursorCheck(snapshot)
    resumeCapCheck(snapshot)
  },
})

export const busyWatcher = test<Act, undefined, { watcher: typeof watcher }>({
  id: "watcher-resume-while-busy",
  maxSteps: 10,
  hosts: { watcher },
  act(w, action) {
    w.hosts.watcher.send(action)
  },
  choices(w): Choice<Act>[] {
    const snapshot = w.snapshots.watcher
    const actions: Choice<Act>[] = [
      choice<Act>({ op: "busy" }, 2),
      choice<Act>({ op: "idle" }, 2),
      choice<Act>({ op: "sweep" }, 2),
      choice<Act>({ op: "abort-injects" }, 1),
      choice<Act>({ op: "allow-injects" }, 1),
    ]
    if (snapshot.pending === 0) actions.push(choice<Act>({ op: "deliver" }, 2))
    return actions
  },
  check(w) {
    const snapshot = w.snapshots.watcher
    const busyResume = snapshot.synthetics.find((record) => record.resume && record.busy)
    assert(busyResume === undefined, "no-resume-while-busy", "resumed a running session for " + busyResume?.messageID)
  },
})
