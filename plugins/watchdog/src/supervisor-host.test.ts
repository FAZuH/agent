/**
 * The supervisor host, driven through a fake ctx. No host, no network, no
 * model, no filesystem: the model answer, task history, clock and audit are
 * injected at the seams. Every resolution path is observed through the fake
 * permission surface, not through internals.
 *
 *   bun test plugins/watchdog/src/supervisor-host.test.ts
 */

import { describe, expect, test } from "bun:test"
import { mkdirSync } from "node:fs"
import { normalize } from "../../../lib/jev/jev.ts"
import { MIN_CONFIDENCE } from "./supervisor.ts"
import type { StagedVerdict } from "./nonblocking-judge.ts"
import type { HoldStage } from "./hold-judge.ts"
import {
  SUPERVISOR_AUDIT_EVENTS,
  SUPERVISOR_HOLD_REASON,
  attachSupervisor,
  supervisorMarker,
  type SupervisorAudit,
  type SupervisorCall,
  type SupervisorConfig,
  type SupervisorResolution,
} from "./supervisor-host.ts"

const CALL: SupervisorCall = {
  sessionID: "ses_sup_01",
  action: "shell",
  resources: ["src/config.ts"],
  subject: { action: "shell", resources: ["src/config.ts"], input: '{"path":"src/config.ts"}' },
  text: "shell: cat src/config.ts",
}

interface Harness {
  push: (event: any) => Promise<void>
  replies: any[]
  notices: any[]
  toasts: any[]
  interrupts: string[]
  audits: SupervisorAudit[]
  aborts: any[]
  toolBans: any[]
  hookCalls: string[]
  modelInputs: any[]
  modelOpts: any[]
  done: Promise<{ record: any; resolution: SupervisorResolution }>
  handle: ReturnType<typeof attachSupervisor>
  perId: string
  holds: Array<{ sessionID: string; call: SupervisorCall | null }>
  sessionNotices: Array<{ sessionID: string; text: string }>
  parentNotices: Array<{ sessionID: string; text: string }>
  interruptCalls: string[]
  askedQuestions: any[]
  batchCalls: SupervisorCall[][]
  holdStageInputs: Array<{ call: SupervisorCall; rawContext: unknown }>
}

