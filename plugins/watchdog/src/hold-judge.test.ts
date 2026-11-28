/**
 * The blocking stage selector for a held call.
 *
 *   bun test plugins/watchdog/src/hold-judge.test.ts
 */

import { describe, expect, test } from "bun:test"
import { resolveHoldStage, type HoldStageDeps } from "./hold-judge.ts"
import type { SupervisorCall } from "./supervisor-call.ts"

const CALL: SupervisorCall = {
  sessionID: "ses_child",
  action: "shell",
  resources: ["src/a.ts"],
  subject: { action: "shell", resources: ["src/a.ts"], input: '{"cmd":"rm -rf build"}' },
  text: 'shell: src/a.ts\ninput: {"cmd":"rm -rf build"}',
}

const PARENT_MESSAGES = [{ role: "user", text: "remove the stale build directory" }]
const CHILD_MESSAGES = [{ role: "user", text: "clean up the build output" }]

interface Harness {
  deps: HoldStageDeps
  parentInputs: any[]
  historyReads: string[]
}

function harness(opts: {
  stages?: { parent: boolean; supervisor: boolean }
  parentID?: string | null
  lineageThrows?: boolean
  lineageHang?: boolean
  parentContextHang?: boolean
  parentContextDelay?: number
  lineageDelay?: number
  generateDelay?: number
  parentContext?: unknown
  childContext?: unknown
  reply?: string
  generateThrows?: boolean
  failureVerdict?: "allow" | "propagate" | "abort"
  timeoutMs?: number
  hang?: boolean
} = {}): Harness {
  const parentInputs: any[] = []
  const historyReads: string[] = []
  const deps: HoldStageDeps = {
    stages: () => opts.stages ?? { parent: true, supervisor: true },
    parentOf: async () => {
      if (opts.lineageHang) return await new Promise<string | null>(() => {})
      if (opts.lineageDelay) await new Promise((resolve) => setTimeout(resolve, opts.lineageDelay))
      if (opts.lineageThrows) throw new Error("no lineage")
      return "parentID" in opts ? (opts.parentID ?? null) : "ses_parent"
    },
    parentContext: async (parentID) => {
      historyReads.push(parentID)
      if (opts.parentContextHang) return await new Promise<unknown>(() => {})
      if (opts.parentContextDelay) await new Promise((resolve) => setTimeout(resolve, opts.parentContextDelay))
      return "parentContext" in opts ? opts.parentContext : PARENT_MESSAGES
    },
    parentGenerate: async (input) => {
      parentInputs.push(input)
      if (opts.generateDelay) await new Promise((resolve) => setTimeout(resolve, opts.generateDelay))
      if (opts.hang) return await new Promise<string>(() => {})
      if (opts.generateThrows) throw new Error("model down")
      return opts.reply ?? '{"results":[{"id":"n1","verdict":"allow","reason":"routine cleanup"}]}'
    },
    failureVerdict: () => opts.failureVerdict ?? "propagate",
    timeoutMs: () => opts.timeoutMs ?? 5_000,
  }
  return { deps, parentInputs, historyReads }
}

describe("stage selection", () => {
  test("a root session is reviewed by the Supervisor", async () => {
    const h = harness({ parentID: null })
    expect(await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)).toEqual({ stage: "supervisor" })
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a root session with the Supervisor stage off stays at the human prompt", async () => {
    const h = harness({ parentID: null, stages: { parent: true, supervisor: false } })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage.stage).toBe("human")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a subagent with the Parent stage off stays at the human prompt, never the Supervisor", async () => {
    const h = harness({ stages: { parent: false, supervisor: true } })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage.stage).toBe("human")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("an unreadable lineage stays at the human prompt", async () => {
    const h = harness({ lineageThrows: true })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage.stage).toBe("human")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a lineage read that never answers stays at the human prompt", async () => {
    const h = harness({ lineageHang: true, timeoutMs: 40 })
    const started = Date.now()
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(Date.now() - started).toBeLessThan(1000)
    // Bounded, so the hold is released to the human prompt instead of parking.
    expect(stage).toEqual({ stage: "human", reason: "the host lineage could not be read" })
    expect(h.parentInputs).toHaveLength(0)
  })
})

describe("the Parent stage", () => {
  test("generates on the parent session with the task and the exact arguments", async () => {
    const h = harness()
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage).toEqual({ stage: "parent", verdict: "allow", raw: "allow", note: "routine cleanup" })
    expect(h.parentInputs).toHaveLength(1)
    expect(h.parentInputs[0].parentID).toBe("ses_parent")
    expect(h.parentInputs[0].prompt).toContain("clean up the build output")
    expect(h.parentInputs[0].prompt).toContain("rm -rf build")
    // The parent's own projected context is inherited, never a filtered list.
    expect(h.parentInputs[0].prompt).not.toContain("Genuine user messages")
  })

  test("a deny keeps its own verdict, so the session is told the reviewer refused", async () => {
    const h = harness({ reply: '{"results":[{"id":"n1","verdict":"deny","reason":"not now"}]}' })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage).toMatchObject({ stage: "parent", verdict: "deny", raw: "deny", note: "not now" })
  })

  test("an abort is terminal for the session", async () => {
    const h = harness({ reply: '{"results":[{"id":"n1","verdict":"abort","reason":"destroys data"}]}' })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage).toMatchObject({ stage: "parent", verdict: "abort", raw: "abort", note: "destroys data" })
  })

  test("a propagate holds the call for the human", async () => {
    const h = harness({ reply: '{"results":[{"id":"n1","verdict":"propagate","reason":"cannot tell"}]}' })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage).toMatchObject({ stage: "parent", verdict: "propagate", raw: "propagate", note: "cannot tell" })
  })
})

