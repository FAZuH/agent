/**
 * Runtime state for the jev plugin: endpoint, model, key location, thresholds.
 *
 * Nothing here names a provider. The defaults describe one working deployment,
 * but every field is a setting, because the wire model id and the endpoint path
 * are provider-specific and there is no portable default for either. Read fresh
 * on every call so a change takes effect without a restart.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// Two homes. Machine state — settings, the optimizer cache, approvals,
// grants, and logs — sits together under the host's state root, like the other
// plugins. The config home only holds secrets and the default rules file. Each
// home has an env override. The JEV_* names are accepted alongside the
// OPENCODE_JEV_* ones, and JEV_DATA_DIR still redirects both.
const CONFIG_DIR =
  process.env.OPENCODE_JEV_CONFIG_DIR ?? process.env.JEV_CONFIG_DIR ?? process.env.JEV_DATA_DIR ?? join(homedir(), ".config", "fazuh-agent")
const LOCAL_HOME =
  process.env.OPENCODE_JEV_STATE_HOME ??
  process.env.JEV_STATE_HOME ??
  process.env.JEV_DATA_HOME ??
  process.env.JEV_DATA_DIR ??
  join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "opencode", "jev")
const SECRET_DIR = process.env.OPENCODE_JEV_SECRET_DIR ?? process.env.JEV_SECRET_DIR ?? join(CONFIG_DIR, "secrets")

/** Machine-local settings, edited by /jev-settings. */
export const STATE_FILE = join(LOCAL_HOME, "jev-state.json")
/** Local optimizer cache: skillCriteria plus the rosterHash it was built from. */
export const DATA_FILE = join(LOCAL_HOME, "jev-data.json")
/** Local call history. */
export const LOG_FILE = join(LOCAL_HOME, "jev-calls.jsonl")
/** Blocked calls waiting for a human. Written by the server, read by the TUI. */
export const APPROVALS_FILE = join(LOCAL_HOME, "jev-approvals.json")
/** Approved tokens. Written by the TUI, read and consumed by the server. */
export const GRANTS_FILE = join(LOCAL_HOME, "jev-grants.json")
/** TUI diagnostics. */
export const TUI_LOG_FILE = join(LOCAL_HOME, "jev-tui.log")
/** Default key location, overridable so another provider can use another file. */
export const DEFAULT_SECRET_FILE = join(SECRET_DIR, "jev_api_key")

/**
 * A toggleable piece of behaviour. `key` is what lands in the state file and
 * what the code checks; `label` and `what` are the panel's rows. Keeping the
 * list here means the panel cannot drift from what the plugin honours.
 */
export interface Feature {
  key: string
  label: string
  what: string
}

export const FEATURES: Feature[] = [
  { key: "hook_skill_pick", label: "Skill picker", what: "Asks Jev which skill fits each prompt and advises it in context" },
  { key: "hook_tool_risk", label: "Tool risk", what: "Asks Jev what to do with each tool call: allow, propagate, deny, or abort" },
  { key: "hook_tool_standard", label: "Tool standard", what: "Scores every rule in the rules file against each tool call" },
  { key: "hook_session_ban", label: "Session ban", what: "Holds a subagent replacement of an aborted task: once or reject, never always" },
  { key: "hook_supervisor", label: "Supervisor", what: "Reviews a Jev propagate against the selected user prompts and the exact recorded call" },
  { key: "hook_abort_receipts", label: "Abort receipts", what: "Sends one deduplicated webhook receipt per abort and queues a no-wake notice for the direct parent" },
]

/**
 * Feature keys that used to exist, oldest first. A state file written before a
 * rename carries the old spelling, and reading only the new key would silently
 * flip a configured hook off — including the one that can stop a tool call.
 */
export const LEGACY_FEATURE_KEYS: Record<string, string[]> = {
  hook_skill_pick: ["pick_skill"],
  hook_tool_risk: ["hook_risk", "risk_hook"],
  hook_tool_standard: [],
  hook_abort_receipts: [],
  hook_session_ban: ["hook_no_respawn"],
}

/**
 * Per-feature settings that survive a rename. Only fields whose meaning did
 * not change are carried: `hook_risk` judged one binary question, the two
 * tool hooks judge a four-way verdict and a rule set, so its probability
 * floors mean something different now and are re-based instead of copied.
 */
export const LEGACY_CONFIG_CARRY: Record<string, string[]> = {
  hook_skill_pick: ["timeout", "minProbability", "minMargin", "maxCandidates", "maxPicks", "alsoAbove", "autoOptimize", "optimizeModel", "toast"],
  hook_tool_risk: ["timeout", "toast"],
  hook_tool_standard: [],
  hook_session_ban: ["holdMs", "bindGraceMs", "admissionWindowMs", "toast", "toastOutcomes"],
  hook_abort_receipts: [],
}

/**
 * Per-feature settings. Each feature carries its own numbers because they
 * judge different things: the skill hook weighs a choice among ~90 candidates
 * and needs a timeout, the risk hook blocks on a noul. A field absent from a
 * stored config falls back to the default here.
 */
export type ConfigValue = number | boolean | string

