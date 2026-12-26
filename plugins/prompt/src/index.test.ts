/**
 * The server half end to end, with a fake host: the tool registers, a prompt
 * reaches the store and the RPC list, an answer marks the record and reaches
 * the reporting session, and empty calls are refused.
 *
 *   bun test src/index.test.ts
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { OUTCOME_CHOICES } from "./shared.ts"

let dir: string
let plugin: any
let tools: any[]
let handlers: Record<string, any>
let prompts: string[]
let deliveries: string[]
let deliveredTo: string[]
let failNextPrompt: Error | undefined
let synthetics: { sessionID: string; text: string; resume: unknown; delivery: unknown }[]
let failNextSynthetic: Error | undefined
let failAfterEnqueue: Error | undefined
let duringDelivery: (() => void | Promise<void>) | undefined
let fakeSessionTitle: string | undefined
let failSessionGet = false
/** Sessions by id for the pending list; a missing id is a deleted session. */
let fakeSessions: Record<string, any> | undefined
let fakeDecks: any[] = []
let store: typeof import("./store.ts")
let formEmit: (event: any) => void
let emits: { topic: string; payload: any }[]

/** One plugin setup, as the host does per location. */
async function setupHost() {
  const waiters: ((result: IteratorResult<any>) => void)[] = []
  const stream = {
    [Symbol.asyncIterator]() {
      return this
    },
    next() {
      return new Promise<IteratorResult<any>>((resolve) => waiters.push(resolve))
    },
  }
  formEmit = (event: any) => {
    const waiter = waiters.shift()
    if (waiter) waiter({ value: event, done: false })
  }
  const localTools: any[] = []
  const localHandlers: Record<string, Record<string, any>> = {}
  const localContracts: string[] = []
  await plugin.setup({
    tool: { transform: async (fn: any) => fn({ add: (tool: any) => localTools.push(tool) }) },
    command: { transform: async (fn: any) => fn({ add: (_command: any) => {} }) },
    event: { subscribe: () => stream },
    session: {
      get: async (input: any) => {
        if (failSessionGet) throw new Error("session lookup failed")
        if (fakeSessions) {
          const info = fakeSessions[input?.sessionID]
          if (!info) throw Object.assign(new Error("not found"), { _tag: "SessionNotFoundError" })
          return { data: info }
        }
        return fakeSessionTitle ? { data: { title: fakeSessionTitle } } : undefined
      },
      prompt: async (input: any) => {
        if (failNextPrompt) {
          const error = failNextPrompt
          failNextPrompt = undefined
          throw error
        }
        prompts.push(String(input?.text ?? ""))
        deliveries.push(String(input?.delivery ?? ""))
        deliveredTo.push(String(input?.sessionID ?? ""))
        await duringDelivery?.()
        if (failAfterEnqueue) {
          const error = failAfterEnqueue
          failAfterEnqueue = undefined
          throw error
        }
      },
      synthetic: async (input: any) => {
        if (failNextSynthetic) {
          const error = failNextSynthetic
          failNextSynthetic = undefined
          throw error
        }
        synthetics.push({
          sessionID: String(input?.sessionID ?? ""),
          text: String(input?.text ?? ""),
          resume: input?.resume,
          delivery: input?.delivery,
        })
      },
    },
    storage: {
      scan: async () => ({ entries: fakeDecks.map((value) => ({ value })), next: undefined }),
      get: async (key: string) => fakeDecks.find((item) => `deck/${item.id}` === key),
      set: async (key: string, value: any) => {
        const index = fakeDecks.findIndex((item) => `deck/${item.id}` === key)
        if (index >= 0) fakeDecks[index] = value
        else fakeDecks.push(value)
      },
    },
    rpc: {
      register: async (_contract: any, registered: Record<string, any>) => {
        localContracts.push(String(_contract?.id ?? ""))
        localHandlers[String(_contract?.id ?? "")] = registered
        return {
          events: {
            emit: async (topic: string, payload: any) => {
              emits.push({ topic, payload })
            },
          },
        }
      },
    },
  })
  return { tools: localTools, handlers: localHandlers.prompt ?? {}, contracts: localContracts }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "prompt-plugin-"))
  process.env.OPENCODE_PROMPT_STATE_HOME = dir
  process.env.OPENCODE_PROMPT_NO_NATIVE_FORM = "1"
  tools = []
  handlers = {}
  prompts = []
  deliveries = []
  deliveredTo = []
  failNextPrompt = undefined
  failAfterEnqueue = undefined
  duringDelivery = undefined
  emits = []
  synthetics = []
  failNextSynthetic = undefined
  plugin = (await import("./index.ts")).default
  store = await import("./store.ts")
  const host = await setupHost()
  tools.push(...host.tools)
  Object.assign(handlers, host.handlers)
})

afterAll(() => {
  delete process.env.OPENCODE_PROMPT_STATE_HOME
  delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  synthetics.length = 0
  failNextSynthetic = undefined
  failNextPrompt = undefined
  failAfterEnqueue = undefined
  duringDelivery = undefined
  fakeSessionTitle = undefined
  failSessionGet = false
  fakeSessions = undefined
  fakeDecks = []
})

test("the merged plugin registers both RPC contracts and each tool once", async () => {
  const host = await setupHost()
  expect(host.contracts).toEqual(["prompt", "settle"])
  expect(host.tools.map((tool) => tool.name).sort()).toEqual(["prompt_list", "prompt_user", "settle"])
})

test("pending lists unresolved prompts and waiting decks of live sessions only", async () => {
  const record = (sessionID: string, id: string, extra: Record<string, unknown> = {}) => ({
    id,
    sessionID,
    at: 1,
    title: id,
    ...extra,
  })
  store.writePrompts("ses_pending_live", [
    record("ses_pending_live", "waiting", { reportToken: "secret" }),
    record("ses_pending_live", "deferred", { deferredAt: 2 }),
    record("ses_pending_live", "answered", { answeredAt: 2 }),
    record("ses_pending_live", "dismissed", { dismissedAt: 2 }),
    record("ses_pending_live", "reported", { reportedAt: 2 }),
  ])
  store.writePrompts("ses_pending_archived", [record("ses_pending_archived", "archived")])
  store.writePrompts("ses_pending_deleted", [record("ses_pending_deleted", "deleted")])
  fakeSessions = {
    ses_pending_live: { title: "Live work", parentID: "ses_root", location: { directory: "/work/app" }, time: {} },
    ses_pending_archived: { title: "Old work", time: { archived: 5 } },
  }
  const deck = (id: string, extra: Record<string, unknown>) => ({
    id,
    sessionID: "ses_pending_live",
    deck: { title: id },
    status: "open",
    created: 3,
    ...extra,
  })
  fakeDecks = [
    deck("open", {}),
    deck("sent", { status: "sent" }),
    deck("picked", { state: { queue: [] } }),
    deck("gone", { status: "dismissed" }),
    deck("orphan", { sessionID: "ses_pending_deleted" }),
  ]

  const result = await handlers.pending({})

  expect(result.prompts.map((prompt: any) => prompt.id).sort()).toEqual(["deferred", "waiting"])
  expect(result.prompts.some((prompt: any) => "reportToken" in prompt)).toBe(false)
  expect(result.decks.map((item: any) => item.id)).toEqual(["open"])
  expect(result.sessions).toEqual([
    { id: "ses_pending_live", title: "Live work", directory: "/work/app", parentID: "ses_root" },
  ])
})

