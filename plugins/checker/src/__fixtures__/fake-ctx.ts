/**
 * Fake plugin ctx for checker tests: real plugin logic, in-memory sessions,
 * scripted assistant replies, and captured calls.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export interface FakeSessionInfo {
  id: string
  parentID?: string
  agent?: string
  model?: { providerID: string; id: string; variant?: string }
  location: { directory: string }
  title?: string
  messages: any[]
}

export interface FakeCtx {
  ctx: any
  sessions: Map<string, FakeSessionInfo>
  created: any[]
  prompts: { sessionID: string; text: string }[]
  waits: string[]
  synthetics: { sessionID: string; text: string; resume: any }[]
  removals: string[]
  compacts: string[]
  replies: string[]
  nextId: (prefix?: string) => string
  addSession: (input: {
    id: string
    directory: string
    parentID?: string
    agent?: string
    model?: any
    messages?: any[]
  }) => FakeSessionInfo
  pushReply: (text: string) => void
  setContext: (sessionID: string, value: any) => void
  contextOverrides: Map<string, any>
  failPrompt: { sessionID?: string; error: Error } | undefined
  failCreate: Error | undefined
  failGet: ((sessionID: string) => Error | undefined) | undefined
  failRemove: ((sessionID: string) => Error | undefined) | undefined
  onPrompt: ((sessionID: string, text: string) => Promise<void> | void) | undefined
  onWait: ((sessionID: string) => Promise<void> | void) | undefined
  onCompact: ((sessionID: string) => void) | undefined
  onRemove: ((sessionID: string) => void) | undefined
  onSynthetic: ((sessionID: string, text: string) => void) | undefined
  getCalls: string[]
  lastRoundPrompt: () => string | undefined
}

export function makeFakeCtx(options: { directory: string; replies?: string[] } = { directory: "/tmp/project" }): FakeCtx {
  let counter = 0
  let messageCounter = 0
  let messageClock = 1_700_000_000_000
  const sessions = new Map<string, FakeSessionInfo>()
  const contextOverrides = new Map<string, any>()
  const replies: string[] = [...(options.replies ?? [])]

  const fake: FakeCtx = {
    ctx: undefined as any,
    sessions,
    created: [],
    prompts: [],
    waits: [],
    synthetics: [],
    removals: [],
    compacts: [],
    replies,
    contextOverrides,
    failPrompt: undefined,
    failCreate: undefined,
    failGet: undefined,
    failRemove: undefined,
    onPrompt: undefined,
    onWait: undefined,
    onCompact: undefined,
    onRemove: undefined,
    onSynthetic: undefined,
    getCalls: [],
    lastRoundPrompt: () => fake.prompts.length ? fake.prompts[fake.prompts.length - 1]!.text : undefined,
    nextId: (prefix = "s") => `ses_${prefix}_${String(++counter).padStart(4, "0")}`,
    addSession: (input) => {
      const info: FakeSessionInfo = {
        id: input.id,
        ...(input.parentID ? { parentID: input.parentID } : {}),
        agent: input.agent,
        model: input.model,
        location: { directory: input.directory },
        messages: input.messages ?? [],
      }
      sessions.set(input.id, info)
      return info
    },
    pushReply: (text) => {
      replies.push(text)
    },
    setContext: (sessionID, value) => {
      contextOverrides.set(sessionID, value)
    },
  }

  function requireSession(sessionID: string): FakeSessionInfo {
    const session = sessions.get(sessionID)
    if (!session) throw Object.assign(new Error(`Session not found: ${sessionID}`), { _tag: "SessionNotFoundError" })
    return session
  }

  const session = {
    create: async (input: any) => {
      if (fake.failCreate) throw fake.failCreate
      fake.created.push(input)
      const id = fake.nextId(input?.agent === "review" ? "base" : "ses")
      const parent =
        typeof input?.parentID === "string" && input.parentID ? fake.sessions.get(input.parentID) : undefined
      const info = fake.addSession({
        id,
        directory:
          parent?.location.directory ??
          (typeof input?.location?.directory === "string" ? input.location.directory : options.directory),
        ...(typeof input?.parentID === "string" && input.parentID ? { parentID: input.parentID } : {}),
        agent: input?.agent,
        model: input?.model,
      })
      return {
        data: {
          id: info.id,
          ...(info.parentID ? { parentID: info.parentID } : {}),
          agent: info.agent,
          model: info.model,
          location: info.location,
        },
      }
    },
    get: async (input: any) => {
      const id = String(input?.sessionID ?? "")
      fake.getCalls.push(id)
      const failure = fake.failGet?.(id)
      if (failure) throw failure
      const info = requireSession(id)
      return {
        data: {
          id: info.id,
          ...(info.parentID ? { parentID: info.parentID } : {}),
          agent: info.agent,
          model: info.model,
          location: info.location,
          title: info.title,
        },
      }
    },
    prompt: async (input: any) => {
      const id = String(input?.sessionID ?? "")
      const text = String(input?.text ?? "")
      if (fake.failPrompt && (!fake.failPrompt.sessionID || fake.failPrompt.sessionID === id)) {
        throw fake.failPrompt.error
      }
      const info = requireSession(id)
      await fake.onPrompt?.(id, text)
      fake.prompts.push({ sessionID: id, text })
      const created = ++messageClock
      const messageID = `msg_user_${++messageCounter}`
      info.messages.push({ id: messageID, type: "user", text, time: { created } })
      const reply = text.startsWith("You are the checker reviewer") ? "primed" : replies.length ? replies.shift()! : "pong"
      if (reply !== undefined) {
        info.messages.push({
          id: `msg_assistant_${++messageCounter}`,
          type: "assistant",
          content: [{ type: "text", text: reply }],
          time: { created: ++messageClock },
        })
      }
      return { data: { id: messageID, type: "user", time: { created } } }
    },
    wait: async (input: any) => {
      const id = String(input?.sessionID ?? "")
      fake.waits.push(id)
      await fake.onWait?.(id)
      return null
    },
    context: async (input: any) => {
      const id = String(input?.sessionID ?? "")
      if (contextOverrides.has(id)) {
        const value = contextOverrides.get(id)
        return typeof value === "function" ? value() : value
      }
      const info = requireSession(id)
      return { data: info.messages.map((message) => ({ ...message })) }
    },
    synthetic: async (input: any) => {
      const id = String(input?.sessionID ?? "")
      const text = String(input?.text ?? "")
      await fake.onSynthetic?.(id, text)
      fake.synthetics.push({ sessionID: id, text, resume: input?.resume })
      const info = sessions.get(id)
      if (info) info.messages.push({ type: "synthetic", text })
      return { data: { type: "synthetic" } }
    },
    compact: async (input: any) => {
      const id = String(input?.sessionID ?? "")
      fake.compacts.push(id)
      if (fake.onCompact) fake.onCompact(id)
      else {
        const info = requireSession(id)
        info.messages = [{ type: "assistant", content: [{ type: "text", text: "compacted" }] }]
      }
      return { data: { type: "compaction" } }
    },
    remove: async (input: any) => {
      const id = String(input?.sessionID ?? "")
      const failure = fake.failRemove?.(id)
      if (failure) throw failure
      fake.removals.push(id)
      await fake.onRemove?.(id)
      sessions.delete(id)
      return { data: true }
    },
  }

  fake.ctx = {
    location: { directory: options.directory },
    session,
    tool: { transform: async (fn: any) => fn({ add: () => {} }) },
    command: { transform: async (fn: any) => fn({ add: () => {} }) },
    rpc: {
      register: async () => ({ events: { emit: async () => {} } }),
    },
  }
  return fake
}

export function makeTempProject(prefix = "checker-test-") {
  const root = mkdtempSync(join(tmpdir(), prefix))
  const projectDir = join(root, "project")
  const stateDir = join(root, "state")
  const xdgState = join(root, "xdg-state")
  const xdgConfig = join(root, "xdg-config")
  const home = join(root, "home")
  for (const dir of [projectDir, stateDir, xdgState, xdgConfig, home]) mkdirSync(dir, { recursive: true })
  const env: Record<string, string | undefined> = {
    HOME: home,
    XDG_STATE_HOME: xdgState,
    XDG_CONFIG_HOME: xdgConfig,
    OPENCODE_CHECKER_STATE_HOME: stateDir,
    PATH: process.env.PATH,
  }
  return {
    root,
    projectDir,
    stateDir,
    xdgState,
    xdgConfig,
    home,
    env,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
    writeService: (url = "http://127.0.0.1:45678", password = "test-password") => {
      const dir = join(xdgState, "opencode")
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, "service.json"), JSON.stringify({ url, password }))
    },
    writeScopes: (value: unknown) => {
      const dir = join(projectDir, ".opencode", "checker")
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, "scopes.json"), JSON.stringify(value, null, 2))
    },
  }
}

export function assistantMessage(text: string) {
  return { type: "assistant", content: [{ type: "text", text }], time: { created: Date.now() } }
}
