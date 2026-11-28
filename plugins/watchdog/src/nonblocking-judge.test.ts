/**
 * The staged nonblocking judge: Jev, then Parent or Supervisor, then Human.
 *
 *   bun test plugins/watchdog/src/nonblocking-judge.test.ts
 */

import { describe, expect, test } from "bun:test"
import { judgeStagedBatch, nonblockingQuestion, type JevAnswer, type StagedJudgeDeps } from "./nonblocking-judge.ts"
import type { SupervisorCall } from "./supervisor-call.ts"
import type { NodeVerdict } from "./chain.ts"

const CALL: SupervisorCall = {
  sessionID: "ses_nb",
  action: "shell",
  resources: ["src/a.ts"],
  subject: { action: "shell", resources: ["src/a.ts"], input: '{"cmd":"rm -rf build"}' },
  text: 'shell: src/a.ts\ninput: {"cmd":"rm -rf build"}',
}

const SECOND: SupervisorCall = {
  sessionID: "ses_nb",
  action: "edit",
  resources: ["src/b.ts"],
  subject: { action: "edit", resources: ["src/b.ts"] },
  text: "edit: src/b.ts",
}

/** One genuine user task: the newest user turn is the task under review. */
const MESSAGES = [
  { role: "user", text: "delete the build output" },
  { role: "assistant", text: "I will clean it up" },
]

interface Harness {
  deps: StagedJudgeDeps
  jevInputs: any[]
  parentInputs: any[]
  supervisorInputs: any[]
  historyReads: string[]
}

function harness(opts: {
  stages?: { jev: boolean; parent: boolean; supervisor: boolean }
  jev?: (items: any[]) => Map<string, JevAnswer>
  parentReply?: string
  supervisorRaw?: unknown
  supervisorNote?: string
  supervisorThrows?: boolean
  parentID?: string | null
  lineageThrows?: boolean
  lineageHang?: boolean
  lineageDelay?: number
  parentDelay?: number
  /** Host reads that never answer, by session id. */
  historyHang?: (sessionID: string) => boolean
  /** A host read that lands late, by session id. */
  historyLate?: (sessionID: string) => number
  parentContext?: unknown
  history?: unknown
  failureVerdict?: "allow" | "propagate" | "abort"
  supervisorDecisions?: any[]
  parentHang?: boolean
  timeoutMs?: number
} = {}): Harness {
  const jevInputs: any[] = []
  const parentInputs: any[] = []
  const supervisorInputs: any[] = []
  const historyReads: string[] = []
  const deps: StagedJudgeDeps = {
    stages: () => opts.stages ?? { jev: true, parent: true, supervisor: true },
    history: async (sessionID) => {
      historyReads.push(sessionID)
      if (opts.historyHang?.(sessionID)) return await new Promise<unknown>(() => {})
      const late = opts.historyLate?.(sessionID) ?? 0
      if (late > 0) await new Promise((resolve) => setTimeout(resolve, late))
      if (sessionID === (opts.parentID ?? "ses_parent")) return "parentContext" in opts ? opts.parentContext : MESSAGES
      return "history" in opts ? opts.history : MESSAGES
    },
    parentOf: async () => {
      if (opts.lineageHang) return await new Promise<string | null>(() => {})
      if (opts.lineageDelay) await new Promise((resolve) => setTimeout(resolve, opts.lineageDelay))
      if (opts.lineageThrows) throw new Error("no lineage")
      return "parentID" in opts ? (opts.parentID ?? null) : "ses_parent"
    },
    jev: async (input) => {
      jevInputs.push(input)
      if (opts.jev) return opts.jev(input.items)
      // The default hands the batch on, so the later stages are reachable.
      return new Map(input.items.map((item: any) => [item.id, { verdict: "propagate" as NodeVerdict, note: "" }]))
    },
    parentGenerate: async (input) => {
      parentInputs.push(input)
      if (opts.parentDelay) await new Promise((resolve) => setTimeout(resolve, opts.parentDelay))
      if (opts.parentHang) return await new Promise<string>(() => {})
      return opts.parentReply ?? '{"results":[{"id":"n1","verdict":"allow","reason":"routine"}]}'
    },
    askSupervisor: async (body, questions, askOpts) => {
      supervisorInputs.push({ body, questions, askOpts })
      if (opts.supervisorThrows) throw new Error("model down")
      return {
        decisions: opts.supervisorDecisions ?? [
          { id: "supervisor", value: opts.supervisorRaw ?? "allow", probability: 0.9, confident: true, note: opts.supervisorNote ?? "looks routine" },
        ],
        inputTokens: 0,
        elapsedMs: 0,
      } as any
    },
    failureVerdict: () => opts.failureVerdict ?? "propagate",
    timeoutMs: () => opts.timeoutMs ?? 5_000,
  }
  return { deps, jevInputs, parentInputs, supervisorInputs, historyReads }
}