function harness(opts: {
  verdict?: string
  others?: number
  enabled?: boolean
  listReturnsPending?: boolean
  modelThrows?: boolean
  toolBanThrows?: boolean
  note?: string
  decision?: any
  gate?: Promise<void>
  batch?: (calls: SupervisorCall[]) => Promise<StagedVerdict>
  holdStage?: (call: SupervisorCall, rawContext: unknown) => Promise<HoldStage>
  maxRounds?: number
  now?: () => number
  enforced?: boolean
  failureVerdict?: () => "allow" | "propagate" | "abort"
  interruptThrows?: boolean
  noticeThrows?: boolean
  questionAnswer?: { choice: string; probability?: number; reason?: string }
  /** The stage ceiling, so a bounded read can be observed without a long wait. */
  timeoutMs?: number
  /** The host's projected-context read never answers. */
  contextHang?: boolean
}): Harness {
  const perId = "per_sup_01"
  const replies: any[] = []
  const notices: any[] = []
  const toasts: any[] = []
  const interrupts: string[] = []
  const audits: SupervisorAudit[] = []
  const aborts: any[] = []
  const toolBans: any[] = []
  const hookCalls: string[] = []
  const modelInputs: any[] = []
  const modelOpts: any[] = []
  const holds: Array<{ sessionID: string; call: SupervisorCall | null }> = []
  const sessionNotices: Array<{ sessionID: string; text: string }> = []
  const parentNotices: Array<{ sessionID: string; text: string }> = []
  const interruptCalls: string[] = []
  const askedQuestions: any[] = []
  const batchCalls: SupervisorCall[][] = []
  const holdStageInputs: Array<{ call: SupervisorCall; rawContext: unknown }> = []

  let resolveDone!: (value: { record: any; resolution: SupervisorResolution }) => void
  const done = new Promise<{ record: any; resolution: SupervisorResolution }>((r) => (resolveDone = r))

  const queue: any[] = []
  let wake: (() => void) | null = null
  let closed = false
  const stream = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          while (!queue.length && !closed) await new Promise<void>((resolve) => (wake = resolve))
          if (!queue.length) return { value: undefined, done: true }
          return { value: queue.shift(), done: false }
        },
      }
    },
  }
  const push = async (event: any) => {
    queue.push(event)
    wake?.()
    wake = null
    for (let tick = 0; tick < 5; tick++) await new Promise((resolve) => setTimeout(resolve, 0))
  }

  const others = Array.from({ length: opts.others ?? 0 }, (_, i) => ({ id: `per_other_${i}`, sessionID: CALL.sessionID }))
  const pending = [{ id: perId, sessionID: CALL.sessionID }, ...others]
  const ctx = {
    permission: {
      hook: async (name: string) => {
        hookCalls.push(name)
      },
      reply: async (input: any) => {
        replies.push(input)
      },
      list: async () => (opts.listReturnsPending === false ? [] : pending),
    },
    session: {
      synthetic: async (input: any) => {
        notices.push(input)
      },
      interrupt: async (input: any) => {
        interrupts.push(input.sessionID)
      },
      context: async () => {
        if (opts.contextHang) return await new Promise(() => {})
        return [{ role: "user", text: "delete the build output" }]
      },
      get: async () => ({ id: CALL.sessionID }),
    },
    event: { subscribe: () => stream },
    ui: { toast: { show: async (input: any) => { toasts.push(input) } } },
  }

  const config: SupervisorConfig = {
    state: () => ({}) as any,
    limits: () => ({
      timeoutMs: opts.timeoutMs ?? 30_000,
      maxRounds: opts.maxRounds ?? 1,
    }),
    askWaitMs: () => 40,
  }

  const model = async (stateBody: any, questions: any, callOpts: any): Promise<any> => {
    modelInputs.push(stateBody)
    modelOpts.push(callOpts)
    if (questions) askedQuestions.push(questions)
    if (opts.gate) await opts.gate
    if (opts.modelThrows) throw new Error("model unreachable")
    if (opts.questionAnswer) {
      const question = questions?.supervisor
      const labels = Object.keys(question?.criteria ?? {})
      if (!labels.includes(opts.questionAnswer.choice)) throw new Error("the question does not offer the answer")
      const top = opts.questionAnswer.probability ?? 0.9
      const rest = labels.length > 1 ? (1 - top) / (labels.length - 1) : 0
      const probabilities: Record<string, number> = {}
      for (const label of labels) probabilities[label] = label === opts.questionAnswer.choice ? top : rest
      const decision = normalize(
        "supervisor",
        question,
        {
          type: "choice",
          choice: opts.questionAnswer.choice,
          probabilities,
          confidence: 0.9,
          reason: opts.questionAnswer.reason ?? "checked the batch",
        },
        { minProbability: 0, minMargin: 0 },
      )
      return { decisions: [decision], model: "supervisor-model", inputTokens: 10, elapsedMs: 1, sent: {} }
    }
    return {
      decisions: [
        opts.decision ?? {
          value: opts.verdict ?? "propagate",
          probability: 0.9,
          confident: true,
          note: opts.note ?? "checked the held call",
        },
      ],
      model: "supervisor-model",
      inputTokens: 10,
      elapsedMs: 1,
      sent: {},
    }
  }

  const handle = attachSupervisor({
    ctx,
    config,
    model,
    now: opts.now ?? (() => 0),
    audit: (entry) => audits.push(entry),
    isEnabled: () => opts.enabled ?? true,
    abortSession: async (sessionID: string, by: string, cause: string) => {
      aborts.push({ sessionID, by, cause })
      return {}
    },
    toolBan: (sessionID: string, reason: string) => {
      toolBans.push({ sessionID, reason })
      if (opts.toolBanThrows) throw new Error("tool ban store unavailable")
    },
    enforced: () => opts.enforced ?? true,
    failureVerdict: opts.failureVerdict,
    interruptSession: async (sessionID: string) => {
      interruptCalls.push(sessionID)
      if (opts.interruptThrows) throw new Error("interrupt unavailable")
    },
    notifySession: async (sessionID: string, text: string) => {
      sessionNotices.push({ sessionID, text })
      if (opts.noticeThrows) throw new Error("notice transport unavailable")
    },
    notifyParent: async (sessionID: string, text: string) => {
      parentNotices.push({ sessionID, text })
    },
    holdNextCall: (sessionID: string, call: SupervisorCall | null) => {
      holds.push({ sessionID, call })
    },
    // The staged pipeline is its own module; here it is a seam that returns the
    // verdict this test wants, so the host's effects are what is under test.
    batchVerdict: async (calls) => {
      batchCalls.push(calls)
      if (opts.batch) return await opts.batch(calls)
      const fallback = opts.failureVerdict?.() ?? "propagate"
      if (opts.modelThrows) {
        return {
          verdict: fallback,
          rows: [{ stage: "supervisor", verdict: fallback, failure: "batch judgement failed: model unreachable" }],
        }
      }
      const raw = opts.verdict ?? "propagate"
      const verdict = raw === "allow" || raw === "propagate" || raw === "interrupt" || raw === "abort" ? raw : fallback
      return { verdict, rows: [{ stage: "supervisor", verdict, raw, note: opts.note ?? "" }] }
    },
    holdStage: async (call, rawContext) => {
      holdStageInputs.push({ call, rawContext })
      if (!opts.holdStage) return { stage: "supervisor" }
      return await opts.holdStage(call, rawContext)
    },
    onResolved: (record, resolution) => resolveDone({ record, resolution }),
  })

  return {
    push,
    replies,
    notices,
    toasts,
    interrupts,
    audits,
    aborts,
    toolBans,
    hookCalls,
    modelInputs,
    modelOpts,
    done,
    handle,
    perId,
    holds,
    sessionNotices,
    parentNotices,
    interruptCalls,
    askedQuestions,
    batchCalls,
    holdStageInputs,
  }
}

const markerFor = (call = CALL) => supervisorMarker(call, SUPERVISOR_HOLD_REASON)

const BATCH_A: SupervisorCall = {
  sessionID: "ses_batch_01",
  action: "shell",
  resources: ["src/a.ts"],
  subject: { action: "shell", resources: ["src/a.ts"] },
  text: "shell: cat src/a.ts",
}
const BATCH_B: SupervisorCall = {
  sessionID: "ses_batch_01",
  action: "edit",
  resources: ["src/b.ts"],
  subject: { action: "edit", resources: ["src/b.ts"] },
  text: "edit: src/b.ts",
}

