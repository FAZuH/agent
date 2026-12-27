import { Contract } from "./rpc.ts"
import { readSettings, setSetting as writeSetting } from "./settings.ts"
import {
  allRootSessions,
  allSessions,
  deliverAll,
  formatAnnouncement,
  recentRootIDs,
  requireMessage,
  requireSession,
  resolveCli,
  runningIDs,
  targets,
  workingIDs,
  type ActiveFetch,
  type Scope,
} from "./shared.ts"

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

export default {
  id: "fazuh.announce",
  setup: async (ctx: any) => {
    const fetchActive: ActiveFetch = async (path: string) => {
      const cli = resolveCli((command) => Bun.which(command))
      const proc = Bun.spawn([cli, "api", "get", path], { stdout: "pipe", stderr: "pipe" })
      const [stdout, stderr, exit] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ])
      return { stdout, stderr, ok: exit === 0 }
    }

    if (typeof ctx.rpc?.register !== "function") {
      console.error("[announce] ctx.rpc.register is unavailable; settings cannot be read or written")
    } else {
      try {
        const registration = await ctx.rpc.register(Contract, {
          getSettings: async () => readSettings(),
          setSetting: async (input: any) => {
            const result = writeSetting(input?.key, input?.value)
            if (result.ok) {
              try {
                await registration.events.emit("settingsChanged", { settings: readSettings() })
              } catch (cause) {
                console.error(`[announce] settings emit failed: ${errorMessage(cause)}`)
              }
            }
            return result
          },
        })
      } catch (error) {
        console.error(`[announce] RPC registration failed: ${errorMessage(error)}`)
      }
    }

    async function announce(scope: Scope, input: any): Promise<void> {
      const text = requireMessage(input?.prompt?.text)
      const caller = requireSession(input?.sessionID)
      const running = await runningIDs(fetchActive)
      const rows =
        scope === "session" ? await allSessions((query) => ctx.session.list(query)) : await allRootSessions(fetchActive)
      let recent = new Set<string>()
      let working = new Set<string>()
      if (scope === "global") {
        const settings = readSettings()
        recent = recentRootIDs(rows, Date.now(), settings.recentActivityMinutes)
        working = await workingIDs(fetchActive)
      }
      const ids = targets(scope, caller, running, rows, recent, working)
      const framed = formatAnnouncement(scope, caller, text)
      await deliverAll(framed, ids, (sessionID, text) => ctx.session.prompt({ sessionID, text, delivery: "steer" }))
    }

    await ctx.command.transform((draft: any) => {
      draft.add({
        name: "announce-global",
        description:
          "Send a message to running, recently active, and job-owning sessions plus this one. Usage: /announce-global <message>",
        execute: async (input: any) => announce("global", input),
      })
      draft.add({
        name: "announce-session",
        description: "Send a message to this session and its running subagents. Usage: /announce-session <message>",
        execute: async (input: any) => announce("session", input),
      })
    })
  },
}
