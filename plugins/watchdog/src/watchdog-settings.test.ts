/**
 * The Watchdog page's settings surface (#18): the fill-on-read migration, the
 * validated writers, and the write-only credential contract. Every path points
 * at a scratch home; the live state file is never touched.
 */
import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { WatchdogSettings } from "../../../lib/jev/state.ts"

const scratch = mkdtempSync(join(tmpdir(), "jev-watchdog-settings-"))
const STATE_HOME = join(scratch, "state")
const BAN_DIR = join(scratch, "ban")
mkdirSync(STATE_HOME, { recursive: true })
mkdirSync(BAN_DIR, { recursive: true })
process.env.JEV_DATA_DIR = join(scratch, "data")
process.env.JEV_STATE_HOME = STATE_HOME
process.env.JEV_SECRET_DIR = join(scratch, "secrets")
process.env.OPENCODE_JEV_NOSPAWN_DIR = BAN_DIR
process.env.OPENCODE_JEV_STATE_HOME = STATE_HOME
process.env.OPENCODE_JEV_SESSION_BAN_DIR = BAN_DIR

const { loadState, saveState, readRawState, STATE_FILE, APPROVALS_FILE, DEFAULTS } = await import("../../../lib/jev/state.ts")
const { recordApproval, readApprovals } = await import("../../../lib/jev/approve.ts")
const { watchdogSnapshot, applyWatchdogSetting, applyWatchdogSecret, watchdogMigrationReport } = await import("./watchdog-settings.ts")
const { watchdogLimits, watchdogNodes, watchdogJudges, watchdogJudgeMode, watchdogEnvOverrides, watchdogChain, watchdogAskMode, watchdogJudgeAsk, watchdogJudgeFailureVerdict } = await import("./watchdog-config.ts")
const { judgeEngine } = await import("./judge-route.ts")

/** The engine the flags just read from state would arm, in one mode. */
function routeFrom(mode: "blocking" | "nonblocking", input: { chainPassed: boolean; supervisorConfigured: boolean }) {
  const flags = watchdogJudges()
  return judgeEngine({
    mode,
    judgeJev: flags.jev,
    judgeParent: flags.parent,
    judgeSupervisor: flags.supervisor,
    ...input,
  })
}
type BatchFailureVerdict = import("./supervisor-batch.ts").BatchFailureVerdict

afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** A state file as the pre-#18 world wrote it: tuned fields, no watchdog scope. */
function preEighteenState() {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      enabled: false,
      protocol: "chat",
      logMax: 99,
      approveTtl: 1234,
      features: { hook_skill_pick: true, hook_tool_risk: true },
      config: { hook_tool_risk: { minProbability: 0.7 } },
    }),
  )
}

test("a pre-#18 state file migrates with no loss: every stored field survives, the scope fills off-by-default", () => {
  preEighteenState()
  const state = loadState()
  expect(state.enabled).toBe(false)
  expect(state.protocol).toBe("chat")
  expect(state.logMax).toBe(99)
  expect(state.approveTtl).toBe(1234)
  expect(state.features.hook_skill_pick).toBe(true)
  expect(state.config.hook_tool_risk.minProbability).toBe(0.7)
  expect(state.watchdog).toEqual(DEFAULTS.watchdog)
  expect(state.watchdog.on).toBe(false)
})

test("a stored watchdog scope is read back exactly as saved", () => {
  const tuned: WatchdogSettings = {
    on: true,
    judgeMode: "nonblocking",
    judgeJev: true,
    judgeParent: false,
    judgeSupervisor: true,
    sessionCap: 9,
    jevBatchMax: 2,
    jevBatchMs: 50,
    supervisorBatchMax: 3,
    supervisorBatchMs: 60,
    chain: true,
    askMode: "immediate",
    judgeAsk: false,
    judgeFailureVerdict: "abort",
  }
  saveState({ watchdog: tuned })
  expect(loadState().watchdog).toEqual(tuned)
})