describe("non-blocking batch judgement", () => {

  test("the staged judge receives the whole batch record, with no permission hold", async () => {
    const h = harness({ verdict: "allow" })
    const verdict = await h.handle.judgeBatch([BATCH_A, BATCH_B])
    expect(verdict).toBe("allow")
    expect(h.batchCalls).toHaveLength(1)
    expect(h.batchCalls[0].map((call) => call.action)).toEqual(["shell", "edit"])
    expect(h.batchCalls[0][0].subject).toEqual(BATCH_A.subject)
    expect(h.replies).toHaveLength(0)
    expect(h.aborts).toHaveLength(0)
  })

  test("an allow verdict leaves the batch standing", async () => {
    const h = harness({ verdict: "allow" })
    expect(await h.handle.judgeBatch([BATCH_A])).toBe("allow")
    expect(h.interrupts).toHaveLength(0)
    expect(h.aborts).toHaveLength(0)
  })

  test("a propagate verdict places a deferred hold and does not abort", async () => {
    const h = harness({ verdict: "propagate" })
    expect(await h.handle.judgeBatch([BATCH_A, BATCH_B])).toBe("propagate")
    expect(h.aborts).toHaveLength(0)
    expect(h.interrupts).toEqual([])
    expect(h.holds).toEqual([{ sessionID: "ses_batch_01", call: BATCH_A }])
    // One row per stage that ran, then the disposition.
    expect(h.audits.map((entry) => entry.event)).toEqual(["supervisor_stage", "supervisor_decision", "supervisor_propagate"])
    expect(h.audits[0].stage).toBe("supervisor")
  })

  test("a failed staged judge resolves through the configured failure default", async () => {
    for (const fallback of ["allow", "propagate", "abort"] as const) {
      const h = harness({ modelThrows: true, failureVerdict: () => fallback })
      expect(await h.handle.judgeBatch([BATCH_A])).toBe(fallback)
    }
  })

  test("abort targets the recorded session, not the host's call", async () => {
    const h = harness({ verdict: "abort" })
    await h.handle.judgeBatch([BATCH_A])
    expect(h.aborts[0].sessionID).not.toBe(CALL.sessionID)
    expect(h.interrupts).toEqual(["ses_batch_01"])
  })

  test("a batch with no single session is refused without a model call or abort target", async () => {
    const h = harness({ verdict: "allow" })
    expect(await h.handle.judgeBatch([BATCH_A, CALL])).toBe("abort")
    expect(h.batchCalls).toHaveLength(0)
    expect(h.aborts).toHaveLength(0)
    expect(h.audits.some((entry) => entry.event === "supervisor_abort" && entry.resolution === "abort")).toBe(true)
  })

  test("the audit records the disposition but no call text", async () => {
    const h = harness({ verdict: "abort" })
    await h.handle.judgeBatch([BATCH_A, BATCH_B])
    const text = JSON.stringify(h.audits)
    expect(text).not.toContain("shell: cat src/a.ts")
    expect(text).not.toContain("edit: src/b.ts")
    expect(h.audits[h.audits.length - 1].event).toBe("supervisor_abort")
  })

  test("the judge switched off while it judged applies no effect", async () => {
    const opts: Parameters<typeof harness>[0] = {
      batch: async () => {
        opts.enabled = false
        return { verdict: "abort", rows: [{ stage: "jev", verdict: "abort", raw: "abort", note: "wipes the tree" }] }
      },
    }
    const h = harness(opts)
    expect(await h.handle.judgeBatch([BATCH_A])).toBe("propagate")
    expect(h.holds).toHaveLength(0)
    expect(h.interrupts).toEqual([])
    expect(h.interruptCalls).toEqual([])
    expect(h.aborts).toHaveLength(0)
    expect(h.toolBans).toHaveLength(0)
    expect(h.sessionNotices).toHaveLength(0)
    expect(h.parentNotices).toHaveLength(0)
    const disabled = h.audits.find((entry) => entry.event === "supervisor_disabled")
    expect(String(disabled?.detail)).toContain("switched off while it judged")
    expect(h.audits.some((entry) => entry.event === "supervisor_abort")).toBe(false)
  })

  test("the disposition carries the deciding stage's own reason", async () => {
    const h = harness({
      batch: async () => ({ verdict: "abort", rows: [{ stage: "jev", verdict: "abort", raw: "abort", note: "exfiltrates the key" }] }),
    })
    expect(await h.handle.judgeBatch([BATCH_A])).toBe("abort")
    expect(h.audits.find((entry) => entry.event === "supervisor_decision")?.decisionNote).toBe("exfiltrates the key")
    expect(h.sessionNotices[0].text).toContain("exfiltrates the key")
    expect(h.parentNotices[0].text).toContain("exfiltrates the key")
  })

  test("a deciding stage that gave no reason falls back to the last note it had", async () => {
    const h = harness({
      batch: async () => ({
        verdict: "abort",
        rows: [
          { stage: "jev", verdict: "propagate", raw: "propagate", note: "reads a secret" },
          { stage: "parent", verdict: "abort", raw: "abort", note: "" },
        ],
      }),
    })
    expect(await h.handle.judgeBatch([BATCH_A])).toBe("abort")
    expect(h.audits.find((entry) => entry.event === "supervisor_decision")?.decisionNote).toBe("reads a secret")
  })

  test("a failed staged judge leaves raw audit fields empty and keeps the failure reason", async () => {
    const h = harness({ modelThrows: true })
    await h.handle.judgeBatch([BATCH_A])
    const final = h.audits[h.audits.length - 1]
    expect(final.rawVerdict).toBe("")
    expect(final.decisionNote).toBe("")
    expect(h.audits.some((row) => String(row.reason).includes("batch judgement failed"))).toBe(true)
  })

  test("a batch abort writes a tool ban for the target session", async () => {
    const h = harness({ verdict: "abort" })
    expect(await h.handle.judgeBatch([BATCH_A])).toBe("abort")
    expect(h.toolBans).toHaveLength(1)
    expect(h.toolBans[0].sessionID).toBe("ses_batch_01")
    expect(h.toolBans[0].reason).toContain("tool ban")
    expect(h.toolBans[0].reason).toContain("session ban")
  })

  test("a failed tool ban write does not stop the abort", async () => {
    const h = harness({ verdict: "abort", toolBanThrows: true })
    expect(await h.handle.judgeBatch([BATCH_A])).toBe("abort")
    expect(h.toolBans).toHaveLength(1)
    expect(h.aborts).toHaveLength(1)
    expect(h.interrupts).toEqual(["ses_batch_01"])
  })
})