export const FEATURE_DEFAULTS: Record<string, Record<string, ConfigValue>> = {
  // Probability floor fits the truncated criteria (measured P=0.89 on a
  // correct pick); the margin gate still rejects near-ties underneath it.
  // Timeout fits the measured ~2.5s full-roster call with headroom for a slow
  // provider. maxPicks caps the advised skills (-1 = every qualifier);
  // alsoAbove is the runner-up floor, the same 0.25 the TypeSafe triage
  // example uses for its second-team copy. autoOptimize warms the optimizer
  // cache when the installed id set changes. optimizeModel overrides the
  // model for the optimizer's generate.text call; empty means the host model.
  // toast is per feature; the global switch still has to be on.
  hook_skill_pick: { timeout: 5000, minProbability: 0.75, minMargin: 0.2, maxCandidates: 150, maxPicks: -1, alsoAbove: 0.25, autoOptimize: true, optimizeModel: "", toast: true },
  // The tool hooks judge a permission check, not a tool call: the host sends
  // the action, the resources, and whatever the tool put in the metadata.
  // minProbability is the floor for the verdict's own label (four labels split
  // the probability mass, so 0.75 would almost never clear it) and minMargin
  // the gap to the runner-up. timeout 0 means wait for the provider, unbounded.
  hook_tool_risk: { timeout: 3000, minProbability: 0.6, minMargin: 0.2, actions: "shell,edit", cache: true, alertWebhook: "", undecided: "propagate", toast: true, toastOutcomes: "deny,abort", trustedPaths: "", questionCards: true },
  // The rules file is YAML, and YAML reads JSON, so one loader takes both.
  // defaultEffect and defaultThreshold are the global bar; a rule overrides
  // either. actions is the coarse gate: nothing outside it is examined.
  hook_tool_standard: { rulesFile: "~/.config/fazuh-agent/jev-rules.yaml", defaultEffect: "block", defaultThreshold: 0.7, minProbability: 0.7, timeout: 5000, actions: "shell,edit", fileMaxChars: 8000, toast: true, toastOutcomes: "deny" },
  // The editable numbers: a hold waits 60 s for a human, and an unbound child
  // is contained only inside the aborted call's window. The tombstone TTL and
  // the repair delays are fixed decisions in `session-ban.ts` and
  // `session-ban-frontier.ts`, so they are not settings.
  hook_session_ban: { holdMs: 60000, bindGraceMs: 2000, admissionWindowMs: 60000, toast: true, toastOutcomes: "deny" },
  // The supervisor is opt-in and separate from the global Jev model: it gets its
  // own endpoint/model/protocol/key so a review call can run against a different
  // provider than the preliminary check. protocol is systemone, chat, or
  // opencode; opencode uses the host's stateless generate.text and needs no
  // endpoint or key. Empty key fields fall back to the global key settings.
  // Timing and stage enablement live in `watchdog` (judgeMode, judge flags), not
  // here: this block is the supervisor's model and batching configuration only.
  // It reads no project files: the judge sees the selected user prompts and the
  // exact action, never an evidence bundle (ADR 0003 decision 3).
  hook_supervisor: {
    model: "",
    endpoint: "",
    protocol: "systemone",
    keyEnv: "",
    keyFile: "",
    timeoutMs: 30000,
    askWaitMs: 5000,
    toast: true,
    batchMs: 30000,
    batchMax: 10,
  },
  // Delivery is strictly post-containment and best-effort: an empty webhook
  // means the receipt is queued and named "no-endpoint", never faked. Retries
  // are bounded by maxAttempts with retryDelayMs between passes; the receiver
  // dedups on operationID because a lost ack can re-POST the same receipt.
  hook_abort_receipts: { webhook: "", maxAttempts: 3, retryDelayMs: 2000 },
}

export interface JevState {
  /**
   * The wire protocol. "systemone" posts state plus questions and reads an
   * answers object. "chat" speaks an Ollama-style /api/chat, and "opencode"
   * calls the host's stateless generate.text; both turn the same questions
   * into a prompt and parse the reply back into the same answers, so the
   * validation and the confidence maths are unchanged. Only "opencode" needs
   * neither an endpoint nor a key.
   */
  protocol: "systemone" | "chat" | "opencode"
  /** Full URL of the decisions or chat endpoint. Empty until configured. */
  endpoint: string
  /** The provider's wire model id, which is not the host's namespaced id. */
  model: string
  /** Comma-separated env var names, checked in order before the key file. */
  keyEnv: string
  /** Key file, read when no env var matched. */
  keyFile: string
  /**
   * Whether the model reasons before answering. Some chat models spend
   * ~50s a call with it on and 3-12s without, so it ships off.
   */
  think: boolean
  /** The master switch. Off means the plugin does nothing at all. */
  enabled: boolean
  /**
   * Master switch for the TUI toasts. Off means no call is announced, whatever
   * the per-feature `toast` fields say. Only the TUI plugin can draw a toast,
   * so this does nothing on a host with no TUI module (the desktop app).
   */
  toast: boolean
  /** What a "propagate" verdict does while the client auto-accepts. The
   *  client answers its own permission requests in that mode, so a propagate
   *  never reaches a human: "block-notify" denies the call and notifies the user
   *  out of band, "no-op" sets the effect to "propagate" and lets the client
   *  answer it. Shared by both tool hooks, so it lives here and not in one feature.
   */
  yoloAsk: "block-notify" | "no-op"
  /** Seconds a blocked call stays approvable. */
  approveTtl: number
  /** The sidebar section with the recent hook calls. */
  sidebar: boolean
  /** How many recent calls the sidebar shows. */
  sidebarCount: number
  /** Whether each sidebar line also carries a clipped subject. */
  sidebarSubject: boolean
  /** Feature switches, keyed from FEATURES. Absent means on. */
  features: Record<string, boolean>
  /**
   * Per-feature settings, keyed from FEATURE_DEFAULTS: timeouts in ms,
   * probabilities 0-1, counts, the autoOptimize flag, and the optimizeModel
   * override. A field absent here falls back to FEATURE_DEFAULTS, so an old
   * or partial file cannot unconfigure a feature.
   */
  config: Record<string, Record<string, ConfigValue>>
  /**
   * The Watchdog page's own scope (#18): its enablement and the chain
   * controls it owns. Persisted here because the state file is the one store
   * both surfaces already share; the page's identity is its own panel, and
   * nothing in this field makes the page depend on Jev's provider or hooks.
   * `nodes` empty means every review node is on; the values mirror the
   * chain's enforcement defaults, which chain.ts still clamps on read.
   */
  watchdog: WatchdogSettings
  /** Call-log cap: logCall keeps at most this many lines, pruned to the tail. */
  logMax: number
  // skillCriteria and rosterHash live in jev-data.json, not here. See
  // loadData/saveData: this interface stays syncable-only.
}

/** The persisted Watchdog scope: page enablement plus the judge controls. */
export interface WatchdogSettings {
  /** The page's own switch, independent of Jev's `enabled`. Off by default. */
  on: boolean
  /**
   * One timing for every judge: `blocking` holds a call until it is judged,
   * `nonblocking` lets it run and judges it afterwards. The engine that honours
   * the mode is chosen by `judgeEngine()`; nonblocking never falls back to a
   * held call.
   */
  judgeMode: "blocking" | "nonblocking"
  /**
   * Independent judge stages. Human is the inherent terminal stage and has no
   * flag: a propagated verdict reaches it whenever a stage is on. A fresh scope
   * has every stage off, so nothing is judged until one is named.
   */
  judgeJev: boolean
  judgeParent: boolean
  judgeSupervisor: boolean
  /** Most in-flight reviews one producing session may hold. */
  sessionCap: number
  /** Jev review batch: most items, and the collection window in ms. */
  jevBatchMax: number
  jevBatchMs: number
  /** Supervisor review batch: most items, and the collection window in ms. */
  supervisorBatchMax: number
  supervisorBatchMs: number
  /** The review chain's activation switch. The gate file stays the second condition. */
  chain: boolean
  /** Ask routing: judged runs the stages before the human card, immediate skips to it. */
  askMode: "judged" | "immediate"
  /** Whether watchdog judges a host ask; false sends it to the native host prompt. */
  judgeAsk: boolean
  /** Verdict for a malformed, failed, or uncertain nonblocking judge answer. */
  judgeFailureVerdict: "propagate" | "allow" | "abort"
}