test("a corrupt or partial watchdog object defaults per field and never throws the state read", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      enabled: true,
      watchdog: { on: "yes", judgeMode: "sometimes", sessionCap: -4, jevBatchMax: "two", supervisorBatchMs: 12.4 },
    }),
  )
  const state = loadState()
  expect(state.enabled).toBe(true)
  expect(state.watchdog.on).toBe(false)
  expect(state.watchdog.judgeMode).toBe("blocking")
  expect(state.watchdog.judgeJev).toBe(false)
  expect(state.watchdog.judgeParent).toBe(false)
  expect(state.watchdog.judgeSupervisor).toBe(false)
  expect(state.watchdog.sessionCap).toBe(DEFAULTS.watchdog.sessionCap)
  expect(state.watchdog.jevBatchMax).toBe(DEFAULTS.watchdog.jevBatchMax)
  expect(state.watchdog.jevBatchMs).toBe(DEFAULTS.watchdog.jevBatchMs)
  // The one field stated validly keeps its rounded value.
  expect(state.watchdog.supervisorBatchMs).toBe(12)
  expect(state.watchdog.judgeAsk).toBe(true)
  expect(state.watchdog.judgeFailureVerdict).toBe("propagate")
})

test("a switched-off chain and supervisor migrate to no judge, never a rearm", () => {
  // A copied live posture: the page on, a node list the operator never
  // activated, chain and supervisor both off.
  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      enabled: true,
      features: { hook_supervisor: false },
      watchdog: { on: true, nodes: ["parent", "supervisor", "human"], chain: false },
    }),
  )
  const watchdog = loadState().watchdog
  expect(watchdog.judgeJev).toBe(false)
  expect(watchdog.judgeParent).toBe(false)
  expect(watchdog.judgeSupervisor).toBe(false)
  // No judged stage may arm an engine from the inert list, in either timing.
  for (const mode of ["blocking", "nonblocking"] as const) {
    expect(routeFrom(mode, { chainPassed: false, supervisorConfigured: true })).toBe("none")
  }
})

test("an enabled chain keeps every stage it actually ran", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, watchdog: { chain: true, nodes: ["jev", "parent", "supervisor"] } }),
  )
  const watchdog = loadState().watchdog
  expect(watchdog.judgeJev).toBe(true)
  expect(watchdog.judgeParent).toBe(true)
  expect(watchdog.judgeSupervisor).toBe(true)
  expect(routeFrom("blocking", { chainPassed: true, supervisorConfigured: true })).toBe("chain")
})

test("a stage an enabled chain did not run stays off", () => {
  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { chain: true, nodes: ["jev", "human"] } }))
  const watchdog = loadState().watchdog
  expect(watchdog.judgeJev).toBe(true)
  expect(watchdog.judgeParent).toBe(false)
  expect(watchdog.judgeSupervisor).toBe(false)
})

test("an enabled chain with a blank or absent node list keeps its all-on posture", () => {
  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { chain: true, nodes: [] } }))
  const blank = loadState().watchdog
  expect(blank.judgeJev).toBe(true)
  expect(blank.judgeParent).toBe(true)
  expect(blank.judgeSupervisor).toBe(true)

  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { chain: true } }))
  const absent = loadState().watchdog
  expect(absent.judgeJev).toBe(true)
  expect(absent.judgeParent).toBe(true)
  expect(absent.judgeSupervisor).toBe(true)
})

test("the old batched supervisor switch preserves the Supervisor stage alone", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      enabled: true,
      features: { hook_supervisor: true },
      watchdog: { chain: false, nodes: ["parent", "supervisor"] },
    }),
  )
  const watchdog = loadState().watchdog
  expect(watchdog.judgeJev).toBe(false)
  // The batched path ran only the Supervisor, so Parent stays as inactive as
  // the off chain left it.
  expect(watchdog.judgeParent).toBe(false)
  expect(watchdog.judgeSupervisor).toBe(true)
  // It still needs a configured model to arm, exactly as before.
  expect(routeFrom("blocking", { chainPassed: false, supervisorConfigured: true })).toBe("batch")
  expect(routeFrom("blocking", { chainPassed: false, supervisorConfigured: false })).toBe("none")
})

test("a stated judge flag wins over the legacy node list and chain", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      enabled: true,
      watchdog: { chain: true, nodes: ["jev", "parent", "supervisor"], judgeParent: false, judgeSupervisor: true },
    }),
  )
  const watchdog = loadState().watchdog
  expect(watchdog.judgeJev).toBe(true)
  expect(watchdog.judgeParent).toBe(false)
  expect(watchdog.judgeSupervisor).toBe(true)

  // An explicit on survives an inactive legacy engine: stating a flag is not
  // migration, so it is never overridden by the off posture.
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, watchdog: { chain: false, nodes: ["jev"], judgeParent: true } }),
  )
  const explicit = loadState().watchdog
  expect(explicit.judgeJev).toBe(false)
  expect(explicit.judgeParent).toBe(true)
})