describe("tools", () => {
  test("prompt_list paginates newest first with default and explicit limits", async () => {
    const sessionID = "ses_list_pages"
    const records = Array.from({ length: 12 }, (_, index) => ({
      id: `page-${index}`,
      sessionID,
      at: index,
      title: `Decision ${index}`,
    }))
    store.writePrompts(sessionID, records)
    const list = tools.find((tool) => tool.name === "prompt_list")

    const first = JSON.parse((await list.execute({}, { sessionID })).content)
    const second = JSON.parse((await list.execute({ offset: first.nextOffset }, { sessionID })).content)
    const limited = JSON.parse((await list.execute({ limit: 1, offset: 1 }, { sessionID })).content)

    expect(first.prompts.map((prompt: any) => prompt.id)).toEqual([
      "page-11",
      "page-10",
      "page-9",
      "page-8",
      "page-7",
      "page-6",
      "page-5",
      "page-4",
      "page-3",
      "page-2",
    ])
    expect(first.nextOffset).toBe(10)
    expect(second.prompts.map((prompt: any) => prompt.id)).toEqual(["page-1", "page-0"])
    expect(second.nextOffset).toBeNull()
    expect(limited.prompts.map((prompt: any) => prompt.id)).toEqual(["page-10"])
    expect(limited.nextOffset).toBe(2)
  })

  test("prompt_list continues on the next page when the combined records exceed the byte budget", async () => {
    const sessionID = "ses_list_bytes"
    const body = "x".repeat(35_000)
    store.writePrompts(sessionID, [
      { id: "older", sessionID, at: 1, title: "Older", prompts: { questions: [{ title: "Older", body }] } },
      { id: "newer", sessionID, at: 2, title: "Newer", prompts: { questions: [{ title: "Newer", body }] } },
    ])
    const list = tools.find((tool) => tool.name === "prompt_list")

    const first = await list.execute({}, { sessionID })
    const second = await list.execute({ offset: JSON.parse(first.content).nextOffset }, { sessionID })

    expect(Buffer.byteLength(first.content)).toBeLessThanOrEqual(64_000)
    expect(JSON.parse(first.content).prompts.map((prompt: any) => prompt.id)).toEqual(["newer"])
    expect(JSON.parse(first.content).nextOffset).toBe(1)
    expect(JSON.parse(second.content).prompts.map((prompt: any) => prompt.id)).toEqual(["older"])
    expect(JSON.parse(second.content).nextOffset).toBeNull()
  })

  test("prompt_list marks a record too large for its output budget without modifying it", async () => {
    const sessionID = "ses_list_large"
    store.appendPrompt({
      id: "large-question",
      sessionID,
      at: 1,
      title: "Review attachment",
      prompts: { questions: [{ title: "Review attachment", body: "🧩".repeat(40_000) }] },
    })
    const file = join(dir, "prompts", `${sessionID}.json`)
    const before = readFileSync(file, "utf8")
    const list = tools.find((tool) => tool.name === "prompt_list")

    const result = await list.execute({}, { sessionID })

    expect(Buffer.byteLength(result.content)).toBeLessThanOrEqual(64_000)
    expect(JSON.parse(result.content)).toEqual({
      prompts: [{ id: "large-question", status: "pending", kind: "question", contentOmitted: true }],
      nextOffset: null,
    })
    expect(readFileSync(file, "utf8")).toBe(before)
  })

  test.each([
    { limit: 0 },
    { limit: 51 },
    { offset: -1 },
    { offset: 0.5 },
    { promptID: 42 },
    { sessionID: "ses_private" },
  ])("prompt_list rejects invalid filters %j", async (input) => {
    const list = tools.find((tool) => tool.name === "prompt_list")
    const result = JSON.parse((await list.execute(input, { sessionID: "ses_list_invalid" })).content)
    expect(result.error).toBeDefined()
  })

  test("prompt_list refuses a missing caller session", async () => {
    const list = tools.find((tool) => tool.name === "prompt_list")
    expect((await list.execute({}, {})).content).toContain("no session")
  })

  test("prompt_list cannot find a foreign prompt by id or fabricate a missing record", async () => {
    store.appendPrompt({
      id: "foreign-decision",
      sessionID: "ses_foreign_lookup",
      at: 1,
      title: "Private decision",
      answers: { "0": "Private answer" },
      answeredAt: 2,
    })
    const list = tools.find((tool) => tool.name === "prompt_list")

    const result = JSON.parse(
      (await list.execute({ promptID: "foreign-decision" }, { sessionID: "ses_empty_lookup" })).content,
    )

    expect(result).toEqual({ prompts: [], nextOffset: null })
  })

  test.each(["pending", "answered", "dismissed", "deferred"])(
    "prompt_list filters %s status and prompt id after RPC transitions",
    async (status) => {
      const sessionID = `ses_list_${status}`
      store.appendPrompt({
        id: "recover-state",
        sessionID,
        at: 1,
        title: "Deploy?",
        prompts: { questions: [{ title: "Deploy?", body: "Confirm scope" }] },
      })
      store.appendPrompt({ id: "other-prompt", sessionID, at: 2, title: "Unrelated" })
      const transitions: Record<string, () => Promise<any>> = {
        pending: async () => {},
        answered: () =>
          handlers.answer({ sessionID, promptID: "recover-state", answers: { "0": "Only staging" } }),
        dismissed: () => handlers.dismiss({ sessionID, promptID: "recover-state" }),
        deferred: () => handlers.defer({ sessionID, promptID: "recover-state" }),
      }
      await transitions[status]!()
      const list = tools.find((tool) => tool.name === "prompt_list")

      const result = JSON.parse(
        (await list.execute({ promptID: "recover-state", status }, { sessionID })).content,
      )
      const mismatch = JSON.parse(
        (await list.execute({ promptID: "recover-state", status: "unknown" }, { sessionID })).content,
      )
      const excluded = JSON.parse(
        (
          await list.execute(
            { promptID: "recover-state", status: status === "pending" ? "answered" : "pending" },
            { sessionID },
          )
        ).content,
      )

      expect(result.prompts).toHaveLength(1)
      expect(result.prompts[0].id).toBe("recover-state")
      expect(result.prompts[0].status).toBe(status)
      expect(result.prompts[0].answers).toEqual(status === "answered" ? { "0": "Only staging" } : undefined)
      expect(mismatch.error).toContain("status")
      expect(excluded.prompts).toEqual([])
    },
  )

  test("prompt_list keeps answered and dismissed outcomes after later deferrals", async () => {
    const sessionID = "ses_list_terminal"
    store.writePrompts(sessionID, [
      {
        id: "answered",
        sessionID,
        at: 1,
        title: "Answered",
        answeredAt: 1,
        answers: { "0": "Staging only" },
      },
      { id: "dismissed", sessionID, at: 2, title: "Dismissed", dismissedAt: 2 },
    ])
    await handlers.defer({ sessionID, promptID: "answered" })
    await handlers.defer({ sessionID, promptID: "dismissed" })
    const host = await setupHost()
    const list = host.tools.find((tool) => tool.name === "prompt_list")

    const result = JSON.parse((await list.execute({}, { sessionID })).content)

    expect(result.prompts.map((prompt: any) => prompt.status)).toEqual(["dismissed", "answered"])
    expect(result.prompts[1].answers).toEqual({ "0": "Staging only" })
  })

  test("prompt_list returns stored content only from the caller session without side effects", async () => {
    const record = {
      id: "recovery-pending",
      sessionID: "ses_recovery",
      at: 1,
      title: "Choose destination",
      prompts: {
        procedures: [{ title: "Check backup", steps: ["Verify snapshot"] }],
        questions: [{ title: "Choose destination", body: "Local or remote?" }],
      },
    }
    store.appendPrompt(record)
    store.appendPrompt({ ...record, id: "private-record", sessionID: "ses_private" })
    const file = join(dir, "prompts", "ses_recovery.json")
    const before = readFileSync(file, "utf8")
    const eventsBefore = emits.length
    const messagesBefore = prompts.length
    const list = tools.find((tool) => tool.name === "prompt_list")

    const result = JSON.parse((await list.execute({}, { sessionID: "ses_recovery" })).content)

    expect(result).toEqual({
      prompts: [{ ...record, kind: "mixed", status: "pending", timer: null }],
      nextOffset: null,
    })
    expect(readFileSync(file, "utf8")).toBe(before)
    expect(emits.length).toBe(eventsBefore)
    expect(prompts.length).toBe(messagesBefore)
  })

  test("prompt_user is non-blocking by default", () => {
    const tool = tools.find((item) => item.name === "prompt_user")
    expect(tool?.input.properties.block.default).toBe(false)
    expect(tool?.description).toContain("non-blocking by default")
  })

  test("prompt_user saves a procedure prompt the RPC lists", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const result = await prompt.execute(
      {
        description: "Run it",
        procedures: [{ title: "run", steps: ["one"] }],
      },
      { sessionID: "ses_procedure_only" },
    )
    expect(result.content).toContain("Saved as prompt")
    expect(result.content).toContain("reports the outcome")
    expect(result.content).not.toContain("question card")
    const stored = store.readPrompts("ses_procedure_only")
    expect(stored).toHaveLength(1)
    expect(stored[0]?.prompts?.procedures).toEqual([{ title: "run", description: undefined, steps: ["one"] }])
    expect(stored[0]?.prompts?.questions).toBeUndefined()
    expect((await handlers.list({ sessionIDs: ["ses_procedure_only"] })).prompts).toHaveLength(1)
  })

  test("prompt_user saves a question prompt the RPC lists", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const result = await prompt.execute(
      { description: "Pick", questions: [{ title: "pick", body: "why", recommendation: "this" }] },
      { sessionID: "ses_question_only" },
    )
    expect(result.content).toContain("Saved as prompt")
    expect(result.content).not.toContain("open as a question card")
    const stored = store.readPrompts("ses_question_only")
    expect(stored).toHaveLength(1)
    expect(stored[0]?.prompts?.questions?.[0]?.title).toBe("pick")
    expect(stored[0]?.prompts?.procedures).toBeUndefined()
  })

  test("prompt_user marks only the creation emit created", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    emits.length = 0
    const result = await prompt.execute(
      { description: "Mark", questions: [{ title: "mark", body: "why" }] },
      { sessionID: "ses_created_flag" },
    )
    expect(result.content).toContain("Saved as prompt")
    const created = emits.filter((event) => event.topic === "changed" && event.payload?.created === true)
    expect(created).toHaveLength(1)
    expect(created[0]?.payload?.topic).toBe("prompt")
    const promptID = created[0]?.payload?.prompt?.id
    emits.length = 0
    await handlers.dismiss({ sessionID: "ses_created_flag", promptID })
    expect(emits.length).toBeGreaterThan(0)
    expect(emits.some((event) => event.payload?.created === true)).toBe(false)
  })

  test("prompt_user accepts question-tool fields and names the expected shape when empty", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const saved = await prompt.execute(
      {
        description: "PR branch base decision",
        questions: [
          {
            header: "PR base",
            question: "How should the PR be based?",
            options: [
              { label: "Rebase onto origin/main (Recommended)", description: "clean history" },
              { label: "Stop", description: "halt" },
            ],
          },
        ],
      },
      { sessionID: "ses_alias" },
    )
    expect(saved.content).toContain("Saved as prompt")
    const stored = store.readPrompts("ses_alias")
    expect(stored).toHaveLength(1)
    expect(stored[0]?.prompts?.questions).toEqual([
      {
        title: "PR base",
        body: "How should the PR be based?\n\nOptions:\n- Rebase onto origin/main (Recommended): clean history\n- Stop: halt",
        recommendation: "Rebase onto origin/main",
      },
    ])
    const empty = await prompt.execute(
      { description: "Nope", questions: [{}] },
      { sessionID: "ses_alias_empty" },
    )
    expect(empty.content).toContain("no procedures or questions")
    expect(empty.content).toContain("questions: [{title, body?, recommendation?}]")
    expect(empty.content).toContain("procedures: [{title, steps")
    expect(store.readPrompts("ses_alias_empty")).toHaveLength(0)
  })

  test.each([
    ["both kinds", { procedures: [{ title: "run", steps: ["one"] }], questions: [{ title: "pick", body: "" }] }],
    ["both with one empty", { procedures: [], questions: [{ title: "pick", body: "" }] }],
    ["both with the other empty", { procedures: [{ title: "run", steps: ["one"] }], questions: [] }],
    ["neither kind", {}],
  ])("prompt_user rejects %s before writing a record", async (_name, fields) => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const sessionID = `ses_invalid_${String(_name).replace(/\W/g, "_")}`
    const result = await prompt.execute({ description: "Nope", ...fields }, { sessionID })
    expect(result.content).toContain("prompt_user failed")
    expect(store.readPrompts(sessionID)).toHaveLength(0)
  })

  test("answer records the answers and prompts the reporting session", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const created = await prompt.execute(
      { description: "Pick one", questions: [{ title: "pick one", body: "why" }] },
      { sessionID: "ses_3" },
    )
    const id = String(created.content).match(/([a-z0-9-]+);/)?.[1]
    const result = await handlers.answer({
      sessionID: "ses_3",
      promptID: id,
      answers: { "0": "one" },
    })
    expect(result.ok).toBe(true)
    expect(result.delivered).toBe(true)
    expect(deliveries.at(-1)).toBe("steer")
    expect(prompts.at(-1)).toBe("# Prompt: Pick one\n\npick one\none")
    const stored = store.readPrompts("ses_3")[0]!
    expect(stored.answers?.["0"]).toBe("one")
    expect(stored.answeredAt).toBeGreaterThan(0)
  })

  test("answer stores and delivers the trailing whole-card note", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const created = await prompt.execute(
      { description: "Pick with note", questions: [{ title: "pick", body: "why" }] },
      { sessionID: "ses_note" },
    )
    const id = String(created.content).match(/([a-z0-9-]+);/)?.[1]
    const result = await handlers.answer({
      sessionID: "ses_note",
      promptID: id,
      answers: { "0": "one", note: "  extra context  " },
    })
    expect(result.ok).toBe(true)
    expect(result.delivered).toBe(true)
    expect(prompts.at(-1)).toBe("# Prompt: Pick with note\n\npick\none\n\nNote: extra context")
    const stored = store.readPrompts("ses_note")[0]!
    expect(stored.answers).toEqual({ "0": "one", note: "extra context" })
    const list = tools.find((tool) => tool.name === "prompt_list")
    const listed = await list.execute({}, { sessionID: "ses_note" })
    const parsed = JSON.parse(listed.content)
    expect(parsed.prompts[0].answers).toEqual({ "0": "one", note: "extra context" })
  })

  test("a repeated answer delivers nothing the second time", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const created = await prompt.execute(
      { description: "Answer once", questions: [{ title: "only once", body: "dup" }] },
      { sessionID: "ses_dup" },
    )
    const id = String(created.content).match(/([a-z0-9-]+);/)?.[1]
    const before = prompts.length
    const first = await handlers.answer({ sessionID: "ses_dup", promptID: id, answers: { "0": "one" } })
    const second = await handlers.answer({ sessionID: "ses_dup", promptID: id, answers: { "0": "one" } })
    expect(first.delivered).toBe(true)
    expect(second.delivered).toBe(false)
    expect(second.duplicate).toBe(true)
    expect(prompts.length).toBe(before + 1)
  })

  test("a repeated answer to a blocking prompt posts the text once", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      { description: "Block dup", block: true, questions: [{ title: "blocked", body: "wait" }] },
      { sessionID: "ses_blockdup" },
    )
    const id = store.readPrompts("ses_blockdup")[0]!.id
    const before = prompts.length
    const first = await handlers.answer({ sessionID: "ses_blockdup", promptID: id, answers: { "0": "yeah" } })
    const second = await handlers.answer({ sessionID: "ses_blockdup", promptID: id, answers: { "0": "yeah" } })
    expect(first.delivered).toBe(true)
    expect(second.duplicate).toBe(true)
    expect((await pending).content).toContain("blocked\nyeah")
    expect(prompts.length).toBe(before)
  })

  test("answer with queue uses queue delivery", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const created = await prompt.execute(
      { description: "Queue it", questions: [{ title: "queue question", body: "queue it" }] },
      { sessionID: "ses_queue" },
    )
    const id = String(created.content).match(/([a-z0-9-]+);/)?.[1]
    const result = await handlers.answer({
      sessionID: "ses_queue",
      promptID: id,
      answers: { "0": "queued" },
      mode: "queue",
    })
    expect(result.delivered).toBe(true)
    expect(deliveries.at(-1)).toBe("queue")
    expect(prompts.at(-1)).toBe("# Prompt: Queue it\n\nqueue question\nqueued")
    const stored = store.readPrompts("ses_queue")[0]!
    expect(stored.answers?.["0"]).toBe("queued")
    expect(stored.answeredAt).toBeGreaterThan(0)
  })

  test("dismiss marks the prompt handled without an answer", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const created = await prompt.execute(
      { description: "Dismiss me", questions: [{ title: "obsolete", body: "already handled" }] },
      { sessionID: "ses_dismiss" },
    )
    const id = String(created.content).match(/([a-z0-9-]+);/)?.[1]
    const result = await handlers.dismiss({ sessionID: "ses_dismiss", promptID: id })
    expect(result.ok).toBe(true)
    const stored = store.readPrompts("ses_dismiss")[0]!
    expect(stored.dismissedAt).toBeGreaterThan(0)
    expect(stored.answeredAt).toBeUndefined()
    expect(stored.answers).toBeUndefined()
    expect(prompts.some((text) => text.includes("Dismiss me"))).toBe(false)
    expect((await handlers.dismiss({ sessionID: "ses_dismiss", promptID: "missing" })).ok).toBe(false)
  })

  describe("procedure outcomes", () => {
    const procedurePrompt = (sessionID: string, id = "proc-report") => ({
      id,
      sessionID,
      at: 1,
      title: "Run the migration",
      description: "Migration",
      prompts: { procedures: [{ title: "Run the migration", steps: ["backup", "run"] }] },
    })

    test("sends one outcome with the stored title and id, delivered to the owning session", async () => {
      const sessionID = "ses_report_ok"
      store.appendPrompt(procedurePrompt(sessionID))
      const before = prompts.length

      const result = await handlers.report({
        sessionID,
        promptID: "proc-report",
        comment: "Worked.\nThe migration took 4 minutes.",
      })

      expect(result).toEqual({ ok: true, reported: true })
      expect(prompts.length).toBe(before + 1)
      expect(deliveredTo.at(-1)).toBe(sessionID)
      expect(deliveries.at(-1)).toBe("steer")
      expect(prompts.at(-1)).toContain("# Procedure outcome: Migration")
      expect(prompts.at(-1)).toContain("Prompt proc-report: Run the migration")
      expect(prompts.at(-1)).toContain("Worked.\nThe migration took 4 minutes.")
      const stored = store.readPrompts(sessionID)[0]!
      expect(stored.outcome).toEqual({ comment: "Worked.\nThe migration took 4 minutes.", at: expect.any(Number) })
      expect(stored.reportedAt).toBeGreaterThan(0)
      expect(stored.reportingAt).toBeUndefined()
      expect(stored.answers).toBeUndefined()
      expect(emits.some((event) => event.payload?.prompt?.id === "proc-report")).toBe(true)
    })

    test.each(OUTCOME_CHOICES)(
      "sends the $label quick choice with no notes",
      async ({ value, label }) => {
        const sessionID = `ses_report_choice_${value}`
        store.appendPrompt(procedurePrompt(sessionID))

        const result = await handlers.report({
          sessionID,
          promptID: "proc-report",
          choice: value,
          comment: "  ",
        })

        expect(result).toEqual({ ok: true, reported: true })
        expect(prompts.at(-1)).toContain(`Outcome: ${label}`)
        expect(store.readPrompts(sessionID)[0]?.outcome).toEqual({
          choice: value,
          comment: "",
          at: expect.any(Number),
        })
      },
    )

    test("a quick choice carries optional notes", async () => {
      const sessionID = "ses_report_choice_notes"
      store.appendPrompt(procedurePrompt(sessionID))

      const result = await handlers.report({
        sessionID,
        promptID: "proc-report",
        choice: "issue",
        comment: "  One step needed a retry.  ",
      })

      expect(result).toEqual({ ok: true, reported: true })
      expect(prompts.at(-1)).toContain("Outcome: Hit an issue")
      expect(prompts.at(-1)).toContain("One step needed a retry.")
      expect(store.readPrompts(sessionID)[0]?.outcome).toEqual({
        choice: "issue",
        comment: "One step needed a retry.",
        at: expect.any(Number),
      })
    })

    test("rejects an unknown quick choice without delivering", async () => {
      const sessionID = "ses_report_choice_invalid"
      store.appendPrompt(procedurePrompt(sessionID))
      const before = prompts.length

      expect(
        await handlers.report({ sessionID, promptID: "proc-report", choice: "great", comment: "notes" }),
      ).toEqual({ ok: false, error: "Invalid outcome choice." })
      expect(prompts.length).toBe(before)
      expect(store.readPrompts(sessionID)[0]?.reportingAt).toBeUndefined()
      expect(store.readPrompts(sessionID)[0]?.outcome).toBeUndefined()
    })

    test("rejects a blank report with neither choice nor comment", async () => {
      const sessionID = "ses_report_blank"
      store.appendPrompt(procedurePrompt(sessionID))
      const before = prompts.length

      expect(await handlers.report({ sessionID, promptID: "proc-report", comment: "  \n " })).toEqual({
        ok: false,
        error: "A comment is required when no outcome is chosen.",
      })
      expect(prompts.length).toBe(before)
      expect(store.readPrompts(sessionID)[0]?.reportingAt).toBeUndefined()
      expect(store.readPrompts(sessionID)[0]?.reportedAt).toBeUndefined()
    })

    test.each([
      [
        "a question",
        {
          id: "proc-report",
          sessionID: "ses_report_kind",
          at: 1,
          title: "Pick",
          prompts: { questions: [{ title: "Pick", body: "" }] },
        },
      ],
      [
        "a legacy mixed record",
        {
          id: "proc-report",
          sessionID: "ses_report_kind",
          at: 1,
          title: "Both",
          prompts: {
            procedures: [{ title: "Run", steps: ["one"] }],
            questions: [{ title: "Pick", body: "" }],
          },
        },
      ],
    ])("rejects %s", async (_name, record) => {
      store.writePrompts("ses_report_kind", [record])
      const before = prompts.length

      const result = await handlers.report({
        sessionID: "ses_report_kind",
        promptID: "proc-report",
        comment: "done",
      })

      expect(result.ok).toBe(false)
      expect(result.error).toContain("Only procedure prompts")
      expect(prompts.length).toBe(before)
    })

    test("rejects a dismissed record and a missing or mismatched session", async () => {
      const sessionID = "ses_report_refused"
      store.appendPrompt(procedurePrompt(sessionID))
      await handlers.dismiss({ sessionID, promptID: "proc-report" })
      const before = prompts.length

      expect(await handlers.report({ sessionID, promptID: "proc-report", comment: "done" })).toEqual({
        ok: false,
        error: "The prompt was dismissed.",
      })
      expect(await handlers.report({ sessionID, promptID: "missing", comment: "done" })).toEqual({
        ok: false,
        error: "Prompt not found in that session.",
      })
      expect(await handlers.report({ sessionID: "ses_other", promptID: "proc-report", comment: "done" })).toEqual({
        ok: false,
        error: "Prompt not found in that session.",
      })
      expect(prompts.length).toBe(before)
    })

    test("a repeated report sends nothing the second time", async () => {
      const sessionID = "ses_report_duplicate"
      store.appendPrompt(procedurePrompt(sessionID))
      const before = prompts.length

      const first = await handlers.report({ sessionID, promptID: "proc-report", comment: "first" })
      const second = await handlers.report({ sessionID, promptID: "proc-report", comment: "second" })

      expect(first).toEqual({ ok: true, reported: true })
      expect(second.ok).toBe(false)
      expect(second.duplicate).toBe(true)
      expect(prompts.length).toBe(before + 1)
      expect(store.readPrompts(sessionID)[0]?.outcome?.comment).toBe("first")
    })

    test("parallel reports deliver one outcome and leave the other unconfirmed", async () => {
      const sessionID = "ses_report_parallel"
      store.appendPrompt(procedurePrompt(sessionID))
      const before = prompts.length

      const results = await Promise.all([
        handlers.report({ sessionID, promptID: "proc-report", comment: "one" }),
        handlers.report({ sessionID, promptID: "proc-report", comment: "two" }),
      ])

      expect(results.filter((result) => result.ok)).toHaveLength(1)
      expect(results.some((result) => result.unconfirmed)).toBe(true)
      expect(prompts.length).toBe(before + 1)
    })

    test("a thrown delivery keeps the claim and the draft until the user resolves it", async () => {
      const sessionID = "ses_report_retry"
      store.appendPrompt(procedurePrompt(sessionID))
      failNextPrompt = new Error("sidecar unavailable")

      const failed = await handlers.report({ sessionID, promptID: "proc-report", comment: "keep me" })

      expect(failed).toEqual({
        ok: false,
        unconfirmed: true,
        error:
          "The outcome may not have reached the agent. Check the conversation, then mark it sent or retry in the Prompts panel.",
      })
      const held = store.readPrompts(sessionID)[0]!
      expect(held.reportingAt).toBeGreaterThan(0)
      expect(held.reportToken).toBeTruthy()
      expect(held.pendingOutcome?.comment).toBe("keep me")
      expect(held.reportedAt).toBeUndefined()
      expect(held.outcome).toBeUndefined()

      const before = prompts.length
      const blocked = await handlers.report({ sessionID, promptID: "proc-report", comment: "keep me" })
      expect(blocked.ok).toBe(false)
      expect(blocked.unconfirmed).toBe(true)
      expect(prompts.length).toBe(before)

      expect(
        await handlers.resolveReport({
          sessionID,
          promptID: "proc-report",
          delivered: false,
          reportToken: held.reportToken,
        }),
      ).toEqual({ ok: true })
      const released = store.readPrompts(sessionID)[0]!
      expect(released.reportingAt).toBeUndefined()
      expect(released.reportedAt).toBeUndefined()
      expect(released.pendingOutcome?.comment).toBe("keep me")

      const retried = await handlers.report({ sessionID, promptID: "proc-report", comment: "keep me" })
      expect(retried).toEqual({ ok: true, reported: true })
      expect(store.readPrompts(sessionID)[0]?.outcome?.comment).toBe("keep me")
    })

    test("a quick choice survives a thrown delivery, a release, and a retry", async () => {
      const sessionID = "ses_report_choice_retry"
      store.appendPrompt(procedurePrompt(sessionID))
      failNextPrompt = new Error("sidecar unavailable")

      const failed = await handlers.report({
        sessionID,
        promptID: "proc-report",
        choice: "couldnt-run",
        comment: "",
      })

      expect(failed.ok).toBe(false)
      expect(failed.unconfirmed).toBe(true)
      const held = store.readPrompts(sessionID)[0]!
      expect(held.pendingOutcome?.choice).toBe("couldnt-run")
      expect(held.reportedAt).toBeUndefined()

      await handlers.resolveReport({
        sessionID,
        promptID: "proc-report",
        delivered: false,
        reportToken: held.reportToken,
      })

      const retried = await handlers.report({
        sessionID,
        promptID: "proc-report",
        choice: "couldnt-run",
        comment: "The service was down.",
      })
      expect(retried).toEqual({ ok: true, reported: true })
      expect(prompts.at(-1)).toContain("Outcome: Couldn't run it")
      expect(store.readPrompts(sessionID)[0]?.outcome).toEqual({
        choice: "couldnt-run",
        comment: "The service was down.",
        at: expect.any(Number),
      })
    })

    test("a throw after the host enqueued the outcome delivers once and stays unconfirmed", async () => {
      const sessionID = "ses_report_enqueued"
      store.appendPrompt(procedurePrompt(sessionID))
      const before = prompts.length
      failAfterEnqueue = new Error("transport closed")

      const result = await handlers.report({ sessionID, promptID: "proc-report", comment: "landed once" })

      expect(result.ok).toBe(false)
      expect(result.unconfirmed).toBe(true)
      expect(prompts.length).toBe(before + 1)
      const claimed = store.readPrompts(sessionID)[0]!
      expect(claimed.reportingAt).toBeGreaterThan(0)

      expect(
        await handlers.resolveReport({
          sessionID,
          promptID: "proc-report",
          delivered: true,
          reportToken: claimed.reportToken,
        }),
      ).toEqual({ ok: true })
      const stored = store.readPrompts(sessionID)[0]!
      expect(stored.reportingAt).toBeUndefined()
      expect(stored.reportedAt).toBeGreaterThan(0)
      expect(stored.outcome?.comment).toBe("landed once")
      expect(prompts.length).toBe(before + 1)
    })

    test("marking an unconfirmed claim sent records the stored outcome without resending", async () => {
      const sessionID = "ses_report_mark_sent"
      store.writePrompts(sessionID, [
        { ...procedurePrompt(sessionID), reportingAt: 10, reportToken: "t1", pendingOutcome: { comment: "sent before", at: 5 } },
      ])
      const list = tools.find((tool) => tool.name === "prompt_list")
      const before = prompts.length

      const listed = JSON.parse((await list.execute({ status: "unconfirmed" }, { sessionID })).content)
      expect(listed.prompts.map((prompt: any) => prompt.id)).toEqual(["proc-report"])

      expect(
        await handlers.resolveReport({
          sessionID,
          promptID: "proc-report",
          delivered: true,
          reportToken: "t1",
        }),
      ).toEqual({ ok: true })
      const stored = store.readPrompts(sessionID)[0]!
      expect(stored.reportingAt).toBeUndefined()
      expect(stored.reportToken).toBeUndefined()
      expect(stored.reportedAt).toBeGreaterThan(0)
      expect(stored.outcome?.comment).toBe("sent before")
      expect(prompts.length).toBe(before)
    })

    test("resolving a claim as not delivered keeps the draft and releases the record", async () => {
      const sessionID = "ses_report_release"
      store.writePrompts(sessionID, [
        { ...procedurePrompt(sessionID), reportingAt: 10, reportToken: "t1", pendingOutcome: { comment: "draft", at: 5 } },
      ])

      expect(
        await handlers.resolveReport({
          sessionID,
          promptID: "proc-report",
          delivered: false,
          reportToken: "t1",
        }),
      ).toEqual({ ok: true })
      const stored = store.readPrompts(sessionID)[0]!
      expect(stored.reportingAt).toBeUndefined()
      expect(stored.reportToken).toBeUndefined()
      expect(stored.reportedAt).toBeUndefined()
      expect(stored.pendingOutcome?.comment).toBe("draft")
    })

    test("a dismissal is refused while a claim is in flight and works after it is released", async () => {
      const sessionID = "ses_report_dismiss"
      store.writePrompts(sessionID, [
        { ...procedurePrompt(sessionID), reportingAt: 10, reportToken: "t1", pendingOutcome: { comment: "in flight", at: 5 } },
      ])

      const refused = await handlers.dismiss({ sessionID, promptID: "proc-report" })
      expect(refused.ok).toBe(false)
      expect(refused.error).toBe("An outcome is being sent. Mark it sent or retry it first.")
      expect(store.readPrompts(sessionID)[0]?.dismissedAt).toBeUndefined()

      await handlers.resolveReport({
        sessionID,
        promptID: "proc-report",
        delivered: false,
        reportToken: "t1",
      })
      expect((await handlers.dismiss({ sessionID, promptID: "proc-report" })).ok).toBe(true)
      expect(store.readPrompts(sessionID)[0]?.dismissedAt).toBeGreaterThan(0)
    })

    test("a claim cleared by another process mid-send still records the late delivery once", async () => {
      const sessionID = "ses_report_late"
      store.appendPrompt(procedurePrompt(sessionID))
      const before = prompts.length
      let cleared: unknown
      // Another process without the in-flight guard can clear the claim while
      // this send runs; the late success must not duplicate the outcome.
      duringDelivery = async () => {
        cleared = store.updatePrompt(sessionID, "proc-report", (current) => ({
          ...current,
          reportingAt: undefined,
          reportToken: undefined,
          revision: (current.revision ?? 0) + 1,
        }))
      }

      const result = await handlers.report({ sessionID, promptID: "proc-report", comment: "late" })

      expect(cleared).toBeTruthy()
      expect(result).toEqual({ ok: true, delivered: true, reported: true })
      expect(prompts.length).toBe(before + 1)
      const stored = store.readPrompts(sessionID)[0]!
      expect(stored.reportingAt).toBeUndefined()
      expect(stored.reportedAt).toBeGreaterThan(0)
      expect(stored.outcome?.comment).toBe("late")
    })

    test("a second report and a release are refused while the first send is in flight", async () => {
      const sessionID = "ses_report_inflight"
      store.appendPrompt(procedurePrompt(sessionID))
      const before = prompts.length
      let second: any
      let release: any
      let emitted = -1
      duringDelivery = async () => {
        emitted = emits.filter(
          (event) => event.payload?.sessionID === sessionID && event.payload?.prompt?.id === "proc-report",
        ).length
        second = await handlers.report({ sessionID, promptID: "proc-report", comment: "second" })
        release = await handlers.resolveReport({
          sessionID,
          promptID: "proc-report",
          delivered: false,
          reportToken: store.readPrompts(sessionID)[0]!.reportToken,
        })
      }

      const first = await handlers.report({ sessionID, promptID: "proc-report", comment: "first" })

      expect(first).toEqual({ ok: true, reported: true })
      expect(emitted).toBe(0)
      expect(second.ok).toBe(false)
      expect(second.unconfirmed).toBe(true)
      expect(release).toEqual({ ok: false, error: "The outcome is still being sent. Wait for it to finish." })
      expect(prompts.length).toBe(before + 1)
      expect(store.readPrompts(sessionID)[0]?.outcome?.comment).toBe("first")
    })

    test("an unreadable delivery lock refuses the resolve instead of releasing the claim", async () => {
      const sessionID = "ses_report_lockfail"
      store.writePrompts(sessionID, [
        {
          ...procedurePrompt(sessionID),
          reportingAt: 10,
          reportToken: "tok",
          pendingOutcome: { comment: "draft", at: 5 },
        },
      ])
      // The lock databases sit beside the prompt records; derive the path from
      // the loaded store so this file keeps one state home.
      const blocked = join(dirname(store.promptsDir()), "locks", `${sessionID}.proc-report.delivery.db`)
      mkdirSync(blocked, { recursive: true })
      try {
        const result = await handlers.resolveReport({
          sessionID,
          promptID: "proc-report",
          delivered: false,
          reportToken: "tok",
        })
        expect(result.ok).toBe(false)
        expect(result.error).toContain("Could not open the prompt lock database")
        const stored = store.readPrompts(sessionID)[0]!
        expect(stored.reportingAt).toBe(10)
        expect(stored.reportToken).toBe("tok")
      } finally {
        rmSync(blocked, { recursive: true, force: true })
      }
    })

    test("a resolve with a stale claim token is refused and leaves the claim", async () => {
      const sessionID = "ses_report_token"
      store.writePrompts(sessionID, [
        { ...procedurePrompt(sessionID), reportingAt: 10, reportToken: "new", pendingOutcome: { comment: "draft", at: 5 } },
      ])

      expect(
        await handlers.resolveReport({ sessionID, promptID: "proc-report", delivered: false, reportToken: "old" }),
      ).toEqual({ ok: false, error: "The claim changed. Check the record and try again." })
      expect(store.readPrompts(sessionID)[0]?.reportingAt).toBe(10)

      expect(
        await handlers.resolveReport({ sessionID, promptID: "proc-report", delivered: true, reportToken: "old" }),
      ).toEqual({ ok: false, error: "The claim changed. Check the record and try again." })
      expect(store.readPrompts(sessionID)[0]?.reportedAt).toBeUndefined()
    })

    test("marking sent is refused when no claim is waiting", async () => {
      const sessionID = "ses_report_noclaim"
      store.writePrompts(sessionID, [
        { ...procedurePrompt(sessionID), pendingOutcome: { comment: "draft", at: 5 } },
      ])

      expect(
        await handlers.resolveReport({ sessionID, promptID: "proc-report", delivered: true }),
      ).toEqual({ ok: false, error: "No outcome is waiting to be marked sent." })
      expect(store.readPrompts(sessionID)[0]?.reportedAt).toBeUndefined()
    })

    test("defer and answer are refused while a claim is in flight", async () => {
      const sessionID = "ses_report_competitors"
      store.writePrompts(sessionID, [
        { ...procedurePrompt(sessionID), reportingAt: 10, reportToken: "t1", pendingOutcome: { comment: "in flight", at: 5 } },
      ])

      expect(await handlers.defer({ sessionID, promptID: "proc-report" })).toEqual({
        ok: false,
        error: "An outcome is being sent. Mark it sent or retry it first.",
      })
      expect(store.readPrompts(sessionID)[0]?.deferredAt).toBeUndefined()

      const answered = await handlers.answer({ sessionID, promptID: "proc-report", answers: { "0": "x" } })
      expect(answered.ok).toBe(false)
      expect(answered.error).toBe("An outcome is being sent. Mark it sent or retry it first.")
      expect(store.readPrompts(sessionID)[0]?.answeredAt).toBeUndefined()
    })

    test("prompt_list hides the claim token and the draft outside a claim", async () => {
      const sessionID = "ses_report_private"
      store.writePrompts(sessionID, [
        { ...procedurePrompt(sessionID), pendingOutcome: { comment: "draft", at: 5 } },
      ])
      const list = tools.find((tool) => tool.name === "prompt_list")

      const pending = JSON.parse((await list.execute({}, { sessionID })).content).prompts[0]
      expect(pending.reportToken).toBeUndefined()
      expect(pending.pendingOutcome).toBeUndefined()

      store.writePrompts(sessionID, [
        { ...procedurePrompt(sessionID), reportingAt: 10, reportToken: "t1", pendingOutcome: { comment: "maybe", at: 5 } },
      ])
      const claimed = JSON.parse((await list.execute({}, { sessionID })).content).prompts[0]
      expect(claimed.reportToken).toBeUndefined()
      expect(claimed.pendingOutcome).toEqual({ comment: "maybe", at: 5 })
    })

    test("a delivered outcome whose record vanished is reported as delivered but unsaved", async () => {
      const sessionID = "ses_report_vanished"
      store.appendPrompt(procedurePrompt(sessionID))
      const file = join(dir, "prompts", `${sessionID}.json`)
      duringDelivery = () => rmSync(file, { force: true })

      const result = await handlers.report({ sessionID, promptID: "proc-report", comment: "gone" })

      expect(result).toEqual({
        ok: false,
        delivered: true,
        reported: false,
        error: "The outcome reached the agent, but the record is gone. Do not resend it.",
      })
      expect(prompts.at(-1)).toContain("gone")
    })

    test("an unconfirmed earlier claim is not resent automatically", async () => {
      const sessionID = "ses_report_lost"
      store.writePrompts(sessionID, [{ ...procedurePrompt(sessionID), reportingAt: 10 }])
      const before = prompts.length

      const result = await handlers.report({ sessionID, promptID: "proc-report", comment: "retry" })

      expect(result.ok).toBe(false)
      expect(result.unconfirmed).toBe(true)
      expect(prompts.length).toBe(before)
      expect(store.readPrompts(sessionID)[0]?.reportingAt).toBe(10)
      expect(store.readPrompts(sessionID)[0]?.reportedAt).toBeUndefined()
    })

    test("prompt_list reports the outcome apart from answers", async () => {
      const sessionID = "ses_report_list"
      store.appendPrompt(procedurePrompt(sessionID))
      await handlers.report({ sessionID, promptID: "proc-report", comment: "done" })
      const list = tools.find((tool) => tool.name === "prompt_list")

      const result = JSON.parse((await list.execute({ status: "reported" }, { sessionID })).content)

      expect(result.prompts).toHaveLength(1)
      expect(result.prompts[0].kind).toBe("procedure")
      expect(result.prompts[0].status).toBe("reported")
      expect(result.prompts[0].answers).toBeUndefined()
      expect(result.prompts[0].outcome.comment).toBe("done")
    })
  })

  test("an answer to a missing prompt is refused", async () => {
    const result = await handlers.answer({ sessionID: "ses_3", promptID: "missing", answers: { "0": "x" } })
    expect(result.ok).toBe(false)
    expect(result.delivered).toBe(false)
  })

  test("a call with nothing to show is refused", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const result = await prompt.execute({ description: "Empty" }, { sessionID: "ses_4" })
    expect(result.content).toContain("no procedures or questions")
    expect(store.readPrompts("ses_4")).toHaveLength(0)
  })

  test("a missing description is refused", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const result = await prompt.execute(
      { questions: [{ title: "q", body: "" }] },
      { sessionID: "ses_desc" },
    )
    expect(result.content).toContain("description is required")
    expect(store.readPrompts("ses_desc")).toHaveLength(0)
  })

  test("a call without a session is refused", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const result = await prompt.execute(
      { description: "No session", questions: [{ title: "q", body: "" }] },
      {},
    )
    expect(result.content).toContain("no session")
  })

  test("block waits for the answer and includes the whole-card note", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      {
        description: "Block note",
        block: true,
        questions: [{ title: "block q", body: "wait for it" }],
      },
      { sessionID: "ses_blocknote" },
    )
    const id = store.readPrompts("ses_blocknote")[0]!.id
    const before = prompts.length
    const result = await handlers.answer({
      sessionID: "ses_blocknote",
      promptID: id,
      answers: { "0": "yes", note: "later detail" },
    })
    expect(result.delivered).toBe(true)
    const toolResult = await pending
    expect(toolResult.content).toContain("block q\nyes")
    expect(toolResult.content).toContain("Note: later detail")
    expect(prompts.length).toBe(before)
    const stored = store.readPrompts("ses_blocknote")[0]!
    expect(stored.answers).toEqual({ "0": "yes", note: "later detail" })
  })

  test("block waits for the answer and returns it without a second prompt", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      {
        description: "Block one",
        block: true,
        questions: [{ title: "block q", body: "wait for it" }],
      },
      { sessionID: "ses_block" },
    )
    const id = store.readPrompts("ses_block")[0]!.id
    const before = prompts.length
    const result = await handlers.answer({
      sessionID: "ses_block",
      promptID: id,
      answers: { "0": "yes" },
    })
    expect(result.delivered).toBe(true)
    const toolResult = await pending
    expect(toolResult.content).toContain("# Prompt: Block one")
    expect(toolResult.content).toContain("block q\nyes")
    expect(prompts.length).toBe(before)
    const stored = store.readPrompts("ses_block")[0]!
    expect(stored.answeredAt).toBeGreaterThan(0)
    expect(stored.answers?.["0"]).toBe("yes")
  })

  test("a blocking prompt resolves when the answer lands on another instance", async () => {
    const second = await setupHost()
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      {
        description: "Cross instance",
        block: true,
        questions: [{ title: "cross q", body: "wait for it" }],
      },
      { sessionID: "ses_cross" },
    )
    const id = store.readPrompts("ses_cross")[0]!.id
    const before = prompts.length
    const result = await second.handlers.answer({
      sessionID: "ses_cross",
      promptID: id,
      answers: { "0": "yes" },
    })
    expect(result.delivered).toBe(true)
    const toolResult: any = await Promise.race([
      pending,
      Bun.sleep(500).then(() => ({ content: "timeout" })),
    ])
    expect(toolResult.content).not.toBe("timeout")
    expect(toolResult.content).toContain("cross q\nyes")
    expect(prompts.length).toBe(before)
  })

  test("an interrupted blocking prompt leaves the late answer as a message", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const controller = new AbortController()
    const pending = prompt.execute(
      {
        description: "Interrupted",
        block: true,
        questions: [{ title: "stop", body: "x" }],
      },
      { sessionID: "ses_abort", abort: controller.signal },
    )
    const id = store.readPrompts("ses_abort")[0]!.id
    controller.abort()
    const toolResult = await pending
    expect(toolResult.content).toContain("interrupted")
    const before = prompts.length
    const result = await handlers.answer({
      sessionID: "ses_abort",
      promptID: id,
      answers: { "0": "late" },
    })
    expect(result.delivered).toBe(true)
    expect(prompts.length).toBe(before + 1)
  })

  test("block resolves on dismiss", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      {
        description: "Block dismiss",
        block: true,
        questions: [{ title: "dismiss q", body: "not now" }],
      },
      { sessionID: "ses_block_dismiss" },
    )
    const id = store.readPrompts("ses_block_dismiss")[0]!.id
    await handlers.dismiss({ sessionID: "ses_block_dismiss", promptID: id })
    const toolResult = await pending
    expect(toolResult.content).toContain("dismissed")
    expect(store.readPrompts("ses_block_dismiss")[0]?.dismissedAt).toBeGreaterThan(0)
  })

  test("block resolves on defer and leaves the prompt unanswered", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      {
        description: "Block defer",
        block: true,
        questions: [{ title: "defer q", body: "later" }],
      },
      { sessionID: "ses_block_defer" },
    )
    const id = store.readPrompts("ses_block_defer")[0]!.id
    const result = await handlers.defer({ sessionID: "ses_block_defer", promptID: id })
    expect(result.ok).toBe(true)
    const toolResult = await pending
    expect(toolResult.content).toContain("deferred")
    const stored = store.readPrompts("ses_block_defer")[0]!
    expect(stored.answeredAt).toBeUndefined()
    expect(stored.dismissedAt).toBeUndefined()
  })

  test("block requires at least one question", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const result = await prompt.execute(
      {
        description: "Block procedure",
        block: true,
        procedures: [{ title: "run", steps: ["one"] }],
      },
      { sessionID: "ses_block_procedure" },
    )
    expect(result.content).toContain("block requires at least one question")
    expect(store.readPrompts("ses_block_procedure")).toHaveLength(0)
  })

  test("reopen refuses a prompt that does not exist", async () => {
    const result = await handlers.reopen({ sessionID: "ses_missing", promptID: "no-such-prompt" })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain("no longer available")
  })

  test.each([
    { responseStatus: 200, mutation: "none", expectedStatus: "pending", reopened: true, cleared: true },
    { responseStatus: 409, mutation: "none", expectedStatus: "deferred", reopened: false, cleared: false },
    { responseStatus: 200, mutation: "defer", expectedStatus: "deferred", reopened: true, cleared: false },
    { responseStatus: 200, mutation: "answer", expectedStatus: "answered", reopened: true, cleared: false },
    { responseStatus: 200, mutation: "dismiss", expectedStatus: "dismissed", reopened: true, cleared: false },
  ])(
    "reopening with HTTP $responseStatus and intervening $mutation persists $expectedStatus",
    async ({ responseStatus, mutation, expectedStatus, reopened, cleared }) => {
      const sessionID = `ses_reopen_deferred_${responseStatus}_${mutation}`
      const promptID = "deferred-decision"
      store.appendPrompt({
        id: promptID,
        sessionID,
        at: Date.now(),
        title: "Choose target",
        prompts: { questions: [{ title: "Choose target", body: "Staging or production?" }] },
      })
      await handlers.defer({ sessionID, promptID })
      const deferredAt = store.readPrompts(sessionID)[0]!.deferredAt
      expect(deferredAt).toBeGreaterThan(0)
      const priorState = process.env.XDG_STATE_HOME
      const priorOff = process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
      const originalFetch = globalThis.fetch
      const tmp = mkdtempSync(join(tmpdir(), "prompt-reopen-deferred-"))
      mkdirSync(join(tmp, "opencode"), { recursive: true })
      writeFileSync(
        join(tmp, "opencode", "service.json"),
        JSON.stringify({ url: "http://127.0.0.1:4199", password: "x" }),
      )
      process.env.XDG_STATE_HOME = tmp
      delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
      const response = Promise.withResolvers<Response>()
      const requested = Promise.withResolvers<void>()
      const clock = spyOn(Date, "now").mockReturnValue(deferredAt!)
      globalThis.fetch = (async () => {
        requested.resolve()
        return response.promise
      }) as typeof fetch
      try {
        const reopening = handlers.reopen({ sessionID, promptID })
        await requested.promise
        const transitions: Record<string, () => Promise<any>> = {
          none: async () => {},
          defer: () => handlers.defer({ sessionID, promptID }),
          answer: () => handlers.answer({ sessionID, promptID, answers: { "0": "Staging only" } }),
          dismiss: () => handlers.dismiss({ sessionID, promptID }),
        }
        await transitions[mutation]!()
        response.resolve(new Response("", { status: responseStatus }))
        const result = await reopening
        const freshHost = await setupHost()
        const list = freshHost.tools.find((tool) => tool.name === "prompt_list")
        const listed = JSON.parse((await list.execute({ status: expectedStatus }, { sessionID })).content)
        const persisted = JSON.parse(readFileSync(join(dir, "prompts", `${sessionID}.json`), "utf8"))

        expect(result.ok).toBe(reopened)
        expect(listed.prompts.map((prompt: any) => prompt.id)).toEqual([promptID])
        expect(persisted[0].deferredAt).toBe(cleared ? undefined : deferredAt)
        expect(persisted[0].answers).toEqual(mutation === "answer" ? { "0": "Staging only" } : undefined)
      } finally {
        clock.mockRestore()
        globalThis.fetch = originalFetch
        if (priorState === undefined) delete process.env.XDG_STATE_HOME
        else process.env.XDG_STATE_HOME = priorState
        if (priorOff === undefined) delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
        else process.env.OPENCODE_PROMPT_NO_NATIVE_FORM = priorOff
        rmSync(tmp, { recursive: true, force: true })
      }
    },
  )

  test("reopening another card closes the one on screen first", async () => {
    const priorState = process.env.XDG_STATE_HOME
    const priorOff = process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
    const tmp = mkdtempSync(join(tmpdir(), "prompt-reopen-"))
    mkdirSync(join(tmp, "opencode"), { recursive: true })
    writeFileSync(
      join(tmp, "opencode", "service.json"),
      JSON.stringify({ url: "http://127.0.0.1:4199", password: "x" }),
    )
    process.env.XDG_STATE_HOME = tmp
    delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
    const originalFetch = globalThis.fetch
    const calls: { method: string; url: string }[] = []
    globalThis.fetch = (async (input: any, init: any) => {
      calls.push({ method: String(init?.method), url: String(input) })
      return new Response("", { status: 200 })
    }) as typeof globalThis.fetch
    try {
      const sid = "ses_reopen_swap"
      for (const id of ["pA", "pB"]) {
        store.appendPrompt({
          id,
          sessionID: sid,
          at: 1,
          title: id,
          description: id,
          prompts: { questions: [{ title: `${id} q`, body: "", recommendation: id }] },
        })
      }
      expect((await handlers.reopen({ sessionID: sid, promptID: "pA" })).ok).toBe(true)
      calls.length = 0
      expect((await handlers.reopen({ sessionID: sid, promptID: "pB" })).ok).toBe(true)
      expect(calls.map((call) => call.method)).toEqual(["DELETE", "POST"])
      expect(calls[0]!.url).toContain("/form/frm_prompt_pA")
      expect(calls[1]!.url).toContain(`/api/session/${sid}/form`)
    } finally {
      globalThis.fetch = originalFetch
      if (priorState === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = priorState
      if (priorOff === undefined) delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
      else process.env.OPENCODE_PROMPT_NO_NATIVE_FORM = priorOff
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("dismissAll clears only awaiting prompts and reports the count", async () => {
    const sid = "ses_dismiss_all"
    for (const [id, patch] of [
      ["da-open", {}],
      ["da-answered", { answeredAt: 1 }],
      ["da-dismissed", { dismissedAt: 1 }],
    ] as const) {
      store.appendPrompt({
        id,
        sessionID: sid,
        at: 1,
        title: id,
        description: id,
        prompts: { questions: [{ title: `${id} q`, body: "", recommendation: "ok" }] },
        ...patch,
      })
    }

    const result = await handlers.dismissAll({ sessionIDs: [sid] })

    expect(result).toEqual({ ok: true, count: 1 })
    const records = store.readPrompts(sid)
    expect(records.find((record) => record.id === "da-open")?.dismissedAt).toBeGreaterThan(0)
    expect(records.find((record) => record.id === "da-answered")?.dismissedAt).toBeUndefined()
    expect(records.find((record) => record.id === "da-dismissed")?.dismissedAt).toBe(1)
  })

  test("dismissAll leaves a reported procedure untouched", async () => {
    const sid = "ses_dismiss_all_reported"
    store.writePrompts(sid, [
      {
        id: "da-reported",
        sessionID: sid,
        at: 1,
        title: "Procedure",
        description: "Procedure",
        prompts: { procedures: [{ title: "run", steps: ["one"] }] },
        reportedAt: 2,
        outcome: { comment: "done", at: 2 },
      },
    ])

    const result = await handlers.dismissAll({ sessionIDs: [sid] })

    expect(result).toEqual({ ok: true, count: 0 })
    expect(store.readPrompts(sid)[0]?.dismissedAt).toBeUndefined()
  })

  test("dismissAll dismisses a procedure-only prompt with no questions", async () => {
    const sid = "ses_dismiss_all_procedure"
    store.appendPrompt({
      id: "da-procedure",
      sessionID: sid,
      at: 1,
      title: "Procedure only",
      description: "Procedure only",
      prompts: { procedures: [{ title: "run", description: undefined, steps: ["one"] }] },
    })

    const result = await handlers.dismissAll({ sessionIDs: [sid] })

    expect(result).toEqual({ ok: true, count: 1 })
    expect(store.readPrompts(sid)[0]?.dismissedAt).toBeGreaterThan(0)
  })

  test("dismissAll counts unresolved prompts across every session in the family", async () => {
    store.appendPrompt({
      id: "bulk-a",
      sessionID: "ses_bulk_a",
      at: 1,
      title: "Bulk A",
      description: "Bulk A",
      prompts: { questions: [{ title: "A question", body: "" }] },
    })
    store.appendPrompt({
      id: "bulk-b",
      sessionID: "ses_bulk_b",
      at: 1,
      title: "Bulk B",
      description: "Bulk B",
      prompts: { questions: [{ title: "B question", body: "" }] },
    })

    const result = await handlers.dismissAll({ sessionIDs: ["ses_bulk_a", "ses_bulk_b"] })

    expect(result).toEqual({ ok: true, count: 2 })
    expect(store.readPrompts("ses_bulk_a")[0]?.dismissedAt).toBeGreaterThan(0)
    expect(store.readPrompts("ses_bulk_b")[0]?.dismissedAt).toBeGreaterThan(0)
  })

describe("dismissal notices", () => {
  const noticesFor = (sessionID: string) => synthetics.filter((notice) => notice.sessionID === sessionID)

  const stored = (sessionID: string, id: string, index: number, extra: Record<string, unknown> = {}) =>
    store.appendPrompt({
      id,
      sessionID,
      at: Date.UTC(2026, 11, 10, 21, index),
      title: `Title ${index}`,
      description: `Title ${index}`,
      prompts: { questions: [{ title: `Title ${index}`, body: "" }] },
      ...extra,
    } as any)

  test("a single dismissal sends one non-waking notice naming the title to the owning session", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const created = await prompt.execute(
      { description: "Notice me", questions: [{ title: "Notice title", body: "?" }] },
      { sessionID: "ses_notice_single" },
    )
    const id = String(created.content).match(/([a-z0-9-]+);/)?.[1]

    const result = await handlers.dismiss({ sessionID: "ses_notice_single", promptID: id })

    expect(result.ok).toBe(true)
    const notices = noticesFor("ses_notice_single")
    expect(notices).toHaveLength(1)
    expect(notices[0]?.resume).toBe(false)
    expect(notices[0]?.delivery).toBeUndefined()
    expect(notices[0]?.text).toContain("# Prompt dismissed: Notice title")
    expect(notices[0]?.text).toContain(`Prompt ${id}:`)
  })

  test("a second dismissal sends no further notice and leaves the record unchanged", async () => {
    stored("ses_notice_twice", "twice-1", 0)
    await handlers.dismiss({ sessionID: "ses_notice_twice", promptID: "twice-1" })
    const first = store.readPrompts("ses_notice_twice")[0]!

    const second = await handlers.dismiss({ sessionID: "ses_notice_twice", promptID: "twice-1" })

    expect(second.ok).toBe(true)
    expect(store.readPrompts("ses_notice_twice")[0]).toEqual(first)
    expect(noticesFor("ses_notice_twice")).toHaveLength(1)
  })

  test("a blocking dismissal sends no synthetic and the tool result still reports it", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      { description: "Block notice", block: true, questions: [{ title: "blocked q", body: "?" }] },
      { sessionID: "ses_notice_block" },
    )
    const id = store.readPrompts("ses_notice_block")[0]!.id
    await handlers.dismiss({ sessionID: "ses_notice_block", promptID: id })
    const toolResult = await pending
    expect(toolResult.content).toContain("dismissed")
    expect(noticesFor("ses_notice_block")).toHaveLength(0)
  })

  test("a deferral sends no notice and is not marked dismissed", async () => {
    stored("ses_notice_defer", "defer-1", 0)
    const result = await handlers.defer({ sessionID: "ses_notice_defer", promptID: "defer-1" })
    expect(result.ok).toBe(true)
    expect(store.readPrompts("ses_notice_defer")[0]?.dismissedAt).toBeUndefined()
    expect(noticesFor("ses_notice_defer")).toHaveLength(0)
  })

  test("dismissing an answered prompt sends no notice and does not mark it dismissed", async () => {
    stored("ses_notice_answered", "answered-1", 0, { answeredAt: 5, answers: { "0": "yes" } })
    await handlers.dismiss({ sessionID: "ses_notice_answered", promptID: "answered-1" })
    expect(store.readPrompts("ses_notice_answered")[0]?.dismissedAt).toBeUndefined()
    expect(noticesFor("ses_notice_answered")).toHaveLength(0)
  })

  test("dismissAll with 3 prompts in one session sends one notice listing all 3 titles", async () => {
    for (let index = 0; index < 3; index++) stored("ses_notice_all3", `all3-${index}`, index)
    const result = await handlers.dismissAll({ sessionIDs: ["ses_notice_all3"] })
    expect(result).toEqual({ ok: true, count: 3 })
    const notices = noticesFor("ses_notice_all3")
    expect(notices).toHaveLength(1)
    expect(notices[0]?.resume).toBe(false)
    expect(notices[0]?.text).toContain("Title 0 (all3-0)")
    expect(notices[0]?.text).toContain("Title 1 (all3-1)")
    expect(notices[0]?.text).toContain("Title 2 (all3-2)")
  })

  test("dismissAll sends one notice per session, each routed to its owning session", async () => {
    stored("ses_notice_route_a", "route-a", 0)
    stored("ses_notice_route_b", "route-b", 0)
    await handlers.dismissAll({ sessionIDs: ["ses_notice_route_a", "ses_notice_route_b"] })
    expect(noticesFor("ses_notice_route_a")).toHaveLength(1)
    expect(noticesFor("ses_notice_route_a")[0]?.resume).toBe(false)
    expect(noticesFor("ses_notice_route_a")[0]?.delivery).toBeUndefined()
    expect(noticesFor("ses_notice_route_a")[0]?.text).toContain("Title 0 (route-a)")
    expect(noticesFor("ses_notice_route_b")).toHaveLength(1)
    expect(noticesFor("ses_notice_route_b")[0]?.resume).toBe(false)
    expect(noticesFor("ses_notice_route_b")[0]?.delivery).toBeUndefined()
    expect(noticesFor("ses_notice_route_b")[0]?.text).toContain("Title 0 (route-b)")
  })

  test("dismissAll over 10 prompts sends one notice with 10 entries and the older-than suffix", async () => {
    for (let index = 0; index < 12; index++) stored("ses_notice_bulk", `bulk12-${index}`, index)
    const result = await handlers.dismissAll({ sessionIDs: ["ses_notice_bulk"] })
    expect(result).toEqual({ ok: true, count: 12 })
    const notices = noticesFor("ses_notice_bulk")
    expect(notices).toHaveLength(1)
    const entries = (notices[0]?.text ?? "").split("\n").filter((line) => line.startsWith("- "))
    expect(entries).toHaveLength(10)
    expect(entries[0]).toContain("Title 2 (bulk12-2)")
    expect(notices[0]?.text).toContain("[and 2 more older than 2026-12-10T21:02Z]")
    expect(notices[0]?.text).not.toContain("bulk12-0")
  })

  test("dismissAll skips answered, reported and already-dismissed prompts with no notice", async () => {
    stored("ses_notice_skip", "skip-answered", 0, { answeredAt: 5 })
    stored("ses_notice_skip", "skip-reported", 1, { reportedAt: 5 })
    stored("ses_notice_skip", "skip-dismissed", 2, { dismissedAt: 5 })
    const result = await handlers.dismissAll({ sessionIDs: ["ses_notice_skip"] })
    expect(result).toEqual({ ok: true, count: 0 })
    expect(noticesFor("ses_notice_skip")).toHaveLength(0)
  })

  test("a failing synthetic leaves the dismissal standing, logs, and still returns success", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {})
    try {
      stored("ses_notice_fail", "fail-1", 0)
      failNextSynthetic = new Error("synthetic down")
      const result = await handlers.dismiss({ sessionID: "ses_notice_fail", promptID: "fail-1" })
      expect(result.ok).toBe(true)
      expect(store.readPrompts("ses_notice_fail")[0]?.dismissedAt).toBeGreaterThan(0)
      expect(logged.mock.calls.flat().join(" ")).toContain("dismissal notice")
    } finally {
      logged.mockRestore()
    }
  })

  test("dismissAll with a blocking and a normal prompt resolves the waiter and notices only the normal one", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      { description: "Batch block", block: true, questions: [{ title: "blocked batch q", body: "?" }] },
      { sessionID: "ses_notice_mixed" },
    )
    const blockedID = store.readPrompts("ses_notice_mixed")[0]!.id
    stored("ses_notice_mixed", "mixed-normal", 0)

    const result = await handlers.dismissAll({ sessionIDs: ["ses_notice_mixed"] })
    const toolResult = await pending

    expect(result).toEqual({ ok: true, count: 2 })
    expect(toolResult.content).toContain("dismissed")
    const notices = noticesFor("ses_notice_mixed")
    expect(notices).toHaveLength(1)
    expect(notices[0]?.text).toContain("# Prompts dismissed: 1")
    expect(notices[0]?.text).toContain("Title 0 (mixed-normal)")
    expect(notices[0]?.text).not.toContain("blocked batch q")
    expect(notices[0]?.text).not.toContain(blockedID)
  })

  test("dismissing a reported prompt sends no notice and leaves the record unchanged", async () => {
    stored("ses_notice_reported", "reported-1", 0, { reportedAt: 5, outcome: { comment: "done", at: 5 } })
    const before = store.readPrompts("ses_notice_reported")[0]

    await handlers.dismiss({ sessionID: "ses_notice_reported", promptID: "reported-1" })

    expect(store.readPrompts("ses_notice_reported")[0]).toEqual(before)
    expect(noticesFor("ses_notice_reported")).toHaveLength(0)
  })

  test("concurrent double dismissal sends exactly one notice and stamps the record once", async () => {
    stored("ses_notice_concurrent", "conc-1", 0)

    const [first, second] = await Promise.all([
      handlers.dismiss({ sessionID: "ses_notice_concurrent", promptID: "conc-1" }),
      handlers.dismiss({ sessionID: "ses_notice_concurrent", promptID: "conc-1" }),
    ])

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    const record = store.readPrompts("ses_notice_concurrent")[0]!
    expect(record.dismissedAt).toBeGreaterThan(0)
    expect(record.revision).toBe(1)
    expect(noticesFor("ses_notice_concurrent")).toHaveLength(1)
  })

  test("cancelling the native card defers with no notice and no dismissal stamp", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      { description: "Card cancel", block: true, questions: [{ title: "cancel q", body: "?" }] },
      { sessionID: "ses_notice_cancel" },
    )
    const id = store.readPrompts("ses_notice_cancel")[0]!.id
    formEmit({ type: "form.cancelled", data: { id: `frm_prompt_${id}`, sessionID: "ses_notice_cancel" } })
    const toolResult = await pending
    expect(toolResult.content).toContain("deferred")
    const record = store.readPrompts("ses_notice_cancel")[0]!
    expect(record.deferredAt).toBeGreaterThan(0)
    expect(record.dismissedAt).toBeUndefined()
    expect(noticesFor("ses_notice_cancel")).toHaveLength(0)
  })

  test("a failing batch synthetic leaves every dismissal standing and still returns success", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {})
    try {
      stored("ses_notice_batchfail", "bf-1", 0)
      stored("ses_notice_batchfail", "bf-2", 1)
      failNextSynthetic = new Error("synthetic down")
      const result = await handlers.dismissAll({ sessionIDs: ["ses_notice_batchfail"] })
      expect(result).toEqual({ ok: true, count: 2 })
      expect(
        store.readPrompts("ses_notice_batchfail").every((record) => record.dismissedAt != null),
      ).toBe(true)
      expect(logged.mock.calls.flat().join(" ")).toContain("dismissal notice")
    } finally {
      logged.mockRestore()
    }
  })
})

  test("a native-card reply passes the whole-card note through", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      {
        description: "Card note",
        block: true,
        questions: [{ title: "card q", body: "wait" }],
      },
      { sessionID: "ses_cardnote" },
    )
    const id = store.readPrompts("ses_cardnote")[0]!.id
    formEmit({
      type: "form.replied",
      data: {
        id: `frm_prompt_${id}`,
        sessionID: "ses_cardnote",
        answer: { q0: "yes", note: "  from the card  ", foreign: "ignored" },
      },
    })
    const result = await pending
    expect(result.content).toContain("card q\nyes")
    expect(result.content).toContain("Note: from the card")
    const answered = store.readPrompts("ses_cardnote")[0]
    expect(answered?.answers).toEqual({ "0": "yes", note: "from the card" })
  })

  test("an empty native-card answer stays unanswered", async () => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      {
        description: "Card fallback",
        block: true,
        questions: [{ title: "card q", body: "wait", recommendation: "the recommendation" }],
      },
      { sessionID: "ses_card" },
    )
    const id = store.readPrompts("ses_card")[0]!.id
    formEmit({
      type: "form.replied",
      data: { id: `frm_prompt_${id}`, sessionID: "ses_card", answer: {} },
    })
    const result = await pending
    expect(result.content).toContain("card q\nNot answered")
    expect(result.content).not.toContain("the recommendation")
    const answered = store.readPrompts("ses_card")[0]
    expect(answered?.answers?.["0"]).toBeUndefined()
    expect(answered?.answeredAt).toBeGreaterThan(0)
  })
})