/**
 * Endpoint and model are empty on purpose. Both are provider-specific and
 * neither has a portable default, so a fresh install configures them once in
 * `/jev-settings` rather than shipping someone else's billing details.
 */
export const DEFAULTS: JevState = {
  protocol: "systemone",
  endpoint: "",
  model: "",
  keyEnv: "JEV_API_KEY",
  keyFile: DEFAULT_SECRET_FILE,
  think: false,
  enabled: true,
  toast: false,
  yoloAsk: "block-notify",
  approveTtl: 600,
  sidebar: true,
  sidebarCount: 5,
  sidebarSubject: true,
  features: { hook_skill_pick: false, hook_tool_risk: false, hook_tool_standard: false, hook_session_ban: false, hook_supervisor: false, hook_abort_receipts: false },
  config: FEATURE_DEFAULTS,
  // The values mirror the chain's enforcement defaults (chain.ts
  // CHAIN_DEFAULTS): an unmigrated file reads as the same behavior the env
  // defaults produced, never a new posture. Off by default: the page ships
  // disabled until the operator turns it on.
  watchdog: {
    on: false,
    judgeMode: "blocking",
    judgeJev: false,
    judgeParent: false,
    judgeSupervisor: false,
    sessionCap: 4,
    jevBatchMax: 1,
    jevBatchMs: 0,
    supervisorBatchMax: 1,
    supervisorBatchMs: 0,
    chain: false,
    askMode: "judged",
    judgeAsk: true,
    judgeFailureVerdict: "propagate",
  },
  logMax: 500,
}

/**
 * Local optimizer cache. skillCriteria maps skill id → terse choice
 * criterion, keyed by hash of the original description so a body edit that
 * leaves the description alone never invalidates. rosterHash is the installed
 * id set the cache was built from; auto warm-up fires only when the live set
 * differs. Entries carry a format version so a future change invalidates
 * cleanly. Expensive to rebuild, so this file stays local, never synced.
 */
export interface JevData {
  skillCriteria: Record<string, { origHash: string; terse: string; v: number }>
  rosterHash: string
}

export const DATA_DEFAULTS: JevData = { skillCriteria: {}, rosterHash: "" }

/** Current cache-entry format. Bump to invalidate every stored criterion. */
export const SKILL_CRITERIA_VERSION = 1

const num = (raw: unknown, fallback: number): number =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : fallback

/** The pre-unification fields the judge controls are migrated from. */
export interface WatchdogLegacy {
  /** `features.hook_supervisor`: the old single enablement for the supervisor. */
  supervisorOn?: boolean
  /** `config.hook_supervisor.nonBlocking`: the old nonblocking switch. */
  nonBlocking?: boolean
}

/**
 * The stored judge stages, given whether the chain actually ran. A flag the
 * scope states is the operator's: it wins over every legacy field. An absent
 * flag is derived, so a chain node seeds it only while `chain` ran, and no
 * legacy field switches on a judge the old engine left inactive. The Supervisor
 * is also preserved by `features.hook_supervisor`, the one batched path outside
 * the chain. Each stage is independent: an explicit flag never moves the others.
 */
export function watchdogStageFlags(
  raw: unknown,
  legacy: WatchdogLegacy,
  chainRan: boolean,
): { jev: boolean; parent: boolean; supervisor: boolean } {
  const stored = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  // The old reader treated a blank list as every node on and never stored the
  // default separately, so a blank or absent list is the all-on posture.
  const nodes = Array.isArray(stored.nodes) ? stored.nodes.map((entry) => String(entry ?? "").trim().toLowerCase()) : null
  // A chain node ran only while the chain was on. A listed node in a
  // switched-off chain is a plan the operator never activated.
  const ran = (name: string): boolean => chainRan && (nodes === null || nodes.length === 0 || nodes.includes(name))
  const stated = (key: "judgeJev" | "judgeParent" | "judgeSupervisor"): boolean | undefined =>
    typeof stored[key] === "boolean" ? (stored[key] as boolean) : undefined
  return {
    jev: stated("judgeJev") ?? ran("jev"),
    parent: stated("judgeParent") ?? ran("parent"),
    supervisor: stated("judgeSupervisor") ?? (ran("supervisor") || legacy.supervisorOn === true),
  }
}

/**
 * The Watchdog scope's migration reader. A file written before #18 carries
 * no `watchdog` object and reads as the off-by-default scope with the chain's
 * own default values — never a new posture. A partial or corrupt object keeps
 * every field it states validly and defaults the rest, so one bad number can
 * neither unconfigure the rest nor throw the whole state read.
 *
 * The judge controls replaced `nodes` and the supervisor's `standalone` /
 * `nonBlocking` switches. `nonBlocking` becomes `judgeMode`, and the stages
 * follow `watchdogStageFlags`. Provenance is the file's own shape: a stated
 * flag is the operator's, an absent one is derived, and `saveState` never
 * materializes a derived field.
 */
export function watchdogMap(raw: unknown, legacy: WatchdogLegacy = {}): WatchdogSettings {
  const stored = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const count = (value: unknown, fallback: number, min: number): number => {
    const rounded = Math.round(num(value, fallback))
    return Number.isFinite(rounded) && rounded >= min ? rounded : fallback
  }
  const stages = watchdogStageFlags(stored, legacy, stored.chain === true)
  const judgeJev = stages.jev
  const judgeParent = stages.parent
  const judgeSupervisor = stages.supervisor
  const mode = stored.judgeMode === "nonblocking" || stored.judgeMode === "blocking" ? stored.judgeMode : undefined
  return {
    on: stored.on === true,
    judgeMode: mode ?? (legacy.nonBlocking === true ? "nonblocking" : stored.timing === "nonblocking" ? "nonblocking" : "blocking"),
    judgeJev,
    judgeParent,
    judgeSupervisor,
    sessionCap: count(stored.sessionCap, DEFAULTS.watchdog.sessionCap, 1),
    jevBatchMax: count(stored.jevBatchMax, DEFAULTS.watchdog.jevBatchMax, 1),
    jevBatchMs: count(stored.jevBatchMs, DEFAULTS.watchdog.jevBatchMs, 0),
    supervisorBatchMax: count(stored.supervisorBatchMax, DEFAULTS.watchdog.supervisorBatchMax, 1),
    supervisorBatchMs: count(stored.supervisorBatchMs, DEFAULTS.watchdog.supervisorBatchMs, 0),
    chain: stored.chain === true,
    askMode: stored.askMode === "immediate" ? "immediate" : "judged",
    judgeAsk: stored.judgeAsk !== false,
    judgeFailureVerdict:
      stored.judgeFailureVerdict === "allow" || stored.judgeFailureVerdict === "abort" ? stored.judgeFailureVerdict : "propagate",
  }
}

