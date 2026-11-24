/**
 * The deferred nonblocking hold store: one redacted record per session, read
 * from disk on every call so a restart changes nothing, and independent of the
 * Watchdog switch.
 *
 *   bun test plugins/watchdog/src/deferred-holds.test.ts
 */

import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const scratch = mkdtempSync(join(tmpdir(), "jev-deferred-holds-"))
process.env.OPENCODE_JEV_DEFERRED_HOLD_DIR = scratch
process.env.JEV_STATE_HOME = join(scratch, "state")

const { setHold, isHeld, heldCall, deferredHoldPath } = await import("./deferred-holds.ts")
const state = await import("../../../lib/jev/state.ts")

afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const call = (sessionID: string, action: string, resources: string[]): Parameters<typeof setHold>[1] => ({
  sessionID,
  action,
  resources,
  subject: { action, resources, input: '{"secret":"not-stored"}' },
  text: `${action}: ${resources.join(" | ")}\ninput: {"secret":"not-stored"}`,
})

test("stores one hold per session and hands the call back in the judge's shape", () => {
  setHold("ses_hold_a", call("ses_hold_a", "shell", ["src/a.ts", "src/b.ts"]))
  expect(isHeld("ses_hold_a")).toBe(true)
  const held = heldCall("ses_hold_a")
  expect(held?.sessionID).toBe("ses_hold_a")
  expect(held?.action).toBe("shell")
  expect(held?.resources).toEqual(["src/a.ts", "src/b.ts"])
  expect(held?.subject).toEqual({ action: "shell", resources: ["src/a.ts", "src/b.ts"] })
  expect(held?.text).toBe("shell: src/a.ts | src/b.ts")
})

test("the record is the call's identity only: no arguments, prompt or call text", () => {
  setHold("ses_hold_redacted", call("ses_hold_redacted", "edit", ["src/x.ts"]))
  const rows = JSON.parse(readFileSync(deferredHoldPath(), "utf8")) as Array<Record<string, unknown>>
  const row = rows.find((entry) => entry.sessionID === "ses_hold_redacted")
  expect(row).toBeDefined()
  expect(Object.keys(row!).sort()).toEqual(["action", "at", "resources", "sessionID"])
  expect(JSON.stringify(row)).not.toContain("not-stored")
  expect(JSON.stringify(row)).not.toContain("input")
})

test("null clears the hold, and sessions hold independently", () => {
  setHold("ses_clear_one", call("ses_clear_one", "shell", ["src/a.ts"]))
  setHold("ses_clear_two", call("ses_clear_two", "edit", ["src/b.ts"]))
  setHold("ses_clear_one", null)
  expect(isHeld("ses_clear_one")).toBe(false)
  expect(heldCall("ses_clear_one")).toBeNull()
  expect(isHeld("ses_clear_two")).toBe(true)
  setHold("ses_clear_two", null)
})

test("a missing or corrupt store reads as no hold and never throws", () => {
  rmSync(deferredHoldPath(), { force: true })
  expect(isHeld("ses_absent")).toBe(false)
  writeFileSync(deferredHoldPath(), "{ not json", "utf8")
  expect(isHeld("ses_absent")).toBe(false)
  // A later write replaces the corrupt file with a readable record.
  setHold("ses_after_corrupt", call("ses_after_corrupt", "shell", ["src/a.ts"]))
  expect(isHeld("ses_after_corrupt")).toBe(true)
})

test("the Watchdog switch being off does not delete or hide a hold", () => {
  const base = state.loadState()
  try {
    state.saveState({ watchdog: { ...base.watchdog, on: false } })
    setHold("ses_switch_off", call("ses_switch_off", "shell", ["src/a.ts"]))
    expect(state.loadState().watchdog.on).toBe(false)
    expect(isHeld("ses_switch_off")).toBe(true)
    setHold("ses_switch_off", null)
  } finally {
    state.saveState({ watchdog: base.watchdog })
  }
})
