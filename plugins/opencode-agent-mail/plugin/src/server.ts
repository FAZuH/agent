import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { Plugin } from "@opencode/plugin"
import {
  errorCode,
  errorMessage,
  McpMailClient,
  type MailClientFactory,
  type MailClientLike,
} from "./mailclient.js"
import {
  descriptionFor,
  eventDedupeKey,
  eventMessageID,
  formatExpiryNotice,
  formatMailDigest,
  formatMailNotice,
  isProjectEvent,
  toNoticeItem,
  type MailEventLike,
  type MailNoticeItem,
} from "./format.js"

export { errorCode, errorMessage, MailError, McpMailClient, parseMcpResponse } from "./mailclient.js"
export type { MailClientFactory, MailClientLike } from "./mailclient.js"
export {
  descriptionFor,
  escapePeerText,
  formatExpiryNotice,
  formatMailDigest,
  formatMailNotice,
} from "./format.js"

const SOURCE = "agent-mail"
const STATE_KEY = "state.v1"
const TOOL_ID = "mail_whoami"
export const MAX_WAKES = 3
export const MAX_NOTIFIED_IDS = 200
const MAX_IDENTITIES_PER_CLIENT = 32
const DIGEST_THRESHOLD = 3
const MAX_BACKOFF_MS = 60_000
const DEFAULT_MAIL_HOST = "100.64.0.29"
const DEFAULT_MAIL_URL = `http://${DEFAULT_MAIL_HOST}:8765/mcp/`

interface WatchState {
  name: string
  projectKey: string
  cursor: number | null
}

interface SessionState {
  name: string
  projectKey: string
  cursor: number | null
  wakes: number
  // Bounded ring of message ids already notified to this session: one mail
  // notifies once per session even across reconnects/restarts. The cursor
  // covers the normal path; the ring covers replays after a cursor reset.
  notified?: string[]
  // Other identities this session reads mail for, e.g. an old name after its
  // state entry was lost. Each watch keeps its own cursor.
  watches?: WatchState[]
}

interface State {
  sessions: Record<string, SessionState>
}

interface MailWatchStatus {
  identity: { name: string; projectKey: string } | null
  watches: Array<{ name: string; projectKey: string }>
  wakeEnabled: boolean
  wakes: number
  maxWakes: number
  busy: boolean
  canWake: boolean
}

// Pure read-only view of what wakes this session. No identity is created, no
// state is mutated, and no mail client or session lookup is touched.
function mailWatchStatus(
  sessions: Record<string, SessionState | undefined>,
  sessionID: string,
  busy: boolean,
  wakeEnabled: boolean,
): MailWatchStatus {
  const entry = sessions[sessionID]
  if (!entry?.name) {
    return {
      identity: null,
      watches: [],
      wakeEnabled,
      wakes: 0,
      maxWakes: MAX_WAKES,
      busy,
      canWake: false,
    }
  }
  const watches = (entry.watches ?? [])
    .filter((watch) => watch.name !== entry.name)
    .map((watch) => ({ name: watch.name, projectKey: watch.projectKey }))
  const wakes = entry.wakes
  return {
    identity: { name: entry.name, projectKey: entry.projectKey },
    watches,
    wakeEnabled,
    wakes,
    maxWakes: MAX_WAKES,
    busy,
    canWake: wakeEnabled && !busy && wakes < MAX_WAKES,
  }
}

function wakeStatusLabel(status: MailWatchStatus): string {
  if (!status.wakeEnabled) return "cannot be woken"
  const reasons: string[] = []
  if (status.busy) reasons.push("busy (notice queued, not resumed)")
  if (status.wakes >= status.maxWakes) reasons.push("wake cap reached")
  return reasons.length > 0 ? reasons.join(", ") : "can be woken"
}

function formatMailWatchStatus(status: MailWatchStatus): string {
  if (!status.identity) return "No mail identity for this session. Call mail_register to create one."
  const identity = `Identity: ${status.identity.name} (primary, project ${status.identity.projectKey})`
  const watches =
    status.watches.length === 0
      ? "Watches: no extra watches"
      : `Watches: ${status.watches
          .map((watch) => `${watch.name} (extra, project ${watch.projectKey})`)
          .join(", ")}`
  const wake = `Wake: ${status.wakeEnabled ? "enabled" : "disabled"}, wakes ${status.wakes}/${status.maxWakes}, ${wakeStatusLabel(status)}`
  return [identity, watches, wake].join("\n")
}

interface Shard {
  client: MailClientLike
  held: Set<string>
  ensuredProjects: Set<string>
  bound: boolean
}

// The server loads this plugin once per open location, in one JavaScript realm,
// and every load shares one storage key. Whatever must exist once per process
// lives here; hooks and the tool stay per instance.
interface Runtime {
  // In join order: the first ready member polls, the rest stand by.
  members: Set<{ ready: boolean }>
  sweeping: boolean
  state: State
  loaded?: Promise<void>
  shards: Shard[]
  unboundShard?: Shard
  modelCache: Map<string, string>
  ensuring: Map<string, Promise<SessionState>>
  createdThisProcess: Set<string>
  primed: Set<string>
  // Sessions with a running execution. Their notices never ask to resume.
  busy: Set<string>
}