test("the legacy nonBlocking switch migrates to the one judge mode", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, config: { hook_supervisor: { nonBlocking: true } }, watchdog: { on: true } }),
  )
  expect(loadState().watchdog.judgeMode).toBe("nonblocking")

  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { timing: "nonblocking" } }))
  expect(loadState().watchdog.judgeMode).toBe("nonblocking")

  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { on: true } }))
  expect(loadState().watchdog.judgeMode).toBe("blocking")
})

test("a stated judge mode wins over both legacy timing fields", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      enabled: true,
      config: { hook_supervisor: { nonBlocking: true } },
      watchdog: { judgeMode: "blocking", timing: "nonblocking" },
    }),
  )
  expect(loadState().watchdog.judgeMode).toBe("blocking")
})

test("an environment-armed chain runs the persisted node selection", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      enabled: true,
      features: { hook_supervisor: false },
      watchdog: { on: true, nodes: ["parent", "supervisor"], chain: false },
    }),
  )
  process.env.WATCHDOG_CHAIN = "1"
  try {
    expect(watchdogJudges()).toEqual({ jev: false, parent: true, supervisor: true })
    // The selection is read at request time only: the stored flags stay off.
    const stored = loadState().watchdog
    expect(stored.judgeJev).toBe(false)
    expect(stored.judgeParent).toBe(false)
    expect(stored.judgeSupervisor).toBe(false)
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
  // Removing the override returns the off posture, so nothing was armed.
  expect(watchdogJudges()).toEqual({ jev: false, parent: false, supervisor: false })
})

test("an environment-armed chain never rearms a stage the selection left out", () => {
  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { nodes: ["jev"], chain: false } }))
  process.env.WATCHDOG_CHAIN = "1"
  try {
    expect(watchdogJudges()).toEqual({ jev: true, parent: false, supervisor: false })
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
})

test("a stated judge flag wins over the environment-armed node selection", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      enabled: true,
      watchdog: { nodes: ["parent"], chain: false, judgeParent: false, judgeSupervisor: true },
    }),
  )
  process.env.WATCHDOG_CHAIN = "1"
  try {
    expect(watchdogJudges()).toEqual({ jev: false, parent: false, supervisor: true })
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
})

test("an unrelated page write keeps the environment-armed selection and its provenance", () => {
  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { nodes: ["parent", "supervisor"], chain: false } }))
  process.env.WATCHDOG_CHAIN = "1"
  try {
    expect(watchdogJudges()).toEqual({ jev: false, parent: true, supervisor: true })
    expect(applyWatchdogSetting({ key: "sessionCap", value: 6 }).ok).toBe(true)
    // The effective selection survives: the write touched one key, not the scope.
    expect(watchdogJudges()).toEqual({ jev: false, parent: true, supervisor: true })
    const raw = readRawState()?.watchdog as Record<string, unknown>
    expect(raw.sessionCap).toBe(6)
    expect(raw.nodes).toEqual(["parent", "supervisor"])
    // No derived flag was materialized: absence is what marks it as not stated.
    expect("judgeJev" in raw).toBe(false)
    expect("judgeParent" in raw).toBe(false)
    expect("judgeSupervisor" in raw).toBe(false)
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
})

test("an unrelated top-level save also leaves the environment-armed selection intact", () => {
  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { nodes: ["parent", "supervisor"], chain: false } }))
  process.env.WATCHDOG_CHAIN = "1"
  try {
    saveState({ logMax: 123 })
    expect(watchdogJudges()).toEqual({ jev: false, parent: true, supervisor: true })
    expect("judgeParent" in (readRawState()?.watchdog as Record<string, unknown>)).toBe(false)
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
})

test("an environment-armed chain reports its derived stages as overrides", () => {
  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { nodes: ["parent", "supervisor"], chain: false } }))
  process.env.WATCHDOG_CHAIN = "1"
  try {
    const overrides = watchdogEnvOverrides()
    expect(overrides).toContain("chain")
    expect(overrides).toContain("judgeParent")
    expect(overrides).toContain("judgeSupervisor")
    // Jev is off in both views, so the switch does not own it.
    expect(overrides).not.toContain("judgeJev")
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
  expect(watchdogEnvOverrides()).not.toContain("judgeParent")
})

