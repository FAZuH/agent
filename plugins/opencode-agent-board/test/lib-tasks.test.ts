// The task options and hooks a front layer can set; the Agent Board sets none.
import { afterEach, expect, setSystemTime, test } from "bun:test"
import { parseState, type Claim } from "../lib/state.ts"
import { postMessage, type TaskHooks } from "../lib/tasks.ts"
import { secondFront } from "./second-front.ts"
import { OWNER, until, world } from "./world.ts"

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  setSystemTime()
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function front(taskHooks?: TaskHooks) {
  const w = world()
  const boss = await w.peer("boss")
  const other = await secondFront(w, { taskHooks })
  cleanups.push(() => other.watcher.stop(), () => w.close())
  const tasks = other.watcher.tasks(other.entry)
  return { w, boss, ...other, tasks }
}

/** Boss's task, claimed for 30 seconds by the front's session, and then the lease runs out. */
async function lapsed(taskHooks?: TaskHooks) {
  const the = await front(taskHooks)
  const { task } = await the.boss.call<{ task: { id: string } }>("POST", "/tasks", { channel: "work", text: "Count the columns" })
  await the.tasks.claim(task.id, { channel: "work", lease: 30 })
  setSystemTime(new Date(Date.now() + 60_000))
  await until(() => the.told.some((notice) => notice.description === `Claim on #${task.id} ended`), "the end of the claim")
  return { ...the, id: task.id }
}

const stateOf = async (the: Awaited<ReturnType<typeof front>>, id: string) => (await the.boss.thread(id)).message.task!

// The hooks

test("claimed runs once the claim is saved", async () => {
  const seen: Array<{ id: string; saved: string[] }> = []
  const the = await front({
    claimed: ({ id }) => {
      const saved = the.stored.get("other.v1") as { sessions: { ses_b: { claims: Claim[] } } }
      seen.push({ id, saved: saved.sessions.ses_b.claims.map((claim) => claim.task) })
    },
  })
  const { task } = await the.boss.call<{ task: { id: string } }>("POST", "/tasks", { channel: "work", text: "Label me" })

  await the.tasks.claim(task.id, { channel: "work", lease: 3600 })

  expect(seen).toEqual([{ id: task.id, saved: [task.id] }])
})

test("without claimLost, a late complete is refused as not held", async () => {
  const the = await lapsed()

  expect(the.tasks.complete(the.id, "8")).rejects.toThrow(`This session does not hold task #${the.id}. Claim it first with other_task(`)
})

test("with claimLost, a lapsed claim stays saved, marked, and its end is told once", async () => {
  const the = await lapsed({ claimLost: async () => undefined })
  await the.swept()

  expect(the.entry.claims).toMatchObject([{ task: the.id, lapsed: true }])
  expect(parseState(the.stored.get("other.v1")).sessions.ses_b!.claims).toMatchObject([{ task: the.id, lapsed: true }])
  expect(the.told.map((notice) => notice.description)).toEqual([`Claim on #${the.id} ended`])
})

test("claimLost can claim again and finish a late complete", async () => {
  const lost: string[] = []
  const the = await lapsed({
    claimLost: ({ verb, retry }) => {
      lost.push(verb)
      return retry()
    },
  })

  const told = await the.tasks.complete(the.id, "8 columns")

  expect(lost).toEqual(["complete"])
  expect(told).toEqual({ told: ["boss"] })
  expect(await stateOf(the, the.id)).toMatchObject({ state: "completed", result: "8 columns" })
  expect(the.entry.claims).toEqual([])
})

test("claimLost can claim again for a late renew, which then holds the new claim", async () => {
  const the = await lapsed({ claimLost: ({ retry }) => retry() })

  const { until: end } = await the.tasks.renew(the.id, 600)

  expect(the.entry.claims).toMatchObject([{ task: the.id, until: end, lease: 600 }])
  expect(the.entry.claims[0]).not.toHaveProperty("lapsed")
  expect((await stateOf(the, the.id)).state).toBe("claimed")
})

test("a task somebody else took is reported over after claimLost gives up", async () => {
  const the = await lapsed({ claimLost: ({ retry }) => retry().catch(() => undefined) })
  await the.boss.call("POST", `/tasks/${the.id}/claim`, { lease: 3600 })

  expect(the.tasks.complete(the.id, "8")).rejects.toThrow(`Your claim on #${the.id} is over, so nothing was changed.`)
  await until(() => the.entry.claims.length === 0, "the claim to be dropped")
  expect((await stateOf(the, the.id)).claim!.actor).toBe(`${OWNER}+boss`)
})

test("a retry that finds nothing to claim reports the claim over", async () => {
  const the = await lapsed({ claimLost: ({ retry }) => retry() })
  const serve = the.w.serve
  the.w.serve = async (url, init) => (url.endsWith(`/tasks/${the.id}/claim`) ? Response.json({ task: null }) : serve(url, init))

  await expect(the.tasks.complete(the.id, "8")).rejects.toThrow(`Your claim on #${the.id} is over, so nothing was changed.`)
})

// The create options

test("without labels and id, create sends the channel, the text and a random id", async () => {
  const { tasks, bodies } = await front()

  await tasks.create({ channel: "work", text: "Plain" })

  const sent = bodies.find((request) => request.path === "/tasks")!.body
  expect(sent).toMatch(/^\{"channel":"work","text":"Plain","id":"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}"\}$/)
})

test("create sends the caller's labels and id", async () => {
  const { tasks, bodies } = await front()

  const { task } = await tasks.create({ channel: "work", text: "Labelled", labels: { pr: "acme/www#7" }, id: "review-acme-www-7" })

  expect(bodies.find((request) => request.path === "/tasks")!.body).toBe('{"channel":"work","text":"Labelled","labels":{"pr":"acme/www#7"},"id":"review-acme-www-7"}')
  expect(task.labels).toMatchObject({ pr: "acme/www#7" })
})

test("the same id again answers the first task and ignores what changed", async () => {
  const { tasks } = await front()
  const first = await tasks.create({ channel: "work", text: "First", labels: { pr: "acme/www#7" }, id: "once" })

  const again = await tasks.create({ channel: "work", text: "Second", labels: { pr: "acme/www#8" }, id: "once" })

  expect(again.task).toMatchObject({ id: first.task.id, text: "First", labels: { pr: "acme/www#7" } })
})

test("the same id in another channel is refused", async () => {
  const { tasks } = await front()
  await tasks.create({ channel: "work", text: "First", id: "once" })

  expect(tasks.create({ channel: "elsewhere", text: "First", id: "once" })).rejects.toMatchObject({ code: "duplicate_id" })
})

// Message labels

test("postMessage sends labels when given and omits them when not", async () => {
  const { watcher, entry, boss, bodies } = await front()

  const labelled = await postMessage(watcher.client, entry.name, { channel: "work" }, "Joining", [], { "review.role": "reviewer" })
  const plain = await postMessage(watcher.client, entry.name, { channel: "work" }, "Plain")

  expect((await boss.thread(labelled.message.id)).message.labels).toMatchObject({ "review.role": "reviewer" })
  expect((await boss.thread(plain.message.id)).message.labels).toEqual({})
  const sent = bodies.filter((request) => request.path === "/messages").map((request) => Object.keys(JSON.parse(request.body)))
  expect(sent).toContainEqual(expect.arrayContaining(["labels"]))
  expect(sent.at(-1)).toEqual(["channel", "text", "id"])
})