/**
 * Fill every known feature, so an old or partial state file cannot silently
 * enable or disable one. Only keys in FEATURES are honoured — that is what
 * stops a typo in the JSON from inventing a switch.
 */
export function featureMap(raw: unknown, legacyGate?: unknown): Record<string, boolean> {
  // `gate` was the risk hook before it became a feature, and the tool hooks
  // were renamed after it. An unmigrated file still carries the old
  // spellings, and reading only the new keys would silently flip configured
  // hooks off — including the ones that can stop a tool call.
  const stored = (raw && typeof raw === "object" ? { ...(raw as Record<string, unknown>) } : {}) as Record<string, unknown>
  if (typeof legacyGate === "boolean") stored.hook_tool_risk ??= legacyGate
  for (const feature of FEATURES) {
    for (const old of LEGACY_FEATURE_KEYS[feature.key] ?? []) stored[feature.key] ??= stored[old]
  }
  return Object.fromEntries(FEATURES.map((f) => [f.key, stored[f.key] ?? DEFAULTS.features[f.key] ?? true]))
}

/**
 * The stored config for one feature: the current key first, then the legacy
 * spellings. A legacy object is filtered to the fields whose meaning did not
 * change, so a renamed feature does not inherit thresholds that now measure
 * something else.
 */
function legacyConfig(feature: string, stored: Record<string, unknown>): Record<string, unknown> {
  const own = stored[feature]
  if (own && typeof own === "object") return own as Record<string, unknown>
  const carry = LEGACY_CONFIG_CARRY[feature] ?? []
  for (const old of LEGACY_FEATURE_KEYS[feature] ?? []) {
    const candidate = stored[old]
    if (!candidate || typeof candidate !== "object") continue
    return Object.fromEntries(Object.entries(candidate as Record<string, unknown>).filter(([k]) => carry.includes(k)))
  }
  return {}
}

/**
 * Per-feature settings, merged over FEATURE_DEFAULTS so an old or partial
 * state file cannot unconfigure a feature. Unknown features and wrong-typed
 * values are dropped the same way featureMap drops unknown switches.
 */
export function featureConfigMap(raw: unknown): Record<string, Record<string, ConfigValue>> {
  const stored = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  return Object.fromEntries(
    FEATURES.map((f) => {
      const defaults = FEATURE_DEFAULTS[f.key] ?? {}
      const own = legacyConfig(f.key, stored)
      return [
        f.key,
        Object.fromEntries(
          Object.entries(defaults).map(([k, v]) => [
            k,
            typeof v === "boolean" ? toBool(own[k], v) : typeof v === "string" ? asStr(own[k], v) : num(own[k], v),
          ]),
        ),
      ]
    }),
  )
}

const asStr = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback)

/** Stored booleans, plus the 1/0 the previous schema wrote, nothing else. */
export function toBool(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === "boolean") return raw
  if (raw === 1) return true
  if (raw === 0) return false
  return fallback
}

/** One feature's settings. The only read path the call sites use. */
export function featureConfig(feature: string): Record<string, ConfigValue> {
  const state = loadState()
  return { ...(FEATURE_DEFAULTS[feature] ?? {}), ...(state.config[feature] ?? {}) }
}

/** Number field with its default; booleans and garbage fall back. */
export function cfgNum(feature: string, key: string): number {
  const fallback = FEATURE_DEFAULTS[feature]?.[key]
  const raw = featureConfig(feature)[key] ?? fallback
  return typeof raw === "number" && Number.isFinite(raw) ? raw : typeof fallback === "number" ? fallback : 0
}

/** Boolean field with its default; the legacy 1/0 still reads correctly. */
export function cfgBool(feature: string, key: string): boolean {
  const fallback = FEATURE_DEFAULTS[feature]?.[key]
  const raw = featureConfig(feature)[key] ?? fallback
  return toBool(raw, fallback === true)
}

/** String field with its default; anything else falls back. */
export function cfgStr(feature: string, key: string): string {
  const fallback = FEATURE_DEFAULTS[feature]?.[key]
  const raw = featureConfig(feature)[key] ?? fallback
  return typeof raw === "string" ? raw : typeof fallback === "string" ? fallback : ""
}

/** Batch windows are at least one call or one millisecond. */
export function supervisorBatchMs(): number {
  return Math.max(1, Math.round(cfgNum("hook_supervisor", "batchMs")))
}

export function supervisorBatchMax(): number {
  return Math.max(1, Math.round(cfgNum("hook_supervisor", "batchMax")))
}