describe("Parent stage failures close", () => {
  test("an unreadable producing history is a failure, before any generation", async () => {
    const h = harness()
    const stage = await resolveHoldStage(h.deps, CALL, undefined)
    expect(stage).toMatchObject({ stage: "parent", verdict: "propagate" })
    expect(String((stage as any).failure)).toContain("task history")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a history with no user turn is a failure", async () => {
    const h = harness()
    const stage = await resolveHoldStage(h.deps, CALL, [])
    expect(String((stage as any).failure)).toBe("task history unavailable")
  })

  test("an unreadable parent context is a failure, never an empty history", async () => {
    const h = harness({ parentContext: undefined })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(String((stage as any).failure)).toContain("parent context")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a throwing generation is a failure", async () => {
    const h = harness({ generateThrows: true })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(String((stage as any).failure)).toContain("failed or timed out")
  })

  test("a parent context read that never answers fails closed", async () => {
    const h = harness({ parentContextHang: true, timeoutMs: 40 })
    const started = Date.now()
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(Date.now() - started).toBeLessThan(1000)
    expect(stage).toMatchObject({ stage: "parent", verdict: "propagate", raw: "" })
    expect(String((stage as any).failure)).toBe("the parent context could not be read")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("the stage spends one deadline across the lineage, the context and the generation", async () => {
    const h = harness({ lineageDelay: 30, parentContextDelay: 30, generateDelay: 30, timeoutMs: 40 })
    const started = Date.now()
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    // One 40ms budget, not a fresh one per step: the context read gets only what
    // the lineage read left, so the stage never reaches three full ceilings.
    expect(Date.now() - started).toBeLessThan(200)
    expect(String((stage as any).failure)).not.toBe("")
    expect((stage as any).verdict).not.toBe("allow")
  })

  test("the same steps still fit when they fit the one deadline", async () => {
    const h = harness({ lineageDelay: 10, parentContextDelay: 10, generateDelay: 10, timeoutMs: 500 })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage).toEqual({ stage: "parent", verdict: "allow", raw: "allow", note: "routine cleanup" })
  })

  test("a parent context that lands after the deadline cannot start a generation", async () => {
    const h = harness({ parentContextDelay: 150, timeoutMs: 40 })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(String((stage as any).failure)).toBe("the parent context could not be read")
    // Let the late read land: it neither generates nor changes the verdict.
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(h.parentInputs).toHaveLength(0)
    expect(h.historyReads).toHaveLength(1)
  })

  test("a generation that outlives the deadline fails closed", async () => {
    const h = harness({ hang: true, timeoutMs: 5 })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage).toMatchObject({ stage: "parent", verdict: "propagate", raw: "" })
    expect(String((stage as any).failure)).toContain("failed or timed out")
  })

  test("a malformed answer is a failure, never an allow", async () => {
    const h = harness({ reply: "allow please" })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage).toMatchObject({ verdict: "propagate" })
    expect(String((stage as any).failure)).toContain("complete verdict")
  })

  test("a clipped current task fails closed before any generation", async () => {
    const h = harness()
    const long = [{ role: "user", text: "x".repeat(30_000) }]
    const stage = await resolveHoldStage(h.deps, CALL, long)
    expect(String((stage as any).failure)).toBe("the current task is clipped")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a redaction-altered current task fails closed before any generation", async () => {
    const h = harness()
    const altered = [{ role: "user", text: "use the key sk-live-abcdefghijklmnopqrstuvwxyz now" }]
    const stage = await resolveHoldStage(h.deps, CALL, altered)
    expect(String((stage as any).failure)).toBe("the current task was altered by redaction")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a call whose arguments do not fit the parent prompt is a failure", async () => {
    const h = harness()
    const huge: SupervisorCall = { ...CALL, subject: { ...CALL.subject, input: "y".repeat(20_000) } }
    const stage = await resolveHoldStage(h.deps, huge, [{ role: "user", text: "x".repeat(7_000) }])
    expect(String((stage as any).failure)).toContain("do not fit")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("a call whose arguments were cut at the bound is never reviewed", async () => {
    const h = harness()
    const oversized: SupervisorCall = { ...CALL, inputOversized: true }
    const stage = await resolveHoldStage(h.deps, oversized, CHILD_MESSAGES)
    expect(String((stage as any).failure)).toContain("exceed the bound")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("an empty parent context fails closed before any generation", async () => {
    const h = harness({ parentContext: [] })
    const stage = await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)
    expect(stage).toMatchObject({ stage: "parent", verdict: "propagate", raw: "" })
    expect(String((stage as any).failure)).toBe("the parent context is empty")
    expect(h.parentInputs).toHaveLength(0)
  })

  test("the configured failure default decides, and allow is an operator opt-in", async () => {
    const h = harness({ reply: "nope", failureVerdict: "allow" })
    expect((await resolveHoldStage(h.deps, CALL, CHILD_MESSAGES)).verdict).toBe("allow")
  })
})
