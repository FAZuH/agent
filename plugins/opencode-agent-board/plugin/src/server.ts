import { Plugin } from "@opencode/plugin"
import { BoardClient, type Fetch } from "./board.js"
import { readConfig } from "./config.js"
import { addTools } from "./tools.js"
import { SOURCE, startWatcher } from "./watcher.js"

function option<T>(name: string, value: unknown, fallback: T, valid: (value: unknown) => boolean): T {
  if (value === undefined) return fallback
  if (!valid(value)) throw new Error(`opencode-agent-board: bad ${name} option`)
  return value as T
}

const server = Plugin.define({
  id: SOURCE,
  async setup(ctx) {
    const options = ctx.options as Record<string, unknown>
    const pollIntervalMs = option("pollIntervalMs", options.pollIntervalMs, 5000, (value) => typeof value === "number" && Number.isFinite(value) && value > 0)
    const wake = option("wake", options.wake, true, (value) => typeof value === "boolean")
    const channel = option<string | undefined>("channel", options.channel, undefined, (value) => typeof value === "string" && value !== "")
    const send = option<Fetch | undefined>("_fetch", options._fetch, undefined, (value) => typeof value === "function")

    const client = new BoardClient(readConfig(options), send)
    const watcher = await startWatcher(ctx, client, { wake, pollIntervalMs })
    await addTools(ctx, client, watcher, channel)
    watcher.start()
    return async () => watcher.stop()
  },
})

export default server