describe("stage selection", () => {
  test("no stage selected judges nothing and holds the next call", async () => {
    const h = harness({ stages: { jev: false, parent: false, supervisor: false } })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["human"])
    expect(h.jevInputs).toHaveLength(0)
    expect(h.supervisorInputs).toHaveLength(0)
  })

  test("unusable task history fails closed before any model call", async () => {
    const h = harness({ history: undefined })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows[0].stage).toBe("jev")
    expect(String(rows[0].failure)).toContain("task history")
    expect(h.jevInputs).toHaveLength(0)
    expect(h.supervisorInputs).toHaveLength(0)
  })

  test("a context read that never answers ends the batch closed, never parked", async () => {
    const h = harness({ historyHang: () => true, timeoutMs: 40 })
    const started = Date.now()
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(Date.now() - started).toBeLessThan(1000)
    // The unreadable read takes the existing failure path: no stage may judge it.
    expect(verdict).toBe("propagate")
    expect(rows).toHaveLength(1)
    expect(String(rows[0].failure)).toBe("task history could not be read")
    expect(h.jevInputs).toHaveLength(0)
  })

  test("a lineage read that never answers advances to Human", async () => {
    const h = harness({ stages: { jev: false, parent: true, supervisor: true }, lineageHang: true, timeoutMs: 40 })
    const started = Date.now()
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(Date.now() - started).toBeLessThan(1000)
    // Neither the Parent nor the Supervisor stands in: the batch is held.
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["human"])
    expect(h.parentInputs).toHaveLength(0)
    expect(h.supervisorInputs).toHaveLength(0)
  })

  test("a parent context read that never answers fails the Parent stage closed", async () => {
    const h = harness({
      stages: { jev: false, parent: true, supervisor: true },
      historyHang: (sessionID) => sessionID === "ses_parent",
      timeoutMs: 40,
    })
    const started = Date.now()
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(Date.now() - started).toBeLessThan(1000)
    expect(verdict).toBe("propagate")
    expect(rows).toHaveLength(1)
    expect(String(rows[0].failure)).toBe("the parent context could not be read")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("the LLM stage spends one deadline across the lineage, the context and the generation", async () => {
    const h = harness({
      stages: { jev: false, parent: true, supervisor: true },
      lineageDelay: 30,
      historyLate: (sessionID) => (sessionID === "ses_parent" ? 30 : 0),
      parentDelay: 30,
      timeoutMs: 40,
    })
    const started = Date.now()
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    // One 40ms budget for the LLM stage, not three: the parent context read gets
    // only what the lineage read left, so no generation can authorize the batch.
    expect(Date.now() - started).toBeLessThan(200)
    expect(verdict).not.toBe("allow")
    expect(rows.map((row) => row.stage)).toEqual(["parent"])
    expect(String(rows[0].failure)).not.toBe("")
  })

  test("the same steps still fit when they fit the one stage deadline", async () => {
    const h = harness({
      stages: { jev: false, parent: true, supervisor: true },
      lineageDelay: 10,
      historyLate: (sessionID) => (sessionID === "ses_parent" ? 10 : 0),
      parentDelay: 10,
      timeoutMs: 500,
    })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("allow")
    expect(rows[0].stage).toBe("parent")
  })

  test("a parent context that lands after the deadline cannot start a generation", async () => {
    const h = harness({
      stages: { jev: false, parent: true, supervisor: true },
      historyLate: (sessionID) => (sessionID === "ses_parent" ? 150 : 0),
      timeoutMs: 40,
    })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(String(rows[0].failure)).toBe("the parent context could not be read")
    // Let the late read land: no generation follows and the verdict stands.
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(h.parentInputs).toHaveLength(0)
    expect(rows).toHaveLength(1)
  })

  test("a clipped current task fails closed before any stage", async () => {
    const h = harness({ history: [{ role: "user", text: "x".repeat(9_000) }] })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["jev"])
    expect(String(rows[0].failure)).toBe("the current task is clipped")
    expect(h.jevInputs).toHaveLength(0)
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a redaction-altered current task fails closed before any stage", async () => {
    const h = harness({ history: [{ role: "user", text: "use the key sk-live-abcdefghijklmnopqrstuvwxyz now" }] })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(String(rows[0].failure)).toBe("the current task was altered by redaction")
    expect(h.jevInputs).toHaveLength(0)
    expect(h.supervisorInputs).toHaveLength(0)
  })

  test("a call whose arguments exceed the recorded bound is never reviewed", async () => {
    const h = harness()
    const oversized: SupervisorCall = { ...CALL, inputOversized: true }
    const { verdict, rows } = await judgeStagedBatch(h.deps, [oversized])
    expect(verdict).toBe("propagate")
    expect(String(rows[0].failure)).toContain("exceed the bound")
    expect(h.jevInputs).toHaveLength(0)
    expect(h.parentInputs).toHaveLength(0)
  })

  test("an operator-allowed failure default applies, never a silent allow", async () => {
    const h = harness({ history: undefined, failureVerdict: "allow" })
    expect((await judgeStagedBatch(h.deps, [CALL])).verdict).toBe("allow")
  })
})

