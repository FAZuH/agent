/**
 * The supervisor host, driven through a fake ctx. No host, no network, no
 * model, no filesystem: the model answer, evidence broker, clock and audit are
 * injected at the seams. Every resolution path is observed through the fake
 * permission surface, not through internals.
 *
 *   bun test plugins/watchdog/src/supervisor-host.test.ts
 */

import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createEvidenceBroker } from "./evidence.ts"
import { normalize } from "../../../lib/jev/jev.ts"
import { MIN_CONFIDENCE } from "./supervisor.ts"
import {
  SUPERVISOR_AUDIT_EVENTS,
  SUPERVISOR_HOLD_REASON,
  attachSupervisor,
  supervisorMarker,
  rawAdapter,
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
  broker?: any
  maxEvidence?: number
  maxRounds?: number
  now?: () => number
  enforced?: boolean
  failureVerdict?: () => "allow" | "propagate" | "abort"
  interruptThrows?: boolean
  noticeThrows?: boolean
  questionAnswer?: { choice: string; probability?: number; reason?: string }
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
      context: async () => [{ role: "user", text: "delete the build output" }],
      get: async () => ({ id: CALL.sessionID }),
    },
    event: { subscribe: () => stream },
    ui: { toast: { show: async (input: any) => { toasts.push(input) } } },
  }

  const config: SupervisorConfig = {
    state: () => ({}) as any,
    limits: () => ({
      timeoutMs: 30_000,
      maxRounds: opts.maxRounds ?? 3,
      maxEvidenceCalls: opts.maxEvidence ?? 0,
    }),
    evidenceRoot: () => "/repo",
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
    broker: opts.broker,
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
  }
}

const markerFor = (call = CALL) => supervisorMarker(call, SUPERVISOR_HOLD_REASON)

