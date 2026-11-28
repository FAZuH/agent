/**
 * Pure non-blocking batch decisions: mode resolution, per-session queue,
 * flush triggers and four-verdict normalization. No ctx, no timer,
 * no model.
 *
 *   bun test plugins/watchdog/src/supervisor-batch.test.ts
 */

import { describe, expect, test } from "bun:test"
import {
  batchTargetSession,
  createBatchQueue,
  createBatchRunner,
  normalizeBatchVerdict,
  resolveSupervisorMode,
  type SupervisorCall,
} from "./supervisor-batch.ts"

const call = (sessionID: string, action: string): SupervisorCall => ({
  sessionID,
  action,
  resources: [`src/${action}.ts`],
  subject: { action, resources: [`src/${action}.ts`] },
  text: `${action}: src/${action}.ts`,
})

describe("supervisor mode resolution", () => {
  test("keeps the Jev-first path when the judge route does not arm the supervisor", () => {
    expect(resolveSupervisorMode({ mode: "blocking", active: false })).toBe("default")
  })

  test("selects the blocking supervisor when the route arms it in blocking mode", () => {
    expect(resolveSupervisorMode({ mode: "blocking", active: true })).toBe("blocking")
  })

  test("keeps the Jev-first path when the Jev stage is also selected", () => {
    expect(resolveSupervisorMode({ mode: "blocking", active: true, jevSelected: true })).toBe("default")
    expect(resolveSupervisorMode({ mode: "nonblocking", active: true, jevSelected: true })).toBe("nonBlocking")
  })

  test("selects the nonblocking supervisor when the route arms it in nonblocking mode", () => {
    expect(resolveSupervisorMode({ mode: "nonblocking", active: true })).toBe("nonBlocking")
  })

  test("an inactive route keeps the Jev-first path whatever the mode says", () => {
    expect(resolveSupervisorMode({ mode: "nonblocking", active: false })).toBe("default")
  })
})

describe("per-session batch queue", () => {
  test("returns a batch at the cap and clears it so the next window starts empty", () => {
    const queue = createBatchQueue(3)
    expect(queue.record(call("ses_a", "shell"))).toBeNull()
    expect(queue.record(call("ses_a", "edit"))).toBeNull()
    const full = queue.record(call("ses_a", "read"))
    expect(full?.sessionID).toBe("ses_a")
    expect(full?.calls.map((c) => c.action)).toEqual(["shell", "edit", "read"])
    expect(queue.size("ses_a")).toBe(0)
    expect(queue.drain("ses_a")).toBeNull()
  })

  test("keeps sessions separate and lists only sessions with pending calls", () => {
    const queue = createBatchQueue(5)
    queue.record(call("ses_a", "shell"))
    queue.record(call("ses_b", "edit"))
    expect(queue.sessions().sort()).toEqual(["ses_a", "ses_b"])
    expect(queue.drain("ses_a")?.calls.map((c) => c.action)).toEqual(["shell"])
    expect(queue.sessions()).toEqual(["ses_b"])
    expect(queue.size("ses_b")).toBe(1)
  })
})

describe("batch session targeting", () => {
  test("uses the session that produced the calls", () => {
    expect(batchTargetSession([call("ses_batch_1", "shell"), call("ses_batch_1", "edit")])).toBe("ses_batch_1")
  })

  test("refuses an empty or mixed-session batch", () => {
    expect(batchTargetSession([])).toBeNull()
    expect(batchTargetSession([call("ses_a", "shell"), call("ses_b", "edit")])).toBeNull()
  })
})

