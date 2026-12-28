// The watcher's leader check and on-demand sweep.
import { afterEach, expect, test } from "bun:test"
import type { Clock, Host } from "../lib/host.ts"
import { RUNTIME_VERSION, type Settings } from "../lib/watcher.ts"
import { secondFront } from "./second-front.ts"
import { until, world } from "./world.ts"

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

let seq = 0

function fakeClock() {
  let next = 1
  const timers = new Map<number, { run: () => void; ms: number }>()
  const clock: Clock = {
    now: () => Date.now(),
    monotonic: () => performance.now(),
    setTimeout: (run, ms) => {
      const id = next++
      timers.set(id, { run, ms })
      return id
    },
    clearTimeout: (id) => void timers.delete(id as number),
  }
  return { clock, timers }
}

async function front(options: { w?: ReturnType<typeof world>; clock?: ReturnType<typeof fakeClock>; settings?: Partial<Settings>; onInbox?: () => Promise<void> | void } = {}) {
  const w = options.w ?? world()
  const fake = options.clock ?? fakeClock()
  const polls = { count: 0 }
  const fetch: Host["fetch"] = async (url, init) => {
    if (url.includes("/me/inbox") && !url.includes("/me/inbox/follows")) {
      polls.count += 1
      await options.onInbox?.()
    }
    return w.serve(url, init)
  }
  const other = await secondFront(w, options.settings, { clock: fake.clock, fetch })
  cleanups.push(() => other.watcher.stop(), () => w.close())
  return { w, ...other, clock: fake.clock, timers: fake.timers, polls }
}

test("leads is true only for the first ready member", async () => {
  const w = world()
  const fake = fakeClock()
  const runtimeKey = `test.watcher.leads.${++seq}.v${RUNTIME_VERSION}`
  const first = await front({ w, clock: fake, settings: { runtimeKey } })
  const second = await front({ w, clock: fake, settings: { runtimeKey } })

  expect(first.watcher.leads()).toBe(true)
  expect(second.watcher.leads()).toBe(false)

  first.watcher.stop()

  expect(second.watcher.leads()).toBe(true)
})

test("wake does nothing after stop", async () => {
  const the = await front()
  the.watcher.stop()

  the.watcher.wake()
  await Bun.sleep(5)

  expect(the.polls.count).toBe(0)
  expect(the.timers.size).toBe(0)
})

test("wake does nothing when not leading", async () => {
  const w = world()
  const fake = fakeClock()
  const runtimeKey = `test.watcher.not-leading.${++seq}.v${RUNTIME_VERSION}`
  const first = await front({ w, clock: fake, settings: { runtimeKey } })
  const second = await front({ w, clock: fake, settings: { runtimeKey } })

  second.watcher.wake()
  await Bun.sleep(5)

  expect(first.polls.count).toBe(0)
  expect(second.polls.count).toBe(0)
  expect(fake.timers.size).toBe(2)
})

test("wake sweeps now when leading", async () => {
  const the = await front()
  expect(the.polls.count).toBe(0)

  the.watcher.wake()

  await until(() => the.polls.count === 1 && the.timers.size === 1, "the wake sweep")
  expect(the.polls.count).toBe(1)
  expect(the.timers.size).toBe(1)
})

test("wake during a running sweep runs one more right after it, with one timer", async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let held = false
  const the = await front({
    onInbox: async () => {
      if (held) return
      held = true
      await gate
    },
  })

  the.watcher.wake()
  await until(() => the.polls.count === 1, "the first sweep to reach the inbox")
  expect(the.timers.size).toBe(0)

  the.watcher.wake()
  the.watcher.wake()
  expect(the.polls.count).toBe(1)
  expect(the.timers.size).toBe(0)

  release()

  await until(() => the.polls.count === 2 && the.timers.size === 1, "the follow-up sweep and its timer")
  expect(the.polls.count).toBe(2)
  expect(the.timers.size).toBe(1)
})