// Bump the version when Runtime changes shape: a hot reload keeps the old object.
const RUNTIME_KEY = Symbol.for("fazuh.agent-mail.runtime.v1")
const runtimeHost = globalThis as { [RUNTIME_KEY]?: Runtime }

const newRuntime = (): Runtime => ({
  members: new Set(),
  sweeping: false,
  state: { sessions: {} },
  shards: [],
  modelCache: new Map(),
  ensuring: new Map(),
  createdThisProcess: new Set(),
  primed: new Set(),
  busy: new Set(),
})

function parseBoolean(name: string, value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value !== "boolean") throw new Error(`opencode-agent-mail ${name} option must be a boolean`)
  return value
}

function parseString(name: string, value: unknown, fallback?: string): string | undefined {
  if (value === undefined) return fallback
  if (typeof value !== "string") throw new Error(`opencode-agent-mail ${name} option must be a string`)
  return value
}

function parsePollInterval(value: unknown): number {
  if (value === undefined) return 5000
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    throw new Error("opencode-agent-mail pollIntervalMs option must be a positive number")
  return value
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function modelLabel(model: unknown): string | undefined {
  if (typeof model === "string" && model.length > 0) return model
  const record = asRecord(model)
  if (!record) return undefined
  const providerID = record.providerID
  const id = record.id
  if (typeof providerID === "string" && providerID.length > 0 && typeof id === "string" && id.length > 0)
    return `${providerID}/${id}`
  if (typeof id === "string" && id.length > 0) return id
  return undefined
}

function canonicalProject(dir: string): string {
  try {
    const common = execFileSync("git", ["-C", dir, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    if (!common) return dir
    const gitDir = isAbsolute(common) ? common : resolve(dir, common)
    return basename(gitDir) === ".git" ? dirname(gitDir) : gitDir
  } catch {
    return dir
  }
}

function eventsOf(value: unknown): MailEventLike[] {
  if (Array.isArray(value)) return value.filter((item) => asRecord(item) !== undefined) as MailEventLike[]
  const record = asRecord(value)
  const events = record?.events
  return Array.isArray(events) ? (events.filter((item) => asRecord(item) !== undefined) as MailEventLike[]) : []
}

function inboxOf(value: unknown): MailEventLike[] {
  if (Array.isArray(value)) return value.filter((item) => asRecord(item) !== undefined) as MailEventLike[]
  const record = asRecord(value)
  const messages = record?.messages
  return Array.isArray(messages) ? (messages.filter((item) => asRecord(item) !== undefined) as MailEventLike[]) : []
}

function numberField(value: unknown, field: string): number | undefined {
  const record = asRecord(value)
  const fieldValue = record?.[field]
  return typeof fieldValue === "number" && Number.isFinite(fieldValue) ? fieldValue : undefined
}

function lastEventCursor(events: MailEventLike[]): number | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const cursor = events[index].cursor
    if (typeof cursor === "number" && Number.isFinite(cursor)) return cursor
  }
  return undefined
}

export function hasNotified(entry: SessionState, messageID: string | undefined): boolean {
  return messageID !== undefined && (entry.notified ?? []).includes(messageID)
}

export function markNotified(entry: SessionState, messageID: string | undefined): void {
  if (!messageID) return
  const notified = entry.notified ?? (entry.notified = [])
  if (notified.includes(messageID)) return
  notified.push(messageID)
  if (notified.length > MAX_NOTIFIED_IDS) notified.splice(0, notified.length - MAX_NOTIFIED_IDS)
}

function isCursorExpired(error: unknown): boolean {
  return errorCode(error) === "CURSOR_EXPIRED" || errorMessage(error).includes("CURSOR_EXPIRED")
}

// Local config discovery: dir-discovered plugins receive no options entry
// in v2 (a "plugins" entry with a bare package name is treated as npm), so
// fall back to env, then a machine-local plugin.json, then Agent Mail's own
// config.env (HTTP_HOST/HTTP_PORT/HTTP_BEARER_TOKEN written by its installer).
// Final fallbacks are the prod endpoint and ~/.config/mcp-agent-mail/http-token.
function readConfigEnv(path: string): Map<string, string> {
  const values = new Map<string, string>()
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith("#")) continue
      const eq = trimmed.indexOf("=")
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "")
      values.set(key, value)
    }
  } catch {
    // optional discovery source
  }
  return values
}

function readJsonConfig(path: string): Record<string, unknown> | undefined {
  try {
    const record = asRecord(JSON.parse(readFileSync(path, "utf8")) as unknown)
    return record
  } catch {
    return undefined
  }
}

