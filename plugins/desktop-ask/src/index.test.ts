import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import plugin from "./index.ts"
import { readTarget } from "./state.ts"

const roots: string[] = []
const synthetics: any[] = []
let command: any

const target = (root: string) => readTarget(join(root, "opencode", "desktop-ask"))

const makeCtx = (root: string) => ({
  location: { directory: "/tmp/project" },
  rpc: { register: async () => {} },
  tool: { transform: async (fn: any) => fn({ add: () => {} }) },
  command: {
    transform: async (fn: any) => {
      const draft = { add: (added: any) => { command = added } }
      await fn(draft)
    },
  },
  session: {
    get: async ({ sessionID }: any) => ({
      data: { id: sessionID, title: "Caller", location: { directory: "/tmp/project" } },
    }),
    synthetic: async (input: any) => { synthetics.push(input) },
  },
})

async function setup(root: string) {
  process.env.XDG_STATE_HOME = root
  await plugin.setup(makeCtx(root))
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  synthetics.length = 0
})

describe("the /desktop-ask command", () => {
  test("bare command arms the calling session with the current instruction", async () => {
    const root = mkdtempSync(join(tmpdir(), "desktop-ask-command-"))
    roots.push(root)
    await setup(root)
    await command.execute({ sessionID: "ses_first", prompt: { text: "watch the game" } })

    await command.execute({ sessionID: "ses_second", prompt: { text: "" } })
    const current = target(root)
    expect(current?.sessionID).toBe("ses_second")
    expect(current?.instruction).toBe("watch the game")
    expect(synthetics.at(-1)?.sessionID).toBe("ses_second")
    expect(synthetics.at(-1)?.resume).toBe(false)
  })

  test("bare command uses a default when nothing is armed", async () => {
    const root = mkdtempSync(join(tmpdir(), "desktop-ask-command-"))
    roots.push(root)
    await setup(root)
    await command.execute({ sessionID: "ses_caller", prompt: { text: "" } })
    expect(target(root)?.instruction).toBe("Answer the question in the screenshot.")
  })

  test("status and off do not arm", async () => {
    const root = mkdtempSync(join(tmpdir(), "desktop-ask-command-"))
    roots.push(root)
    await setup(root)
    await command.execute({ sessionID: "ses_first", prompt: { text: "watch the game" } })
    await command.execute({ sessionID: "ses_second", prompt: { text: "status" } })
    expect(target(root)?.sessionID).toBe("ses_first")
    await command.execute({ sessionID: "ses_second", prompt: { text: "off" } })
    expect(target(root)).toBeUndefined()
  })
})