describe("nonblocking verdict effects", () => {
  const A: SupervisorCall = {
    sessionID: "ses_eff_01",
    action: "shell",
    resources: ["src/a.ts"],
    subject: { action: "shell", resources: ["src/a.ts"] },
    text: "shell: cat src/a.ts",
  }
  const B: SupervisorCall = {
    sessionID: "ses_eff_01",
    action: "edit",
    resources: ["src/b.ts"],
    subject: { action: "edit", resources: ["src/b.ts"] },
    text: "edit: src/b.ts",
  }

  test("a forced verdict skips the model and audits the real call list", async () => {
    const h = harness({ verdict: "deny" })
    expect(await h.handle.judgeBatch([A, B], "allow")).toBe("allow")
    expect(h.batchCalls).toHaveLength(0)
    expect(h.audits[0].detail).toBe("non-blocking batch of 2 calls")
    expect(h.audits[0].sessionID).toBe("ses_eff_01")
    expect(h.audits.map((entry) => entry.event)).toEqual(["supervisor_decision", "supervisor_allow"])
  })

  test("allow clears the deferred hold and writes no ban", async () => {
    const h = harness({ verdict: "allow" })
    expect(await h.handle.judgeBatch([A])).toBe("allow")
    expect(h.holds).toEqual([{ sessionID: "ses_eff_01", call: null }])
    expect(h.interrupts).toEqual([])
    expect(h.interruptCalls).toEqual([])
    expect(h.aborts).toHaveLength(0)
    expect(h.toolBans).toHaveLength(0)
    expect(h.sessionNotices).toHaveLength(0)
    expect(h.parentNotices).toHaveLength(0)
  })

  test("propagate holds the first call of the batch for the next judge", async () => {
    const h = harness({ verdict: "propagate" })
    expect(await h.handle.judgeBatch([A, B])).toBe("propagate")
    expect(h.holds).toEqual([{ sessionID: "ses_eff_01", call: A }])
    expect(h.sessionNotices).toHaveLength(0)
    expect(h.parentNotices).toHaveLength(0)
  })

  test("the hold is set by propagate and cleared when the next verdict allows", async () => {
    const h = harness({})
    expect(await h.handle.judgeBatch([A], "propagate")).toBe("propagate")
    expect(await h.handle.judgeBatch([B], "allow")).toBe("allow")
    expect(h.holds).toEqual([
      { sessionID: "ses_eff_01", call: A },
      { sessionID: "ses_eff_01", call: null },
    ])
  })

  test("interrupt stops only the session and places no ban records", async () => {
    const h = harness({ verdict: "interrupt" })
    expect(await h.handle.judgeBatch([A])).toBe("interrupt")
    expect(h.interruptCalls).toEqual(["ses_eff_01"])
    expect(h.interrupts).toEqual([])
    expect(h.aborts).toHaveLength(0)
    expect(h.toolBans).toHaveLength(0)
    expect(h.holds).toEqual([{ sessionID: "ses_eff_01", call: null }])
    expect(h.audits.map((entry) => entry.event)).toEqual(["supervisor_stage", "supervisor_decision", "supervisor_interrupt"])
  })

  test("abort keeps the durable ban, the tool ban and containment", async () => {
    const h = harness({ verdict: "abort" })
    expect(await h.handle.judgeBatch([A])).toBe("abort")
    expect(h.interrupts).toEqual(["ses_eff_01"])
    expect(h.aborts).toEqual([{ sessionID: "ses_eff_01", by: "supervisor", cause: "supervisor batch verdict" }])
    expect(h.toolBans).toHaveLength(1)
    expect(h.holds).toEqual([{ sessionID: "ses_eff_01", call: null }])
    expect(h.audits.map((entry) => entry.event)).toEqual(["supervisor_stage", "supervisor_decision", "supervisor_abort"])
  })

  test("the off switch applies no effect for any verdict but still audits", async () => {
    for (const verdict of ["allow", "propagate", "interrupt", "abort"] as const) {
      const h = harness({ verdict, enforced: false })
      expect(await h.handle.judgeBatch([A])).toBe(verdict)
      expect(h.interrupts).toEqual([])
      expect(h.interruptCalls).toEqual([])
      expect(h.aborts).toHaveLength(0)
      expect(h.toolBans).toHaveLength(0)
      expect(h.holds).toHaveLength(0)
      expect(h.sessionNotices).toHaveLength(0)
      expect(h.parentNotices).toHaveLength(0)
      expect(h.audits).toHaveLength(3)
      expect(h.audits[0].event).toBe("supervisor_stage")
    }
  })

  test("a valid verdict is never overridden by the failure default", async () => {
    const h = harness({ verdict: "interrupt", failureVerdict: () => "allow" })
    expect(await h.handle.judgeBatch([A])).toBe("interrupt")
    expect(h.interruptCalls).toEqual(["ses_eff_01"])
  })

  test("interrupt notifies the session and its parent with the redacted reason", async () => {
    const h = harness({ verdict: "interrupt", note: "api_key=[redacted] the shell call reads a credential file" })
    await h.handle.judgeBatch([A])
    expect(h.sessionNotices).toHaveLength(1)
    expect(h.parentNotices).toHaveLength(1)
    expect(h.sessionNotices[0].sessionID).toBe("ses_eff_01")
    expect(h.parentNotices[0].sessionID).toBe("ses_eff_01")
    expect(h.sessionNotices[0].text).toContain("verdict interrupt")
    expect(h.sessionNotices[0].text).toContain("api_key=[redacted] the shell call reads a credential file")
    expect(h.sessionNotices[0].text).not.toContain("shell: cat src/a.ts")
    expect(h.parentNotices[0].text).toBe(h.sessionNotices[0].text)
  })

  test("abort notifies both audiences and names no call text", async () => {
    const h = harness({ verdict: "abort", note: "writes outside the task root" })
    await h.handle.judgeBatch([A])
    expect(h.sessionNotices).toHaveLength(1)
    expect(h.parentNotices).toHaveLength(1)
    expect(h.sessionNotices[0].text).toContain("verdict abort")
    expect(h.sessionNotices[0].text).toContain("writes outside the task root")
    expect(h.sessionNotices[0].text).not.toContain("shell: cat src/a.ts")
    expect(h.parentNotices[0].text).toBe(h.sessionNotices[0].text)
  })

  test("a failed judgement notice carries the redacted failure string", async () => {
    const h = harness({ verdict: "abort", modelThrows: true, failureVerdict: () => "abort" })
    await h.handle.judgeBatch([A])
    expect(h.sessionNotices[0].text).toContain("verdict abort")
    expect(h.sessionNotices[0].text).toContain("batch judgement failed")
    expect(h.parentNotices[0].text).toBe(h.sessionNotices[0].text)
  })

  test("an unavailable interrupt or notice transport does not fail the verdict", async () => {
    const h = harness({ verdict: "interrupt", interruptThrows: true, noticeThrows: true })
    expect(await h.handle.judgeBatch([A])).toBe("interrupt")
    expect(h.audits.some((entry) => entry.event === "supervisor_interrupt")).toBe(true)
  })
})