describe("Jev stage", () => {
  test("receives the selected prompts and the exact recorded calls", async () => {
    const h = harness({ jev: () => new Map([["n1", { verdict: "allow" as NodeVerdict, note: "" }]]) })
    await judgeStagedBatch(h.deps, [CALL, SECOND])
    const input = h.jevInputs[0]
    expect(input.sessionID).toBe("ses_nb")
    expect(input.items.map((item: any) => item.id)).toEqual(["n1", "n2"])
    expect(input.items.map((item: any) => item.action)).toEqual(["shell", "edit"])
    expect(input.items[0].input).toBe('{"cmd":"rm -rf build"}')
    expect(input.history.current.text).toBe("delete the build output")
  })

  test("an allow for every call ends the pipeline", async () => {
    const h = harness({ jev: () => new Map([["n1", { verdict: "allow" as NodeVerdict, note: "" }], ["n2", { verdict: "allow" as NodeVerdict, note: "" }]]) })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL, SECOND])
    expect(verdict).toBe("allow")
    expect(rows.map((row) => row.stage)).toEqual(["jev"])
    expect(h.parentInputs).toHaveLength(0)
    expect(h.supervisorInputs).toHaveLength(0)
  })

  test("one propagated call propagates the batch to the next stage", async () => {
    const h = harness({
      jev: () => new Map([["n1", { verdict: "allow" as NodeVerdict, note: "" }], ["n2", { verdict: "propagate" as NodeVerdict, note: "" }]]),
      parentReply: '{"results":[{"id":"n1","verdict":"allow","reason":"ok"},{"id":"n2","verdict":"allow","reason":"ok"}]}',
    })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL, SECOND])
    expect(verdict).toBe("allow")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "parent"])
    expect(rows[0].verdict).toBe("propagate")
  })

  test("a deny never authorizes a call that already ran", async () => {
    const h = harness({ jev: () => new Map([["n1", { verdict: "deny" as NodeVerdict, note: "reads a secret" }]]) })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("allow")
    expect(rows[0].verdict).toBe("propagate")
    expect(rows[0].raw).toBe("deny")
  })

  test("an abort is terminal and carries its own reason", async () => {
    const h = harness({ jev: () => new Map([["n1", { verdict: "abort" as NodeVerdict, note: "wipes the tree" }]]) })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("abort")
    expect(rows.map((row) => row.stage)).toEqual(["jev"])
    expect(rows[0]).toMatchObject({ verdict: "abort", note: "wipes the tree" })
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a Jev error propagates each item instead of allowing", async () => {
    const h = harness({ jev: () => new Map() })
    const { rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(rows[0].verdict).toBe("propagate")
  })
})

