/**
 * Source-level guards for the Announce settings slice. Unit mocks cannot see a
 * missing contract method or event, or an announce command that forgets the
 * live settings read or the new global target sources, so these read the
 * sources directly.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const src = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8")

describe("Announce RPC contract", () => {
  test("rpc.ts declares the announce id, getSettings, setSetting, and settingsChanged", () => {
    const rpc = src("rpc.ts")
    expect(rpc).toMatch(/RPC_ID\s*=\s*"announce"/)
    expect(rpc).toMatch(/\bgetSettings\s*:\s*\{/)
    expect(rpc).toMatch(/\bsetSetting\s*:\s*\{/)
    expect(rpc, "setSetting key enum must be the one real setting").toMatch(
      /\bkey\s*:\s*\{[\s\S]*?enum\s*:\s*\[\s*"recentActivityMinutes"\s*\]/,
    )
    expect(rpc, "getSettings must expose recentActivityMinutes").toMatch(
      /recentActivityMinutes\s*:\s*\{\s*type\s*:\s*"number"\s*\}/,
    )
    expect(rpc, "settingsChanged must carry a settings snapshot").toMatch(/\bsettingsChanged\s*:\s*\{/)
    expect(rpc, "contract must stay free of runtime host imports").not.toMatch(/from\s+["']@opencode\//)
  })
})

describe("Announce settings server wiring", () => {
  test("index.ts registers both RPC handlers, emits settingsChanged, and reads settings per announcement", () => {
    const index = src("index.ts")
    expect(index, "server must stay free of runtime host imports").not.toMatch(/from\s+["']@opencode\//)
    expect(index).toMatch(/ctx\.rpc\.register\(Contract/)
    expect(index).toMatch(/\bgetSettings\s*:\s*async/)
    expect(index).toMatch(/\bsetSetting\s*:\s*async/)
    expect(index, "server must read the persisted settings module").toMatch(/\breadSettings\b/)
    expect(index, "server must write through the persisted settings module").toMatch(
      /\bsetSetting as writeSetting\b/,
    )
    expect(index).toMatch(
      /registration\.events\.emit\(\s*["']settingsChanged["']\s*,\s*\{\s*settings\s*:\s*readSettings\(\)\s*\}/,
    )
    expect(index, "announce reads settings fresh per invocation").toMatch(/const settings = readSettings\(\)/)
    expect(index, "global targets fetch root sessions").toMatch(/allRootSessions\(fetchActive\)/)
    expect(index, "global recent expansion uses the live setting").toMatch(
      /recentRootIDs\(rows,\s*Date\.now\(\),\s*settings\.recentActivityMinutes\)/,
    )
    expect(index, "global targets fetch running job owners").toMatch(/workingIDs\(fetchActive\)/)
    expect(index, "session scope keeps the allSessions descendant path").toMatch(
      /scope === "session" \? await allSessions/,
    )
    expect(index, "targets receives recent and working ids").toMatch(
      /targets\(scope,\s*caller,\s*running,\s*rows,\s*recent,\s*working\)/,
    )
  })

  test("settings.ts stores in XDG state with the override, atomic mode 0600 write", () => {
    const settings = src("settings.ts")
    expect(settings).toContain("OPENCODE_ANNOUNCE_STATE_HOME")
    expect(settings).toContain("XDG_STATE_HOME")
    expect(settings).toMatch(/mkdirSync\(dirname\(file\),\s*\{\s*recursive:\s*true\s*\}\)/)
    expect(settings).toContain("writeFileSync(temp")
    expect(settings).toContain("JSON.stringify(raw, null, 2)")
    expect(settings).toContain("mode: 0o600")
    expect(settings).toMatch(/chmodSync\(temp,\s*0o600\)/)
    expect(settings).toMatch(/renameSync\(temp,\s*file\)/)
  })
})