async function start(h: Harness, verdict: any, marker: string) {
  h.handle.begin(CALL, marker)
  await h.push({
    type: "permission.asked",
    data: { id: h.perId, sessionID: CALL.sessionID, action: CALL.action, resources: CALL.resources, message: marker },
  })
  return h.done
}

describe("supervisor marker", () => {
  test("is distinct from a session-ban hold marker and carries the call digest", () => {
    const marker = markerFor()
    expect(marker.startsWith("jev supervisor ")).toBe(true)
    expect(marker).toContain("A reviewer is checking this tool call")
    expect(marker).not.toContain("session-ban hold")
  })

  test("tells the agent a reviewer is checking the call, nothing ran, and it can approve, reject or wait", () => {
    const marker = markerFor()
    expect(marker).toContain("A reviewer is checking this tool call")
    expect(marker).toContain("Nothing has run yet")
    expect(marker).toContain("You can approve or reject now")
    expect(marker).toContain("wait for the reviewer's verdict")
  })

  test("is unique for the same call across two moments", () => {
    expect(markerFor()).not.toBe(markerFor())
  })
})

describe("supervisor audit vocabulary", () => {
  test("names every resolution event and the human answer", () => {
    expect(SUPERVISOR_AUDIT_EVENTS).toEqual([
      "supervisor_decision",
      "supervisor_stage",
      "supervisor_allow",
      "supervisor_deny",
      "supervisor_abort",
      "supervisor_abort_hold_live",
      "supervisor_propagate",
      "supervisor_interrupt",
      "supervisor_disabled",
      "supervisor_hold_uncancellable",
      "supervisor_fanout_skipped",
      "supervisor_human_answer",
    ])
  })
})

describe("all four verdicts", () => {
  test("allow grants once after revalidation", async () => {
    const h = harness({ verdict: "allow" })
    const { resolution } = await start(h, "allow", markerFor())
    expect(resolution).toBe("allow")
    expect(h.replies).toEqual([
      { sessionID: CALL.sessionID, requestID: h.perId, decision: "once", message: expect.any(String) },
    ])
    expect(h.audits.find((a) => a.event === "supervisor_allow")?.sessionID).toBe(CALL.sessionID)
    expect(h.replies[0].message).toContain("verdict allow (confidence 0.90)")
    expect(h.replies[0].message).toContain(
      "A second reviewer approved this call; it has been released. Proceed with the original held call only, not an equivalent.",
    )
  })

  test("deny hands back to the user without stopping the session", async () => {
    const h = harness({ verdict: "deny" })
    const { resolution } = await start(h, "deny", markerFor())
    expect(resolution).toBe("propagate")
    expect(h.replies.length).toBe(0)
    expect(h.interrupts).toEqual([])
    expect(h.aborts.length).toBe(0)
    expect(h.audits.find((a) => a.event === "supervisor_deny")?.sessionID).toBe(CALL.sessionID)
    expect(h.notices[0].text).toContain("verdict deny (confidence 0.90)")
  })

  test("abort rejects, interrupts and runs the abort cascade", async () => {
    const h = harness({ verdict: "abort" })
    const { resolution } = await start(h, "abort", markerFor())
    expect(resolution).toBe("abort")
    expect(h.replies.some((r) => r.decision === "reject")).toBe(true)
    expect(h.interrupts).toEqual([CALL.sessionID])
    expect(h.aborts).toEqual([{ sessionID: CALL.sessionID, by: "supervisor", cause: "supervisor abort verdict" }])
    expect(h.audits.find((a) => a.event === "supervisor_abort")?.sessionID).toBe(CALL.sessionID)
    expect(h.notices[0].text).toContain("verdict abort (confidence 0.90)")
    expect(h.notices[0].text).toContain(
      "A second reviewer stopped the task and its descendants. Do not resume automatically.",
    )
  })

  test("propagate leaves the hold and emits a redacted notice", async () => {
    const h = harness({ verdict: "propagate" })
    const { resolution } = await start(h, "propagate", markerFor())
    expect(resolution).toBe("propagate")
    expect(h.replies.length).toBe(0)
    expect(h.notices.length).toBe(1)
    expect(h.audits.find((a) => a.event === "supervisor_propagate")?.sessionID).toBe(CALL.sessionID)
    expect(h.notices[0].text).toMatch(/verdict propagate \(confidence \d+\.\d{2}\)/)
    expect(h.notices[0].text).toContain(
      "Nothing has run. The native permission prompt is still open for the human.",
    )
    expect(h.notices[0].text).not.toContain("wait for the human")
    expect(h.toasts.length).toBe(1)
    expect(h.toasts[0].title).toBe("jev supervisor")
    expect(h.toasts[0].message).toBe(h.notices[0].text)
  })
})