describe("non-blocking batch judgement", () => {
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

  test("one model call receives the whole batch, with no permission hold", async () => {
    const h = harness({ verdict: "allow" })
    const verdict = await h.handle.judgeBatch([BATCH_A, BATCH_B])
    expect(verdict).toBe("allow")
    expect(h.modelInputs).toHaveLength(1)
    expect(h.modelInputs[0].calls.map((c: any) => c.action)).toEqual(["shell", "edit"])
    expect(h.modelInputs[0].calls[0].subject).toEqual(BATCH_A.subject)
    expect(h.modelInputs[0].sessionID).toBe("ses_batch_01")
    expect(h.replies).toHaveLength(0)
    expect(h.aborts).toHaveLength(0)
  })

  test("the batch body carries the bounded call inputs the model judges", async () => {
    const h = harness({ verdict: "allow" })
    const withInput: SupervisorCall = {
      ...BATCH_A,
      subject: { action: "shell", resources: ["src/a.ts"], input: '{"cmd":"cat src/a.ts"}' },
      text: "shell: cat src/a.ts\ninput: {\"cmd\":\"cat src/a.ts\"}",
    }
    await h.handle.judgeBatch([withInput])
    expect(h.modelInputs[0].calls[0].subject.input).toBe('{"cmd":"cat src/a.ts"}')
    expect(h.modelInputs[0].calls[0].text).toContain("input:")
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
    expect(h.audits.map((entry) => entry.event)).toEqual(["supervisor_decision", "supervisor_propagate"])
  })

  test("a deny verdict resolves through the failure default, not an abort", async () => {
    const h = harness({ verdict: "deny" })
    expect(await h.handle.judgeBatch([BATCH_A])).toBe("propagate")
    expect(h.aborts).toHaveLength(0)
    expect(h.holds[0].call).toBe(BATCH_A)
  })

  test("an unknown, padded or absent verdict resolves through the failure default", async () => {
    for (const opts of [{ verdict: "ALLOW" }, { decision: null }, { modelThrows: true }]) {
      const h = harness(opts)
      expect(await h.handle.judgeBatch([BATCH_A])).toBe("propagate")
      expect(h.aborts).toHaveLength(0)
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
    expect(h.modelInputs).toHaveLength(0)
    expect(h.aborts).toHaveLength(0)
    expect(h.audits.some((entry) => entry.event === "supervisor_abort" && entry.resolution === "abort")).toBe(true)
  })

  test("the audit records the disposition but no call text", async () => {
    const h = harness({ verdict: "deny" })
    await h.handle.judgeBatch([BATCH_A, BATCH_B])
    const text = JSON.stringify(h.audits)
    expect(text).not.toContain("shell: cat src/a.ts")
    expect(text).not.toContain("edit: src/b.ts")
    expect(h.audits.map((entry) => entry.event)).toEqual(["supervisor_decision", "supervisor_propagate"])
  })

  test("every batch audit row carries the raw verdict and a redacted decision note", async () => {
    const h = harness({ verdict: "deny", note: "api_key=abcdef123456: rm -rf build output" })
    await h.handle.judgeBatch([BATCH_A])
    expect(h.audits).toHaveLength(2)
    for (const row of h.audits) {
      expect(row.rawVerdict).toBe("deny")
      expect(row.decisionNote).toBe("api_key=[redacted] rm -rf build output")
    }
  })

  test("a decision note longer than 400 characters is clipped", async () => {
    const h = harness({ verdict: "deny", note: "x".repeat(500) })
    await h.handle.judgeBatch([BATCH_A])
    for (const row of h.audits) expect(row.decisionNote).toHaveLength(400)
  })

  test("a failed model call leaves raw audit fields empty and keeps the failure reason", async () => {
    const h = harness({ modelThrows: true })
    await h.handle.judgeBatch([BATCH_A])
    for (const row of h.audits) {
      expect(row.rawVerdict).toBe("")
      expect(row.decisionNote).toBe("")
      expect(row.reason).toContain("batch judgement failed")
    }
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
    expect(h.modelInputs).toHaveLength(0)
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
    expect(h.audits.map((entry) => entry.event)).toEqual(["supervisor_decision", "supervisor_interrupt"])
  })

  test("abort keeps the durable ban, the tool ban and containment", async () => {
    const h = harness({ verdict: "abort" })
    expect(await h.handle.judgeBatch([A])).toBe("abort")
    expect(h.interrupts).toEqual(["ses_eff_01"])
    expect(h.aborts).toEqual([{ sessionID: "ses_eff_01", by: "supervisor", cause: "supervisor batch verdict" }])
    expect(h.toolBans).toHaveLength(1)
    expect(h.holds).toEqual([{ sessionID: "ses_eff_01", call: null }])
    expect(h.audits.map((entry) => entry.event)).toEqual(["supervisor_decision", "supervisor_abort"])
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
      expect(h.audits).toHaveLength(2)
      expect(h.audits[0].event).toBe("supervisor_decision")
    }
  })

  test("each configured failure default resolves a malformed answer", async () => {
    for (const fallback of ["allow", "propagate", "abort"] as const) {
      const h = harness({ verdict: "NOT_A_VERDICT", failureVerdict: () => fallback })
      expect(await h.handle.judgeBatch([A])).toBe(fallback)
    }
    const failed = harness({ modelThrows: true, failureVerdict: () => "abort" })
    expect(await failed.handle.judgeBatch([A])).toBe("abort")
  })

  test("a valid verdict is never overridden by the failure default", async () => {
    const h = harness({ verdict: "interrupt", failureVerdict: () => "allow" })
    expect(await h.handle.judgeBatch([A])).toBe("interrupt")
    expect(h.interruptCalls).toEqual(["ses_eff_01"])
  })

  test("the real batch question offers interrupt and a judge answer reaches the interrupt effect", async () => {
    const h = harness({ questionAnswer: { choice: "interrupt", reason: "the batch reads a credential file" } })
    expect(await h.handle.judgeBatch([A, B])).toBe("interrupt")
    expect(Object.keys(h.askedQuestions[0].supervisor.criteria).sort()).toEqual(["abort", "allow", "interrupt", "propagate"])
    expect(h.interruptCalls).toEqual(["ses_eff_01"])
    expect(h.interrupts).toEqual([])
    expect(h.aborts).toHaveLength(0)
    expect(h.toolBans).toHaveLength(0)
    expect(h.holds).toEqual([{ sessionID: "ses_eff_01", call: null }])
    expect(h.sessionNotices).toHaveLength(1)
    expect(h.parentNotices).toHaveLength(1)
    expect(h.sessionNotices[0].text).toContain("verdict interrupt")
    expect(h.sessionNotices[0].text).toContain("the batch reads a credential file")
    expect(h.parentNotices[0].text).toBe(h.sessionNotices[0].text)
  })

  test("a stale deny answer is no longer offered and resolves through the failure verdict", async () => {
    const stale = harness({ verdict: "deny", failureVerdict: () => "allow" })
    expect(await stale.handle.judgeBatch([A])).toBe("allow")
    expect(Object.keys(stale.askedQuestions[0].supervisor.criteria).sort()).toEqual(["abort", "allow", "interrupt", "propagate"])

    const staleDefault = harness({ verdict: "deny" })
    expect(await staleDefault.handle.judgeBatch([A])).toBe("propagate")
    expect(staleDefault.holds).toEqual([{ sessionID: "ses_eff_01", call: A }])
  })

  test("interrupt notifies the session and its parent with the redacted reason", async () => {
    const h = harness({ verdict: "interrupt", note: "api_key=abcdef123456: the shell call reads a credential file" })
    await h.handle.judgeBatch([A])
    expect(h.sessionNotices).toHaveLength(1)
    expect(h.parentNotices).toHaveLength(1)
    expect(h.sessionNotices[0].sessionID).toBe("ses_eff_01")
    expect(h.parentNotices[0].sessionID).toBe("ses_eff_01")
    expect(h.sessionNotices[0].text).toContain("verdict interrupt")
    expect(h.sessionNotices[0].text).toContain("api_key=[redacted] the shell call reads a credential file")
    expect(h.sessionNotices[0].text).not.toContain("abcdef123456")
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
      "supervisor_allow",
      "supervisor_deny",
      "supervisor_abort",
      "supervisor_abort_hold_live",
      "supervisor_propagate",
      "supervisor_interrupt",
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

describe("real evidence adapter", () => {
  test("reads a file under root and bounds it to the byte cap", async () => {
    const root = mkdtempSync(join(tmpdir(), "jev-sup-adapter-"))
    try {
      writeFileSync(join(root, "big.txt"), "x".repeat(250_000))
      const adapter = rawAdapter(root)
      const read = await adapter.readFile("big.txt")
      expect(read.length).toBe(200_000)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a symlink to a file outside root reads nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "jev-sup-adapter-"))
    let outside = ""
    try {
      outside = join(root, "..", `${root.split("/").pop()}-outside.txt`)
      writeFileSync(outside, "SUPERSECRET")
      symlinkSync(outside, join(root, "link.txt"))
      const broker = createEvidenceBroker(rawAdapter(root), { root })
      const result = await broker.readFile({ path: "link.txt" })
      expect(result.refs).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
      try {
        rmSync(outside, { force: true })
      } catch {}
    }
  })

  test("search and git-show evidence are wired and bounded by the call budget", async () => {
    const kinds: string[] = []
    const broker = {
      readFile: async () => ({ refs: [{ kind: "file", path: "src/config.ts", excerpt: "e", line: 1 }], redacted: false }),
      gitLog: async () => ({ refs: [{ kind: "git-log", path: "git log", excerpt: "e", rev: "abc123" }], redacted: false }),
      gitShow: async () => {
        kinds.push("git-show")
        return { refs: [{ kind: "git-show", path: "src/config.ts", excerpt: "e", rev: "abc123" }], redacted: false }
      },
      search: async () => {
        kinds.push("search")
        return { refs: [{ kind: "search", path: "src/config.ts", excerpt: "e", line: 2 }], redacted: false }
      },
    }
    const h = harness({ verdict: "allow", broker, maxEvidence: 6 })
    await start(h, "allow", markerFor())
    expect(kinds).toContain("git-show")
    expect(kinds).toContain("search")
    expect(h.audits.find((a) => a.event === "supervisor_decision")?.sessionID).toBe(CALL.sessionID)
    const refs = h.audits.find((a) => a.event === "supervisor_decision")!.evidence!
    expect(refs.map((r) => r.kind)).toContain("search")
    expect(refs.map((r) => r.kind)).toContain("git-show")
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

  test("the model receives bounded, redacted excerpts; the audit entry has none", async () => {
    const broker = createEvidenceBroker(
      {
        readFile: async () => `line one\nauthorization: Bearer abcdefghijklmnopqrstuvwxyz\nline three`,
        search: async () => [],
        gitShow: async () => "",
        gitLog: async () => [],
      },
      { root: "/repo" },
    )
    const h = harness({ verdict: "allow", broker, maxEvidence: 6 })
    await start(h, "allow", markerFor())
    const input = h.modelInputs[0]
    const excerpt = input.evidence.find((ref: any) => ref.kind === "file").excerpt
    expect(excerpt).toContain("Bearer [REDACTED]")
    expect(excerpt).not.toContain("abcdefghijklmnopqrstuvwxyz")
    const auditLine = h.audits.find((a) => a.event === "supervisor_decision")!
    expect(auditLine.evidence).toEqual([{ kind: "file", path: "src/config.ts" }])
    expect(JSON.stringify(auditLine)).not.toContain("Bearer")
  })

  test("evidence in audit is references only, never excerpts", async () => {
    const broker = {
      readFile: async () => ({ refs: [{ kind: "file", path: "src/a.ts", excerpt: "API_KEY=supersecret", line: 4 }], redacted: true }),
      gitLog: async () => ({ refs: [{ kind: "git-log", path: "git log", excerpt: "commit body", rev: "abc123" }], redacted: false }),
      search: async () => ({ refs: [], redacted: false }),
      gitShow: async () => ({ refs: [], redacted: false }),
    }
    const h = harness({ verdict: "allow", broker, maxEvidence: 6 })
    await start(h, "allow", markerFor())
    const decision = h.audits.find((a) => a.event === "supervisor_decision")!
    expect(decision.evidence).toEqual([
      { kind: "file", path: "src/a.ts", line: 4 },
      { kind: "git-log", path: "git log", rev: "abc123" },
    ])
    expect(JSON.stringify(decision)).not.toContain("supersecret")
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
    const h = harness({ verdict: "propagate", maxRounds: 2, now: () => (tick += 20_000) })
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
    const h = harness({ verdict: "propagate", maxEvidence: 6 })
    await start(h, "propagate", markerFor())
    expect(h.modelInputs.length).toBe(1)
  })

  test("production budgets use the call-specific fallback without forcing exhaustion", async () => {
    const meta = '"propagate" is a hand-back label'
    const h = harness({
      maxRounds: 3,
      maxEvidence: 6,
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
