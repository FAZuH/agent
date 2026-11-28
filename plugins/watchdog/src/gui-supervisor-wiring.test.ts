/**
 * Source-level guards for the Watchdog page's Supervisor section: the seven
 * exposed keys, their shared metadata, and the effective-value bindings.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const gui = readFileSync(new URL("./gui.tsx", import.meta.url), "utf8")
const controller = readFileSync(new URL("./watchdog-controller.ts", import.meta.url), "utf8")

const SUPERVISOR_KEYS = ["model", "protocol", "timeoutMs", "askWaitMs", "toast", "batchMs", "batchMax"]

const section = (): string => {
  const start = gui.indexOf('settingMeta("hook_supervisor", key)')
  const end = gui.indexOf("Watchdog secrets")
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return gui.slice(start, end)
}

describe("Watchdog Supervisor section wiring", () => {
  test("the section renders exactly the seven exposed supervisor keys", () => {
    const block = section()
    for (const key of SUPERVISOR_KEYS) expect(block).toContain(`putSupervisor("${key}"`)
    // No eighth control: the endpoint is a write-only secret in the Secrets
    // section below, and the credential pointers stay off the page entirely.
    expect(block.match(/putSupervisor\("/g) ?? []).toHaveLength(SUPERVISOR_KEYS.length)
    expect(block).not.toContain("keyEnv")
    expect(block).not.toContain("keyFile")
  })

  test("labels and descriptions come from settingMeta, so the GUI and TUI agree", () => {
    const block = section()
    expect(block).toContain('settingMeta("hook_supervisor", key)')
    for (const key of SUPERVISOR_KEYS) {
      expect(block).toContain(`meta("${key}").label`)
      expect(block).toContain(`meta("${key}").description`)
    }
  })

  test("protocol is a select over the three supported protocols", () => {
    expect(section()).toContain('options={[["systemone", "System One"], ["chat", "Chat"], ["opencode", "OpenCode"]]}')
  })

  test("every supervisor row is disabled while the page is off or a write is in flight", () => {
    const block = section()
    expect(block.match(/disabled=\{gated\(\)\}/g) ?? []).toHaveLength(SUPERVISOR_KEYS.length)
    expect(block).toContain("const gated = () => off() || !!state().busy")
    expect(block).not.toContain("disabled={off()}")
  })

  test("the section reads the shared snapshot and writes through the shared setSetting path", () => {
    expect(gui).toContain("state().featureSettings?.config.hook_supervisor")
    expect(gui).toMatch(/const putSupervisor = \(key: string, value: boolean \| string \| number\) => void controller\.setFeature\("hook_supervisor", key, value\)/)
    expect(controller).toContain("featureSettings?: SettingsInfo")
    expect(controller).toMatch(/rpc\.getSettings\(\{\}\)/)
    expect(controller).toMatch(/setFeature: \(feature: string, key: string, value: boolean \| string \| number\) =>\s*mutate\(`feature:\$\{feature\}:\$\{key\}`/)
    expect(controller).toContain('rpc.setSetting({ scope: "feature", feature, key, value })')
    // The watchdog's own setting writer never carries a supervisor key.
    expect(controller).not.toMatch(/rpc\.setWatchdogSetting\(\{[^}]*hook_supervisor/)
  })

  test("the review switch reads and toggles the effective chain, like every other control", () => {
    expect(gui).toMatch(/title="Review chain"[\s\S]{0,400}?checked=\{cfg\.effective\.chain\}/)
    expect(gui).toMatch(/title="Review chain"[\s\S]{0,500}?put\("chain", !cfg\.effective\.chain\)/)
    // A persisted read here would show the effective value but write the
    // persisted one back: under an override the click appears to do nothing.
    expect(gui).not.toContain("cfg.persisted.chain")
  })

  test("the page's RPC surface forwards getSettings and setSetting", () => {
    expect(gui).toMatch(/getSettings: \(input\) => rpc\.getSettings\(input\)/)
    expect(gui).toMatch(/setSetting: \(input\) => rpc\.setSetting\(input\)/)
  })
})