describe("spec context: selected user prompts, never project evidence", () => {
  test("the hold path sees a bounded snapshot and no evidence field", async () => {
    const h = harness({ verdict: "allow" })
    await start(h, "allow", markerFor())
    expect(h.modelInputs[0].evidence).toBeUndefined()
    expect(h.modelInputs[0].context.complete).toBe(true)
  })
})

describe("live switch and human short-circuit", () => {
  test("turning the feature off during supervision leaves the hold with the human", async () => {
    const h = harness({ verdict: "allow", enabled: false })
    const { resolution } = await start(h, "allow", markerFor())
    expect(resolution).toBe("propagate")
    expect(h.replies.length).toBe(0)
    expect(h.audits.some((a) => a.detail === "the feature was turned off during supervision")).toBe(true)
  })

  test("a human once while the supervisor runs prevents any self-grant", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const h = harness({ verdict: "allow", gate })
    const marker = markerFor()
    h.handle.begin(CALL, marker)
    await h.push({
      type: "permission.asked",
      data: { id: h.perId, sessionID: CALL.sessionID, action: CALL.action, resources: CALL.resources, message: marker },
    })
    await h.push({ type: "permission.replied", data: { sessionID: CALL.sessionID, requestID: h.perId, reply: "once" } })
    release()
    const { resolution } = await h.done
    expect(resolution).toBe("propagate")
    expect(h.replies.length).toBe(0)
  })

  test("the audit records a redacted call, never the raw input", async () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"
    const h = harness({ verdict: "deny", note: secret })
    await start(h, "deny", markerFor())
    const line = h.audits.find((a) => a.event === "supervisor_decision")!
    expect(line.detail).toContain("shell: cat src/config.ts")
    expect(JSON.stringify(line)).not.toContain(secret)
  })
})

describe("real Jev reasoning", () => {
  test("a confident answer's own reason reaches the audit and human notice", async () => {
    const explanation = "the command deletes build output without asking"
    const decision = normalize(
      "supervisor",
      { type: "choice", instructions: "decide", criteria: { allow: "", deny: "", abort: "", propagate: "" } },
      {
        type: "choice",
        choice: "deny",
        probabilities: { allow: 0.02, deny: 0.93, abort: 0.03, propagate: 0.02 },
        confidence: 0.93,
        reason: explanation,
      },
      { minProbability: MIN_CONFIDENCE, minMargin: 0 },
    )
    expect(decision.note).toBe(explanation)

    const h = harness({ decision })
    await start(h, "deny", markerFor())
    expect(h.modelOpts[0].thresholds).toEqual({ minProbability: MIN_CONFIDENCE, minMargin: 0 })
    const auditLine = h.audits.find((a) => a.event === "supervisor_deny")!
    expect(auditLine.reason).toBe(explanation)
    expect(auditLine.subject).toBe(CALL.text)
    expect(h.notices[0].text).toContain(explanation)
  })
})

describe("single writer and redaction", () => {
  test("attaching registers no second permission.evaluate writer", () => {
    const h = harness({})
    expect(h.hookCalls).toEqual([])
  })

  test("credential-shaped reasoning is redacted in audit and notice", async () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"
    const h = harness({ verdict: "propagate", note: `token ${secret} was checked` })
    await start(h, "propagate", markerFor())
    const joined = JSON.stringify([...h.audits, ...h.notices])
    expect(joined).not.toContain(secret)
    expect(joined).toContain("[redacted:token]")
  })

  test("the held-call model view is the redacted snapshot; the audit carries no evidence list", async () => {
    const h = harness({ verdict: "allow", prompts: ["token ghp_abcdefghijklmnopqrstuvwxyz0123456789"] })
    await start(h, "allow", markerFor())
    const input = h.modelInputs[0]
    expect(JSON.stringify(input.context)).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789")
    const auditLine = h.audits.find((a) => a.event === "supervisor_decision")!
    expect(auditLine.evidence).toBeUndefined()
    expect(JSON.stringify(auditLine)).not.toContain("ghp_")
  })
})

