/** Source-level guard for the GUI view/controller wiring that unit mocks hide.
 *  Both assertions fail against the pre-fix gui.tsx (blank-panel bugs). */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const src = readFileSync(new URL("./gui.tsx", import.meta.url), "utf8")

describe("Jev Desktop panel first render", () => {
  test("initial view state declares every field read with .length or <For each>", () => {
    // state().tool bans.length and <For each={state().tool bans}> must not hit undefined.
    expect(src).toMatch(/toolBans:\s*\[\]\s*as\s*ToolBanInfo\[\]/)
    for (const field of ["rows", "approvals", "toolBans"]) {
      expect(src, `initial state must declare ${field}`).toMatch(new RegExp(`${field}:\\s*\\[\\]`))
    }
  })
  test("RPC wrapper forwards listTool bans/stopSession/liftTool ban/liftTool banAndResume to the shared contract", () => {
    for (const m of ["listToolBans", "stopSession", "liftToolBan", "liftToolBanAndResume"]) {
      expect(src, `wrapper must forward ${m}`).toMatch(new RegExp(`${m}:\\s*\\(input\\)\\s*=>\\s*rpc\\.${m}\\(input\\)`))
    }
    expect(src, "Contract must be the shared jev one").toContain('from "../../../lib/jev/rpc.ts"')
  })
  test("the RPC wrapper forwards the abort-operation read and the session-ban lift", () => {
    for (const m of ["abortOperations", "releaseOperation"]) {
      expect(src, `wrapper must forward ${m}`).toMatch(new RegExp(`${m}:\\s*\\(input\\)\\s*=>\\s*rpc\\.${m}\\(input\\)`))
    }
  })
  test("the initial view state declares the session-ban coverage fields", () => {
    expect(src).toMatch(/operations:\s*\[\]\s*as\s*AbortOperationInfo\[\]/)
    expect(src).toMatch(/operationsReadable:\s*true/)
    expect(src).toMatch(/operationsReason:\s*undefined as string \| undefined/)
  })
  test("the blocked tab renders both ban kinds and both lift paths", () => {
    expect(src).toContain("Session bans (abort operations)")
    expect(src).toContain("Session ban (abort operation) ·")
    expect(src).toContain("Lift session ban")
    expect(src).toContain("controller.liftSessionBan(operation.id)")
    expect(src).toContain("Tool ban ·")
    expect(src).toContain("Lift tool ban")
    expect(src).toContain("Lift tool ban & resume")
    expect(src).toContain("Coverage comes from abort operations, not the raw session-ban store")
    expect(src).toMatch(/const activeSessionBans = \(\) => state\(\)\.operations\.filter\(\(operation\) => typeof operation\.released !== "number"\)/)
  })
})