describe("four-verdict batch normalization", () => {
  const failureDefaults = ["propagate", "allow", "abort"] as const

  test("each recognized lowercase verdict keeps its own meaning", () => {
    expect(normalizeBatchVerdict("allow")).toBe("allow")
    expect(normalizeBatchVerdict("propagate")).toBe("propagate")
    expect(normalizeBatchVerdict("interrupt")).toBe("interrupt")
    expect(normalizeBatchVerdict("abort")).toBe("abort")
  })

  test("the failure default never overrides a recognized verdict", () => {
    for (const fallback of failureDefaults) {
      expect(normalizeBatchVerdict("allow", fallback)).toBe("allow")
      expect(normalizeBatchVerdict("propagate", fallback)).toBe("propagate")
      expect(normalizeBatchVerdict("interrupt", fallback)).toBe("interrupt")
      expect(normalizeBatchVerdict("abort", fallback)).toBe("abort")
    }
  })

  test("failed, malformed, unknown, wrong-case and padded answers propagate by default", () => {
    const unrecognized: unknown[] = [
      undefined,
      null,
      "",
      "deny",
      "ALLOW",
      "Allow",
      "Interrupt",
      " allow",
      "allow ",
      "allow\n",
      42,
      true,
      { value: "allow" },
      ["allow"],
    ]
    for (const raw of unrecognized) {
      expect(normalizeBatchVerdict(raw)).toBe("propagate")
    }
  })

  test("a failure default of allow weakens fail-closed for unrecognized answers only", () => {
    expect(normalizeBatchVerdict(undefined, "allow")).toBe("allow")
    expect(normalizeBatchVerdict("deny", "allow")).toBe("allow")
    expect(normalizeBatchVerdict("ALLOW", "allow")).toBe("allow")
    expect(normalizeBatchVerdict("interrupt", "allow")).toBe("interrupt")
  })

  test("a failure default of abort keeps unrecognized answers containing", () => {
    expect(normalizeBatchVerdict(undefined, "abort")).toBe("abort")
    expect(normalizeBatchVerdict("garbage", "abort")).toBe("abort")
    expect(normalizeBatchVerdict("PROPAGATE", "abort")).toBe("abort")
  })

  test("an unsupported failure default falls back to propagate", () => {
    expect(normalizeBatchVerdict("deny", "interrupt" as never)).toBe("propagate")
    expect(normalizeBatchVerdict(null, "bogus" as never)).toBe("propagate")
  })
})

describe("batch flush triggers", () => {
  const harness = () => {
    const flushes: Array<{ sessionID: string; calls: SupervisorCall[] }> = []
    const timers: Array<{ sessionID: string; ms: number; fire: () => void; cancelled: boolean }> = []
    const runner = createBatchRunner({
      batchMs: 1000,
      batchMax: 3,
      onFlush: (batch) => flushes.push(batch),
      schedule: (sessionID, ms, fire) => {
        const timer = { sessionID, ms, fire, cancelled: false }
        timers.push(timer)
        return () => {
          timer.cancelled = true
        }
      },
    })
    return { flushes, timers, runner }
  }

  test("opens one window on the first call and does not restart it", () => {
    const { timers, runner } = harness()
    runner.record(call("ses_a", "shell"))
    runner.record(call("ses_a", "edit"))
    expect(timers).toHaveLength(1)
    expect(timers[0].sessionID).toBe("ses_a")
    expect(timers[0].ms).toBe(1000)
  })

  test("the timer flushes the whole window, and the next call opens a new one", () => {
    const { flushes, timers, runner } = harness()
    runner.record(call("ses_a", "shell"))
    runner.record(call("ses_a", "edit"))
    timers[0].fire()
    expect(flushes[0].calls.map((c) => c.action)).toEqual(["shell", "edit"])
    runner.record(call("ses_a", "read"))
    expect(timers).toHaveLength(2)
    timers[1].fire()
    expect(flushes[1].calls.map((c) => c.action)).toEqual(["read"])
  })

  test("the cap flushes early and cancels that session's window", () => {
    const { flushes, timers, runner } = harness()
    runner.record(call("ses_a", "shell"))
    runner.record(call("ses_a", "edit"))
    runner.record(call("ses_a", "read"))
    expect(flushes).toHaveLength(1)
    expect(flushes[0].calls).toHaveLength(3)
    expect(timers[0].cancelled).toBe(true)
    timers[0].fire()
    expect(flushes).toHaveLength(1)
  })

  test("sessions flush independently", () => {
    const { flushes, timers, runner } = harness()
    runner.record(call("ses_a", "shell"))
    runner.record(call("ses_b", "edit"))
    timers[0].fire()
    expect(flushes).toHaveLength(1)
    expect(flushes[0].sessionID).toBe("ses_a")
    timers[1].fire()
    expect(flushes[1].sessionID).toBe("ses_b")
  })

  test("session end drains pending calls and cancels the window", () => {
    const { flushes, timers, runner } = harness()
    runner.record(call("ses_a", "shell"))
    runner.record(call("ses_a", "edit"))
    runner.endSession("ses_a")
    expect(flushes[0].calls.map((c) => c.action)).toEqual(["shell", "edit"])
    expect(timers[0].cancelled).toBe(true)
    runner.endSession("ses_a")
    expect(flushes).toHaveLength(1)
  })

  test("close drains pending calls through one judgement and no timer can flush twice", () => {
    const { flushes, timers, runner } = harness()
    runner.record(call("ses_a", "shell"))
    runner.record(call("ses_b", "edit"))
    runner.close()
    expect(flushes.map((batch) => batch.sessionID).sort()).toEqual(["ses_a", "ses_b"])
    expect(timers.map((timer) => timer.cancelled)).toEqual([true, true])
    timers[0].fire()
    timers[1].fire()
    runner.endSession("ses_a")
    expect(flushes).toHaveLength(2)
  })
})
