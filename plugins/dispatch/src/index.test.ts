import { describe, expect, test } from "bun:test"

import plugin from "./index.ts"

async function run(session: Record<string, (input: any) => Promise<any>>): Promise<string> {
  let execute: (input: any) => Promise<{ content: string }>
  await plugin.setup({
    session: {
      get: async () => ({ metadata: {} }),
      create: async () => ({ id: "ses_child" }),
      update: async () => {},
      prompt: async () => {},
      ...session,
    },
    command: { transform: async (fn: any) => fn({ add: (command: any) => (execute = command.execute) }) },
  })
  return (await execute!({ sessionID: "ses_parent", prompt: { text: "task" } })).content
}

const refuse = async () => {
  throw new Error("server said no")
}

describe("/dispatch", () => {
  test.each(["update", "prompt"])("a failed %s names the session left behind", async (step) => {
    const content = await run({ [step]: refuse })
    expect(content).toContain("server said no")
    expect(content).toContain("ses_child")
  })

  test("a failed create names no session", async () => {
    expect(await run({ create: refuse })).toBe("dispatch failed: server said no")
  })
})
