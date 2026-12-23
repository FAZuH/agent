// The only bridge from lib to OpenCode.
import type { Plugin } from "@opencode/plugin"
import { errorMessage } from "../../lib/board.js"
import { RUN_EVENTS, systemClock, type Fetch, type Host } from "../../lib/host.js"

export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {}
export const optional = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined)

export function openCodeHost(ctx: Plugin.Context, send: Fetch = (url, init) => fetch(url, init)): Host {
  return {
    storage: ctx.storage,
    notify: (notification) => ctx.session.synthetic(notification as never),
    async session(sessionID) {
      let answer: unknown
      try {
        answer = await ctx.session.get({ sessionID: sessionID as never })
      } catch (error) {
        if (/not found/i.test(errorMessage(error))) return null
        throw error
      }
      const info = record(record(answer).data ?? answer)
      return {
        agent: typeof info.agent === "string" ? info.agent : undefined,
        directory: optional(record(info.location).directory) ?? optional(info.directory),
        model: record(info.model),
      }
    },
    runs: () => ctx.event.subscribe({ types: [...RUN_EVENTS] }),
    clock: systemClock,
    fetch: send,
  }
}
