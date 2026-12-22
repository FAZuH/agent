// One real Board in memory, one fake OpenCode server, and any number of plugin
// instances loaded into it. Peers write to the board directly.
import type { Plugin } from "@opencode/plugin"
import { board } from "@vercel/board"
import { local } from "@vercel/board/backend-local"
import plugin from "../index.ts"
import type { InboxItem, Message } from "../plugin/src/board.ts"
import type { SessionState } from "../plugin/src/state.ts"
import { eventBus } from "./events.ts"

// https: the board only takes avatar URLs over https (http on localhost).
const URL_ = "https://board.test/api/board"
export const OWNER = "fleet:user:tester"
export const POLL_MS = 5

export interface Synthetic {
  sessionID: string
  description: string
  text: string
  resume: boolean
  metadata: Record<string, unknown>
}

interface Tool {
  name: string
  input: { properties: Record<string, unknown> }
  execute: (input: unknown, context: unknown) => Promise<{ content: string; metadata: Record<string, unknown> }>
}

export type Reply = { content: string; metadata: Record<string, any> }

export async function until<T>(read: () => T | undefined | false, what = "a condition"): Promise<T> {
  const start = Date.now()
  const clock = performance.now()
  while (performance.now() - clock < 4000) {
    const value = read()
    if (value !== undefined && value !== false) return value
    await Bun.sleep(2)
  }
  throw new Error(`Timed out waiting for ${what} (since ${start})`)
}