describe("prompt timers (#27)", () => {
  const expiryNoticesFor = (sessionID: string) =>
    synthetics.filter(
      (notice) => notice.sessionID === sessionID && notice.text.includes("expired unanswered"),
    )
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const waitFor = async (ready: () => boolean): Promise<boolean> => {
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      if (ready()) return true
      await sleep(10)
    }
    return ready()
  }
  const createPrompt = async (sessionID: string, extra: Record<string, unknown> = {}) => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    return prompt.execute(
      { description: "Timer prompt", questions: [{ title: "Timer title", body: "?" }], ...extra },
      { sessionID },
    )
  }
  const listedPrompt = async (sessionID: string) => {
    const list = tools.find((tool) => tool.name === "prompt_list")
    const parsed = JSON.parse((await list.execute({}, { sessionID })).content)
    return parsed.prompts[0]
  }
  /** Run with a mock native-form host reachable, as the reopen tests do. */
  async function withFormHost(run: () => Promise<void>): Promise<void> {
    const priorState = process.env.XDG_STATE_HOME
    const priorOff = process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
    const originalFetch = globalThis.fetch
    const tmp = mkdtempSync(join(tmpdir(), "prompt-timer-reopen-"))
    mkdirSync(join(tmp, "opencode"), { recursive: true })
    writeFileSync(
      join(tmp, "opencode", "service.json"),
      JSON.stringify({ url: "http://127.0.0.1:4199", password: "x" }),
    )
    process.env.XDG_STATE_HOME = tmp
    delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
    globalThis.fetch = (async () => new Response("", { status: 200 })) as typeof fetch
    try {
      await run()
    } finally {
      globalThis.fetch = originalFetch
      if (priorState === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = priorState
      if (priorOff === undefined) delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
      else process.env.OPENCODE_PROMPT_NO_NATIVE_FORM = priorOff
      rmSync(tmp, { recursive: true, force: true })
    }
  }

  test("a new prompt without a timer gets the 3600-second default deadline", async () => {
    await createPrompt("ses_timer_default")
    const stored = store.readPrompts("ses_timer_default")[0]!
    expect(stored.timer).toBe(3600)
    expect(stored.timerExpiresAt).toBe(stored.at + 3600 * 1000)
    expect(stored.expiredAt).toBeUndefined()
    expect(expiryNoticesFor("ses_timer_default")).toHaveLength(0)
  })

  test("expiry notifies the owning session once, keeps the prompt pending, and it can still be answered", async () => {
    const sessionID = "ses_timer_expiry"
    await createPrompt(sessionID, { timer: 0.05 })
    expect(await waitFor(() => expiryNoticesFor(sessionID).length === 1)).toBe(true)

    const notice = expiryNoticesFor(sessionID)[0]!
    expect(notice.resume).toBe(false)
    expect(notice.delivery).toBeUndefined()
    expect(notice.text).toContain("# Prompt expired unanswered: Timer title")
    expect(notice.text).toContain("grants no approval")

    const expired = store.readPrompts(sessionID)[0]!
    expect(expired.expiredAt).toBeGreaterThan(0)
    const listed = await listedPrompt(sessionID)
    expect(listed.status).toBe("pending")
    expect(listed.timer).toBe(0.05)

    const answered = await handlers.answer({
      sessionID,
      promptID: expired.id,
      answers: { "0": "yes" },
    })
    expect(answered.ok).toBe(true)
    expect(answered.delivered).toBe(true)
    expect(store.readPrompts(sessionID)[0]?.answeredAt).toBeGreaterThan(0)

    await sleep(120)
    expect(expiryNoticesFor(sessionID)).toHaveLength(1)
  })

  test("a prompt created with timer null never expires and never notifies", async () => {
    const sessionID = "ses_timer_null"
    await createPrompt(sessionID, { timer: null })
    const stored = store.readPrompts(sessionID)[0]!
    expect(stored.timer).toBeNull()
    expect(stored.timerExpiresAt).toBeUndefined()

    await sleep(150)
    expect(expiryNoticesFor(sessionID)).toHaveLength(0)
    expect(store.readPrompts(sessionID)[0]?.expiredAt).toBeUndefined()
  })

  test("a pre-existing record without a timer loads with timer null and never expires", async () => {
    const sessionID = "ses_timer_historical"
    store.appendPrompt({
      id: "historical-1",
      sessionID,
      at: 1,
      title: "Old prompt",
      prompts: { questions: [{ title: "Old prompt", body: "?" }] },
    } as any)

    const listed = await listedPrompt(sessionID)
    expect(listed.timer).toBeNull()
    expect(listed.expiredAt).toBeUndefined()

    await sleep(150)
    expect(expiryNoticesFor(sessionID)).toHaveLength(0)
    expect(store.readPrompts(sessionID)[0]?.expiredAt).toBeUndefined()
  })

  test("answering before expiry produces no expiry notice", async () => {
    const sessionID = "ses_timer_answered"
    await createPrompt(sessionID, { timer: 0.05 })
    const id = store.readPrompts(sessionID)[0]!.id
    await handlers.answer({ sessionID, promptID: id, answers: { "0": "yes" } })

    await sleep(150)
    expect(expiryNoticesFor(sessionID)).toHaveLength(0)
    expect(store.readPrompts(sessionID)[0]?.expiredAt).toBeUndefined()
  })

  test("dismissing before expiry sends only the dismissal notice, no expiry notice", async () => {
    const sessionID = "ses_timer_dismissed"
    await createPrompt(sessionID, { timer: 0.05 })
    const id = store.readPrompts(sessionID)[0]!.id
    await handlers.dismiss({ sessionID, promptID: id })

    await sleep(150)
    expect(expiryNoticesFor(sessionID)).toHaveLength(0)
    expect(
      synthetics.filter(
        (notice) => notice.sessionID === sessionID && notice.text.includes("# Prompt dismissed"),
      ),
    ).toHaveLength(1)
    expect(store.readPrompts(sessionID)[0]?.expiredAt).toBeUndefined()
  })

  test("deferring before expiry produces no expiry notice", async () => {
    const sessionID = "ses_timer_deferred"
    await createPrompt(sessionID, { timer: 0.05 })
    const id = store.readPrompts(sessionID)[0]!.id
    await handlers.defer({ sessionID, promptID: id })

    await sleep(150)
    expect(synthetics.filter((notice) => notice.sessionID === sessionID)).toHaveLength(0)
    const stored = store.readPrompts(sessionID)[0]!
    expect(stored.expiredAt).toBeUndefined()
    expect(stored.deferredAt).toBeGreaterThan(0)
  })

  test("an expired prompt can still be dismissed", async () => {
    const sessionID = "ses_timer_expired_dismiss"
    await createPrompt(sessionID, { timer: 0.05 })
    expect(await waitFor(() => expiryNoticesFor(sessionID).length === 1)).toBe(true)
    const id = store.readPrompts(sessionID)[0]!.id

    const result = await handlers.dismiss({ sessionID, promptID: id })
    expect(result.ok).toBe(true)
    expect(store.readPrompts(sessionID)[0]?.dismissedAt).toBeGreaterThan(0)

    await sleep(120)
    expect(expiryNoticesFor(sessionID)).toHaveLength(1)
  })

  test("reopening an expired prompt clears expiry and starts a fresh timer", async () => {
    const sessionID = "ses_timer_reopen"
    await createPrompt(sessionID, { timer: 0.05 })
    expect(await waitFor(() => expiryNoticesFor(sessionID).length === 1)).toBe(true)
    const before = store.readPrompts(sessionID)[0]!

    await withFormHost(async () => {
      expect((await handlers.reopen({ sessionID, promptID: before.id })).ok).toBe(true)
      const reopened = store.readPrompts(sessionID)[0]!
      expect(reopened.expiredAt).toBeUndefined()
      expect(reopened.timerExpiresAt).toBeGreaterThan(before.timerExpiresAt!)
      expect(await waitFor(() => expiryNoticesFor(sessionID).length === 2)).toBe(true)
    })
  })

  test("reopening a prompt with no timer keeps it timerless", async () => {
    const sessionID = "ses_timer_reopen_null"
    store.appendPrompt({
      id: "null-reopen-1",
      sessionID,
      at: 1,
      title: "Old prompt",
      prompts: { questions: [{ title: "Old prompt", body: "?" }] },
    } as any)
    await handlers.defer({ sessionID, promptID: "null-reopen-1" })

    await withFormHost(async () => {
      expect((await handlers.reopen({ sessionID, promptID: "null-reopen-1" })).ok).toBe(true)
      const reopened = store.readPrompts(sessionID)[0]!
      expect(reopened.deferredAt).toBeUndefined()
      expect(reopened.timerExpiresAt).toBeUndefined()
      expect(reopened.expiredAt).toBeUndefined()
      expect((await listedPrompt(sessionID)).timer).toBeNull()
    })

    await sleep(150)
    expect(expiryNoticesFor(sessionID)).toHaveLength(0)
  })

  test("expiry does not settle a blocking prompt_user wait", async () => {
    const sessionID = "ses_timer_block"
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    const pending = prompt.execute(
      {
        description: "Block timer",
        block: true,
        timer: 0.05,
        questions: [{ title: "Blocked timer q", body: "?" }],
      },
      { sessionID },
    )
    let settled = false
    void pending.then(() => {
      settled = true
    })

    expect(await waitFor(() => expiryNoticesFor(sessionID).length === 1)).toBe(true)
    await sleep(50)
    expect(settled).toBe(false)

    const id = store.readPrompts(sessionID)[0]!.id
    await handlers.answer({ sessionID, promptID: id, answers: { "0": "eventually" } })
    const result = await pending
    expect(result.content).toContain("eventually")
  })

  test("an invalid timer is refused and stores nothing", async () => {
    for (const [index, timer] of [-1, "soon"].entries()) {
      const sessionID = "ses_timer_invalid_" + index
      const result = await createPrompt(sessionID, { timer })
      expect(result.content).toContain("timer must be")
      expect(store.readPrompts(sessionID)).toHaveLength(0)
    }
  })
})