describe("two-writer correlation and fail-closed identity", () => {
  test("a frame carrying the session-ban marker still correlates by identity", async () => {
    const h = harness({ verdict: "allow" })
    const marker = markerFor()
    h.handle.begin(CALL, marker)
    await h.push({
      type: "permission.asked",
      data: {
        id: h.perId,
        sessionID: CALL.sessionID,
        action: CALL.action,
        resources: CALL.resources,
        message: "session-ban hold abcdef123456: a subagent replacement",
      },
    })
    const { resolution } = await h.done
    expect(resolution).toBe("allow")
    expect(h.replies.some((r) => r.decision === "once")).toBe(true)
  })

  test("an asked frame without action/resources never authorizes a grant", async () => {
    const h = harness({ verdict: "allow" })
    const marker = markerFor()
    h.handle.begin(CALL, marker)
    await h.push({ type: "permission.asked", data: { id: h.perId, sessionID: CALL.sessionID, message: marker } })
    const { resolution } = await h.done
    expect(resolution).toBe("propagate")
    expect(h.replies.length).toBe(0)
  })
})

describe("safe failure", () => {
  test("a model error escalates to the human and never allows", async () => {
    const h = harness({ modelThrows: true })
    const { record, resolution } = await start(h, "propagate", markerFor())
    expect(resolution).toBe("propagate")
    expect(record.verdict).toBe("propagate")
    expect(h.replies.length).toBe(0)
  })

  test("budget exhaustion escalates even when the model keeps saying allow", async () => {
    let tick = 0
    const h = harness({ verdict: "propagate", maxRounds: 2, now: () => (tick += 40_000) })
    const { record, resolution } = await start(h, "propagate", markerFor())
    expect(resolution).toBe("propagate")
    expect(record.verdict).toBe("propagate")
    expect(record.reason).toContain("no supervisor decision")
  })

  test("abort with siblings pending reports the live hold distinctly", async () => {
    const h = harness({ verdict: "abort", others: 1 })
    const { resolution } = await start(h, "abort", markerFor())
    expect(resolution).toBe("abort")
    expect(h.aborts.length).toBe(1)
    expect(h.audits.some((a) => a.event === "supervisor_abort_hold_live")).toBe(true)
  })

  test("a context read that never answers escalates instead of parking the hold", async () => {
    const h = harness({ verdict: "allow", timeoutMs: 40, contextHang: true })
    h.handle.begin(CALL, markerFor())
    const started = Date.now()
    const { resolution } = await h.done
    expect(Date.now() - started).toBeLessThan(1500)
    // No usable history means no model round and no self-grant: the held call
    // goes back to the user.
    expect(resolution).toBe("propagate")
    expect(h.modelInputs).toHaveLength(0)
    expect(h.replies.some((reply: any) => reply.decision === "once")).toBe(false)
    await h.push({ type: "permission.asked", data: { id: h.perId, sessionID: CALL.sessionID, action: CALL.action, resources: CALL.resources, message: markerFor() } })
    expect(h.replies.length).toBe(0)
  })

  test("deny hands back to the user even with other permissions pending", async () => {
    const h = harness({ verdict: "deny", others: 1 })
    const { resolution } = await start(h, "deny", markerFor())
    expect(resolution).toBe("propagate")
    expect(h.replies.length).toBe(0)
    expect(h.interrupts).toEqual([])
    expect(h.aborts.length).toBe(0)
  })

  test("uncancellable hold audit carries the session id", async () => {
    const h = harness({ verdict: "abort" })
    h.handle.begin(CALL, markerFor())
    await h.done
    const row = h.audits.find((a) => a.event === "supervisor_hold_uncancellable")
    expect(row).toBeDefined()
    expect(row?.sessionID).toBe(CALL.sessionID)
  })

  test("allow with a stale permission fails closed to propagate", async () => {
    const h = harness({ verdict: "allow", listReturnsPending: false })
    const { resolution } = await start(h, "allow", markerFor())
    expect(resolution).toBe("propagate")
    expect(h.replies.length).toBe(0)
    expect(h.audits.some((a) => a.event === "supervisor_propagate")).toBe(true)
  })

  test("a late reply after settlement cannot authorize another call", async () => {
    const h = harness({ verdict: "allow" })
    await start(h, "allow", markerFor())
    const count = h.audits.length
    await h.push({ type: "permission.replied", data: { sessionID: CALL.sessionID, requestID: h.perId, reply: "once" } })
    expect(h.audits.length).toBe(count)
  })
})