test("a write keeps an operator's stated stage apart from the derived ones", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, watchdog: { nodes: ["parent", "supervisor"], chain: false, judgeParent: false } }),
  )
  process.env.WATCHDOG_CHAIN = "1"
  try {
    expect(watchdogJudges()).toEqual({ jev: false, parent: false, supervisor: true })
    expect(applyWatchdogSetting({ key: "judgeJev", value: true }).ok).toBe(true)
    // The stated false and the new explicit true both hold; only the unstated
    // Supervisor keeps following the node selection.
    expect(watchdogJudges()).toEqual({ jev: true, parent: false, supervisor: true })
    expect(watchdogEnvOverrides()).toContain("judgeSupervisor")
    expect(watchdogEnvOverrides()).not.toContain("judgeParent")
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
  // With the env removed, only the operator's own flags remain.
  expect(watchdogJudges()).toEqual({ jev: true, parent: false, supervisor: false })
})

test("an env-disabled chain does not rearm the stages it migrated", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, features: { hook_supervisor: false }, watchdog: { chain: true, nodes: ["parent", "supervisor"] } }),
  )
  process.env.WATCHDOG_CHAIN = "0"
  try {
    expect(watchdogJudges()).toEqual({ jev: false, parent: false, supervisor: false })
    expect(watchdogEnvOverrides()).toContain("judgeParent")
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
  // Without the env the stored chain still arms the selection.
  expect(watchdogJudges()).toEqual({ jev: false, parent: true, supervisor: true })
})

test("an env-disabled chain keeps the legacy batched supervisor, never the Parent", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, features: { hook_supervisor: true }, watchdog: { chain: true, nodes: ["parent", "supervisor"] } }),
  )
  process.env.WATCHDOG_CHAIN = "0"
  try {
    expect(watchdogJudges()).toEqual({ jev: false, parent: false, supervisor: true })
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
})

test("an env-disabled chain never overrides an explicit stage", () => {
  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { chain: true, nodes: ["parent"], judgeParent: true } }))
  process.env.WATCHDOG_CHAIN = "0"
  try {
    expect(watchdogJudges()).toEqual({ jev: false, parent: true, supervisor: false })
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
})