describe("settings RPC", () => {
  const file = () => join(dir, "settings.json")
  const defaults = {
    openOnNewPrompt: false,
    narrowNoAutoOpen: true,
    discordWebhookEnabled: true,
    autoDismissDays: 7,
    hideOldHours: 24,
    discordWebhookConfigured: false,
    discordWebhookHint: "",
  }

  // Each test owns the settings file: the store is one JSON in the state home.
  beforeEach(() => rmSync(file(), { force: true }))

  test("getSettings returns the shipped defaults when no file exists", async () => {
    expect(await handlers.getSettings({})).toEqual(defaults)
  })

  test("setSetting persists boolean and numeric settings and getSettings reads them back", async () => {
    expect(await handlers.setSetting({ key: "openOnNewPrompt", value: true })).toEqual({ ok: true })
    expect(await handlers.setSetting({ key: "autoDismissDays", value: 3 })).toEqual({ ok: true })
    expect(await handlers.setSetting({ key: "hideOldHours", value: 0 })).toEqual({ ok: true })
    expect(await handlers.getSettings({})).toEqual({
      ...defaults,
      openOnNewPrompt: true,
      autoDismissDays: 3,
      hideOldHours: 0,
    })
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
      openOnNewPrompt: true,
      narrowNoAutoOpen: true,
      discordWebhookEnabled: true,
      autoDismissDays: 3,
      hideOldHours: 0,
    })
  })

  test("settings follow the state home at call time, not the one captured at import", async () => {
    const second = mkdtempSync(join(tmpdir(), "prompt-plugin-second-"))
    const prior = process.env.OPENCODE_PROMPT_STATE_HOME
    try {
      expect(await handlers.setSetting({ key: "autoDismissDays", value: 5 })).toEqual({ ok: true })
      process.env.OPENCODE_PROMPT_STATE_HOME = second
      expect(await handlers.setSetting({ key: "autoDismissDays", value: 5 })).toEqual({ ok: true })
      expect(JSON.parse(readFileSync(join(second, "settings.json"), "utf8"))).toEqual({
        openOnNewPrompt: false,
        narrowNoAutoOpen: true,
        discordWebhookEnabled: true,
        autoDismissDays: 5,
        hideOldHours: 24,
      })
      expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toEqual({
        openOnNewPrompt: false,
        narrowNoAutoOpen: true,
        discordWebhookEnabled: true,
        autoDismissDays: 5,
        hideOldHours: 24,
      })
    } finally {
      if (prior === undefined) delete process.env.OPENCODE_PROMPT_STATE_HOME
      else process.env.OPENCODE_PROMPT_STATE_HOME = prior
      rmSync(second, { recursive: true, force: true })
    }
  })

  test("setSetting refuses keys outside the real settings", async () => {
    for (const key of ["theme", "sidebar", "showPrompts"]) {
      const result = await handlers.setSetting({ key, value: true })
      expect(result.ok).toBe(false)
      expect(result.error).toContain("key")
    }
    expect(existsSync(file())).toBe(false)
  })

  test("setSetting refuses wrong types and out-of-range numbers", async () => {
    for (const bad of [
      { key: "openOnNewPrompt", value: "yes" },
      { key: "discordWebhookEnabled", value: 1 },
      { key: "autoDismissDays", value: true },
      { key: "autoDismissDays", value: "7" },
      { key: "autoDismissDays", value: -1 },
      { key: "autoDismissDays", value: Number.NaN },
      { key: "autoDismissDays", value: Number.POSITIVE_INFINITY },
      { key: "hideOldHours", value: null },
    ]) {
      const result = await handlers.setSetting(bad)
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/boolean|number/)
    }
    expect(existsSync(file())).toBe(false)
  })

  test("old removed settings keys are ignored and dropped on the next write", async () => {
    writeFileSync(file(), `${JSON.stringify({ sidebar: false, showPrompts: false, openOnNewPrompt: false })}\n`)
    expect(await handlers.getSettings({})).toEqual(defaults)
    expect(await handlers.setSetting({ key: "openOnNewPrompt", value: true })).toEqual({ ok: true })
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
      openOnNewPrompt: true,
      narrowNoAutoOpen: true,
      discordWebhookEnabled: true,
      autoDismissDays: 7,
      hideOldHours: 24,
    })
  })

  test("openOnNewPrompt defaults off in a partial file and survives other changes", async () => {
    writeFileSync(file(), `${JSON.stringify({ autoDismissDays: 2 })}\n`)
    expect(await handlers.getSettings({})).toEqual({ ...defaults, autoDismissDays: 2 })
    expect(await handlers.setSetting({ key: "openOnNewPrompt", value: true })).toEqual({ ok: true })
    expect(await handlers.setSetting({ key: "hideOldHours", value: 12 })).toEqual({ ok: true })
    expect(await handlers.getSettings({})).toEqual({
      ...defaults,
      openOnNewPrompt: true,
      autoDismissDays: 2,
      hideOldHours: 12,
    })
  })

  test("stored retention numbers fall back to their defaults when invalid or broken", async () => {
    writeFileSync(file(), `${JSON.stringify({ autoDismissDays: -3, hideOldHours: "24" })}\n`)
    expect(await handlers.getSettings({})).toMatchObject({ autoDismissDays: 7, hideOldHours: 24 })

    writeFileSync(file(), `${JSON.stringify({ autoDismissDays: 0, hideOldHours: 0 })}\n`)
    expect(await handlers.getSettings({})).toMatchObject({ autoDismissDays: 0, hideOldHours: 0 })

    writeFileSync(file(), "{ not valid json")
    expect(await handlers.getSettings({})).toEqual(defaults)
  })

  test("discordWebhookEnabled defaults true in partial and broken files and survives other changes", async () => {
    writeFileSync(file(), `${JSON.stringify({ openOnNewPrompt: true })}\n`)
    expect((await handlers.getSettings({})).discordWebhookEnabled).toBe(true)

    writeFileSync(file(), "{ not valid json")
    expect(await handlers.getSettings({})).toEqual(defaults)

    expect(await handlers.setSetting({ key: "discordWebhookEnabled", value: false })).toEqual({ ok: true })
    expect(await handlers.setSetting({ key: "hideOldHours", value: 6 })).toEqual({ ok: true })
    const settings = await handlers.getSettings({})
    expect(settings.discordWebhookEnabled).toBe(false)
    expect(settings.hideOldHours).toBe(6)
  })

  test("a successful mutation emits changed with the settings topic", async () => {
    emits.length = 0
    await handlers.setSetting({ key: "openOnNewPrompt", value: true })
    expect(emits).toContainEqual({ topic: "changed", payload: { topic: "settings" } })
  })

  test("a rejected mutation emits nothing", async () => {
    emits.length = 0
    await handlers.setSetting({ key: "openOnNewPrompt", value: 1 })
    expect(emits).toEqual([])
  })
})

