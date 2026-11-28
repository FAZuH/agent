/**
 * The deferred nonblocking hold: one per session, on disk so a restart does not
 * lift it.
 *
 * A nonblocking `propagate` lands on the session's next tool call. That call is
 * refused, and the next judge judges the call the hold was placed on, not the
 * refused one. The record is the call's identity only — session, action,
 * resources and the write time — never its arguments, prompt or text.
 *
 * The store never reads `watchdog.on`: the switch gates enforcement, not the
 * record. A hold survives the switch going off and is read again unchanged when
 * it goes on. Only a settled verdict clears one, through `setHold(sessionID, null)`.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { chainStateHome } from "./chain.ts"
import type { SupervisorCall } from "./supervisor-call.ts"

/** Test and milestone override. Takes precedence over the host state root. */
export const DEFERRED_HOLD_DIR_ENV = "OPENCODE_JEV_DEFERRED_HOLD_DIR"

/** The redacted record. The call's identity, never its arguments or text. */
export interface DeferredHold {
  sessionID: string
  action: string
  resources: string[]
  /** Epoch ms of the write. */
  at: number
}

export function deferredHoldDir(): string {
  const override = process.env[DEFERRED_HOLD_DIR_ENV]
  return override || join(chainStateHome(), "deferred-holds")
}

export function deferredHoldPath(): string {
  return join(deferredHoldDir(), "holds.json")
}

/** Set one session's hold, or clear it with `null`. */
export function setHold(sessionID: string, call: SupervisorCall | null): void {
  const id = String(sessionID ?? "")
  if (!id) return
  const rows = readHolds().filter((row) => row.sessionID !== id)
  if (call) {
    rows.push({
      sessionID: id,
      action: String(call.action ?? ""),
      resources: (Array.isArray(call.resources) ? call.resources : []).map(String),
      at: Date.now(),
    })
  }
  writeHolds(rows)
}

export function isHeld(sessionID: string): boolean {
  return heldRecord(sessionID) !== null
}

/**
 * The call the hold was placed on, in the shape the batch judge takes. The
 * `input` and other argument detail were never stored, so the judge sees the
 * redacted call: its action, resources and the same one-line text the log uses.
 */
export function heldCall(sessionID: string): SupervisorCall | null {
  const row = heldRecord(sessionID)
  if (!row) return null
  return {
    sessionID: row.sessionID,
    action: row.action,
    resources: [...row.resources],
    subject: { action: row.action, resources: [...row.resources] },
    text: `${row.action}: ${row.resources.join(" | ")}`,
  }
}

function heldRecord(sessionID: string): DeferredHold | null {
  const id = String(sessionID ?? "")
  if (!id) return null
  return readHolds().find((row) => row.sessionID === id) ?? null
}

/**
 * A missing store is no hold. An unreadable one is treated the same way, like
 * the tool-ban store: the file is a recovery aid, not a tamper boundary, and a
 * refusal that cannot name its call would leave the session with no verdict.
 */
function readHolds(): DeferredHold[] {
  let raw: string
  try {
    raw = readFileSync(deferredHoldPath(), "utf8")
  } catch {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter(isHold)
}

function isHold(value: unknown): value is DeferredHold {
  const row = value as Partial<DeferredHold> | null
  if (!row || typeof row !== "object" || Array.isArray(row)) return false
  return (
    typeof row.sessionID === "string" &&
    typeof row.action === "string" &&
    Array.isArray(row.resources) &&
    row.resources.every((entry) => typeof entry === "string") &&
    typeof row.at === "number" &&
    Number.isFinite(row.at)
  )
}

function writeHolds(rows: DeferredHold[]): void {
  const path = deferredHoldPath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(rows), "utf8")
  } catch {}
}
