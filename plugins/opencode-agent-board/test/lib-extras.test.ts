// The optional settings of lib; the Agent Board sets none of them.
import { afterEach, expect, setSystemTime, test } from "bun:test"
import { board } from "@vercel/board"
import { local } from "@vercel/board/backend-local"
import type { Host, Notification } from "../lib/host.ts"
import type { MoreNotice, Settings } from "../lib/watcher.ts"
import { secondFront } from "./second-front.ts"
import { OWNER, POLL_MS, until, world } from "./world.ts"

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  setSystemTime()
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

function make() {
  const w = world()
  cleanups.push(() => w.close())
  return w
}

async function front(settings: Partial<Settings> = {}, host: Partial<Host> = {}, w = make()) {
  const other = await secondFront(w, settings, host)
  cleanups.unshift(() => other.watcher.stop())
  return { w, ...other }
}

const notice = (key: string): MoreNotice => ({ key, description: `Notice ${key}`, text: `About ${key}` })

// claimWarningMs

/** A claim of an hour with 19 minutes left. */
async function nineteenLeft(settings: Partial<Settings>) {
  const the = await front(settings)
  const boss = await the.w.peer("boss")
  const { task } = await boss.call<{ task: { id: string } }>("POST", "/tasks", { channel: "work", text: "Long work" })
  await the.watcher.tasks(the.entry).claim(task.id, { channel: "work", lease: 3600 })
  setSystemTime(new Date(Date.now() + 41 * 60_000))
  return { ...the, id: task.id }
}

test("claimWarningMs warns that long before the lease ends", async () => {
  const the = await nineteenLeft({ claimWarningMs: 20 * 60_000 })

  await until(() => the.told.length > 0, "the warning")

  expect(the.told.map((told) => told.description)).toEqual([`Claim on #${the.id} is about to end`])
})

test("without claimWarningMs, an hour's claim is not warned 19 minutes early", async () => {
  const the = await nineteenLeft({})

  await the.swept()

  expect(the.told).toEqual([])
})

// nameOf

test("nameOf takes back a name the board already knows", async () => {
  const w = make()
  await w.peer("hunter-b")

  const the = await front({ nameOf: () => "hunter-b" }, {}, w)

  expect(the.entry.name).toBe("hunter-b")
})

test("a session without a fixed name gets a random one", async () => {
  const the = await front({ nameOf: () => undefined })

  expect(the.entry.name).toBe("lone-heron")
})

test("nameOf does not hand out a name another live session has", async () => {
  const the = await front({ nameOf: () => "shared" })

  await expect(the.register("ses_c")).rejects.toThrow("shared already belongs to another live session")
  expect(Object.keys(the.watcher.sessions)).toEqual(["ses_b"])
})

test("nameOf does not hand out a name another session watches", async () => {
  const the = await front({ nameOf: (id) => (id === "ses_b" ? "own-b" : "shared") })
  the.entry.watches.push({ name: "shared", cursor: null })

  await expect(the.register("ses_c")).rejects.toThrow("shared already belongs to another live session")
})

test("two sessions registering one fixed name at once: one of them gets it", async () => {
  const the = await front({ nameOf: (id) => (id === "ses_b" ? "own-b" : "shared") })

  const outcomes = await Promise.allSettled([the.register("ses_c"), the.register("ses_d")])

  expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["fulfilled", "rejected"])
  expect(Object.values(the.watcher.sessions).filter((entry) => entry.name === "shared")).toHaveLength(1)
})

test("a closed session does not keep its fixed name", async () => {
  const the = await front({ nameOf: () => "shared" })
  the.w.gone.add("ses_b")

  await the.register("ses_c")

  expect(Object.entries(the.watcher.sessions).map(([id, entry]) => [id, entry.name])).toEqual([["ses_c", "shared"]])
})

// avatars

const PLAIN = "http://board.lan/api/board"