function stringField(record: Record<string, unknown> | undefined, field: string): string | undefined {
  const value = record?.[field]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

export function discoveredConfig(): { url?: string; token?: string; tokenFile?: string } {
  const home = homedir()
  const pluginConfig = readJsonConfig(
    process.env.AGENT_MAIL_PLUGIN_CONFIG ?? join(home, ".config", "mcp-agent-mail", "plugin.json"),
  )
  const amConfig = readConfigEnv(
    process.env.AGENT_MAIL_CONFIG ?? join(home, ".config", "mcp-agent-mail", "config.env"),
  )
  const host = amConfig.get("HTTP_HOST") ?? DEFAULT_MAIL_HOST
  const port = amConfig.get("HTTP_PORT") ?? "8765"
  const path = amConfig.get("HTTP_PATH") ?? "/mcp/"
  const amUrl = `http://${host}:${port}${path.startsWith("/") ? path : `/${path}`}`
  return {
    url: stringField(pluginConfig, "url") ?? (amConfig.size > 0 ? amUrl : undefined),
    token: stringField(pluginConfig, "token") ?? amConfig.get("HTTP_BEARER_TOKEN"),
    tokenFile: stringField(pluginConfig, "tokenFile"),
  }
}

function defaultTokenFilePath(): string {
  return join(homedir(), ".config", "mcp-agent-mail", "http-token")
}

const server = Plugin.define({
  id: "agent-mail",
  async setup(ctx) {
    const discovered = ctx.options._mailClientFactory ? {} : discoveredConfig()
    const url = parseString(
      "url",
      ctx.options.url,
      process.env.AGENT_MAIL_URL ?? discovered.url ?? DEFAULT_MAIL_URL,
    )!
    const tokenOption = parseString(
      "token",
      ctx.options.token,
      process.env.AGENT_MAIL_BEARER_TOKEN ?? discovered.token,
    )
    const tokenFileOption = parseString(
      "tokenFile",
      ctx.options.tokenFile,
      process.env.AGENT_MAIL_BEARER_TOKEN_FILE ?? discovered.tokenFile,
    )
    const projectKeyOption = parseString("projectKey", ctx.options.projectKey)
    if (projectKeyOption !== undefined && projectKeyOption.trim().length === 0)
      throw new Error("opencode-agent-mail projectKey option must be a non-empty string")
    const pollIntervalMs = parsePollInterval(ctx.options.pollIntervalMs)
    const wake = parseBoolean("wake", ctx.options.wake, true)
    const factoryOption = ctx.options._mailClientFactory
    const factory: MailClientFactory =
      typeof factoryOption === "function"
        ? (factoryOption as MailClientFactory)
        : (config) => new McpMailClient(config.url, config.token)

    const resolveToken = (): string | undefined => {
      if (tokenOption) return tokenOption
      if (!tokenFileOption) {
        try {
          const trimmed = readFileSync(defaultTokenFilePath(), "utf8").trim()
          return trimmed.length > 0 ? trimmed : undefined
        } catch {
          return undefined
        }
      }
      let text: string
      try {
        text = readFileSync(tokenFileOption, "utf8")
      } catch (error) {
        throw new Error(`opencode-agent-mail could not read token file ${tokenFileOption}: ${errorMessage(error)}`)
      }
      const trimmed = text.trim()
      return trimmed.length > 0 ? trimmed : undefined
    }

    const runtime = (runtimeHost[RUNTIME_KEY] ??= newRuntime())
    const member = { ready: false }
    runtime.members.add(member)
    const { state, shards, modelCache, ensuring, createdThisProcess, primed } = runtime

    let storageAvailable = typeof ctx.storage?.get === "function" && typeof ctx.storage?.set === "function"

    const saveState = async (): Promise<void> => {
      if (!storageAvailable) return
      try {
        await ctx.storage.set(STATE_KEY, JSON.parse(JSON.stringify(state)) as never)
      } catch {
        storageAvailable = false
      }
    }

    const loadState = async (): Promise<void> => {
      if (!storageAvailable) return
      try {
        const raw = asRecord(await ctx.storage.get(STATE_KEY))
        const sessions = asRecord(raw?.sessions)
        if (sessions) {
          for (const [sessionID, value] of Object.entries(sessions)) {
            const record = asRecord(value)
            if (!record || typeof record.name !== "string" || typeof record.projectKey !== "string") continue
            state.sessions[sessionID] = {
              name: record.name,
              projectKey: record.projectKey,
              cursor: typeof record.cursor === "number" && Number.isFinite(record.cursor) ? record.cursor : null,
              // A restart re-arms the budget: an idle session that had spent
              // it would otherwise never wake, so it could never reset it.
              wakes: 0,
              notified: Array.isArray(record.notified)
                ? record.notified.filter((id): id is string => typeof id === "string").slice(-MAX_NOTIFIED_IDS)
                : [],
              watches: Array.isArray(record.watches)
                ? record.watches.flatMap((value): WatchState[] => {
                    const watch = asRecord(value)
                    if (!watch || typeof watch.name !== "string" || typeof watch.projectKey !== "string") return []
                    const cursor = watch.cursor
                    return [
                      {
                        name: watch.name,
                        projectKey: watch.projectKey,
                        cursor: typeof cursor === "number" && Number.isFinite(cursor) ? cursor : null,
                      },
                    ]
                  })
                : [],
            }
          }
        }
      } catch {
        storageAvailable = false
      }
    }
    await (runtime.loaded ??= loadState())

    const makeShard = (bound: boolean): Shard => ({
      client: factory({ url, token: resolveToken() }),
      held: new Set<string>(),
      ensuredProjects: new Set<string>(),
      bound,
    })

    const callOn = async <T = unknown>(shard: Shard, tool: string, args: Record<string, unknown>): Promise<T> => {
      try {
        return await shard.client.callTool<T>(tool, args)
      } catch (error) {
        if (errorCode(error) === "SESSION_EXPIRED") shard.held.clear()
        throw error
      }
    }

    const pickBoundShard = async (): Promise<Shard> => {
      const existing = shards.find((shard) => shard.held.size < MAX_IDENTITIES_PER_CLIENT)
      if (existing) {
        await existing.client.init()
        return existing
      }
      const shard = makeShard(true)
      await shard.client.init()
      shards.push(shard)
      return shard
    }

    const getUnboundShard = async (): Promise<Shard> => {
      const shard = (runtime.unboundShard ??= makeShard(false))
      await shard.client.init()
      return shard
    }

    const shardHolding = (name: string): Shard | undefined => shards.find((shard) => shard.held.has(name))
    const holds = (name: string): boolean => shardHolding(name) !== undefined

    const ensureProject = async (shard: Shard, projectKey: string): Promise<void> => {
      if (shard.ensuredProjects.has(projectKey)) return
      if (!shard.bound) return
      await callOn(shard, "ensure_project", { human_key: projectKey })
      shard.ensuredProjects.add(projectKey)
    }

    const cacheModel = (sessionID: string, model: unknown): void => {
      const label = modelLabel(model)
      if (label) modelCache.set(sessionID, label)
    }

    const sessionInfo = async (sessionID: string): Promise<Record<string, unknown> | undefined> => {
      try {
        const resolved: unknown = await ctx.session.get({ sessionID: sessionID as never })
        return asRecord(asRecord(resolved)?.data ?? resolved)
      } catch {
        return undefined
      }
    }

    const deriveProjectAndModel = async (
      sessionID: string,
    ): Promise<{ projectKey: string; model: string }> => {
      const info = await sessionInfo(sessionID)
      if (info?.model) cacheModel(sessionID, info.model)
      let projectKey = projectKeyOption
      if (!projectKey) {
        const location = asRecord(info?.location)
        const dir =
          (typeof location?.directory === "string" ? location.directory : undefined) ??
          (typeof info?.directory === "string" ? info.directory : undefined) ??
          ctx.location?.directory ??
          process.cwd()
        projectKey = canonicalProject(dir)
      }
      return { projectKey, model: modelCache.get(sessionID) ?? "opencode" }
    }

    // Only mail_register creates an identity. The server picks a random
    // adjective+noun name.
    const ensureIdentity = (sessionID: string): Promise<SessionState> => {
      const pending = ensuring.get(sessionID)
      if (pending) return pending
      const promise = (async (): Promise<SessionState> => {
        const existing = state.sessions[sessionID]
        if (existing?.name && existing.projectKey) return existing
        const { projectKey, model } = await deriveProjectAndModel(sessionID)
        const shard = await pickBoundShard()
        await ensureProject(shard, projectKey)
        const created = await callOn<unknown>(shard, "create_agent_identity", {
          project_key: projectKey,
          program: "opencode",
          model,
          return_registration_token: false,
        })
        const record = asRecord(created)
        const name = typeof record?.name === "string" ? record.name : typeof record?.id === "string" ? record.id : undefined
        if (!name) throw new Error("Agent Mail create_agent_identity returned no agent name")
        shard.held.add(name)
        const entry: SessionState = {
          name,
          projectKey,
          cursor: null,
          wakes: existing?.wakes ?? 0,
          notified: existing?.notified,
        }
        state.sessions[sessionID] = entry
        createdThisProcess.add(sessionID)
        await saveState()
        return entry
      })()
      ensuring.set(sessionID, promise)
      void promise
        .catch(() => undefined)
        .finally(() => {
          if (ensuring.get(sessionID) === promise) ensuring.delete(sessionID)
        })
      return promise
    }

    // Call right before the send: a session that turns busy in between would
    // be resumed mid-step. A busy session still reads the notice at its next step.
    const resumeFor = (sessionID: string, entry: SessionState): boolean =>
      wake && !runtime.busy.has(sessionID) && entry.wakes < MAX_WAKES

    // An injection attempt is recorded even when it rejects (an aborted session
    // rejects the synthetic): the notice was delivered as far as the ring and
    // the wake budget are concerned, so the same mail never interrupts twice and
    // MAX_WAKES bounds a loop that keeps failing. A concurrent prompt/rebind can
    // replace the entry during the await, so resolve it here, not at the call.
    const recordAttempt = async (
      sessionID: string,
      entry: SessionState,
      messageIDs: Array<string | undefined>,
      resume: boolean,
    ): Promise<void> => {
      const current = state.sessions[sessionID] ?? entry
      for (const messageID of messageIDs) markNotified(current, messageID)
      if (resume) current.wakes += 1
      try {
        await saveState()
      } catch {
        // Persisting must never mask the injection's own error.
      }
    }

    // forName: the identity the mail was addressed to, when it is not this
    // session's own. The session reads it with fetch_inbox for that name.
    const injectNotice = async (
      sessionID: string,
      entry: SessionState,
      event: MailEventLike,
      forName?: string,
      dedupeKey?: string,
    ): Promise<void> => {
      const item = toNoticeItem(event)
      if (hasNotified(entry, dedupeKey ?? item.messageID)) return
      const resume = resumeFor(sessionID, entry)
      const metadata: Record<string, unknown> = { source: SOURCE, peer: item.from }
      if (item.messageID) metadata.messageID = item.messageID
      if (item.threadID) metadata.threadID = item.threadID
      const own = !forName || forName === entry.name
      if (!own) metadata.identity = forName
      try {
        await ctx.session.synthetic({
          sessionID: sessionID as never,
          description: descriptionFor(item.from, item.subject),
          text: own
            ? formatMailNotice(event)
            : `Mail for ${forName}; fetch_inbox with agent_name ${forName} reads it.\n\n${formatMailNotice(event)}`,
          metadata,
          resume,
        })
      } finally {
        await recordAttempt(sessionID, entry, [dedupeKey ?? item.messageID], resume)
      }
    }

    const injectDigest = async (
      sessionID: string,
      entry: SessionState,
      items: MailNoticeItem[],
      forName?: string,
    ): Promise<void> => {
      const keyOf = (item: MailNoticeItem): string | undefined => item.dedupeKey ?? item.messageID
      const fresh = items.filter((item) => !hasNotified(entry, keyOf(item)))
      if (fresh.length === 0) return
      const resume = resumeFor(sessionID, entry)
      const own = !forName || forName === entry.name
      try {
        await ctx.session.synthetic({
          sessionID: sessionID as never,
          description: `${fresh.length} new Agent Mail messages`,
          text: own
            ? formatMailDigest(fresh)
            : `Unread mail for ${forName}; fetch_inbox with agent_name ${forName} reads it.\n\n${formatMailDigest(fresh)}`,
          metadata: { source: SOURCE, count: fresh.length, ...(own ? {} : { identity: forName }) },
          resume,
        })
      } finally {
        await recordAttempt(sessionID, entry, fresh.map(keyOf), resume)
      }
    }

    const injectText = async (
      sessionID: string,
      entry: SessionState,
      description: string,
      text: string,
      metadata: Record<string, unknown>,
    ): Promise<void> => {
      const resume = resumeFor(sessionID, entry)
      try {
        await ctx.session.synthetic({ sessionID: sessionID as never, description, text, metadata, resume })
      } finally {
        await recordAttempt(sessionID, entry, [], resume)
      }
    }

    const processEvents = async (options: {
      sessionID: string
      entry: SessionState
      // The mailbox the events belong to: the session's own entry, or a watch.
      target: { cursor: number | null }
      events: MailEventLike[]
      nextCursor: number | undefined
      isFirst: boolean
      seenProject: Set<string>
      // Only the session's own mailbox batches into a digest; a watch names
      // its identity on every notice.
      forName?: string
    }): Promise<void> => {
      const { entry, events, isFirst, seenProject, sessionID, target, forName } = options
      const toNotify: MailEventLike[] = []
      const queued = new Set<string>()
      const mailbox = forName ?? entry.name
      const keyOf = (event: MailEventLike): string | undefined => eventDedupeKey(event, mailbox) || undefined
      for (const event of events) {
        const messageID = eventMessageID(event) || undefined
        if (isProjectEvent(event) && messageID) {
          if (seenProject.has(messageID)) continue
          seenProject.add(messageID)
        }
        const key = keyOf(event)
        if (key && (hasNotified(entry, key) || queued.has(key))) continue
        if (key) queued.add(key)
        toNotify.push(event)
      }
      const advanceCursor = (cursor: number | undefined): void => {
        if (cursor === undefined) return
        if (target.cursor === null || cursor > target.cursor) target.cursor = cursor
      }
      if (toNotify.length > 0) {
        if (!forName && (isFirst ? toNotify.length > 1 : toNotify.length > DIGEST_THRESHOLD)) {
          try {
            await injectDigest(
              sessionID,
              entry,
              toNotify.map((event) => ({ ...toNoticeItem(event), dedupeKey: keyOf(event) })),
            )
          } catch (error) {
            // The whole batch was attempted; move past it so it is not fetched again.
            advanceCursor(options.nextCursor ?? lastEventCursor(events))
            if (!forName) primed.add(sessionID)
            await saveState()
            throw error
          }
        } else {
          for (const event of toNotify) {
            try {
              await injectNotice(sessionID, entry, event, forName, keyOf(event))
            } catch (error) {
              // Stop at the failed event: later events stay fetchable and the
              // ring keeps this one from being injected again.
              advanceCursor(
                typeof event.cursor === "number" && Number.isFinite(event.cursor) ? event.cursor : undefined,
              )
              if (!forName) primed.add(sessionID)
              await saveState()
              throw error
            }
          }
        }
      }
      target.cursor = options.nextCursor ?? lastEventCursor(events) ?? target.cursor
      if (!forName) primed.add(sessionID)
      await saveState()
    }

    const recoverExpired = async (
      sessionID: string,
      entry: SessionState,
      shard: Shard,
      target: { name: string; projectKey: string; cursor: number | null },
      forName?: string,
    ): Promise<void> => {
      const tailResult = await callOn(shard, "fetch_inbox_events", {
        project_key: target.projectKey,
        agent_name: target.name,
        position_now: true,
      })
      const tail = numberField(tailResult, "tail_cursor") ?? numberField(tailResult, "next_cursor")
      const inboxResult = await callOn(shard, "fetch_inbox", {
        project_key: target.projectKey,
        agent_name: target.name,
        include_bodies: false,
        unread_only: true,
        mark_read: false,
        limit: 20,
      })
      const messages = inboxOf(inboxResult)
      try {
        if (messages.length > 0) {
          await injectDigest(sessionID, entry, messages.map(toNoticeItem), forName)
        } else {
          await injectText(
            sessionID,
            entry,
            "Agent Mail cursor expired",
            forName ? `Mail for ${forName}.\n\n${formatExpiryNotice(false)}` : formatExpiryNotice(false),
            { source: SOURCE, expired: true, ...(forName ? { identity: forName } : {}) },
          )
        }
      } finally {
        // A rejected injection must not leave the expired cursor in place, or
        // every sweep recovers and re-notifies again (the expiry notice has no
        // message id for the ring to dedupe). The mail stays in the inbox.
        if (tail !== undefined) target.cursor = tail
        if (!forName) primed.add(sessionID)
        await saveState()
      }
    }

    const shardFor = async (name: string): Promise<Shard> =>
      holds(name) ? shardHolding(name)! : await getUnboundShard()

    // primary: the session's own mailbox. A watch always primes to the tail
    // first, so subscribing never replays the whole history.
    const pollMailbox = async (
      sessionID: string,
      entry: SessionState,
      target: WatchState,
      seenProject: Set<string>,
      primary: boolean,
    ): Promise<void> => {
      const shard = await shardFor(target.name)
      const fetchEvents = (args: Record<string, unknown>) =>
        callOn(shard, "fetch_inbox_events", { project_key: target.projectKey, agent_name: target.name, limit: 50, ...args })
      const forName = primary ? undefined : target.name
      try {
        if (target.cursor === null && primary && !primed.has(sessionID) && createdThisProcess.has(sessionID)) {
          const result = await fetchEvents({ position_now: true })
          target.cursor =
            numberField(result, "tail_cursor") ?? numberField(result, "next_cursor") ?? target.cursor
          primed.add(sessionID)
          await saveState()
          return
        }
        if (target.cursor === null && primary && !primed.has(sessionID)) {
          const result = await fetchEvents({ after: 0 })
          const events = eventsOf(result)
          await processEvents({
            sessionID,
            entry,
            target,
            events,
            nextCursor: numberField(result, "next_cursor") ?? numberField(result, "tail_cursor") ?? lastEventCursor(events),
            isFirst: true,
            seenProject,
          })
          return
        }
        if (target.cursor === null) {
          const result = await fetchEvents({ position_now: true })
          target.cursor =
            numberField(result, "tail_cursor") ?? numberField(result, "next_cursor") ?? target.cursor
          await saveState()
          return
        }
        const isFirst = primary && !primed.has(sessionID)
        const result = await fetchEvents({ after: target.cursor })
        const events = eventsOf(result)
        await processEvents({
          sessionID,
          entry,
          target,
          events,
          nextCursor: numberField(result, "next_cursor") ?? numberField(result, "tail_cursor") ?? lastEventCursor(events),
          isFirst,
          seenProject,
          forName,
        })
      } catch (error) {
        if (isCursorExpired(error)) {
          await recoverExpired(sessionID, entry, shard, target, forName)
          return
        }
        throw error
      }
    }

    // A watch that keeps failing (a retired identity, say) is dropped after
    // this many sweeps instead of backing every mailbox off forever.
    const watchFailures = new Map<string, number>()
    const MAX_WATCH_FAILURES = 5

    const pollIdentity = async (sessionID: string, seenProject: Set<string>): Promise<void> => {
      const entry = state.sessions[sessionID]
      if (!entry?.name) return
      await pollMailbox(sessionID, entry, entry, seenProject, true)
      for (const watch of [...(entry.watches ?? [])]) {
        if (watch.name === entry.name) continue
        const key = `${sessionID}:${watch.name}`
        try {
          await pollMailbox(sessionID, entry, watch, seenProject, false)
          watchFailures.delete(key)
        } catch (error) {
          const count = (watchFailures.get(key) ?? 0) + 1
          watchFailures.set(key, count)
          if (count < MAX_WATCH_FAILURES) throw error
          watchFailures.delete(key)
          entry.watches = (entry.watches ?? []).filter((other) => other.name !== watch.name)
          await saveState()
          try {
            await injectText(sessionID, entry, `Stopped watching ${watch.name}`, `Stopped watching ${watch.name} after repeated errors; register or watch it again if it comes back.`, {
              source: SOURCE,
              identity: watch.name,
            })
          } catch {
            // The drop itself is the point; the notice is best effort.
          }
        }
      }
    }

    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let consecutiveFailures = 0

    const leads = (): boolean => [...runtime.members].find((other) => other.ready) === member

    const pollAll = async (): Promise<void> => {
      const seenProject = new Set<string>()
      let hadFailure = false
      let hadSuccess = false
      for (const sessionID of Object.keys(state.sessions)) {
        if (stopped) break
        try {
          await pollIdentity(sessionID, seenProject)
          hadSuccess = true
        } catch {
          hadFailure = true
        }
      }
      if (hadFailure && !hadSuccess) consecutiveFailures += 1
      else if (!hadFailure) consecutiveFailures = 0
      else consecutiveFailures += 1
    }

    const sweep = async (): Promise<void> => {
      if (stopped) return
      // `sweeping` covers the handoff: a disposed instance's last sweep may
      // still be running when the next one's timer fires.
      if (leads() && !runtime.sweeping) {
        runtime.sweeping = true
        try {
          await pollAll()
        } finally {
          runtime.sweeping = false
        }
      }
      if (!stopped) {
        const delay =
          consecutiveFailures === 0
            ? pollIntervalMs
            : Math.min(pollIntervalMs * 2 ** consecutiveFailures, MAX_BACKOFF_MS)
        timer = setTimeout(() => void sweep(), delay)
        timer.unref?.()
      }
    }

    // Every instance follows execution events; updates to the shared set are
    // idempotent. The wake budget re-arms only when a session reaches idle, so
    // wakes that keep failing or being interrupted stay bounded.
    const executions = ctx.event
      .subscribe({
        types: [
          "session.execution.started",
          "session.execution.succeeded",
          "session.execution.failed",
          "session.execution.interrupted",
        ],
      })
      [Symbol.asyncIterator]()
    const followExecutions = async (): Promise<void> => {
      try {
        for (let next = await executions.next(); !next.done && !stopped; next = await executions.next()) {
          const sessionID = next.value.data.sessionID as string
          if (next.value.type === "session.execution.started") {
            runtime.busy.add(sessionID)
            continue
          }
          runtime.busy.delete(sessionID)
          const entry = state.sessions[sessionID]
          if (next.value.type === "session.execution.succeeded" && entry?.wakes) {
            entry.wakes = 0
            await saveState()
          }
        }
      } catch {
        // Without events nothing would clear a busy mark, and it must not stick.
        runtime.busy.clear()
      }
    }

    await ctx.session.hook("context", (event) => {
      const record = event as unknown as { sessionID?: unknown; model?: unknown }
      if (typeof record.sessionID === "string") cacheModel(record.sessionID, record.model)
    })

    await ctx.session.hook("model.request", (event) => {
      const record = event as unknown as { sessionID?: unknown; model?: unknown }
      if (typeof record.sessionID === "string") cacheModel(record.sessionID, record.model)
    })

    const normalizeIdentity = (value: unknown): string | undefined => {
      if (typeof value !== "string") return undefined
      const trimmed = value.trim()
      return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed) ? trimmed : undefined
    }

    // undefined: the call failed. false: the server says the session is gone.
    const sessionAlive = async (sessionID: string): Promise<boolean | undefined> => {
      try {
        await ctx.session.get({ sessionID: sessionID as never })
        return true
      } catch (error) {
        return /not found/i.test(errorMessage(error)) ? false : undefined
      }
    }

    // A name belongs to one session: two sessions polling one inbox would each
    // get every notice. A session the server no longer has is dropped first, so
    // a closed session never blocks its name forever.
    const takenElsewhere = async (sessionID: string, name: string): Promise<boolean> => {
      let taken = false
      let pruned = false
      for (const [id, other] of Object.entries(state.sessions)) {
        if (id === sessionID) continue
        if (other.name !== name && !(other.watches ?? []).some((watch) => watch.name === name)) continue
        const alive = await sessionAlive(id)
        if (alive === false) {
          // Its holds would otherwise keep the name taken: the shard set
          // outlives the entry.
          for (const shard of shards) shard.held.delete(other.name)
          delete state.sessions[id]
          pruned = true
          continue
        }
        taken = true
      }
      if (pruned) await saveState()
      return taken
    }

    // Start a mailbox at "now": subscribing must not replay its history.
    const primeToTail = async (name: string, projectKey: string): Promise<number | null> => {
      const shard = await shardFor(name)
      const result = await callOn(shard, "fetch_inbox_events", {
        project_key: projectKey,
        agent_name: name,
        position_now: true,
      })
      return numberField(result, "tail_cursor") ?? numberField(result, "next_cursor") ?? null
    }

    // Mail that arrived before the subscription sits before the tail cursor,
    // so surface it once from the inbox instead of dropping it.
    const digestUnread = async (
      sessionID: string,
      entry: SessionState,
      name: string,
      projectKey: string,
      forName?: string,
    ): Promise<void> => {
      try {
        const shard = await shardFor(name)
        const result = await callOn(shard, "fetch_inbox", {
          project_key: projectKey,
          agent_name: name,
          include_bodies: false,
          unread_only: true,
          mark_read: false,
          limit: 20,
        })
        const messages = inboxOf(result)
        if (messages.length > 0) await injectDigest(sessionID, entry, messages.map(toNoticeItem), forName)
      } catch {
        // Best effort: new mail is still delivered by the event cursor.
      }
    }

    await ctx.tool.transform((editor) => {
      editor.add({
        name: TOOL_ID,
        description:
          "Show this session's Agent Mail identity. Use Agent Mail tools (fetch_inbox, send_message, acknowledge_message) directly for mail; acknowledge mail after reading.",
        input: { type: "object", properties: {}, additionalProperties: false },
        async execute(_input, context) {
          const entry = state.sessions[context.sessionID as string]
          if (!entry?.name)
            return {
              content: "No mail identity for this session. Call mail_register to create one.",
              metadata: { title: "Agent Mail identity" },
            }
          return {
            content: `You are ${entry.name} in project ${entry.projectKey}. Use Agent Mail tools (fetch_inbox etc.) directly; acknowledge mail after reading.`,
            metadata: { title: "Agent Mail identity", agent: entry.name, project: entry.projectKey },
          }
        },
      })
      editor.add({
        name: "mail_register",
        description:
          "Register this session for mail: create a random identity and watch its inbox, so new mail wakes the session. Safe to call again; an existing registration is kept.",
        input: { type: "object", properties: {}, additionalProperties: false },
        async execute(_input, context) {
          const sessionID = context.sessionID as string
          const entry = await ensureIdentity(sessionID)
          if (entry.cursor === null) {
            try {
              entry.cursor = await primeToTail(entry.name, entry.projectKey)
            } catch {
              // The first sweep primes it instead.
            }
            await saveState()
          }
          await digestUnread(sessionID, entry, entry.name, entry.projectKey)
          return {
            content: `You are ${entry.name} in project ${entry.projectKey}. New mail wakes this session; acknowledge mail after reading.`,
            metadata: { title: "Agent Mail identity", agent: entry.name, project: entry.projectKey },
          }
        },
      })
      editor.add({
        name: "mail_watch",
        description:
          "Also watch other mail identities: wake this session when mail is sent to them. Replaces the current list; an empty list clears it. Register first with mail_register.",
        input: {
          type: "object",
          properties: { identities: { type: "array", items: { type: "string" } } },
          required: ["identities"],
          additionalProperties: false,
        },
        async execute(input, context) {
          const sessionID = context.sessionID as string
          const entry = state.sessions[sessionID]
          if (!entry?.name) throw new Error("No mail identity for this session: call mail_register first")
          const raw = asRecord(input)?.identities
          if (!Array.isArray(raw)) throw new Error("mail_watch expects identities: string[]")
          const wanted: string[] = []
          for (const value of raw) {
            const name = normalizeIdentity(value)
            if (!name) throw new Error(`Invalid identity name: ${String(value)}`)
            if (name === entry.name) continue
            if (await takenElsewhere(sessionID, name))
              throw new Error(`Identity ${name} is already used by another session`)
            if (!wanted.includes(name)) wanted.push(name)
          }
          const previous = new Map((entry.watches ?? []).map((watch) => [watch.name, watch]))
          const next: WatchState[] = []
          for (const name of wanted) {
            const old = previous.get(name)
            // A reachable identity or nothing: a bad name would fail every sweep.
            next.push(old ?? { name, projectKey: entry.projectKey, cursor: await primeToTail(name, entry.projectKey) })
          }
          entry.watches = next
          for (const name of previous.keys()) if (!next.some((watch) => watch.name === name)) watchFailures.delete(`${sessionID}:${name}`)
          await saveState()
          for (const watch of next) {
            if (!previous.has(watch.name)) await digestUnread(sessionID, entry, watch.name, entry.projectKey, watch.name)
          }
          return {
            content: next.length > 0 ? `Watching: ${next.map((watch) => watch.name).join(", ")}` : "No extra watches.",
            metadata: { title: "Agent Mail watches", watching: next.map((watch) => watch.name).join(",") },
          }
        },
      })
    })

    if (typeof ctx.command?.transform === "function") {
      await ctx.command.transform((draft: any) => {
        draft.add({
          name: "mail-watches",
          description:
            "Show this session's Agent Mail identity, watched addresses, and wake status. Read-only; creates nothing and makes no mail calls.",
          execute: async (input: any) => {
            const sessionID = typeof input?.sessionID === "string" ? input.sessionID : ""
            if (!sessionID) throw new Error("mail-watches failed: no session.")
            const status = mailWatchStatus(state.sessions, sessionID, runtime.busy.has(sessionID), wake)
            const text = formatMailWatchStatus(status)
            const metadata = status.identity
              ? {
                  title: "Agent Mail watcher",
                  source: SOURCE,
                  agent: status.identity.name,
                  project: status.identity.projectKey,
                  watching: status.watches.map((watch) => watch.name).join(","),
                  wakeEnabled: status.wakeEnabled,
                  wakes: status.wakes,
                  maxWakes: status.maxWakes,
                  canWake: status.canWake,
                }
              : { title: "Agent Mail watcher", source: SOURCE, registered: false }
            await ctx.session.synthetic({
              sessionID: sessionID as never,
              description: "Agent Mail watcher status",
              text,
              metadata,
              resume: false,
            })
            return { content: text, metadata }
          },
        })
      })
    }

    void followExecutions()
    member.ready = true
    timer = setTimeout(() => void sweep(), pollIntervalMs)
    timer.unref?.()

    return async () => {
      stopped = true
      if (timer) clearTimeout(timer)
      // Not awaited: a pending next() only settles with the following event.
      void executions.return?.()?.catch(() => undefined)
      runtime.members.delete(member)
      if (runtime.members.size > 0) return
      // Last instance: drop the runtime so the next load reads storage afresh.
      if (runtimeHost[RUNTIME_KEY] === runtime) delete runtimeHost[RUNTIME_KEY]
      const all = [...shards]
      if (runtime.unboundShard) all.push(runtime.unboundShard)
      shards.length = 0
      runtime.unboundShard = undefined
      await Promise.all(
        all.map(async (shard) => {
          try {
            await shard.client.close?.()
          } catch {
            // Cleanup never throws.
          }
        }),
      )
    }
  },
})

export default server