export function loadState(): JevState {
  let raw: any
  try {
    raw = JSON.parse(readFileSync(STATE_FILE, "utf8"))
  } catch {
    // A fresh object each time: DEFAULTS.features is module-level, and
    // setFeature mutates what loadState returns, which would otherwise rewrite
    // the defaults themselves in memory.
    return { ...DEFAULTS, features: featureMap(DEFAULTS.features), config: featureConfigMap(DEFAULTS.config) }
  }
  const str = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() ? value : fallback)
  // Migration: the global minProbability/minMargin/gateProbability seeded the
  // per-feature config, so an unmigrated file keeps its tuned thresholds
  // instead of snapping back to defaults on the first load after upgrade.
  // gateProbability was the bar for acting on a risk answer, which is what
  // hook_tool_risk.minProbability is now; the old confidence floor has no
  // counterpart, because a four-way verdict is gated by a margin instead.
  const legacy: Record<string, Record<string, number>> = {
    hook_skill_pick: {
      minProbability: num(raw.minProbability, FEATURE_DEFAULTS.hook_skill_pick.minProbability),
      minMargin: num(raw.minMargin, FEATURE_DEFAULTS.hook_skill_pick.minMargin),
    },
    hook_tool_risk: {
      minProbability: num(raw.gateProbability, FEATURE_DEFAULTS.hook_tool_risk.minProbability),
    },
  }
  const storedConfig = raw.config && typeof raw.config === "object" ? raw.config : {}
  // Deep-merge per feature: a stored partial config (say, only timeout) must
  // not wipe the legacy threshold seeds for the same feature. A file written
  // before the rename carries the config under the old feature keys, and only
  // the fields whose meaning survived the rename are carried over.
  const merged: Record<string, Record<string, number>> = {}
  for (const f of FEATURES) {
    const fromLegacy = legacy[f.key] ?? {}
    const fromStored = legacyConfig(f.key, storedConfig as Record<string, unknown>)
    merged[f.key] = { ...fromLegacy, ...fromStored }
  }
  const features = featureMap(raw.features, raw.gate)
  return {
    endpoint: str(raw.endpoint, DEFAULTS.endpoint),
    model: str(raw.model, DEFAULTS.model),
    keyEnv: str(raw.keyEnv, DEFAULTS.keyEnv),
    keyFile: str(raw.keyFile, DEFAULTS.keyFile),
    protocol: raw.protocol === "chat" || raw.protocol === "opencode" ? raw.protocol : "systemone",
    think: raw.think === true,
    enabled: raw.enabled !== false,
    toast: raw.toast === true,
    // Both field names read the same setting.
    yoloAsk: (raw.yoloAsk ?? raw.yoloPropagate) === "no-op" ? "no-op" : "block-notify",
    approveTtl: Math.max(0, Math.round(num(raw.approveTtl, DEFAULTS.approveTtl))),
    sidebar: raw.sidebar !== false,
    sidebarCount: Math.min(20, Math.max(1, Math.round(num(raw.sidebarCount, DEFAULTS.sidebarCount)))),
    sidebarSubject: raw.sidebarSubject !== false,
    features: features,
    config: featureConfigMap(merged),
    logMax: Math.max(10, Math.round(num(raw.logMax, DEFAULTS.logMax))),
    watchdog: watchdogMap(raw.watchdog, {
      supervisorOn: features.hook_supervisor === true,
      nonBlocking: toBool((raw.config?.hook_supervisor as Record<string, unknown> | undefined)?.nonBlocking, false),
    }),
  }
}

/**
 * The parsed state file as it sits on disk, before any fill or migration
 * reads it. Migration reporting compares this with the filled result; the
 * value never round-trips into settings consumers.
 */
