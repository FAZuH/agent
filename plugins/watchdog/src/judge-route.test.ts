/**
 * One judge route: the single decision both hooks consult (#18 unification).
 *
 *   bun test plugins/watchdog/src/judge-route.test.ts
 */

import { describe, expect, test } from "bun:test"
import { judgeEngine, type JudgeRouteInput } from "./judge-route.ts"

const base: JudgeRouteInput = {
  mode: "blocking",
  judgeJev: false,
  judgeParent: false,
  judgeSupervisor: false,
  chainPassed: false,
  supervisorConfigured: false,
}

describe("engine selection", () => {
  test("no stage selected judges nothing", () => {
    expect(judgeEngine(base)).toBe("none")
  })

  test("a selected stage with no usable engine judges nothing", () => {
    expect(judgeEngine({ ...base, judgeSupervisor: true })).toBe("none")
  })

  test("blocking with a passed chain gate runs the staged chain", () => {
    expect(judgeEngine({ ...base, judgeJev: true, chainPassed: true })).toBe("chain")
  })

  test("the chain runs with no review stage selected, because Human is inherent", () => {
    expect(judgeEngine({ ...base, chainPassed: true })).toBe("chain")
  })

  test("blocking with no chain gate falls back to the batched supervisor", () => {
    expect(judgeEngine({ ...base, judgeSupervisor: true, supervisorConfigured: true })).toBe("batch")
  })

  test("nonblocking with a supervisor runs the batch engine", () => {
    expect(judgeEngine({ ...base, mode: "nonblocking", judgeSupervisor: true, supervisorConfigured: true })).toBe("batch")
  })

  test("nonblocking never falls back to the held chain", () => {
    const engine = judgeEngine({ ...base, mode: "nonblocking", judgeJev: true, chainPassed: true })
    expect(engine).toBe("batch")
    expect(engine).not.toBe("chain")
  })

  test("any selected stage arms the nonblocking batch engine", () => {
    for (const flags of [{ judgeJev: true }, { judgeParent: true }, { judgeSupervisor: true }]) {
      expect(judgeEngine({ ...base, mode: "nonblocking", ...flags })).toBe("batch")
    }
  })

  test("a selected stage with no configured model still arms it, so the stage fails closed", () => {
    expect(judgeEngine({ ...base, mode: "nonblocking", judgeSupervisor: true })).toBe("batch")
  })

  test("the blocking batch engine arms on the Parent stage alone", () => {
    expect(judgeEngine({ ...base, judgeParent: true })).toBe("batch")
  })

  test("the blocking batch engine runs Jev, Parent and Supervisor together", () => {
    const input = { ...base, judgeJev: true, judgeParent: true, judgeSupervisor: true, supervisorConfigured: true }
    expect(judgeEngine(input)).toBe("batch")
  })

  test("a blocking Parent-only route needs no supervisor model", () => {
    expect(judgeEngine({ ...base, judgeParent: true, supervisorConfigured: false })).toBe("batch")
  })
})