describe("auto-dismiss sweep", () => {
  const file = () => join(dir, "settings.json")
  const DAY_MS = 24 * 60 * 60 * 1000
  const record = (sessionID: string, id: string, at: number, extra: Record<string, unknown> = {}) => ({
    id,
    sessionID,
    at,
    title: id,
    ...extra,
  })
  const deck = (id: string, sessionID: string, created: number, extra: Record<string, unknown> = {}) => ({
    id,
    sessionID,
    deck: { title: id },
    status: "open",
    created,
    ...extra,
  })
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const waitFor = async (check: () => boolean): Promise<boolean> => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return true
      await sleep(10)
    }
    return check()
  }

  beforeEach(() => {
    rmSync(file(), { force: true })
    emits.length = 0
    synthetics.length = 0
    fakeDecks = []
  })

  test("a settings change dismisses old unresolved prompts and waiting decks silently", async () => {
    const now = Date.now()
    const old = now - 8 * DAY_MS
    const oldDismissedAt = old - 1000
    const sid = "ses_sweep_old"
    store.writePrompts(sid, [
      record(sid, "old-pending", old),
      record(sid, "old-deferred", old, { deferredAt: old + 100 }),
      record(sid, "old-answered", old, { answeredAt: old + 100 }),
      record(sid, "old-reported", old, { reportedAt: old + 100 }),
      record(sid, "old-reporting", old, { reportingAt: old + 100 }),
      record(sid, "old-dismissed", old, { dismissedAt: oldDismissedAt }),
      record(sid, "new-pending", now),
    ])
    fakeDecks = [
      deck("dk_old", sid, old),
      deck("dk_sent", sid, old, { status: "sent", sent: old }),
      deck("dk_gone", sid, old, { status: "dismissed", dismissed: oldDismissedAt }),
      deck("dk_new", sid, now),
    ]

    expect(await handlers.setSetting({ key: "autoDismissDays", value: 7 })).toEqual({ ok: true })

    const byId = Object.fromEntries(store.readPrompts(sid).map((item: any) => [item.id, item]))
    expect(byId["old-pending"].dismissedAt).toBeGreaterThan(0)
    expect(byId["old-deferred"].dismissedAt).toBeGreaterThan(0)
    expect(byId["old-answered"].dismissedAt).toBeUndefined()
    expect(byId["old-reported"].dismissedAt).toBeUndefined()
    expect(byId["old-reporting"].dismissedAt).toBeUndefined()
    expect(byId["old-dismissed"].dismissedAt).toBe(oldDismissedAt)
    expect(byId["new-pending"].dismissedAt).toBeUndefined()

    const decks = Object.fromEntries(fakeDecks.map((item) => [item.id, item]))
    expect(decks.dk_old.status).toBe("dismissed")
    expect(decks.dk_old.dismissed).toBeGreaterThan(0)
    expect(decks.dk_sent.status).toBe("sent")
    expect(decks.dk_gone.dismissed).toBe(oldDismissedAt)
    expect(decks.dk_new.status).toBe("open")
    expect(synthetics).toEqual([])
  })

  test("the sweep emits a changed event for each deck it dismisses", async () => {
    const sid = "ses_sweep_deck_event"
    const old = Date.now() - 8 * DAY_MS
    fakeDecks = [
      deck("dk_event_old", sid, old),
      deck("dk_event_sent", sid, old, { status: "sent", sent: old }),
    ]
    emits.length = 0

    expect(await handlers.setSetting({ key: "autoDismissDays", value: 7 })).toEqual({ ok: true })

    expect(emits).toContainEqual({
      topic: "changed",
      payload: { topic: "settle", sessionID: sid, deckID: "dk_event_old" },
    })
    expect(emits.some((emit) => emit.payload?.deckID === "dk_event_sent")).toBe(false)
  })

  test("lowering autoDismissDays dismisses already-old records on the same change", async () => {
    const sid = "ses_sweep_lower"
    const threeDaysAgo = Date.now() - 3 * DAY_MS
    store.writePrompts(sid, [record(sid, "three-days", threeDaysAgo)])

    expect(await handlers.setSetting({ key: "hideOldHours", value: 24 })).toEqual({ ok: true })
    expect(store.readPrompts(sid)[0]!.dismissedAt).toBeUndefined()

    expect(await handlers.setSetting({ key: "autoDismissDays", value: 2 })).toEqual({ ok: true })
    expect(store.readPrompts(sid)[0]!.dismissedAt).toBeGreaterThan(0)
  })

  test("autoDismissDays 0 disables the sweep for prompts and decks", async () => {
    const sid = "ses_sweep_disabled"
    const old = Date.now() - 30 * DAY_MS
    store.writePrompts(sid, [record(sid, "very-old", old)])
    fakeDecks = [deck("dk_very_old", sid, old)]

    expect(await handlers.setSetting({ key: "autoDismissDays", value: 0 })).toEqual({ ok: true })
    expect(await handlers.setSetting({ key: "hideOldHours", value: 12 })).toEqual({ ok: true })

    expect(store.readPrompts(sid)[0]!.dismissedAt).toBeUndefined()
    expect(fakeDecks[0]!.status).toBe("open")
  })

  test("the startup sweep dismisses old unresolved prompts and decks silently", async () => {
    const sid = "ses_sweep_startup"
    const now = Date.now()
    const old = now - 9 * DAY_MS
    store.writePrompts(sid, [
      record(sid, "startup-old", old),
      record(sid, "startup-deferred", old, { deferredAt: old + 1 }),
      record(sid, "startup-answered", old, { answeredAt: old + 1 }),
      record(sid, "startup-reported", old, { reportedAt: old + 1 }),
      record(sid, "startup-new", now),
    ])
    fakeDecks = [deck("dk_startup_old", sid, old), deck("dk_startup_new", sid, now)]

    await setupHost()

    const byId = Object.fromEntries(store.readPrompts(sid).map((item: any) => [item.id, item]))
    expect(byId["startup-old"].dismissedAt).toBeGreaterThan(0)
    expect(byId["startup-deferred"].dismissedAt).toBeGreaterThan(0)
    expect(byId["startup-answered"].dismissedAt).toBeUndefined()
    expect(byId["startup-reported"].dismissedAt).toBeUndefined()
    expect(byId["startup-new"].dismissedAt).toBeUndefined()

    const decks = Object.fromEntries(fakeDecks.map((item) => [item.id, item]))
    expect(decks.dk_startup_old.status).toBe("dismissed")
    expect(decks.dk_startup_new.status).toBe("open")
    expect(synthetics).toEqual([])
  })

  test("the hourly unref'd sweep dismisses records that become old while running", async () => {
    const originalSetInterval = globalThis.setInterval
    let tick: (() => void) | undefined
    let intervalMs: number | undefined
    let unrefCalled = false
    globalThis.setInterval = ((handler: () => void, timeout?: number) => {
      if (timeout === 60 * 60 * 1000) {
        tick = handler
        intervalMs = timeout
        return { unref: () => (unrefCalled = true) } as any
      }
      return originalSetInterval(handler, timeout)
    }) as typeof setInterval
    try {
      await setupHost()
    } finally {
      globalThis.setInterval = originalSetInterval
    }
    expect(intervalMs).toBe(60 * 60 * 1000)
    expect(unrefCalled).toBe(true)
    expect(typeof tick).toBe("function")

    const sid = "ses_sweep_hourly"
    const old = Date.now() - 10 * DAY_MS
    store.writePrompts(sid, [record(sid, "hourly-old", old)])
    fakeDecks = [deck("dk_hourly_old", sid, old)]
    expect(store.readPrompts(sid)[0]!.dismissedAt).toBeUndefined()

    tick!()
    expect(
      await waitFor(
        () => store.readPrompts(sid)[0]!.dismissedAt != null && fakeDecks[0]!.status === "dismissed",
      ),
    ).toBe(true)
    expect(fakeDecks[0]!.status).toBe("dismissed")
    expect(synthetics).toEqual([])
  })
})