export function readRawState(): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(STATE_FILE, "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** Read the local optimizer cache. A missing or corrupt file is empty cache. */
export function loadData(): JevData {
  let raw: any
  try {
    raw = JSON.parse(readFileSync(DATA_FILE, "utf8"))
  } catch {
    return { skillCriteria: {}, rosterHash: "" }
  }
  return {
    skillCriteria: skillCriteriaMap(raw.skillCriteria),
    rosterHash: typeof raw.rosterHash === "string" ? raw.rosterHash : "",
  }
}

/**
 * Write a state or cache file at 0600. The mode option applies only when the
 * file is created, so the chmod is what fixes an existing 0644 file.
 */
function writePrivate(path: string, text: string): void {
  writeFileSync(path, text, { encoding: "utf8", mode: 0o600 })
  chmodSync(path, 0o600)
}

export function saveData(patch: Partial<JevData>): JevData {
  const next = { ...loadData(), ...patch }
  mkdirSync(dirnameOf(DATA_FILE), { recursive: true })
  writePrivate(DATA_FILE, `${JSON.stringify(next, null, 2)}\n`)
  return next
}

/**
 * Stored optimizer cache. Only entries matching the current version with a
 * non-empty terse string survive; anything else is dropped so a corrupt or
 * foreign-format entry can never poison the roster.
 */
export function skillCriteriaMap(raw: unknown): JevData["skillCriteria"] {
  const stored = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const out: JevData["skillCriteria"] = {}
  for (const [id, entry] of Object.entries(stored)) {
    if (!entry || typeof entry !== "object") continue
    const e = entry as Record<string, unknown>
    if (e.v !== SKILL_CRITERIA_VERSION) continue
    if (typeof e.origHash !== "string" || !e.origHash) continue
    if (typeof e.terse !== "string" || !e.terse.trim() || e.terse.length > 400) continue
    out[id] = { origHash: e.origHash, terse: e.terse.trim(), v: SKILL_CRITERIA_VERSION }
  }
  return out
}

export function setSkillCriterion(id: string, origHash: string, terse: string): void {
  const next = loadData()
  next.skillCriteria[id] = { origHash, terse: terse.trim().slice(0, 400), v: SKILL_CRITERIA_VERSION }
  saveData({ skillCriteria: next.skillCriteria })
}

export function setFeatureConfig(feature: string, key: string, value: ConfigValue): void {
  if (!(feature in FEATURE_DEFAULTS)) throw new Error(`unknown jev feature: ${feature}`)
  const known = FEATURE_DEFAULTS[feature]?.[key]
  if (known === undefined) throw new Error(`unknown jev config key: ${feature}.${key}`)
  if (typeof known === "boolean") {
    if (typeof value !== "boolean") throw new Error(`${feature}.${key} takes true/false`)
  } else if (typeof known === "string") {
    if (typeof value !== "string") throw new Error(`${feature}.${key} takes text`)
  } else if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${feature}.${key} takes a number`)
  }
  const next = loadState()
  next.config[feature] = { ...(next.config[feature] ?? {}), [key]: value }
  saveState({ config: next.config })
}

export function setLogMax(value: number): number {
  const max = Math.max(10, Math.round(value))
  saveState({ logMax: max })
  return max
}

/** The master switch. Off means nothing leaves the machine and nothing spends. */
export function pluginEnabled(): boolean {
  return loadState().enabled
}

export function setEnabled(on: boolean): boolean {
  saveState({ enabled: on })
  return on
}

/**
 * The feature's own setting, ignoring the master switch. For display: you
 * configure the features while the plugin is off, and they keep their values.
 */
export function featureStored(key: string): boolean {
  return loadState().features[key] ?? true
}

/**
 * Whether a feature may actually run: the master switch, and then the feature.
 * Every call site uses this, so turning the plugin off needs no other change.
 */
export function featureOn(key: string): boolean {
  return pluginEnabled() && featureStored(key)
}

/**
 * Whether a logged call is announced as a toast: the global switch, then the
 * feature's own `toast` field. Read fresh, so flipping either takes effect on
 * the next poll without a restart.
 */
export function toastsOn(hook: string): boolean {
  if (!pluginEnabled() || !loadState().toast) return false
  if (!FEATURES.some((f) => f.key === hook)) return false
  return cfgBool(hook, "toast")
}

/**
 * The entries newer than `after`, oldest first, plus the timestamp to pass on
 * the next read. Takes log rows newest-first, as `readLog` returns them. A
 * backwards clock jump moves `after` back to the newest entry rather than
 * leaving it in the future, where it would mute every later toast.
 */
export function newSince(rows: any[], after: string): { fresh: any[]; after: string } {
  const fresh = rows.filter((r) => typeof r?.ts === "string" && r.ts > after)
  if (fresh.length) {
    fresh.reverse()
    return { fresh, after: fresh[0].ts }
  }
  const newest = rows[0]?.ts
  return { fresh: [], after: typeof newest === "string" && newest < after ? newest : after }
}

/** The tool call a hook judged, in one clipped line. What the log already stores, shortened for a toast. */
const TOOL_CLIP = 120

function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim()
  return one.length > max ? `${one.slice(0, max)}…` : one
}

/**
 * One decision as `risky (0.87)`: the label a person reads first, then the
 * probability, because the number is what the gate compares and a bare boolean
 * hides it. A weak answer says so, because a confident-looking 0.51 is a lie.
 */
function describe(d: any): string {
  const pct = typeof d?.probability === "number" ? ` (${d.probability.toFixed(2)})` : ""
  const low = d?.confident ? "" : " (low)"
  // A noul is a yes or no about a named rule, so the id carries the meaning.
  if (d?.kind === "noul") return `${d?.id}=${d.value ? "yes" : "no"}${pct}${low}`
  return `${d?.id}=${JSON.stringify(d?.value)}${pct}${low}`
}

/**
 * The headline of a toast: the feature, the verdict, and how sure it is.
 * A call that logged no explicit verdict takes the first decision's answer,
 * so every toast reads the same way.
 */
function headline(row: any): { label: string; probability?: number; low?: boolean; fromDecision: boolean } {
  const verdict = typeof row?.verdict === "string" ? row.verdict : ""
  if (verdict) {
    const probability = typeof row?.confidence === "number" ? row.confidence : undefined
    return { label: verdict, probability, fromDecision: false }
  }
  const first = Array.isArray(row?.decisions) ? row.decisions[0] : undefined
  if (!first) return { label: "", fromDecision: false }
  const label =
    first.kind === "noul"
      ? `${first.id}=${first.value ? "yes" : "no"}`
      : typeof first.value === "string"
        ? first.value
        : String(first.value ?? "")
  return {
    label,
    probability: typeof first.probability === "number" ? first.probability : undefined,
    low: first.confident === false,
    fromDecision: true,
  }
}

/**
 * The toast for a logged call: a `jev (<hook>)` title over one bullet per
 * fact — the verdict with the probability the gate compared, the tool
 * call it judged, and the tokens it cost:
 *
 * ```
 * jev (hook_risk)
 *
 * * not risky (0.05)
 * * shell command: rm -rf ./build
 * * 120tok
 * ```
 */
export function toastLine(row: any): { title: string; message: string; variant: "info" | "error" } | null {
  const hook = typeof row?.hook === "string" ? row.hook : ""
  if (!hook) return null
  const { label, probability, low, fromDecision } = headline(row)
  const title = label
    ? `${hook}: ${label}${probability === undefined ? "" : ` (${probability.toFixed(2)})`}${low ? " (low)" : ""}`
    : hook
  const bullets: string[] = []

  if (row.error) return { title, message: `* ${clip(String(row.error), 200)}`, variant: "error" }
  if (row.skipped) return { title, message: `* ${clip(String(row.skipped), 200)}`, variant: "info" }

  // A blocked call says what to do rather than the arithmetic: the user has
  // to know what stopped and how to let it through.
  if (row.blocked) {
    bullets.push(`blocked: ${clip(String(row.blocked), 160)}`)
    if (row.token) bullets.push(`approve: /jev-approve ${row.token}`)
    if (row.subject) bullets.push(clip(String(row.subject), TOOL_CLIP))
    return { title, message: bullets.map((b) => `* ${b}`).join("\n"), variant: "error" }
  }

  const decisions = Array.isArray(row.decisions) ? row.decisions : []
  // The rules that fired, not every rule that was scored.
  const rules = Array.isArray(row.rules) ? row.rules : []
  if (rules.length) {
    for (const r of rules.filter((rule: any) => rule?.violated)) {
      bullets.push(`${r.id}=yes (${Number(r.probability).toFixed(2)})`)
    }
  } else {
    // The decision that became the headline is not repeated.
    for (const d of decisions) {
      if (fromDecision ? d === decisions[0] : typeof d?.value === "string" && d.value === label) continue
      bullets.push(describe(d))
    }
  }
  if (row.subject) bullets.push(clip(String(row.subject), TOOL_CLIP))
  if (row.inputTokens) bullets.push(`${row.inputTokens}tok`)
  if (!bullets.length) return { title, message: "* no detail recorded", variant: "info" }
  return { title, message: bullets.map((b) => `* ${b}`).join("\n"), variant: "info" }
}

/**
 * Whether a logged call is worth announcing.
 *
 * The feature's own list of outcomes decides: a routine answer stays quiet, a
 * blocked one does not. The list holds what happened to the call — `allow`,
 * `propagate`, `deny`, `abort` — and `all` announces everything.
 *
 * Two entries never announce: a skip (nothing was decided, so there is
 * nothing to say) and a feature with no list of its own.
 */
export function toastOutcomeAllowed(row: any): boolean {
  // Nothing was decided, so there is nothing to say.
  if (row?.skipped && !row?.verdict && !(Array.isArray(row?.decisions) && row.decisions.length)) return false
  // The plugin did not act on it, so it is not a decision worth announcing.
  if (!rowActed(row)) return false
  const hook = typeof row?.hook === "string" ? row.hook : ""
  const feature = FEATURES.find((f) => f.key === hook)
  if (!feature) return true
  const raw = featureConfig(feature.key).toastOutcomes
  // A feature with no list of its own always announces.
  if (typeof raw !== "string") return true
  const list = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  if (list.includes("all")) return true
  const outcome = typeof row?.outcome === "string" ? row.outcome.toLowerCase() : ""
  if (!outcome) return true
  return list.includes(outcome)
}

/**
 * A webhook URL is a credential. Show the host and the tail, never the whole
 * thing: a settings screen gets pasted into screenshots.
 */
export function maskUrl(url: string): string {
  const text = String(url ?? "").trim()
  if (!text) return ""
  try {
    const parsed = new URL(text)
    const tail = parsed.pathname.split("/").filter(Boolean).at(-1) ?? ""
    return `${parsed.host}/…/${tail.slice(0, 6)}`
  } catch {
    return text.slice(0, 12) + "…"
  }
}

/**
 * Whether the plugin acted on this call. Its own verdict counts, and so does
 * an answer it was confident enough to use: the skill picker injects advice
 * only when it is sure, so a doubtful pick is not a decision and is not
 * shown. An error is always worth showing.
 */
export function rowActed(row: any): boolean {
  if (row?.error) return true
  // The hook says whether it acted on the call.
  if (typeof row?.acted === "boolean") return row.acted
  const decision = Array.isArray(row?.decisions) ? row.decisions[0] : undefined
  return decision?.confident === true
}

/** The short hook names the sidebar uses; the full ones are too wide. */
export const HOOK_SHORT: Record<string, string> = {
  hook_skill_pick: "pick",
  hook_tool_risk: "risk",
  hook_tool_standard: "rules",
  hook_supervisor: "super",
}

/** One sidebar line: the hook, the verdict, the confidence. Terse on purpose. */
/** The whole sidebar line, prefix included: the sidebar is this wide. */
const SIDEBAR_TOTAL = 36

/**
 * The kind of a provider failure, in a few characters: the status code, or
 * the shape of the failure. A dead provider fails on every call and the
 * message changes every time (the quota's reset countdown moves), so the kind
 * is what tells two failures apart.
 */
function errorKind(error: unknown): string {
  const text = String(error ?? "")
  const status = text.match(/Jev HTTP (\d+)/)
  if (status) return status[1]
  if (/timed out/i.test(text)) return "timeout"
  if (/unreachable/i.test(text)) return "down"
  return "?"
}

export function sidebarLine(row: any): string | null {
  const short = HOOK_SHORT[String(row?.hook ?? "")] ?? String(row?.hook ?? "?")
  // A failure is shown: a provider that is down makes every call fail, and a
  // silent sidebar cannot tell that from "nothing happened".
  if (row?.error) return `${short} err ${errorKind(row.error)}`
  // A call the plugin did not act on is not a decision.
  if (!rowActed(row)) return null
  const { label } = headline(row)
  // A skip decided nothing, so it says nothing here either.
  if (!label) return null
  const prefix = `${short} ${label} `
  return `${prefix}${sidebarDetail(row, SIDEBAR_TOTAL - prefix.length)}`.trimEnd()
}

/**
 * The sidebar lines for the log rows, newest first. A row the sidebar does
 * not show is left out, and the same line twice in a row is one line: a
 * provider that fails on every call would otherwise fill the sidebar with
 * the same failure.
 */
export function sidebarLines(rows: any[], count: number): string[] {
  const lines: string[] = []
  let last = ""
  for (const row of rows) {
    if (!HOOK_SHORT[String(row?.hook ?? "")]) continue
    const line = sidebarLine(row)
    if (!line || line === last) continue
    last = line
    lines.push(line)
    if (lines.length >= count) break
  }
  return lines
}

/**
 * The call itself, in the space the line has: the subject without the action
 * prefix it already carries ("shell: rm -rf ./build" -> "rm -rf ./build").
 */
function sidebarDetail(row: any, budget: number): string {
  const subject = String(row?.subject ?? "").replace(/\s+/g, " ").trim()
  // clip adds the ellipsis on top of the budget, so it gets one less.
  return clip(subject.replace(/^[a-z_]+:\s*/, ""), Math.max(3, budget - 1))
}

export function setFeature(key: string, on: boolean): boolean {
  if (!FEATURES.some((f) => f.key === key)) throw new Error(`unknown jev feature: ${key}`)
  const next = loadState()
  next.features[key] = on
  saveState({ features: next.features })
  return on
}

export function saveState(patch: Partial<JevState>): JevState {
  const next = { ...loadState(), ...patch }
  // A write that leaves the Watchdog scope alone keeps the file's own scope
  // verbatim. Writing the filled scope here would materialize migration-derived
  // judge flags, erasing the difference between "operator stated" and "derived"
  // that the environment-armed chain depends on.
  if (!("watchdog" in patch)) {
    const raw = readRawState()
    if (raw && "watchdog" in raw) next.watchdog = raw.watchdog as WatchdogSettings
    else delete (next as Partial<JevState>).watchdog
  }
  mkdirSync(dirnameOf(STATE_FILE), { recursive: true })
  writePrivate(STATE_FILE, `${JSON.stringify(next, null, 2)}\n`)
  return next
}

/**
 * Write one Watchdog key onto the scope the file already holds, so every other
 * field keeps its provenance. A derived flag stays absent; an operator-stated
 * one stays as it was.
 */
export function saveWatchdogSetting<K extends keyof WatchdogSettings>(key: K, value: WatchdogSettings[K]): void {
  const raw = readRawState()?.watchdog
  const scope = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  saveState({ watchdog: { ...scope, [key]: value } as WatchdogSettings })
}

/**
 * One-shot move of the state file from the config root into data/: the state
 * is machine-local (an endpoint, a key path) and the config root is what
 * syncs. The old file stays where it is as the rollback path.
 */
export function migrateStatePath(oldPath = join(CONFIG_DIR, "jev-state.json"), newPath = STATE_FILE): "skipped" | "migrated" {
  if (oldPath === newPath || !existsSync(oldPath) || existsSync(newPath)) return "skipped"
  try {
    const raw = readFileSync(oldPath, "utf8")
    mkdirSync(dirnameOf(newPath), { recursive: true })
    writePrivate(newPath, raw)
    return "migrated"
  } catch {
    return "skipped"
  }
}

/** Where the key came from, for status output. The value is never returned. */
export function keySource(): { present: boolean; from: string } {
  const state = loadState()
  for (const name of state.keyEnv.split(",").map((s) => s.trim()).filter(Boolean)) {
    if ((process.env[name] ?? "").trim()) return { present: true, from: `$${name}` }
  }
  try {
    if (existsSync(state.keyFile) && readFileSync(state.keyFile, "utf8").trim()) {
      return { present: true, from: state.keyFile }
    }
  } catch {}
  return { present: false, from: "none" }
}

export function resolveKey(state: JevState = loadState()): string | null {
  for (const name of state.keyEnv.split(",").map((s) => s.trim()).filter(Boolean)) {
    const value = (process.env[name] ?? "").trim()
    if (value) return value
  }
  try {
    if (existsSync(state.keyFile)) {
      const value = readFileSync(state.keyFile, "utf8").trim()
      if (value) return value
    }
  } catch {}
  return null
}

/** Write the key to the configured file at 0600. Used by /jev-key. */
export function writeKey(value: string): string {
  const target = loadState().keyFile
  mkdirSync(dirnameOf(target), { recursive: true })
  writeFileSync(target, `${value}\n`, { encoding: "utf8", mode: 0o600 })
  chmodSync(target, 0o600)
  return target
}

function dirnameOf(path: string): string {
  const i = path.lastIndexOf("/")
  return i > 0 ? path.slice(0, i) : "."
}

const logListeners = new Set<() => void>()

/** Subscribe to successful call-log appends. Returns an unsubscribe function. */
export function onLog(listener: () => void): () => void {
  logListeners.add(listener)
  return () => {
    logListeners.delete(listener)
  }
}

function notifyLog(): void {
  for (const listener of logListeners) {
    try {
      listener()
    } catch {}
  }
}

/** Append one line per call. Never records the key. */
let logWrites = 0
export function logCall(entry: Record<string, unknown>): void {
  let appended = false
  try {
    mkdirSync(dirnameOf(LOG_FILE), { recursive: true })
    // 0600: a logged payload is a shell command or file body, redacted but not
    // secret-free.
    writeFileSync(LOG_FILE, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, { flag: "a", mode: 0o600 })
    chmodSync(LOG_FILE, 0o600)
    appended = true
    // The log is unbounded by nature; prune to the configured tail. Every 16th
    // write, not every write: one read+rewrite is amortized over 15 appends,
    // and a 16-call burst between prunes stays well under any sane logMax.
    if (++logWrites % 16 === 0) pruneLog()
  } catch {}
  if (appended) notifyLog()
}

/** Keep the last `logMax` non-empty lines. Safe no-op on a missing log. */
export function pruneLog(): void {
  try {
    const max = loadState().logMax
    const lines = readFileSync(LOG_FILE, "utf8").split("\n").filter(Boolean)
    if (lines.length <= max) return
    writeFileSync(LOG_FILE, `${lines.slice(-max).join("\n")}\n`, { mode: 0o600 })
    chmodSync(LOG_FILE, 0o600)
  } catch {}
}

export function readLog(limit = 40): any[] {
  try {
    return readFileSync(LOG_FILE, "utf8")
      .split("\n")
      .filter(Boolean)
      .slice(-limit)
      .reverse()
      .flatMap((line) => {
        try {
          return [JSON.parse(line)]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

/** Jev bills input tokens only: $0.04 per million. */
export const USD_PER_MILLION_TOKENS = 0.04

export function spend(): { calls: number; tokens: number; usd: number } {
  const rows = readLog(1000)
  const tokens = rows.reduce((sum, row: any) => sum + (row.inputTokens ?? 0), 0)
  return { calls: rows.length, tokens, usd: (tokens / 1_000_000) * USD_PER_MILLION_TOKENS }
}

/**
 * One-shot migration from the old single-dir layout:
 *   ~/.config/fazuh-agent/data/jev-state.json → settings + cache split
 *   ~/.config/fazuh-agent/data/jev-calls.jsonl → the local home
 *
 * Runs only when the old file exists and target.state does not, so it fires
 * once and never touches an already-migrated install. The old state file is
 * left in place as the rollback path. An existing data file is never
 * overwritten: the previous split layout already kept the cache there.
 */
export function migrateLegacyLayout(
  oldDir = join(homedir(), ".config", "fazuh-agent", "data"),
  target = { state: STATE_FILE, data: DATA_FILE, log: LOG_FILE },
): "skipped" | "migrated" {
  const oldState = join(oldDir, "jev-state.json")
  const oldLog = join(oldDir, "jev-calls.jsonl")
  if (!existsSync(oldState) || existsSync(target.state)) return "skipped"
  let raw: any
  try {
    raw = JSON.parse(readFileSync(oldState, "utf8"))
  } catch {
    return "skipped"
  }
  // Split: skillCriteria + rosterHash move to the data file.
  const data: JevData = {
    skillCriteria: skillCriteriaMap(raw.skillCriteria),
    rosterHash: typeof raw.rosterHash === "string" ? raw.rosterHash : "",
  }
  delete raw.skillCriteria
  delete raw.rosterHash
  mkdirSync(dirnameOf(target.state), { recursive: true })
  writePrivate(target.state, `${JSON.stringify(raw, null, 2)}\n`)
  mkdirSync(dirnameOf(target.data), { recursive: true })
  if (!existsSync(target.data)) writePrivate(target.data, `${JSON.stringify(data, null, 2)}\n`)
  // Move the log to the local home.
  if (existsSync(oldLog) && !existsSync(target.log)) {
    mkdirSync(dirnameOf(target.log), { recursive: true })
    writeFileSync(target.log, readFileSync(oldLog, "utf8"), { mode: 0o600 })
    chmodSync(target.log, 0o600)
  }
  // Old state file left in place as the rollback path; target.state now
  // exists, so this never runs again.
  return "migrated"
}

/** Move the optimizer cache out of the old XDG data home. */
export function migrateDataFile(
  oldPath = join(homedir(), ".local", "share", "fazuh-agent", "jev-data.json"),
  newPath = DATA_FILE,
): "skipped" | "migrated" {
  if (!existsSync(oldPath) || existsSync(newPath)) return "skipped"
  try {
    mkdirSync(dirnameOf(newPath), { recursive: true })
    writePrivate(newPath, readFileSync(oldPath, "utf8"))
    return "migrated"
  } catch {
    return "skipped"
  }
}

/** Move the machine-local files out of the old XDG state home. */
export function migrateLocalState(
  oldDir = join(homedir(), ".local", "state", "fazuh-agent"),
  target = { approvals: APPROVALS_FILE, grants: GRANTS_FILE, log: LOG_FILE, tuiLog: TUI_LOG_FILE },
): "skipped" | "migrated" {
  const files: Array<[string, string]> = [
    ["jev-approvals.json", target.approvals],
    ["jev-grants.json", target.grants],
    ["jev-calls.jsonl", target.log],
    ["jev-tui.log", target.tuiLog],
  ]
  let moved = false
  for (const [name, to] of files) {
    const from = join(oldDir, name)
    if (!existsSync(from) || existsSync(to)) continue
    try {
      mkdirSync(dirnameOf(to), { recursive: true })
      writeFileSync(to, readFileSync(from, "utf8"), { mode: 0o600 })
      chmodSync(to, 0o600)
      moved = true
    } catch {}
  }
  return moved ? "migrated" : "skipped"
}

// Guarded at the call site: with env overrides (tests) the defaults still
// point at the real home while targets redirect to scratch, which would
// migrate live files into a temp dir.
if (
  ![
    "OPENCODE_JEV_STATE_HOME",
    "OPENCODE_JEV_CONFIG_DIR",
    "OPENCODE_JEV_SECRET_DIR",
    "JEV_CONFIG_DIR",
    "JEV_DATA_DIR",
    "JEV_DATA_HOME",
    "JEV_STATE_HOME",
    "JEV_SECRET_DIR",
  ].some((name) => process.env[name])
) {
  migrateDataFile()
  migrateLegacyLayout()
  migrateStatePath()
  migrateLocalState()
}