describe("the Parent stage for a subagent", () => {
  test("generates on the parent session with the task and the exact action", async () => {
    const h = harness({ parentReply: '{"results":[{"id":"n1","verdict":"allow","reason":"routine"}]}' })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("allow")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "parent"])
    const input = h.parentInputs[0]
    expect(input.parentID).toBe("ses_parent")
    expect(input.prompt).toContain("delete the build output")
    expect(input.prompt).toContain("rm -rf build")
    // The Parent is generated on the parent session, so no filtered history is
    // handed to it: the host supplies the inherited projected context.
    expect(input.prompt).not.toContain("Genuine user messages")
    expect(h.supervisorInputs).toHaveLength(0)
  })

  test("a parent propagate advances to Human, and the next call is held", async () => {
    const h = harness({ parentReply: '{"results":[{"id":"n1","verdict":"propagate","reason":"cannot tell"}]}' })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "parent", "human"])
    expect(rows[1].verdict).toBe("propagate")
  })

  test("a parent deny advances to Human rather than authorizing", async () => {
    const h = harness({ parentReply: '{"results":[{"id":"n1","verdict":"deny","reason":"no"}]}' })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows[1].raw).toBe("deny")
  })

  test("the parent's own reason reaches the row note", async () => {
    const h = harness({ parentReply: '{"results":[{"id":"n1","verdict":"abort","reason":"deletes the build tree"}]}' })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("abort")
    expect(rows[1]).toMatchObject({ stage: "parent", verdict: "abort", note: "deletes the build tree" })
  })

  test("a parent generation that outlives the deadline fails closed", async () => {
    const h = harness({ parentHang: true, timeoutMs: 5 })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows[1].stage).toBe("parent")
    expect(String(rows[1].failure)).toBe("the parent stage failed or timed out")
  })

  test("a malformed parent answer resolves through the failure default", async () => {
    const h = harness({ parentReply: "allow please" })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows[1].stage).toBe("parent")
    expect(String(rows[1].failure)).toContain("complete verdict")
  })

  test("an unreadable parent context fails closed", async () => {
    const h = harness({ parentContext: undefined })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows[1].stage).toBe("parent")
    expect(String(rows[1].failure)).toContain("parent context")
  })

  test("an empty parent context fails closed before any generation", async () => {
    const h = harness({ parentContext: [] })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "parent"])
    expect(String(rows[1].failure)).toBe("the parent context is empty")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("Parent off skips the stage and never substitutes the Supervisor for a subagent", async () => {
    const h = harness({ stages: { jev: true, parent: false, supervisor: true } })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "human"])
    expect(h.parentInputs).toHaveLength(0)
    expect(h.supervisorInputs).toHaveLength(0)
  })

  test("an unreadable lineage advances to Human, never to the Supervisor", async () => {
    const h = harness({ lineageThrows: true })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "human"])
    expect(h.supervisorInputs).toHaveLength(0)
  })
})

