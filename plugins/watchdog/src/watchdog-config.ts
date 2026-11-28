/**
 * The Watchdog page's effective configuration (#18): persisted settings with
 * the environment still winning, the feature-family split, and the names of
 * any active env overrides.
 *
 * Precedence is env → persisted → chain defaults. An env-armed deployment
 * keeps behaving exactly as before the page existed (the no-loss migration
 * rule); a persisted value takes effect the moment the operator removes the
 * env override; nothing configured anywhere can fall below the enforcement
 * clamps chain.ts applies on read.
 *
 * This module is the one place both surfaces read from: index.ts's chain
 * wiring (enforcement) and the page's server module (display and writes). It
 * imports only the shared state library and chain.ts's own types, so the
 * page never depends on Jev's provider or hooks.
 */

import { loadState, readRawState, watchdogStageFlags, type WatchdogSettings } from "../../../lib/jev/state.ts"
import { normalizeAction } from "./actions.ts"
import { CHAIN_DEFAULTS, CHAIN_ENABLE_SWITCH, type ChainLimits, type ChainNodes } from "./chain.ts"
import type { BatchFailureVerdict } from "./supervisor-batch.ts"

/** Admission pacing, from the environment until the Watchdog page (#18) owns it. */
export const CHAIN_CAP_ENV = "WATCHDOG_CHAIN_CAP"
export const CHAIN_JUDGE_MODE_ENV = "WATCHDOG_CHAIN_JUDGE_MODE"
/** The pre-unification timing variable; read as a fallback and reported as an override. */
export const CHAIN_TIMING_ENV = "WATCHDOG_CHAIN_TIMING"
export const CHAIN_BATCH_MAX_ENV = "WATCHDOG_CHAIN_BATCH_MAX"
export const CHAIN_BATCH_MS_ENV = "WATCHDOG_CHAIN_BATCH_MS"
export const CHAIN_JEV_BATCH_MAX_ENV = "WATCHDOG_CHAIN_JEV_BATCH_MAX"
export const CHAIN_JEV_BATCH_MS_ENV = "WATCHDOG_CHAIN_JEV_BATCH_MS"
export const CHAIN_REPAIR_MAX_ENV = "WATCHDOG_CHAIN_REPAIR_MAX"
export const CHAIN_TRANSPORT_ATTEMPTS_ENV = "WATCHDOG_CHAIN_TRANSPORT_ATTEMPTS"
export const CHAIN_TRANSPORT_BACKOFF_ENV = "WATCHDOG_CHAIN_TRANSPORT_BACKOFF_MS"
export const CHAIN_JUDGE_JEV_ENV = "WATCHDOG_CHAIN_JUDGE_JEV"
export const CHAIN_JUDGE_PARENT_ENV = "WATCHDOG_CHAIN_JUDGE_PARENT"
export const CHAIN_JUDGE_SUPERVISOR_ENV = "WATCHDOG_CHAIN_JUDGE_SUPERVISOR"
/** The pre-unification stage list; a fallback for the three flag variables. */
export const CHAIN_NODES_ENV = "WATCHDOG_CHAIN_NODES"
export const CHAIN_ASK_MODE_ENV = "WATCHDOG_CHAIN_ASK_MODE"
export const CHAIN_JUDGE_ASK_ENV = "WATCHDOG_CHAIN_JUDGE_ASK"
export const CHAIN_JUDGE_FAILURE_VERDICT_ENV = "WATCHDOG_CHAIN_JUDGE_FAILURE_VERDICT"

/**
 * The chain's pacing settings. An unset or unusable variable falls to the
 * persisted page value, and an unusable persisted value to the conservative
 * default: a guessed cap or window would silently change admission behavior,
 * so only a value the operator actually wrote is used.
 */
export function watchdogLimits(): ChainLimits {
  const stored = loadState().watchdog
  const num = (name: string, fallback: number, min: number): number => {
    const raw = Number(process.env[name])
    return Number.isFinite(raw) && raw >= min ? Math.floor(raw) : fallback
  }
  return {
    sessionCap: num(CHAIN_CAP_ENV, stored.sessionCap, 1),
    jevBatch: {
      max: num(CHAIN_JEV_BATCH_MAX_ENV, stored.jevBatchMax, 1),
      ms: num(CHAIN_JEV_BATCH_MS_ENV, stored.jevBatchMs, 0),
    },
    supervisorBatch: {
      max: num(CHAIN_BATCH_MAX_ENV, stored.supervisorBatchMax, 1),
      ms: num(CHAIN_BATCH_MS_ENV, stored.supervisorBatchMs, 0),
    },
    repair: {
      max: num(CHAIN_REPAIR_MAX_ENV, CHAIN_DEFAULTS.repair.max, 0),
    },
    transport: {
      attempts: num(CHAIN_TRANSPORT_ATTEMPTS_ENV, CHAIN_DEFAULTS.transport.attempts, 1),
      backoffMs: num(CHAIN_TRANSPORT_BACKOFF_ENV, CHAIN_DEFAULTS.transport.backoffMs, 0),
    },
    timing: watchdogJudgeMode(),
  }
}

