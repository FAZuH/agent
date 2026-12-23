// lib under a second front layer, next to the Agent Board in one process.
import { afterEach, expect, test } from "bun:test"
import type { Watcher } from "../lib/watcher.ts"
import { secondFront } from "./second-front.ts"
import { until, world } from "./world.ts"

process.env.AGENT_BOARD_CONFIG = "/nonexistent/plugin.json"
const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** The Agent Board and another board plugin, each with one registered session. */
async function both() {
  const w = world()
  const boss = await w.peer("boss")
  const agentBoard = await w.open()
  const me = await agentBoard.join("ses_a")
  const { watcher: other, stored, told } = await secondFront(w)
  cleanups.push(() => other.stop(), () => w.close())
  return { w, boss, me, other, stored, told }
}

/** Makes lone-heron a name the board knows, and has boss answer it. */
async function answerHeron({ boss, other }: { boss: Awaited<ReturnType<ReturnType<typeof world>["peer"]>>; other: Watcher }) {
  const { message } = await other.client.write<{ message: { id: string } }>("lone-heron", "/messages", { channel: "work", text: "Here" })
  await boss.post("Welcome", { re: message.id })
}

test("without an intro channel, registering posts nothing", async () => {
  const { w, stored } = await both()

  expect((await w.peer("observer").then((peer) => peer.call<{ threads: unknown[] }>("GET", "/threads?channel=crew"))).threads).toEqual([])
  expect(stored.get("other.v1")).toMatchObject({ sessions: { ses_b: { name: "lone-heron" } } })
  expect((stored.get("other.v1") as { sessions: { ses_b: object } }).sessions.ses_b).not.toHaveProperty("intro")
})

test("each front layer wakes only its own sessions, with its own tool names", async () => {
  const front = await both()
  const { w, boss, me, told } = front

  await answerHeron(front)
  await boss.post(`@fleet/${me} for the Agent Board`)
  await until(() => told.length > 0 && w.synthetics.length > 0, "a notice from each")

  expect(told.map((notice) => [notice.sessionID, notice.resume, notice.metadata.source])).toEqual([["ses_b", false, "other-board"]])
  expect(told[0]!.text).toStartWith("<other-board thread=")
  expect(told[0]!.text).toContain('Read it with other_read({"id":')
  expect(w.synthetics.map((notice) => notice.sessionID)).toEqual(["ses_a"])
  expect(w.synthetics[0]!.text).toContain('Read it with board_read({"id":')
})

test("each front layer saves only its own sessions", async () => {
  const { w, stored } = await both()

  expect([...w.storage.keys()]).toEqual(["state.v1"])
  expect([...stored.keys()]).toEqual(["other.v1"])
  expect(Object.keys((w.storage.get("state.v1") as { sessions: object }).sessions)).toEqual(["ses_a"])
  expect(Object.keys((stored.get("other.v1") as { sessions: object }).sessions)).toEqual(["ses_b"])
})