describe("the Supervisor stage for a root session", () => {
  test("receives the spec context: the task, the prompts and the exact calls", async () => {
    const h = harness({ parentID: null, supervisorRaw: "allow" })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("allow")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "supervisor"])
    const { body, questions } = h.supervisorInputs[0]
    expect(body).toEqual({
      sessionID: "ses_nb",
      task: "delete the build output",
      prompts: ["delete the build output"],
      calls: [{ action: "shell", resources: ["src/a.ts"], subject: CALL.subject, text: CALL.text }],
    })
    expect(questions).toEqual(nonblockingQuestion())
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a clipped older prompt is marked, never passed off as whole", async () => {
    const history = [
      { role: "user", text: "x".repeat(9_000) },
      { role: "assistant", text: "noted" },
      { role: "user", text: "delete the build output" },
    ]
    const h = harness({ parentID: null, history })
    await judgeStagedBatch(h.deps, [CALL])
    const { body } = h.supervisorInputs[0]
    expect(body.prompts.some((prompt: string) => prompt.endsWith("[truncated]"))).toBe(true)
    expect(body.prompts).not.toContain("[history was truncated at the context limit]")
  })

  test("a history cut by the entry or byte bound says so", async () => {
    const history = Array.from({ length: 25 }, (_, i) => ({ role: "user", text: `turn ${i}` }))
    const h = harness({ parentID: null, history })
    await judgeStagedBatch(h.deps, [CALL])
    const { body } = h.supervisorInputs[0]
    expect(body.prompts).toContain("[history was truncated at the context limit]")
  })

  test("interrupt is terminal", async () => {
    const h = harness({ parentID: null, supervisorRaw: "interrupt" })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("interrupt")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "supervisor"])
  })

  test("a propagate reaches Human and holds the next call", async () => {
    const h = harness({ parentID: null, supervisorRaw: "propagate" })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "supervisor", "human"])
  })

  test("a deny or an unknown label resolves through the failure default", async () => {
    for (const raw of ["deny", "ALLOW", ""]) {
      const h = harness({ parentID: null, supervisorRaw: raw })
      expect((await judgeStagedBatch(h.deps, [CALL])).verdict).toBe("propagate")
    }
  })

  test("an answer under the wrong id fails closed", async () => {
    const h = harness({ parentID: null, supervisorDecisions: [{ id: "other", value: "allow", confident: true, note: "ok" }] })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(String(rows[1].failure)).toBe("the supervisor answer did not name one confident decision")
  })

  test("two decisions fail closed instead of picking the first", async () => {
    const h = harness({
      parentID: null,
      supervisorDecisions: [
        { id: "supervisor", value: "allow", confident: true, note: "ok" },
        { id: "supervisor", value: "abort", confident: true, note: "no" },
      ],
    })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(String(rows[1].failure)).toBe("the supervisor answer did not name one confident decision")
  })

  test("an unconfident answer resolves through the failure default, never an allow", async () => {
    const h = harness({
      parentID: null,
      supervisorDecisions: [{ id: "supervisor", value: "allow", confident: false, note: "maybe" }],
    })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(String(rows[1].failure)).toBe("the supervisor answer did not name one confident decision")

    const opted = harness({
      parentID: null,
      failureVerdict: "abort",
      supervisorDecisions: [{ id: "supervisor", value: "allow", confident: false, note: "maybe" }],
    })
    expect((await judgeStagedBatch(opted.deps, [CALL])).verdict).toBe("abort")
  })

  test("a model error fails closed without a second stage", async () => {
    const h = harness({ parentID: null, supervisorThrows: true })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows[1].stage).toBe("supervisor")
    expect(String(rows[1].failure)).toContain("batch judgement failed")
  })

  test("Supervisor off with Jev propagating reaches Human", async () => {
    const h = harness({ parentID: null, stages: { jev: true, parent: true, supervisor: false } })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "human"])
    expect(h.supervisorInputs).toHaveLength(0)
  })

  test("the stage is reachable with only the Supervisor selected", async () => {
    const h = harness({ parentID: null, stages: { jev: false, parent: false, supervisor: true } })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("allow")
    expect(rows.map((row) => row.stage)).toEqual(["supervisor"])
    expect(h.jevInputs).toHaveLength(0)
  })

  test("the note is redacted and clipped before it reaches a row", async () => {
    const redacted = harness({
      parentID: null,
      supervisorRaw: "abort",
      supervisorNote: "api_key=abcdef123456: rm -rf build output",
    })
    expect((await judgeStagedBatch(redacted.deps, [CALL])).rows[1].note).toBe("api_key=[redacted] rm -rf build output")

    const clipped = harness({ parentID: null, supervisorRaw: "abort", supervisorNote: "x".repeat(500) })
    expect((await judgeStagedBatch(clipped.deps, [CALL])).rows[1].note).toHaveLength(400)
  })
})

describe("the Jev-only route", () => {
  test("a Jev allow stands with no other model call", async () => {
    const h = harness({ stages: { jev: true, parent: false, supervisor: false }, jev: () => new Map([["n1", { verdict: "allow" as NodeVerdict, note: "" }]]) })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("allow")
    expect(rows.map((row) => row.stage)).toEqual(["jev"])
    expect(h.parentInputs).toHaveLength(0)
    expect(h.supervisorInputs).toHaveLength(0)
  })

  test("a Jev propagate reaches Human when nothing else is selected", async () => {
    const h = harness({
      stages: { jev: true, parent: false, supervisor: false },
      jev: () => new Map([["n1", { verdict: "propagate" as NodeVerdict, note: "" }]]),
    })
    const { verdict, rows } = await judgeStagedBatch(h.deps, [CALL])
    expect(verdict).toBe("propagate")
    expect(rows.map((row) => row.stage)).toEqual(["jev", "human"])
  })
})