test("an env switch held off, or unset, leaves a stored-off chain off", () => {
  writeFileSync(STATE_FILE, JSON.stringify({ enabled: true, watchdog: { nodes: ["parent", "supervisor"], chain: false } }))
  expect(watchdogJudges()).toEqual({ jev: false, parent: false, supervisor: false })
  process.env.WATCHDOG_CHAIN = "0"
  try {
    expect(watchdogJudges()).toEqual({ jev: false, parent: false, supervisor: false })
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
})

test("settings writes leave bans and pending approvals byte-identical, without duplicating pending items", () => {
  preEighteenState()
  writeFileSync(join(BAN_DIR, "ses_kept.json"), JSON.stringify({ banned: true, reason: "abort covers this session" }))
  recordApproval(
    { token: "tok_pending", sessionID: "ses_kept", action: "shell", resources: [], subject: "ls", reason: "review", ts: new Date().toISOString() },
    600,
  )
  const banBefore = readFileSync(join(BAN_DIR, "ses_kept.json"), "utf8")
  const approvalsBefore = readFileSync(APPROVALS_FILE, "utf8")

  expect(applyWatchdogSetting({ key: "on", value: true }).ok).toBe(true)
  expect(applyWatchdogSetting({ key: "sessionCap", value: 6 }).ok).toBe(true)
  expect(applyWatchdogSecret({ key: "receiptsWebhook", value: "https://hooks.example/wmt" }).ok).toBe(true)
  expect(applyWatchdogSecret({ key: "supervisorEndpoint", value: "https://sup.example/call" }).ok).toBe(true)

  expect(readFileSync(join(BAN_DIR, "ses_kept.json"), "utf8")).toBe(banBefore)
  expect(readFileSync(APPROVALS_FILE, "utf8")).toBe(approvalsBefore)
  const pending = readApprovals(600)
  expect(pending).toHaveLength(1)
  expect(pending[0].token).toBe("tok_pending")
})

test("the snapshot never carries a secret value, only presence booleans", () => {
  applyWatchdogSecret({ key: "receiptsWebhook", value: "https://hooks.example/secrettoken123" })
  applyWatchdogSecret({ key: "supervisorEndpoint", value: "https://sup.example/secretendpoint456" })
  const snapshot = watchdogSnapshot()
  expect(snapshot.receiptsWebhookPresent).toBe(true)
  expect(snapshot.supervisorEndpointPresent).toBe(true)
  const text = JSON.stringify(snapshot)
  expect(text).not.toContain("secrettoken123")
  expect(text).not.toContain("secretendpoint456")
  expect(text).not.toContain("hooks.example")
})

test("validated writes: unknown keys and wrong types are refused, and the state file gains the scope only on save", () => {
  preEighteenState()
  expect(readRawState()?.watchdog).toBeUndefined()
  expect(applyWatchdogSetting({ key: "nope", value: 1 }).ok).toBe(false)
  expect(applyWatchdogSetting({ key: "sessionCap", value: "four" }).ok).toBe(false)
  expect(applyWatchdogSetting({ key: "sessionCap", value: 0 }).ok).toBe(false)
  expect(applyWatchdogSetting({ key: "on", value: "true" }).ok).toBe(false)
  expect(applyWatchdogSetting({ key: "judgeMode", value: "sometimes" }).ok).toBe(false)
  expect(applyWatchdogSetting({ key: "judgeJev", value: "yes" }).ok).toBe(false)
  expect(applyWatchdogSetting({ key: "jevBatchMs", value: -5 }).ok).toBe(false)
  // Nothing above wrote: the file still carries no scope.
  expect(readRawState()?.watchdog).toBeUndefined()

  expect(applyWatchdogSetting({ key: "on", value: true }).ok).toBe(true)
  expect(applyWatchdogSetting({ key: "judgeMode", value: "nonblocking" }).ok).toBe(true)
  expect(applyWatchdogSetting({ key: "judgeJev", value: true }).ok).toBe(true)
  expect(applyWatchdogSetting({ key: "judgeParent", value: false }).ok).toBe(true)
  expect(applyWatchdogSetting({ key: "judgeSupervisor", value: true }).ok).toBe(true)
  expect(applyWatchdogSetting({ key: "jevBatchMs", value: 0 }).ok).toBe(true)
  const stored = loadState().watchdog
  expect(stored.on).toBe(true)
  expect(stored.judgeMode).toBe("nonblocking")
  expect(stored.judgeJev).toBe(true)
  expect(stored.judgeParent).toBe(false)
  expect(stored.judgeSupervisor).toBe(true)
  expect(readRawState()?.watchdog).toBeDefined()
})

test("clearing a secret is a documented write, not a refusal", () => {
  applyWatchdogSecret({ key: "receiptsWebhook", value: "https://hooks.example/wmt" })
  expect(applyWatchdogSecret({ key: "receiptsWebhook", value: "" }).ok).toBe(true)
  expect(watchdogSnapshot().receiptsWebhookPresent).toBe(false)
  expect(applyWatchdogSecret({ key: "supervisorEndpoint", value: "" }).ok).toBe(true)
  expect(watchdogSnapshot().supervisorEndpointPresent).toBe(false)
})

test("the migration report carries counts only: no values, no secrets", () => {
  expect(watchdogMigrationReport(undefined)).toEqual({ present: false, stored: 0, defaulted: 14, invalid: 0 })
  const tuned = { ...DEFAULTS.watchdog, sessionCap: 9 }
  expect(watchdogMigrationReport(tuned)).toEqual({ present: true, stored: 14, defaulted: 0, invalid: 0 })
  expect(watchdogMigrationReport({ sessionCap: 9 })).toEqual({ present: true, stored: 1, defaulted: 13, invalid: 0 })
  expect(watchdogMigrationReport({ sessionCap: -4, on: "yes" })).toEqual({ present: true, stored: 0, defaulted: 12, invalid: 2 })
})

test("effective values: env wins when set, the persisted value takes over when it is unset", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog, sessionCap: 5, judgeJev: true } })
  expect(watchdogLimits().sessionCap).toBe(5)
  expect(watchdogJudges().jev).toBe(true)
  expect(watchdogJudges().supervisor).toBe(false)
  expect(watchdogEnvOverrides()).toEqual([])

  process.env.WATCHDOG_CHAIN_CAP = "7"
  process.env.WATCHDOG_CHAIN_JUDGE_SUPERVISOR = "1"
  try {
    expect(watchdogLimits().sessionCap).toBe(7)
    expect(watchdogJudges().supervisor).toBe(true)
    expect(watchdogEnvOverrides()).toContain("sessionCap")
    expect(watchdogEnvOverrides()).toContain("judgeSupervisor")
  } finally {
    delete process.env.WATCHDOG_CHAIN_CAP
    delete process.env.WATCHDOG_CHAIN_JUDGE_SUPERVISOR
  }
  expect(watchdogLimits().sessionCap).toBe(5)
})