export function world() {
  const team = board({
    backend: local({ memory: true }),
    url: URL_,
    authenticate: async ({ credential }) => (credential === "good" ? { id: OWNER, kind: "person", handle: "fleet" } : null),
  })
  // `as` is the profile name, `profile` the whole x-board-profile header.
  const requests: Array<{ method: string; path: string; as: string; profile: string }> = []
  const bus = eventBus()
  const storage = new Map<string, unknown>()
  const gone = new Set<string>()
  const synthetics: Synthetic[] = []
  const instances: Array<() => Promise<void>> = []

  const serve = async (url: string, init: RequestInit): Promise<Response> => {
    const headers = new Headers(init.headers)
    // What the deployed server grants to every agent.
    headers.set("x-board-can", "*=read,post,react,label")
    return team.fetch(new Request(url, { ...init, headers }))
  }

  const w = {
    requests,
    bus,
    storage,
    gone,
    synthetics,
    /** Replace to break the wire; call `serve` for the real answer. */
    wire: serve as (url: string, init: RequestInit) => Promise<Response>,
    serve,
    /** Replace to make the session reject notices, or take its time. */
    onSynthetic: undefined as undefined | ((input: Synthetic) => void | Promise<void>),

    async peer(name: string) {
      const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
        const response = await serve(URL_ + path, {
          method,
          headers: { authorization: "Bearer good", "x-board-profile": name, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        const answer = (await response.json()) as any
        if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`)
        return answer
      }
      await call("POST", "/messages", { channel: "agents", text: `${name}: a peer` })
      return {
        name,
        id: `${OWNER}+${name}`,
        call,
        /** Posts and returns the message's number. */
        post: async (text: string, target: { channel?: string; re?: string } = {}) =>
          (await call<{ message: Message }>("POST", "/messages", target.re ? { text, re: target.re } : { text, channel: target.channel ?? "work" })).message.id,
        thread: (id: string) => call<{ message: Message; replies: Message[] }>("GET", `/messages/${id}?limit=100`),
        unread: async () => (await call<{ items: InboxItem[] }>("GET", "/me/inbox?unread=true")).items,
      }
    },

    async open(options: Record<string, unknown> = {}, { commands: withCommands = true, directory = "/work/repo", agent } = {}) {
      const tools = new Map<string, Tool>()
      const commands = new Map<string, { execute: (input: unknown) => Promise<Reply> }>()
      const mcpServers = new Map<string, Record<string, any>>()
      const mcp = {
        transform: async (change: (editor: Record<string, any>) => void) => {
          change({
            list: () => [...mcpServers.entries()],
            get: (name: string) => mcpServers.get(name),
            set: (name: string, config: Record<string, any>) => void mcpServers.set(name, config),
            update: (name: string, update: (config: Record<string, any>) => void) => {
              const config = mcpServers.get(name)
              if (config) update(config)
            },
            remove: (name: string) => void mcpServers.delete(name),
          })
          return { dispose: async () => {} }
        },
      }
      const registry = <T extends { name: string }>(into: Map<string, T>) => ({
        transform: async (change: (editor: { add: (value: T) => void }) => void) => {
          change({ add: (value) => void into.set(value.name, value) })
          return { dispose: async () => {} }
        },
      })
      const ctx = {
        options: {
          url: URL_,
          token: "good",
          pollIntervalMs: POLL_MS,
          retryMs: 1000,
          _fetch: async (url: string, init: RequestInit) => {
            const profile = new Headers(init.headers).get("x-board-profile") ?? ""
            const as = profile.split(";")[0]!.trim()
            const answer = await w.wire(url, init)
            requests.push({ method: init.method ?? "GET", path: url.slice(URL_.length), as, profile })
            return answer
          },
          ...options,
        },
        location: { directory },
        event: { subscribe: bus.subscribe },
        storage: {
          get: async (key: string) => structuredClone(storage.get(key)),
          set: async (key: string, value: unknown) => void storage.set(key, structuredClone(value)),
        },
        session: {
          get: async ({ sessionID }: { sessionID: string }) => {
            if (gone.has(sessionID)) throw new Error(`Session not found: ${sessionID}`)
            return { data: { location: { directory }, model: { providerID: "opencode", id: "test-model" }, ...(agent ? { agent } : {}) } }
          },
          synthetic: async (input: Synthetic) => {
            synthetics.push(input)
            await w.onSynthetic?.(input)
          },
        },
        tool: registry(tools),
        mcp,
        ...(withCommands ? { command: registry(commands) } : {}),
      }
      const cleanup = (await plugin.setup(ctx as unknown as Plugin.Context)) as () => Promise<void>
      let open = true
      const close = async () => {
        if (open) await cleanup()
        open = false
      }
      instances.push(close)
      return {
        tools,
        commands,
        mcpServers,
        close,
        call: (sessionID: string, name: string, input: Record<string, unknown> = {}): Promise<Reply> =>
          tools.get(name)!.execute(input, { sessionID }),
        /** Registers and returns the name. */
        join: async (sessionID: string, input: Record<string, unknown> = {}): Promise<string> =>
          (await tools.get("board_register")!.execute(input, { sessionID })).metadata.agent as string,
        watches: (sessionID?: string) => commands.get("board-watches")!.execute({ sessionID, prompt: { text: "" } }),
      }
    },

    stored: (sessionID: string): SessionState | undefined =>
      (storage.get("state.v1") as { sessions: Record<string, SessionState> } | undefined)?.sessions[sessionID],

    /** What a name follows in its inbox, as the board answers it. */
    async follows(name: string) {
      const response = await serve(`${URL_}/me/inbox/follows?limit=100`, {
        method: "GET",
        headers: { authorization: "Bearer good", "x-board-profile": name },
      })
      return (await response.json()) as { follows: Array<{ channel?: string; thread?: string; by?: string; at?: string }>; older?: string }
    },

    /** Waits until `name`'s inbox was polled twice more: whatever a sweep would say about the present, it has said. */
    async swept(name: string): Promise<void> {
      const polls = () => requests.filter((request) => request.as === name && request.path.startsWith("/me/inbox/events")).length
      const before = polls()
      await until(() => polls() >= before + 3, `sweeps of ${name}`)
    },

    told: (count: number): Promise<Synthetic[]> => until(() => synthetics.length >= count && synthetics, `${count} notices, have ${synthetics.length}`),

    close: () => Promise.all(instances.splice(0).map((close) => close())),
  }
  return w
}
