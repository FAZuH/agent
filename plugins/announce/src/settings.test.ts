/**
 * The announce settings store and RPC handlers. Each test owns a temp state
 * home through OPENCODE_ANNOUNCE_STATE_HOME; the real XDG state dir is never
 * touched.
 *
 *   bun test src/settings.test.ts
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import plugin from "./index.ts"
import {
  DEFAULT_SETTINGS,
  isValidRecentActivityMinutes,
  readSettings,
  setSetting,
  settingsFile,
  stateHome,
  validateSetting,
} from "./settings.ts"

let dir: string
let priorOverride: string | undefined
let priorXdg: string | undefined

beforeEach(() => {
  priorOverride = process.env.OPENCODE_ANNOUNCE_STATE_HOME
  priorXdg = process.env.XDG_STATE_HOME
  dir = mkdtempSync(join(tmpdir(), "announce-settings-"))
  process.env.OPENCODE_ANNOUNCE_STATE_HOME = dir
})

afterEach(() => {
  if (priorOverride === undefined) delete process.env.OPENCODE_ANNOUNCE_STATE_HOME
  else process.env.OPENCODE_ANNOUNCE_STATE_HOME = priorOverride
  if (priorXdg === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = priorXdg
  rmSync(dir, { recursive: true, force: true })
})

const file = () => join(dir, "settings.json")

describe("settings path resolution", () => {
  test("uses OPENCODE_ANNOUNCE_STATE_HOME when non-empty", () => {
    const xdg = join(dir, "xdg")
    process.env.XDG_STATE_HOME = xdg
    expect(stateHome()).toBe(dir)
    expect(settingsFile()).toBe(join(dir, "settings.json"))
  })

  test("falls back to XDG_STATE_HOME when the override is empty or unset", () => {
    const xdg = join(dir, "xdg")
    process.env.XDG_STATE_HOME = xdg
    process.env.OPENCODE_ANNOUNCE_STATE_HOME = ""
    expect(stateHome()).toBe(join(xdg, "opencode", "announce"))
    delete process.env.OPENCODE_ANNOUNCE_STATE_HOME
    expect(stateHome()).toBe(join(xdg, "opencode", "announce"))
    expect(settingsFile()).toBe(join(xdg, "opencode", "announce", "settings.json"))
  })
})

describe("readSettings", () => {
  test("returns the default silently and writes nothing when no file exists", () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(readSettings()).toEqual({ recentActivityMinutes: 15 })
      expect(error).not.toHaveBeenCalled()
      expect(existsSync(file())).toBe(false)
      expect(readdirSync(dir)).toEqual([])
    } finally {
      error.mockRestore()
    }
  })

  test("reads the stored value fresh on every call", () => {
    writeFileSync(file(), JSON.stringify({ recentActivityMinutes: 20 }))
    expect(readSettings()).toEqual({ recentActivityMinutes: 20 })
    writeFileSync(file(), JSON.stringify({ recentActivityMinutes: 40 }))
    expect(readSettings()).toEqual({ recentActivityMinutes: 40 })
  })

  test("logs a clear error and falls back for a malformed file", () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      for (const text of ["{ not json", "[]", "null", '"text"']) {
        writeFileSync(file(), text)
        error.mockClear()
        expect(readSettings()).toEqual({ recentActivityMinutes: 15 })
        expect(error).toHaveBeenCalled()
        const line = String(error.mock.calls[0]?.[0] ?? "")
        expect(line).toContain("[announce]")
        expect(line).toContain("malformed")
      }
    } finally {
      error.mockRestore()
    }
  })

  test("logs a clear error and falls back for an invalid stored value", () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      for (const value of [0, -1, 1.5, "15", null, true]) {
        writeFileSync(file(), JSON.stringify({ recentActivityMinutes: value }))
        error.mockClear()
        expect(readSettings()).toEqual({ recentActivityMinutes: 15 })
        expect(error).toHaveBeenCalled()
        const line = String(error.mock.calls[0]?.[0] ?? "")
        expect(line).toContain("[announce]")
        expect(line).toContain("recentActivityMinutes")
      }
    } finally {
      error.mockRestore()
    }
  })

  test("ignores unknown keys on read and preserves raw stored values when writing one setting", () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      writeFileSync(file(), JSON.stringify({ recentActivityMinutes: 22, extra: "keep", nested: { a: 1 }, flag: true }))
      expect(readSettings()).toEqual({ recentActivityMinutes: 22 })
      expect(error).not.toHaveBeenCalled()
      expect(setSetting("recentActivityMinutes", 35)).toEqual({ ok: true })
      expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
        recentActivityMinutes: 35,
        extra: "keep",
        nested: { a: 1 },
        flag: true,
      })
    } finally {
      error.mockRestore()
    }
  })

  test("logs an error for a partial file, defaults to 15, and preserves unknown keys on write", () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      writeFileSync(file(), JSON.stringify({ extra: "keep", nested: { a: 1 } }))
      expect(readSettings()).toEqual({ recentActivityMinutes: 15 })
      expect(error).toHaveBeenCalledTimes(1)
      const line = String(error.mock.calls[0]?.[0] ?? "")
      expect(line).toContain("[announce]")
      expect(line).toContain("recentActivityMinutes")
      expect(line).toContain("missing")

      expect(setSetting("recentActivityMinutes", 9)).toEqual({ ok: true })
      expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
        recentActivityMinutes: 9,
        extra: "keep",
        nested: { a: 1 },
      })
    } finally {
      error.mockRestore()
    }
  })
})

describe("validateSetting and setSetting", () => {
  test("validates the single key and positive integer window", () => {
    expect(validateSetting("recentActivityMinutes", 15)).toEqual({
      ok: true,
      key: "recentActivityMinutes",
      value: 15,
    })
    expect(validateSetting("other", 10).ok).toBe(false)
    for (const value of [0, -5, 1.5, "15", NaN, Infinity, null, undefined]) {
      expect(validateSetting("recentActivityMinutes", value).ok).toBe(false)
      expect(isValidRecentActivityMinutes(value)).toBe(false)
    }
    expect(isValidRecentActivityMinutes(1)).toBe(true)
    expect(DEFAULT_SETTINGS).toEqual({ recentActivityMinutes: 15 })
  })

  test("refuses invalid input without writing", () => {
    for (const [key, value] of [
      ["other", 10],
      ["recentActivityMinutes", 0],
      ["recentActivityMinutes", -1],
      ["recentActivityMinutes", 1.5],
      ["recentActivityMinutes", "15"],
      ["recentActivityMinutes", null],
    ]) {
      const result = setSetting(key, value)
      expect(result.ok).toBe(false)
      expect(result.error).toBeTruthy()
      expect(existsSync(file())).toBe(false)
    }

    writeFileSync(file(), JSON.stringify({ recentActivityMinutes: 20 }))
    expect(setSetting("recentActivityMinutes", 0).ok).toBe(false)
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ recentActivityMinutes: 20 })
    expect(setSetting("other", 10).ok).toBe(false)
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ recentActivityMinutes: 20 })
  })

  test("writes atomically with mode 0600 and creates missing parents", () => {
    const nested = join(dir, "nested", "state")
    process.env.OPENCODE_ANNOUNCE_STATE_HOME = nested
    expect(setSetting("recentActivityMinutes", 30)).toEqual({ ok: true })
    const nestedFile = join(nested, "settings.json")
    expect(JSON.parse(readFileSync(nestedFile, "utf8"))).toEqual({ recentActivityMinutes: 30 })
    expect(statSync(nestedFile).mode & 0o777).toBe(0o600)
    expect(readdirSync(nested)).toEqual(["settings.json"])

    expect(setSetting("recentActivityMinutes", 45)).toEqual({ ok: true })
    expect(JSON.parse(readFileSync(nestedFile, "utf8"))).toEqual({ recentActivityMinutes: 45 })
    expect(statSync(nestedFile).mode & 0o777).toBe(0o600)
    expect(readdirSync(nested)).toEqual(["settings.json"])
  })

  test.skipIf(typeof process.getuid === "function" && process.getuid() === 0)(
    "a write failure preserves the existing file, cleans up the temp file, and returns an error",
    () => {
      const error = spyOn(console, "error").mockImplementation(() => {})
      writeFileSync(file(), JSON.stringify({ recentActivityMinutes: 22, extra: "keep" }))
      chmodSync(dir, 0o500)
      try {
        const result = setSetting("recentActivityMinutes", 35)
        expect(result.ok).toBe(false)
        expect(result.error).toContain("could not write settings")
        expect(error).toHaveBeenCalled()
        const line = String(error.mock.calls[0]?.[0] ?? "")
        expect(line).toContain("[announce]")
        expect(line).toContain("write failed")
        expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ recentActivityMinutes: 22, extra: "keep" })
        expect(readdirSync(dir)).toEqual(["settings.json"])
      } finally {
        chmodSync(dir, 0o700)
        error.mockRestore()
      }
    },
  )

  test("follows the state home at call time", () => {
    const second = mkdtempSync(join(tmpdir(), "announce-settings-second-"))
    try {
      expect(setSetting("recentActivityMinutes", 21)).toEqual({ ok: true })
      process.env.OPENCODE_ANNOUNCE_STATE_HOME = second
      expect(readSettings()).toEqual({ recentActivityMinutes: 15 })
      expect(setSetting("recentActivityMinutes", 33)).toEqual({ ok: true })
      expect(JSON.parse(readFileSync(join(second, "settings.json"), "utf8"))).toEqual({ recentActivityMinutes: 33 })
      expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ recentActivityMinutes: 21 })
    } finally {
      rmSync(second, { recursive: true, force: true })
    }
  })
})

async function setupHost() {
  const commands: any[] = []
  const handlers: Record<string, any> = {}
  const contracts: string[] = []
  const emits: { topic: string; payload: any }[] = []
  await plugin.setup({
    command: { transform: async (fn: any) => fn({ add: (command: any) => commands.push(command) }) },
    session: { list: async () => ({ data: [] }), prompt: async () => {} },
    rpc: {
      register: async (contract: any, registered: Record<string, any>) => {
        contracts.push(String(contract?.id ?? ""))
        Object.assign(handlers, registered)
        return {
          events: {
            emit: async (topic: string, payload: any) => {
              emits.push({ topic, payload })
            },
          },
        }
      },
    },
  })
  return { commands, handlers, contracts, emits }
}

describe("announce settings RPC", () => {
  test("getSettings returns the default without writing a file", async () => {
    const host = await setupHost()
    expect(host.contracts).toEqual(["announce"])
    expect(await host.handlers.getSettings({})).toEqual({ recentActivityMinutes: 15 })
    expect(existsSync(file())).toBe(false)
  })

  test("setSetting persists, emits settingsChanged, and getSettings reads fresh", async () => {
    const host = await setupHost()
    expect(await host.handlers.setSetting({ key: "recentActivityMinutes", value: 30 })).toEqual({ ok: true })
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ recentActivityMinutes: 30 })
    expect(await host.handlers.getSettings({})).toEqual({ recentActivityMinutes: 30 })
    expect(host.emits).toEqual([{ topic: "settingsChanged", payload: { settings: { recentActivityMinutes: 30 } } }])

    writeFileSync(file(), JSON.stringify({ recentActivityMinutes: 45 }))
    expect(await host.handlers.getSettings({})).toEqual({ recentActivityMinutes: 45 })
  })

  test("invalid setSetting returns an error without writing or emitting", async () => {
    const host = await setupHost()
    const invalid = await host.handlers.setSetting({ key: "recentActivityMinutes", value: 0 })
    expect(invalid.ok).toBe(false)
    expect(invalid.error).toContain("positive integer")
    expect(existsSync(file())).toBe(false)
    expect(host.emits).toEqual([])

    const unknown = await host.handlers.setSetting({ key: "other", value: 10 })
    expect(unknown.ok).toBe(false)
    expect(unknown.error).toContain("unknown setting")
    expect(existsSync(file())).toBe(false)
    expect(host.emits).toEqual([])
  })
})