test("a fresh scope judges nothing: every review stage is off until one is named", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog } })
  const defaults = watchdogNodes()
  expect(defaults.jev).toBe(false)
  expect(defaults.parent).toBe(false)
  expect(defaults.supervisor).toBe(false)
  // Human is the inherent terminal stage: a propagated verdict always reaches it.
  expect(defaults.human).toBe(true)

  process.env.WATCHDOG_CHAIN_JUDGE_JEV = "1"
  try {
    expect(watchdogNodes().jev).toBe(true)
  } finally {
    delete process.env.WATCHDOG_CHAIN_JUDGE_JEV
  }

  process.env.WATCHDOG_CHAIN_NODES = "jev,parent"
  try {
    const legacy = watchdogNodes()
    expect(legacy.jev).toBe(true)
    expect(legacy.parent).toBe(true)
    expect(legacy.supervisor).toBe(false)
    expect(watchdogEnvOverrides()).toContain("judgeJev")
    expect(watchdogEnvOverrides()).toContain("judgeParent")
  } finally {
    delete process.env.WATCHDOG_CHAIN_NODES
  }
})

test("judge mode precedence: the new variable wins, the old timing stays a fallback", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog, judgeMode: "nonblocking" } })
  expect(watchdogJudgeMode()).toBe("nonblocking")
  expect(watchdogLimits().timing).toBe("nonblocking")

  process.env.WATCHDOG_CHAIN_JUDGE_MODE = "blocking"
  try {
    expect(watchdogJudgeMode()).toBe("blocking")
    expect(watchdogEnvOverrides()).toContain("judgeMode")
  } finally {
    delete process.env.WATCHDOG_CHAIN_JUDGE_MODE
  }

  process.env.WATCHDOG_CHAIN_TIMING = "blocking"
  try {
    expect(watchdogJudgeMode()).toBe("blocking")
  } finally {
    delete process.env.WATCHDOG_CHAIN_TIMING
  }

  // An unusable value falls through to the persisted value, as documented.
  process.env.WATCHDOG_CHAIN_JUDGE_MODE = "sometimes"
  try {
    expect(watchdogJudgeMode()).toBe("nonblocking")
  } finally {
    delete process.env.WATCHDOG_CHAIN_JUDGE_MODE
  }
})

test("an unusable new judge mode does not mask a usable legacy timing", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog, judgeMode: "blocking" } })
  process.env.WATCHDOG_CHAIN_JUDGE_MODE = "sometimes"
  process.env.WATCHDOG_CHAIN_TIMING = "nonblocking"
  try {
    expect(watchdogJudgeMode()).toBe("nonblocking")
  } finally {
    delete process.env.WATCHDOG_CHAIN_JUDGE_MODE
    delete process.env.WATCHDOG_CHAIN_TIMING
  }
})

test("chain activation persists as a boolean, defaults off, and validates its type", () => {
  preEighteenState()
  expect(readRawState()?.watchdog).toBeUndefined()
  expect(loadState().watchdog.chain).toBe(false)
  expect(applyWatchdogSetting({ key: "chain", value: "yes" }).ok).toBe(false)
  expect(readRawState()?.watchdog).toBeUndefined()
  expect(applyWatchdogSetting({ key: "chain", value: true }).ok).toBe(true)
  expect(loadState().watchdog.chain).toBe(true)
  expect(applyWatchdogSetting({ key: "chain", value: false }).ok).toBe(true)
  expect(loadState().watchdog.chain).toBe(false)
})

test("ask routing persists as judged or immediate, defaults judged, and refuses other values", () => {
  preEighteenState()
  expect(loadState().watchdog.askMode).toBe("judged")
  expect(applyWatchdogSetting({ key: "askMode", value: "sometimes" }).ok).toBe(false)
  expect(applyWatchdogSetting({ key: "askMode", value: true }).ok).toBe(false)
  expect(applyWatchdogSetting({ key: "askMode", value: "immediate" }).ok).toBe(true)
  expect(loadState().watchdog.askMode).toBe("immediate")
  expect(applyWatchdogSetting({ key: "askMode", value: "judged" }).ok).toBe(true)
  expect(loadState().watchdog.askMode).toBe("judged")
})

