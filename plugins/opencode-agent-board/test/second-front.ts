// A second front layer on lib, sharing a world with the Agent Board.
import { systemClock, type Host, type Notification } from "../lib/host.ts"
import { boardWording } from "../lib/notices.ts"
import { RUNTIME_VERSION, startWatcher, type Settings, type Watcher } from "../lib/watcher.ts"
import { POLL_MS, until, type world } from "./world.ts"

export async function secondFront(w: ReturnType<typeof world>, settings: Partial<Settings> = {}, host: Partial<Host> = {}) {
  const stored = new Map<string, unknown>()
  const told: Notification[] = []
  const bodies: Array<{ path: string; body: string }> = []
  let polls = 0
  const watcher: Watcher = await startWatcher(
    {
      storage: {
        get: async (key) => structuredClone(stored.get(key)),
        set: async (key, value) => void stored.set(key, structuredClone(value)),
      },
      notify: async (notification) => void told.push(notification),
      session: async (sessionID) => (w.gone.has(sessionID) ? null : {}),
      runs: w.bus.subscribe,
      clock: systemClock,
      fetch: (url, init) => {
        if (init.method === "POST") bodies.push({ path: url.slice(url.indexOf("/api/board") + "/api/board".length), body: init.body as string })
        if (url.includes("/me/inbox")) polls += 1
        return w.serve(url, init)
      },
      ...host,
    },
    {
      runtimeKey: `test.other-board.runtime.v${RUNTIME_VERSION}`,
      storageKey: "other.v1",
      board: { url: "https://board.test/api/board", token: () => "good" },
      source: "other-board",
      wording: boardWording({
        label: "Other Board",
        setup: "Set up Other Board.",
        tag: "other-board",
        tools: { read: "other_read", task: "other_task", watch: "other_watch", threads: "other_threads" },
        directory: "crew",
      }),
      newName: () => "lone-heron",
      introChannel: null,
      colourFor: () => "blue",
      mayWake: () => false,
      pollIntervalMs: POLL_MS,
      retryMs: 0,
      ...settings,
    },
  )
  watcher.start()
  const register = (sessionID: string) => watcher.register(sessionID, async () => ({ channel: "work", intro: "unused", rewrite: false }))
  const entry = await register("ses_b").catch((error) => {
    watcher.stop()
    throw error
  })
  /** Waits for a few more polls of its inbox. */
  const swept = async (): Promise<void> => {
    const before = polls
    await until(() => polls >= before + 3, "sweeps of the second front")
  }
  return { watcher, entry, register, stored, told, bodies, swept }
}