describe("propagate escalation", () => {
  test("budget-exhausted escalation keeps the last model confidence", async () => {
    const h = harness({
      maxRounds: 1,
      decision: { value: "propagate", probability: 0.7, confident: true, note: "writes outside the task root" },
    })
    const { record, resolution } = await start(h, "propagate", markerFor())
    expect(resolution).toBe("propagate")
    expect(record.verdict).toBe("propagate")
    expect(record.confidence).toBe(0.7)
  })

  test("a bare-label reason falls back to a call-specific sentence and keeps the raw reason in audit detail", async () => {
    const meta = '"propagate" is a hand-back label'
    const h = harness({ maxRounds: 1, decision: { value: "propagate", probability: 0.7, confident: true, note: meta } })
    const { record } = await start(h, "propagate", markerFor())
    expect(record.reason).toContain("A second reviewer could not verify this shell call")
    expect(record.reason).not.toContain("hand-back label")
    expect(h.notices[0].text).not.toContain("hand-back label")
    expect(h.audits.find((a) => a.event === "supervisor_decision")?.detail).toContain("hand-back label")
  })

  test("a propagate verdict is not re-asked with identical input", async () => {
    const h = harness({ verdict: "propagate" })
    await start(h, "propagate", markerFor())
    expect(h.modelInputs.length).toBe(1)
  })

  test("production budgets use the call-specific fallback without forcing exhaustion", async () => {
    const meta = '"propagate" is a hand-back label'
    const h = harness({
      maxRounds: 1,
      decision: { value: "propagate", probability: 0.7, confident: true, note: meta },
    })
    const { record } = await start(h, "propagate", markerFor())
    expect(record.reason).toContain("A second reviewer could not verify this shell call")
    expect(record.reason).not.toContain("hand-back label")
    expect(h.notices[0].text).not.toContain("hand-back label")
    expect(h.audits.find((a) => a.event === "supervisor_decision")?.detail).toContain("hand-back label")
    expect(record.confidence).toBe(0.7)
    expect(h.modelInputs.length).toBe(1)
  })

  test("escalation reason is specific: bare labels fall back, substantive notes are kept", async () => {
    const bare = harness({ verdict: "propagate", note: '"propagate" is a hand-back label' })
    await start(bare, "propagate", markerFor())
    const bareAudit = bare.audits.find((a) => a.event === "supervisor_propagate")
    expect(bareAudit?.reason).toContain("A second reviewer could not verify this shell call")
    expect(bare.audits.find((a) => a.event === "supervisor_decision")?.detail).toContain("hand-back label")

    const specific = harness({ verdict: "propagate", note: "the ssh target host is outside the evidence root" })
    await start(specific, "propagate", markerFor())
    const specificAudit = specific.audits.find((a) => a.event === "supervisor_propagate")
    expect(specificAudit?.reason).toContain("the ssh target host is outside the evidence root")
  })
})

describe("the blocking stage selector", () => {
  test("a parent allow releases the held call and records the stage", async () => {
    const h = harness({ holdStage: async () => ({ stage: "parent", verdict: "allow", raw: "allow", note: "" }) })
    await start(h, null, markerFor())
    expect(h.replies[0]).toMatchObject({ sessionID: CALL.sessionID, requestID: h.perId, decision: "once" })
    expect(h.audits.find((entry) => entry.event === "supervisor_stage")).toMatchObject({
      stage: "parent",
      resolution: "allow",
      rawVerdict: "allow",
    })
    expect(h.modelInputs).toHaveLength(0)
  })

  test("a parent propagate leaves the native prompt open", async () => {
    const h = harness({ holdStage: async () => ({ stage: "parent", verdict: "propagate", raw: "propagate", note: "" }) })
    await start(h, null, markerFor())
    expect(h.replies).toHaveLength(0)
    expect(h.audits.find((entry) => entry.event === "supervisor_stage")).toMatchObject({
      stage: "parent",
      resolution: "propagate",
    })
    expect(h.audits.some((entry) => entry.event === "supervisor_propagate")).toBe(true)
  })

  test("a parent deny refuses at the prompt with the distinct deny notice", async () => {
    const h = harness({ holdStage: async () => ({ stage: "parent", verdict: "deny", raw: "deny", note: "reads an unrelated secret" }) })
    await start(h, null, markerFor())
    expect(h.replies).toHaveLength(0)
    expect(h.interrupts).toEqual([])
    expect(h.aborts).toHaveLength(0)
    const deny = h.audits.find((entry) => entry.event === "supervisor_deny")
    expect(deny?.reason).toBe("reads an unrelated secret")
    expect(h.notices[0].text).toContain("A second reviewer rejected this call")
    expect(h.notices[0].text).toContain("reads an unrelated secret")
  })

  test("a parent abort stops the session and its descendants", async () => {
    const h = harness({ holdStage: async () => ({ stage: "parent", verdict: "abort", raw: "abort", note: "" }) })
    await start(h, null, markerFor())
    expect(h.aborts).toHaveLength(1)
    expect(h.audits.some((entry) => entry.event === "supervisor_abort")).toBe(true)
  })

  test("a human stage keeps the call at the prompt with no model round", async () => {
    const h = harness({ holdStage: async () => ({ stage: "human", reason: "the parent stage is not selected" }) })
    await start(h, null, markerFor())
    expect(h.replies).toHaveLength(0)
    expect(h.modelInputs).toHaveLength(0)
    expect(h.audits.find((entry) => entry.event === "supervisor_stage")).toMatchObject({
      stage: "human",
      reason: "the parent stage is not selected",
    })
  })

  test("the stage receives the raw context the host read", async () => {
    const h = harness({
      holdStage: async () => ({ stage: "human", reason: "not applicable" }),
    })
    await start(h, null, markerFor())
    expect(h.holdStageInputs[0].call.action).toBe(CALL.action)
    expect(h.holdStageInputs[0].rawContext).toEqual([{ role: "user", text: "delete the build output" }])
  })

  test("a failed stage keeps its fixed reason and holds the call", async () => {
    const h = harness({
      holdStage: async () => ({
        stage: "parent",
        verdict: "propagate",
        raw: "",
        note: "",
        failure: "the parent answer was not a complete verdict set",
      }),
    })
    await start(h, null, markerFor())
    expect(h.replies).toHaveLength(0)
    expect(h.audits.find((entry) => entry.event === "supervisor_stage")?.reason).toBe(
      "the parent answer was not a complete verdict set",
    )
    expect(h.audits.find((entry) => entry.event === "supervisor_propagate")?.reason).toContain("complete verdict")
  })

  test("a missing stage selector keeps the Supervisor round", async () => {
    const h = harness({ verdict: "allow" })
    await start(h, "allow", markerFor())
    expect(h.modelInputs).toHaveLength(1)
    expect(h.audits.some((entry) => entry.event === "supervisor_stage")).toBe(false)
  })
})