test("chain and askMode migrate per field from a partial or corrupt scope", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, watchdog: { chain: "yes", askMode: "sometimes", sessionCap: 6 } }),
  )
  const watchdog = loadState().watchdog
  expect(watchdog.chain).toBe(false)
  expect(watchdog.askMode).toBe("judged")
  expect(watchdog.sessionCap).toBe(6)
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, watchdog: { chain: true, askMode: "immediate" } }),
  )
  const kept = loadState().watchdog
  expect(kept.chain).toBe(true)
  expect(kept.askMode).toBe("immediate")
})

test("chain activation precedence: a set environment value wins, the persisted value takes over when unset", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog, chain: true } })
  expect(watchdogChain()).toBe(true)
  expect(watchdogEnvOverrides()).not.toContain("chain")

  try {
    // Any set value wins: only the literal "1" means on.
    process.env.WATCHDOG_CHAIN = "0"
    expect(watchdogChain()).toBe(false)
    process.env.WATCHDOG_CHAIN = ""
    expect(watchdogChain()).toBe(false)
    expect(watchdogEnvOverrides()).toContain("chain")
    process.env.WATCHDOG_CHAIN = "1"
    expect(watchdogChain()).toBe(true)
  } finally {
    delete process.env.WATCHDOG_CHAIN
  }
  expect(watchdogChain()).toBe(true)

  saveState({ watchdog: { ...DEFAULTS.watchdog, chain: false } })
  expect(watchdogChain()).toBe(false)
})

test("ask routing precedence: a set environment literal wins, an unusable value falls to the persisted one", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog, askMode: "immediate" } })
  expect(watchdogAskMode()).toBe("immediate")

  try {
    process.env.WATCHDOG_CHAIN_ASK_MODE = "judged"
    expect(watchdogAskMode()).toBe("judged")
    expect(watchdogEnvOverrides()).toContain("askMode")
    process.env.WATCHDOG_CHAIN_ASK_MODE = "sometimes"
    expect(watchdogAskMode()).toBe("immediate")
  } finally {
    delete process.env.WATCHDOG_CHAIN_ASK_MODE
  }
  expect(watchdogAskMode()).toBe("immediate")
})

test("the snapshot carries chain and askMode, persisted and effective, and marks their env overrides", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog, chain: true, askMode: "immediate" } })
  const snapshot = watchdogSnapshot()
  expect(snapshot.persisted.chain).toBe(true)
  expect(snapshot.persisted.askMode).toBe("immediate")
  expect(snapshot.effective.chain).toBe(true)
  expect(snapshot.effective.askMode).toBe("immediate")
  expect(snapshot.envOverrides).not.toContain("chain")
  expect(snapshot.envOverrides).not.toContain("askMode")

  try {
    process.env.WATCHDOG_CHAIN = "0"
    process.env.WATCHDOG_CHAIN_ASK_MODE = "judged"
    const overridden = watchdogSnapshot()
    expect(overridden.effective.chain).toBe(false)
    expect(overridden.effective.askMode).toBe("judged")
    expect(overridden.envOverrides).toContain("chain")
    expect(overridden.envOverrides).toContain("askMode")
  } finally {
    delete process.env.WATCHDOG_CHAIN
    delete process.env.WATCHDOG_CHAIN_ASK_MODE
  }
})

test("the snapshot's migration report matches what the state file actually holds", () => {
  preEighteenState()
  expect(watchdogSnapshot().migration).toEqual({ present: false, stored: 0, defaulted: 14, invalid: 0 })
})

test("judge ask and failure verdict persist with their defaults and refuse other values", () => {
  preEighteenState()
  expect(loadState().watchdog.judgeAsk).toBe(true)
  expect(loadState().watchdog.judgeFailureVerdict).toBe("propagate")
  expect(applyWatchdogSetting({ key: "judgeAsk", value: "yes" }).ok).toBe(false)
  expect(applyWatchdogSetting({ key: "judgeFailureVerdict", value: "interrupt" }).ok).toBe(false)
  expect(readRawState()?.watchdog).toBeUndefined()
  expect(applyWatchdogSetting({ key: "judgeAsk", value: false }).ok).toBe(true)
  expect(applyWatchdogSetting({ key: "judgeFailureVerdict", value: "abort" }).ok).toBe(true)
  const stored = loadState().watchdog
  expect(stored.judgeAsk).toBe(false)
  expect(stored.judgeFailureVerdict).toBe("abort")
  expect(applyWatchdogSetting({ key: "judgeAsk", value: true }).ok).toBe(true)
  expect(applyWatchdogSetting({ key: "judgeFailureVerdict", value: "allow" }).ok).toBe(true)
  expect(loadState().watchdog.judgeAsk).toBe(true)
  expect(loadState().watchdog.judgeFailureVerdict).toBe("allow")
})