/**
 * The one judge timing. `WATCHDOG_CHAIN_JUDGE_MODE` wins, the pre-unification
 * `WATCHDOG_CHAIN_TIMING` remains a fallback, and an unusable value falls to
 * the persisted page value. Chain.ts reads it as `limits().timing`.
 */
export function watchdogJudgeMode(): "blocking" | "nonblocking" {
  // Each variable is validated on its own, so an unusable new value cannot mask
  // a usable legacy one.
  for (const raw of [process.env[CHAIN_JUDGE_MODE_ENV], process.env[CHAIN_TIMING_ENV]]) {
    const value = raw?.trim()
    if (value === "blocking" || value === "nonblocking") return value
  }
  return loadState().watchdog.judgeMode
}

/** The pre-unification `WATCHDOG_CHAIN_NODES` list, or null when unset. */
function legacyNodeList(): Set<string> | null {
  const raw = process.env[CHAIN_NODES_ENV]?.trim()
  if (raw === undefined || raw === "") return null
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  )
}

/**
 * Independent judge stages, env first. A stage's own variable wins; the
 * pre-unification `WATCHDOG_CHAIN_NODES` list is next; then the stored scope,
 * with the chain's *effective* activation deciding which chain-derived stages
 * were actually running. The env switch overrides the stored one for this
 * process: `=1` re-seeds the node selection when the page holds the chain off,
 * and any other value collapses the stages that only the chain armed. An
 * operator-stated flag is untouched either way, so independent stages and a
 * copied off posture both survive. Human is the inherent terminal stage, so
 * only the three review stages are configurable.
 */
export function watchdogJudges(): { jev: boolean; parent: boolean; supervisor: boolean } {
  const state = loadState()
  const stored = state.watchdog
  const legacy = legacyNodeList()
  const switchValue = process.env[CHAIN_ENABLE_SWITCH]
  const chainRan = switchValue !== undefined ? switchValue === "1" : stored.chain
  const stages = watchdogStageFlags(watchdogStageScope(), { supervisorOn: state.features.hook_supervisor === true }, chainRan)
  const envFlag = (name: string): boolean | undefined => {
    const value = process.env[name]?.trim().toLowerCase()
    if (value === "1" || value === "true") return true
    if (value === "0" || value === "false") return false
    return undefined
  }
  const stage = (name: string, field: "jev" | "parent" | "supervisor", fallback: boolean): boolean =>
    envFlag(name) ?? (legacy ? legacy.has(field) : fallback)
  return {
    jev: stage(CHAIN_JUDGE_JEV_ENV, "jev", stages.jev),
    parent: stage(CHAIN_JUDGE_PARENT_ENV, "parent", stages.parent),
    supervisor: stage(CHAIN_JUDGE_SUPERVISOR_ENV, "supervisor", stages.supervisor),
  }
}

/** The stored scope exactly as the file has it, so provenance is the raw shape. */
function watchdogStageScope(): unknown {
  return readRawState()?.watchdog
}

/**
 * The chain's node controls. The three judge flags decide the review stages;
 * Human is always present because it is the terminal stage a propagated verdict
 * reaches. `humanOnly` stays environment-only: it is an action allowlist, not
 * one of the page's controls.
 */