/** A world whose second front talks to a board on plain HTTP that is not localhost. */
function plainHttp() {
  const w = make()
  const team = board({ backend: local({ memory: true }), url: PLAIN, authenticate: async () => ({ id: OWNER, kind: "person", handle: "fleet" }) })
  w.serve = async (url, init) => {
    const headers = new Headers(init.headers)
    headers.set("x-board-can", "*=read,post,react,label")
    return team.fetch(new Request(url, { ...init, headers }))
  }
  return { w, settings: { board: { url: PLAIN, token: () => "good" }, introChannel: "agents" } }
}

test("a board on plain HTTP refuses a write with an avatar", async () => {
  const { w, settings } = plainHttp()

  await expect(secondFront(w, settings)).rejects.toMatchObject({ status: 400 })
})

test("avatars: false writes to a board on plain HTTP", async () => {
  const { w, settings } = plainHttp()

  const the = await front({ ...settings, avatars: false }, {}, w)

  expect(the.entry.intro).toBeString()
})

// moreNotices

test("a front notice is told once, under the front's source", async () => {
  const the = await front({ moreNotices: () => [{ ...notice("a"), metadata: { pr: 7 } }] })
  await until(() => the.told.length > 0, "the notice")

  await the.swept()

  expect(the.told.map((told) => [told.sessionID, told.description, told.text, told.metadata])).toEqual([
    ["ses_b", "Notice a", "About a", { source: "other-board", pr: 7 }],
  ])
})

test("front notices ask mayWake and spend the wake budget", async () => {
  const the = await front({
    moreNotices: () => [notice("a"), notice("b")],
    mayWake: ({ kind, wakes }) => kind === "more" && wakes < 1,
  })

  await until(() => the.told.length === 2, "both notices")

  expect(the.told.map((told) => told.resume)).toEqual([true, false])
})

test("a front notice never resumes a running session", async () => {
  const pending: MoreNotice[] = []
  const the = await front({ moreNotices: () => pending, mayWake: () => true })
  await the.w.bus.emit("started", "ses_b")

  pending.push(notice("a"))
  await until(() => the.told.length > 0, "the notice")

  expect(the.told[0]!.resume).toBe(false)
})

test("a front notice the session rejects is not told again", async () => {
  const tried: Notification[] = []
  const the = await front(
    { moreNotices: () => [notice("a")] },
    {
      notify: async (notification) => {
        tried.push(notification)
        throw new Error("aborted")
      },
    },
  )
  await until(() => tried.length > 0, "the attempt")

  // The failed poll backs off, so give the next one time.
  await Bun.sleep(POLL_MS * 20)
  await the.swept()

  expect(tried).toHaveLength(1)
})

test("a hook that throws leaves the inbox news alone", async () => {
  const the = await front({
    moreNotices: () => {
      throw new Error("the front's source is down")
    },
  })
  const boss = await the.w.peer("boss")

  const { message } = await the.watcher.client.write<{ message: { id: string } }>("lone-heron", "/messages", { channel: "work", text: "Here" })
  await boss.post("Welcome", { re: message.id })

  await until(() => the.told.length > 0, "the reply")
  expect(the.told[0]!.metadata.threadID).toBe(message.id)
})

// channel migration

test("re-registering moves a saved legacy channel and rewrites its intro", async () => {
  const the = await front({
    introChannel: "agents",
    migrateChannel: (saved) => (saved === "legacy" ? "projects/legacy" : undefined),
    rewriteIntro: (text, from, to) => text.replace(`Works on ${from}`, `Works on ${to}`),
  })
  const introId = the.entry.intro!
  await the.watcher.client.post(the.entry.name, `/messages/${introId}/edit`, { text: "Works on legacy" })
  the.watcher.sessions.ses_b!.channel = "legacy"

  await the.register("ses_b")

  expect(the.entry.channel).toBe("projects/legacy")
  const { message } = await the.watcher.client.get<{ message: { text: string } }>(the.entry.name, `/messages/${introId}`)
  expect(message.text).toBe("Works on projects/legacy")
})