describe("discord webhook notifications", () => {
  const settingsFile = () => join(dir, "settings.json")
  const webhookUrl = "https://discord.com/api/webhooks/1234567890/FAKEtokenwxyz"
  const realFetch = globalThis.fetch
  let fetchCalls: { url: string; init: any }[]
  let fetchImpl: (url: string, init: any) => Promise<any>

  const flush = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  const createQuestion = async (sessionID: string, description = "Pick lane") => {
    const prompt = tools.find((tool) => tool.name === "prompt_user")
    return prompt.execute(
      { description, questions: [{ title: "Which lane?", body: "BODY_SECRET_MARKER_index" }] },
      { sessionID },
    )
  }

  const sentEmbed = (at: number) => JSON.parse(fetchCalls[at]!.init.body)

  beforeEach(() => {
    rmSync(settingsFile(), { force: true })
    fetchCalls = []
    fetchImpl = async () => ({ ok: true, status: 204 })
    globalThis.fetch = (async (url: unknown, init: unknown) => {
      fetchCalls.push({ url: String(url), init })
      return fetchImpl(String(url), init)
    }) as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = realFetch
    fakeSessionTitle = undefined
    failSessionGet = false
    rmSync(settingsFile(), { force: true })
  })

  test("with no webhook configured, creating a prompt sends nothing", async () => {
    const result = await createQuestion("ses_discord_unset")
    await flush()

    expect(result.content).toContain("Saved as prompt")
    expect(fetchCalls).toEqual([])
  })

  test("a configured webhook receives exactly one POST per new question prompt", async () => {
    fakeSessionTitle = "Main session title"
    expect(await handlers.setDiscordWebhook({ value: webhookUrl })).toEqual({ ok: true })

    const result = await createQuestion("ses_discord_question", "lane pick")
    await flush()

    expect(result.content).toContain("Saved as prompt")
    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0]!.url).toBe(webhookUrl)
    expect(fetchCalls[0]!.init.method).toBe("POST")
    const payload = sentEmbed(0)
    expect(payload.embeds[0].title).toBe("lane pick")
    expect(payload.embeds[0].description).toContain("Which lane?")
    expect(payload.embeds[0].fields).toContainEqual({ name: "Title", value: "Which lane?" })
    expect(payload.embeds[0].fields).toContainEqual({ name: "Kind", value: "Question" })
    expect(payload.embeds[0].fields).toContainEqual({ name: "Session", value: "Main session title", inline: true })
    expect(payload.allowed_mentions).toEqual({ parse: [] })
    expect(JSON.stringify(payload)).not.toContain("BODY_SECRET_MARKER_index")
  })

  test("a procedure prompt posts its titles and step counts, never the step text", async () => {
    await handlers.setDiscordWebhook({ value: webhookUrl })
    const prompt = tools.find((tool) => tool.name === "prompt_user")

    await prompt.execute(
      {
        description: "deploy",
        procedures: [{ title: "Ship release", steps: ["STEP_SECRET_MARKER_index_one", "second"] }],
      },
      { sessionID: "ses_discord_procedure" },
    )
    await flush()

    expect(fetchCalls).toHaveLength(1)
    const payload = sentEmbed(0)
    expect(payload.embeds[0].description).toContain("Ship release (2 steps)")
    expect(payload.embeds[0].fields).toContainEqual({ name: "Kind", value: "Procedure" })
    expect(JSON.stringify(payload)).not.toContain("STEP_SECRET_MARKER_index_one")
  })

  test("a failed session lookup still sends, without the Session field", async () => {
    failSessionGet = true
    await handlers.setDiscordWebhook({ value: webhookUrl })

    await createQuestion("ses_discord_nosession")
    await flush()

    expect(fetchCalls).toHaveLength(1)
    expect(sentEmbed(0).embeds[0].fields.map((field: any) => field.name)).not.toContain("Session")
  })

  test("a rejected webhook never changes the prompt_user result, and nothing logged carries the URL", async () => {
    fetchImpl = async () => {
      throw new Error(`dial failed for ${webhookUrl}`)
    }
    const logged: string[] = []
    const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "))
    })
    await handlers.setDiscordWebhook({ value: webhookUrl })
    try {
      const result = await createQuestion("ses_discord_fails")
      await flush()
      expect(result.content).toContain("Saved as prompt")
      expect(store.readPrompts("ses_discord_fails")).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
    expect(fetchCalls).toHaveLength(1)
    expect(logged.join("\n")).not.toContain(webhookUrl)
    expect(logged.join("\n")).not.toContain("FAKEtokenwxyz")
    expect(logged.join("\n")).not.toContain("dial failed")
  })

  test("getSettings reports only the masked hint, never the URL or its token", async () => {
    await handlers.setDiscordWebhook({ value: webhookUrl })

    const settings = await handlers.getSettings({})
    const serialized = JSON.stringify(settings)

    expect(settings).toEqual({
      openOnNewPrompt: false,
      narrowNoAutoOpen: true,
      discordWebhookEnabled: true,
      autoDismissDays: 7,
      hideOldHours: 24,
      discordWebhookConfigured: true,
      discordWebhookHint: "wxyz",
    })
    expect(serialized).not.toContain("FAKEtokenwxyz")
    expect(serialized).not.toContain(webhookUrl)
    expect(readFileSync(settingsFile(), "utf8")).toContain(webhookUrl)
  })

  test("an invalid webhook URL is refused without echoing the submitted value", async () => {
    const invalid = "http://discord.com/api/webhooks/1234567890/FAKEtokenwxyz"

    const result = await handlers.setDiscordWebhook({ value: invalid })

    expect(result.ok).toBe(false)
    expect(result.error).not.toContain(invalid)
    expect(result.error).not.toContain("FAKEtokenwxyz")
    expect((await handlers.getSettings({})).discordWebhookConfigured).toBe(false)
    expect(existsSync(settingsFile())).toBe(false)
  })

  test("clearing the webhook stops later sends", async () => {
    await handlers.setDiscordWebhook({ value: webhookUrl })
    await createQuestion("ses_discord_clear_one")
    await flush()
    expect(fetchCalls).toHaveLength(1)

    expect(await handlers.setDiscordWebhook({ value: "   " })).toEqual({ ok: true })
    expect(await handlers.getSettings({})).toMatchObject({
      discordWebhookConfigured: false,
      discordWebhookHint: "",
    })

    await createQuestion("ses_discord_clear_two")
    await flush()
    expect(fetchCalls).toHaveLength(1)
  })

  test("changing a setting preserves the stored webhook URL", async () => {
    await handlers.setDiscordWebhook({ value: webhookUrl })

    expect(await handlers.setSetting({ key: "openOnNewPrompt", value: true })).toEqual({ ok: true })

    expect(await handlers.getSettings({})).toMatchObject({
      openOnNewPrompt: true,
      discordWebhookConfigured: true,
      discordWebhookHint: "wxyz",
    })
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).discordWebhookUrl).toBe(webhookUrl)

    await createQuestion("ses_discord_preserved")
    await flush()
    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0]!.url).toBe(webhookUrl)
  })

  test("old partial settings without the toggle still send notifications", async () => {
    writeFileSync(
      settingsFile(),
      `${JSON.stringify({ discordWebhookUrl: webhookUrl })}\n`,
      { encoding: "utf8", mode: 0o600 },
    )

    await createQuestion("ses_discord_partial_old")
    await flush()

    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0]!.url).toBe(webhookUrl)
    expect((await handlers.getSettings({})).discordWebhookEnabled).toBe(true)
  })

  test("turning notifications off suppresses new-prompt POSTs but keeps the URL configured", async () => {
    await handlers.setDiscordWebhook({ value: webhookUrl })
    expect(await handlers.setSetting({ key: "discordWebhookEnabled", value: false })).toEqual({ ok: true })

    const result = await createQuestion("ses_discord_off")
    await flush()

    expect(result.content).toContain("Saved as prompt")
    expect(fetchCalls).toEqual([])
    expect(await handlers.getSettings({})).toMatchObject({
      discordWebhookEnabled: false,
      discordWebhookConfigured: true,
      discordWebhookHint: "wxyz",
    })
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).discordWebhookUrl).toBe(webhookUrl)
  })

  test("re-enabling notifications resumes new-prompt POSTs", async () => {
    await handlers.setDiscordWebhook({ value: webhookUrl })
    await handlers.setSetting({ key: "discordWebhookEnabled", value: false })
    await createQuestion("ses_discord_reoff")
    await flush()
    expect(fetchCalls).toEqual([])

    expect(await handlers.setSetting({ key: "discordWebhookEnabled", value: true })).toEqual({ ok: true })
    await createQuestion("ses_discord_reon")
    await flush()
    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0]!.url).toBe(webhookUrl)
  })

  test("Send test still posts through the stored URL while notifications are off", async () => {
    await handlers.setDiscordWebhook({ value: webhookUrl })
    await handlers.setSetting({ key: "discordWebhookEnabled", value: false })
    fetchCalls.length = 0

    expect(await handlers.testDiscordWebhook({})).toEqual({ ok: true })
    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0]!.url).toBe(webhookUrl)
  })

  test("saving and clearing the webhook URL preserve the notifications toggle", async () => {
    await handlers.setSetting({ key: "discordWebhookEnabled", value: false })
    expect(await handlers.setDiscordWebhook({ value: webhookUrl })).toEqual({ ok: true })
    expect((await handlers.getSettings({})).discordWebhookEnabled).toBe(false)

    expect(await handlers.setDiscordWebhook({ value: "" })).toEqual({ ok: true })
    expect(await handlers.getSettings({})).toMatchObject({
      discordWebhookEnabled: false,
      discordWebhookConfigured: false,
    })
  })

  test("saving the webhook emits the settings changed event", async () => {
    emits.length = 0
    await handlers.setDiscordWebhook({ value: webhookUrl })
    expect(emits).toContainEqual({ topic: "changed", payload: { topic: "settings" } })
  })

  test("reopening a prompt sends nothing", async () => {
    const priorState = process.env.XDG_STATE_HOME
    const priorOff = process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
    const tmp = mkdtempSync(join(tmpdir(), "prompt-discord-reopen-"))
    mkdirSync(join(tmp, "opencode"), { recursive: true })
    writeFileSync(
      join(tmp, "opencode", "service.json"),
      JSON.stringify({ url: "http://127.0.0.1:4199", password: "x" }),
    )
    process.env.XDG_STATE_HOME = tmp
    delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
    const formCalls: string[] = []
    globalThis.fetch = (async (input: any, init: any) => {
      const url = String(input)
      if (url !== webhookUrl) {
        formCalls.push(`${init?.method ?? ""} ${url}`)
        return new Response("", { status: 200 })
      }
      fetchCalls.push({ url, init })
      return fetchImpl(url, init)
    }) as typeof fetch
    try {
      await handlers.setDiscordWebhook({ value: webhookUrl })
      const sessionID = "ses_discord_reopen"
      store.appendPrompt({
        id: "discord-reopen-1",
        sessionID,
        at: 1,
        title: "Reopen me",
        description: "Reopen me",
        prompts: { questions: [{ title: "Reopen me", body: "" }] },
      })
      fetchCalls.length = 0

      const result = await handlers.reopen({ sessionID, promptID: "discord-reopen-1" })
      await flush()

      expect(result.ok).toBe(true)
      expect(formCalls.length).toBeGreaterThan(0)
      expect(fetchCalls.filter((call) => call.url === webhookUrl)).toEqual([])
    } finally {
      if (priorState === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = priorState
      if (priorOff === undefined) delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
      else process.env.OPENCODE_PROMPT_NO_NATIVE_FORM = priorOff
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("testDiscordWebhook posts one test embed and reports success", async () => {
    await handlers.setDiscordWebhook({ value: webhookUrl })
    fetchCalls.length = 0

    expect(await handlers.testDiscordWebhook({})).toEqual({ ok: true })

    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0]!.url).toBe(webhookUrl)
    expect(sentEmbed(0).embeds[0].title).toContain("test")
    expect(sentEmbed(0).allowed_mentions).toEqual({ parse: [] })
  })

  test("testDiscordWebhook surfaces an HTTP failure by status only, never the URL", async () => {
    fetchImpl = async () => ({ ok: false, status: 500 })
    const logged: string[] = []
    const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "))
    })
    await handlers.setDiscordWebhook({ value: webhookUrl })
    try {
      const result = await handlers.testDiscordWebhook({})
      expect(result.ok).toBe(false)
      expect(result.error).toContain("500")
      expect(result.error).not.toContain(webhookUrl)
      expect(result.error).not.toContain("FAKEtokenwxyz")
    } finally {
      spy.mockRestore()
    }
    expect(logged.join("\n")).not.toContain("FAKEtokenwxyz")
  })

  test("a hand-edited http webhook URL in settings.json sends nothing and reports unset", async () => {
    writeFileSync(
      settingsFile(),
      `${JSON.stringify(
        {
          discordWebhookUrl: "http://discord.com/api/webhooks/1234567890/FAKEtokenwxyz",
        },
        null,
        2,
      )}\n`,
      { encoding: "utf8", mode: 0o600 },
    )

    const result = await createQuestion("ses_discord_handedit_http")
    await flush()

    expect(result.content).toContain("Saved as prompt")
    expect(fetchCalls).toEqual([])
    expect(await handlers.getSettings({})).toMatchObject({
      discordWebhookConfigured: false,
      discordWebhookHint: "",
    })

    const testResult = await handlers.testDiscordWebhook({})
    expect(testResult.ok).toBe(false)
    expect(fetchCalls).toEqual([])
  })

  test("a hand-edited non-Discord webhook URL in settings.json reports unset and refuses the test post", async () => {
    writeFileSync(
      settingsFile(),
      `${JSON.stringify(
        {
          discordWebhookUrl: "https://example.com/api/webhooks/1234567890/FAKEtokenwxyz",
        },
        null,
        2,
      )}\n`,
      { encoding: "utf8", mode: 0o600 },
    )

    expect(await handlers.getSettings({})).toMatchObject({
      discordWebhookConfigured: false,
      discordWebhookHint: "",
    })

    const testResult = await handlers.testDiscordWebhook({})
    expect(testResult.ok).toBe(false)
    expect(testResult.error).not.toContain("FAKEtokenwxyz")
    expect(fetchCalls).toEqual([])
  })
  test("testDiscordWebhook without a configured webhook refuses and sends nothing", async () => {
    const result = await handlers.testDiscordWebhook({})

    expect(result.ok).toBe(false)
    expect(result.error).toContain("No Discord webhook")
    expect(fetchCalls).toEqual([])
  })
})
describe("settling a prompt", () => {
  const ask = (sessionID: string, id: string) =>
    store.appendPrompt({
      id,
      sessionID,
      at: 1,
      title: id,
      description: id,
      prompts: {
        questions: [
          { title: "first", body: "" },
          { title: "second", body: "" },
        ],
      },
    })
  const record = (sessionID: string) => store.readPrompts(sessionID)[0]!
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20))
  const cardReply = (sessionID: string, id: string) =>
    formEmit({ type: "form.replied", data: { id: `frm_prompt_${id}`, sessionID, answer: { q0: "yes" } } })

  test("one card answer that cannot be stored does not stop later ones", async () => {
    const host = await setupHost()
    expect(host.handlers.answer).toBeDefined()
    const logged = spyOn(console, "error").mockImplementation(() => {})
    // The store writes through this temp path; a directory there fails the write.
    const blocker = join(dir, "prompts", `ses_card_fail.json.${process.pid}.tmp`)
    try {
      ask("ses_card_fail", "cf-1")
      ask("ses_card_after", "cf-2")
      mkdirSync(blocker)
      cardReply("ses_card_fail", "cf-1")
      await settled()
      cardReply("ses_card_after", "cf-2")
      await settled()
      expect(record("ses_card_fail").answeredAt).toBeUndefined()
      expect(record("ses_card_after").answeredAt).toBeGreaterThan(0)
      expect(logged.mock.calls.flat().join(" ")).toContain("form.replied")
    } finally {
      logged.mockRestore()
      rmSync(blocker, { recursive: true, force: true })
    }
  })

  test("an answer retried after a failed delivery stores only what was delivered", async () => {
    ask("ses_retry", "rt-1")
    failNextPrompt = new Error("host down")
    await handlers.answer({ sessionID: "ses_retry", promptID: "rt-1", answers: { "0": "A", "1": "B" } })
    expect(record("ses_retry").answeredAt).toBeUndefined()
    await handlers.answer({ sessionID: "ses_retry", promptID: "rt-1", answers: { "0": "A2" } })
    expect(record("ses_retry").answers).toEqual({ "0": "A2" })
    expect(prompts.at(-1)).toContain("second\nNot answered")
  })

  test("answering from the panel removes the card and does not defer the record", async () => {
    const priorState = process.env.XDG_STATE_HOME
    const priorOff = process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
    const tmp = mkdtempSync(join(tmpdir(), "prompt-card-"))
    mkdirSync(join(tmp, "opencode"), { recursive: true })
    writeFileSync(join(tmp, "opencode", "service.json"), JSON.stringify({ url: "http://127.0.0.1:4199", password: "x" }))
    process.env.XDG_STATE_HOME = tmp
    delete process.env.OPENCODE_PROMPT_NO_NATIVE_FORM
    const originalFetch = globalThis.fetch
    const calls: string[] = []
    globalThis.fetch = (async (input: any, init: any) => {
      calls.push(`${init?.method} ${new URL(String(input)).pathname}`)
      // The host reports a removed pending card as cancelled.
      if (init?.method === "DELETE") {
        formEmit({ type: "form.cancelled", data: { id: "frm_prompt_pn-1", sessionID: "ses_panel" } })
      }
      return new Response("", { status: 200 })
    }) as typeof globalThis.fetch
    try {
      ask("ses_panel", "pn-1")
      await handlers.reopen({ sessionID: "ses_panel", promptID: "pn-1" })
      calls.length = 0
      await handlers.answer({ sessionID: "ses_panel", promptID: "pn-1", answers: { "0": "A" } })
      await settled()
      expect(calls).toEqual([expect.stringMatching(/^DELETE \/api\/session\/ses_panel\/form\/frm_prompt_pn-1/)])
      expect(record("ses_panel").answeredAt).toBeGreaterThan(0)
      expect(record("ses_panel").deferredAt).toBeUndefined()
    } finally {
      globalThis.fetch = originalFetch
      if (priorState === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = priorState
      if (priorOff !== undefined) process.env.OPENCODE_PROMPT_NO_NATIVE_FORM = priorOff
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
