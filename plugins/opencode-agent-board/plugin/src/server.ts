import { fileURLToPath } from "node:url"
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
    const retryMs = option("retryMs", options.retryMs, 20_000, (value) => typeof value === "number" && Number.isFinite(value) && value >= 0)
    const wake = option("wake", options.wake, true, (value) => typeof value === "boolean")
    const channel = option<string | undefined>("channel", options.channel, undefined, (value) => typeof value === "string" && value !== "")
    const send = option<Fetch | undefined>("_fetch", options._fetch, undefined, (value) => typeof value === "function")

    const config = readConfig(options)
    // The events server is spawned by OpenCode, so the plugin registers it
    // itself. The Board URL and token travel in the environment, never argv.
    const eventsServer = fileURLToPath(new URL("./events-server.ts", import.meta.url))
    const token = config.token()
    await ctx.mcp.transform((editor) => {
      editor.set("agent-board", {
        type: "local",
        command: [process.execPath, "run", eventsServer],
        environment: {
          BUN_BE_BUN: "1",
          ...(config.url ? { AGENT_BOARD_URL: config.url } : {}),
          ...(token ? { AGENT_BOARD_TOKEN: token } : {}),
        },
      })
    })
    // The profile header asks this for a name's avatar colour. The clients are
    // made before the watcher that knows the sessions, so it is bound after.
    let colourOf: ((name: string) => string | undefined) | undefined
    const profileColour = (name: string): string | undefined => colourOf?.(name)
    // The watcher asks again at its next poll; only an agent's own call waits.
    const watcher = await startWatcher(ctx, new BoardClient(config, send, 0, profileColour), { wake, pollIntervalMs })
    colourOf = (name) => watcher.colourOf(name)
    await addTools(ctx, new BoardClient(config, send, retryMs, profileColour), watcher, channel)
    watcher.start()
    return async () => watcher.stop()
  },
})

export default server
