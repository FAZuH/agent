import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import type { Fetch } from "../../lib/host.js"
import { startWatcher } from "../../lib/watcher.js"
import { readConfig } from "./config.js"
import { randomName } from "./names.js"
import { openCodeHost } from "./opencode.js"
import { colourFor, DIRECTORY, mayWake, migrateChannel, RUNTIME_KEY, rewriteIntro, SOURCE, STORAGE_KEY, wording } from "./settings.js"
import { addTools } from "./tools.js"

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
    const host = openCodeHost(ctx, send)
    const watcher = await startWatcher(host, {
      runtimeKey: RUNTIME_KEY,
      storageKey: STORAGE_KEY,
      board: config,
      source: SOURCE,
      wording,
      newName: randomName,
      introChannel: DIRECTORY,
      migrateChannel: migrateChannel(channel),
      rewriteIntro,
      colourFor,
      mayWake: mayWake(wake),
      pollIntervalMs,
      retryMs,
    })
    await addTools(ctx, watcher, { host, wake, projectChannel: channel })
    watcher.start()
    return async () => watcher.stop()
  },
})

export default server
