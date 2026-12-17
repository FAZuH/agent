/** The announce plugin's live settings store, server side only. */

import { randomUUID } from "node:crypto"
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

const PREFIX = "[announce]"

export const DEFAULT_RECENT_ACTIVITY_MINUTES = 15

export interface AnnounceSettings {
  recentActivityMinutes: number
}

export type SettingKey = "recentActivityMinutes"

export const DEFAULT_SETTINGS: AnnounceSettings = {
  recentActivityMinutes: DEFAULT_RECENT_ACTIVITY_MINUTES,
}

export type SettingValidation =
  | { ok: true; key: SettingKey; value: number }
  | { ok: false; error: string }

export interface SetSettingResult {
  ok: boolean
  error?: string
}

export function stateHome(): string {
  const override = process.env.OPENCODE_ANNOUNCE_STATE_HOME
  if (typeof override === "string" && override.length > 0) return override
  const xdg = process.env.XDG_STATE_HOME
  const base = typeof xdg === "string" && xdg.length > 0 ? xdg : join(homedir(), ".local", "state")
  return join(base, "opencode", "announce")
}

export function settingsFile(): string {
  return join(stateHome(), "settings.json")
}

export function isValidRecentActivityMinutes(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 1
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readStoredRaw(): Record<string, unknown> | null {
  const file = settingsFile()
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== "ENOENT") {
      console.error(`${PREFIX} settings file ${file} unreadable: ${errorMessage(error)}`)
    }
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    console.error(`${PREFIX} settings file ${file} is malformed: ${errorMessage(error)}`)
    return null
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    console.error(`${PREFIX} settings file ${file} is malformed: root must be an object`)
    return null
  }
  return parsed as Record<string, unknown>
}

export function readSettings(): AnnounceSettings {
  const raw = readStoredRaw()
  if (raw === null) return { ...DEFAULT_SETTINGS }
  if (!Object.hasOwn(raw, "recentActivityMinutes")) {
    console.error(`${PREFIX} recentActivityMinutes: missing from settings file ${settingsFile()}`)
    return { ...DEFAULT_SETTINGS }
  }
  const value = raw.recentActivityMinutes
  if (!isValidRecentActivityMinutes(value)) {
    console.error(
      `${PREFIX} recentActivityMinutes: must be a positive integer (got ${JSON.stringify(value)})`,
    )
    return { ...DEFAULT_SETTINGS }
  }
  return { recentActivityMinutes: value }
}

export function validateSetting(key: unknown, value: unknown): SettingValidation {
  if (key !== "recentActivityMinutes") {
    return { ok: false, error: `unknown setting "${String(key)}"` }
  }
  if (!isValidRecentActivityMinutes(value)) {
    return { ok: false, error: "recentActivityMinutes must be a positive integer" }
  }
  return { ok: true, key: "recentActivityMinutes", value }
}

export function setSetting(key: unknown, value: unknown): SetSettingResult {
  const validated = validateSetting(key, value)
  if (!validated.ok) return { ok: false, error: validated.error }

  const raw = readStoredRaw() ?? {}
  raw[validated.key] = validated.value

  const file = settingsFile()
  const temp = `${file}.${process.pid}-${randomUUID()}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(temp, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 })
    chmodSync(temp, 0o600)
    renameSync(temp, file)
    return { ok: true }
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {}
    const message = errorMessage(error)
    console.error(`${PREFIX} settings write failed: ${message}`)
    return { ok: false, error: `could not write settings: ${message}` }
  }
}