test("judge ask and failure verdict migrate per field from a partial or corrupt scope", () => {
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, watchdog: { judgeAsk: "no", judgeFailureVerdict: "interrupt", sessionCap: 6 } }),
  )
  const watchdog = loadState().watchdog
  expect(watchdog.judgeAsk).toBe(true)
  expect(watchdog.judgeFailureVerdict).toBe("propagate")
  expect(watchdog.sessionCap).toBe(6)
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ enabled: true, watchdog: { judgeAsk: false, judgeFailureVerdict: "allow" } }),
  )
  const kept = loadState().watchdog
  expect(kept.judgeAsk).toBe(false)
  expect(kept.judgeFailureVerdict).toBe("allow")
})

test("judge ask precedence: a set environment literal wins, an unusable value falls to the persisted one", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog, judgeAsk: false } })
  expect(watchdogJudgeAsk()).toBe(false)
  try {
    process.env.WATCHDOG_CHAIN_JUDGE_ASK = "1"
    expect(watchdogJudgeAsk()).toBe(true)
    expect(watchdogEnvOverrides()).toContain("judgeAsk")
    process.env.WATCHDOG_CHAIN_JUDGE_ASK = "0"
    expect(watchdogJudgeAsk()).toBe(false)
    process.env.WATCHDOG_CHAIN_JUDGE_ASK = "sometimes"
    expect(watchdogJudgeAsk()).toBe(false)
  } finally {
    delete process.env.WATCHDOG_CHAIN_JUDGE_ASK
  }
  expect(watchdogJudgeAsk()).toBe(false)
  expect(watchdogEnvOverrides()).not.toContain("judgeAsk")
})

test("failure verdict precedence: a set environment literal wins, an unusable value falls to the persisted one", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog, judgeFailureVerdict: "allow" } })
  const typed: BatchFailureVerdict = watchdogJudgeFailureVerdict()
  expect(typed).toBe("allow")
  try {
    process.env.WATCHDOG_CHAIN_JUDGE_FAILURE_VERDICT = "abort"
    expect(watchdogJudgeFailureVerdict()).toBe("abort")
    expect(watchdogEnvOverrides()).toContain("judgeFailureVerdict")
    process.env.WATCHDOG_CHAIN_JUDGE_FAILURE_VERDICT = "interrupt"
    expect(watchdogJudgeFailureVerdict()).toBe("allow")
  } finally {
    delete process.env.WATCHDOG_CHAIN_JUDGE_FAILURE_VERDICT
  }
  expect(watchdogJudgeFailureVerdict()).toBe("allow")
  expect(watchdogEnvOverrides()).not.toContain("judgeFailureVerdict")
})

test("the snapshot carries the judge controls, persisted and effective, and marks their env overrides", () => {
  saveState({ watchdog: { ...DEFAULTS.watchdog, judgeAsk: false, judgeFailureVerdict: "abort" } })
  const snapshot = watchdogSnapshot()
  expect(snapshot.persisted.judgeAsk).toBe(false)
  expect(snapshot.persisted.judgeFailureVerdict).toBe("abort")
  expect(snapshot.effective.judgeAsk).toBe(false)
  expect(snapshot.effective.judgeFailureVerdict).toBe("abort")
  expect(snapshot.envOverrides).not.toContain("judgeAsk")
  expect(snapshot.envOverrides).not.toContain("judgeFailureVerdict")

  try {
    process.env.WATCHDOG_CHAIN_JUDGE_ASK = "1"
    process.env.WATCHDOG_CHAIN_JUDGE_FAILURE_VERDICT = "propagate"
    const overridden = watchdogSnapshot()
    expect(overridden.effective.judgeAsk).toBe(true)
    expect(overridden.effective.judgeFailureVerdict).toBe("propagate")
    expect(overridden.envOverrides).toContain("judgeAsk")
    expect(overridden.envOverrides).toContain("judgeFailureVerdict")
  } finally {
    delete process.env.WATCHDOG_CHAIN_JUDGE_ASK
    delete process.env.WATCHDOG_CHAIN_JUDGE_FAILURE_VERDICT
  }
})