export function watchdogNodes(): ChainNodes {
  const judges = watchdogJudges()
  // The page has no Human flag: a propagated verdict always reaches the human
  // stage. The legacy env list is the one source that could still name it off,
  // so an explicit list keeps its old meaning.
  const legacy = legacyNodeList()
  return {
    jev: judges.jev,
    parent: judges.parent,
    supervisor: judges.supervisor,
    human: legacy ? legacy.has("human") : true,
    humanOnly: String(process.env.WATCHDOG_CHAIN_HUMAN_ONLY ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map(normalizeAction),
  }
}

/**
 * The chain's activation switch (#21). A set environment value wins — only the
 * literal "1" means on, anything else set means off — and an unset variable
 * falls to the persisted page value. The gate file stays the second condition
 * and is read by the caller, not here.
 */
export function watchdogChain(): boolean {
  if (process.env[CHAIN_ENABLE_SWITCH] !== undefined) return process.env[CHAIN_ENABLE_SWITCH] === "1"
  return loadState().watchdog.chain
}

/**
 * Ask routing (#21): judged runs jev, then the parent or supervisor stage, then
 * the human card; immediate sends a host ask straight to the card. A set
 * environment literal wins, an unusable value falls to the persisted page
 * value, and the default routes every host ask through the stages.
 */
export function watchdogAskMode(): "judged" | "immediate" {
  const env = process.env[CHAIN_ASK_MODE_ENV]?.trim()
  if (env === "immediate" || env === "judged") return env
  return loadState().watchdog.askMode
}

/**
 * Whether watchdog judges a host ask. `true` keeps the chain card and `askMode`;
 * `false` leaves the ask to the native host prompt and ignores `askMode`. A set
 * environment literal wins and an unusable value falls to the persisted value.
 */
export function watchdogJudgeAsk(): boolean {
  const env = process.env[CHAIN_JUDGE_ASK_ENV]?.trim()
  if (env === "1" || env === "true") return true
  if (env === "0" || env === "false") return false
  return loadState().watchdog.judgeAsk
}

/**
 * The verdict a malformed, failed, or uncertain nonblocking judge answer
 * resolves to; `normalizeBatchVerdict` takes it as its failure default. A set
 * environment literal wins and an unusable value falls to the persisted value.
 */
export function watchdogJudgeFailureVerdict(): BatchFailureVerdict {
  const env = process.env[CHAIN_JUDGE_FAILURE_VERDICT_ENV]?.trim()
  if (env === "allow" || env === "propagate" || env === "abort") return env
  return loadState().watchdog.judgeFailureVerdict
}

/** The env override names active right now, so the page can mark them. */
export function watchdogEnvOverrides(): string[] {
  const pairs: Array<[string, string]> = [
    [CHAIN_CAP_ENV, "sessionCap"],
    [CHAIN_JUDGE_MODE_ENV, "judgeMode"],
    [CHAIN_TIMING_ENV, "judgeMode"],
    [CHAIN_JEV_BATCH_MAX_ENV, "jevBatchMax"],
    [CHAIN_JEV_BATCH_MS_ENV, "jevBatchMs"],
    [CHAIN_BATCH_MAX_ENV, "supervisorBatchMax"],
    [CHAIN_BATCH_MS_ENV, "supervisorBatchMs"],
    [CHAIN_JUDGE_JEV_ENV, "judgeJev"],
    [CHAIN_JUDGE_PARENT_ENV, "judgeParent"],
    [CHAIN_JUDGE_SUPERVISOR_ENV, "judgeSupervisor"],
    [CHAIN_ASK_MODE_ENV, "askMode"],
    [CHAIN_JUDGE_ASK_ENV, "judgeAsk"],
    [CHAIN_JUDGE_FAILURE_VERDICT_ENV, "judgeFailureVerdict"],
  ]
  const on = pairs.filter(([env]) => process.env[env]?.trim()).map(([, field]) => field)
  // The old stage list names all three flags, so it marks all three.
  if (process.env[CHAIN_NODES_ENV]?.trim()) on.push("judgeJev", "judgeParent", "judgeSupervisor")
  // The switch wins whenever it is set, whatever it holds, so its marker is a
  // defined check, not the trim check every value-carrying variable uses.
  if (process.env[CHAIN_ENABLE_SWITCH] !== undefined) {
    on.push("chain")
    // The switch also moves the chain-derived stages. Mark the ones whose
    // effective value differs from the stored scope; a stated flag that the
    // switch leaves alone is not an override.
    const effective = watchdogJudges()
    const stored = loadState().watchdog
    if (effective.jev !== stored.judgeJev) on.push("judgeJev")
    if (effective.parent !== stored.judgeParent) on.push("judgeParent")
    if (effective.supervisor !== stored.judgeSupervisor) on.push("judgeSupervisor")
  }
  return [...new Set(on)]
}

/** The feature families. The Watchdog page owns these feature toggles. */
export { WATCHDOG_FEATURES, JEV_FEATURES } from "./feature-families.ts"

/** The persisted scope as the page saves it: clamped and validated on write. */
export function nextWatchdogSettings(stored: WatchdogSettings, key: string, value: unknown): WatchdogSettings | null {
  const count = (raw: unknown, min: number): number | null => {
    const num = Math.round(Number(raw))
    return Number.isFinite(num) && num >= min ? num : null
  }
  switch (key) {
    case "on":
      return typeof value === "boolean" ? { ...stored, on: value } : null
    case "judgeMode":
      return value === "blocking" || value === "nonblocking" ? { ...stored, judgeMode: value } : null
    case "judgeJev":
      return typeof value === "boolean" ? { ...stored, judgeJev: value } : null
    case "judgeParent":
      return typeof value === "boolean" ? { ...stored, judgeParent: value } : null
    case "judgeSupervisor":
      return typeof value === "boolean" ? { ...stored, judgeSupervisor: value } : null
    case "chain":
      return typeof value === "boolean" ? { ...stored, chain: value } : null
    case "askMode":
      return value === "judged" || value === "immediate" ? { ...stored, askMode: value } : null
    case "judgeAsk":
      return typeof value === "boolean" ? { ...stored, judgeAsk: value } : null
    case "judgeFailureVerdict":
      return value === "propagate" || value === "allow" || value === "abort" ? { ...stored, judgeFailureVerdict: value } : null
    case "sessionCap":
    case "jevBatchMax":
    case "jevBatchMs":
    case "supervisorBatchMax":
    case "supervisorBatchMs": {
      const min = key.endsWith("Ms") ? 0 : 1
      const num = count(value, min)
      return num === null ? null : { ...stored, [key]: num }
    }
    default:
      return null
  }
}
