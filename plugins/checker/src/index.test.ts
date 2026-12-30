import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import plugin from "./index.ts"

let root: string
let prior: string | undefined

beforeEach(() => {
  prior = process.env.OPENCODE_CHECKER_STATE_HOME
  root = mkdtempSync(join(tmpdir(), "checker-index-"))
  process.env.OPENCODE_CHECKER_STATE_HOME = join(root, "state")
})
afterEach(() => {
  if (prior === undefined) delete process.env.OPENCODE_CHECKER_STATE_HOME
  else process.env.OPENCODE_CHECKER_STATE_HOME = prior
  rmSync(root, { recursive: true, force: true })
})

async function setupHost() {
  const tools = new Map<string, any>()
  const contracts: { contract: any; handlers: Record<string, any> }[] = []
  const ctx = {
    location: { directory: root },
    session: {},
    tool: {
      transform: async (fn: any) =>
        fn({
          add: (tool: any) => {
            tools.set(tool.name, tool)
          },
        }),
    },
    command: { transform: async () => {} },
    rpc: {
      register: async (contract: any, handlers: Record<string, any>) => {
        contracts.push({ contract, handlers })
        return { events: { emit: async () => {} } }
      },
    },
  }
  await plugin.setup(ctx)
  return { tools, contracts }
}

describe("checker plugin registration", () => {
  test("registers the five tools with raw JSON Schema inputs and the RPC list contract", async () => {
    const { tools, contracts } = await setupHost()
    expect([...tools.keys()].sort()).toEqual(["check_pr", "checker_close", "checker_list", "checker_retire", "checker_scope_add"])
    expect(tools.get("check_pr").input).toMatchObject({
      type: "object",
      required: ["pr", "reviewer"],
      additionalProperties: false,
    })
    expect(tools.get("checker_scope_add").input.properties.paths.type).toBe("array")
    expect(tools.get("checker_close").input.required).toEqual(["pr"])
    expect(tools.get("checker_list").input).toEqual({ type: "object", properties: {}, additionalProperties: false })
    expect(contracts).toHaveLength(1)
    expect(contracts[0]!.contract.id).toBe("checker")
    expect(contracts[0]!.contract.events).toEqual({})
    expect(typeof contracts[0]!.handlers.list).toBe("function")
  })

  test("tool handlers return JSON, validate input, and read/write local scopes", async () => {
    const { tools, contracts } = await setupHost()
    const badPr = JSON.parse((await tools.get("check_pr").execute({ pr: "not-a-pr", reviewer: "general" }, { sessionID: "ses_lead" })).content)
    expect(badPr.ok).toBe(false)
    expect(badPr.error).toContain("invalid pr")

    const unknown = JSON.parse((await tools.get("check_pr").execute({ pr: "owner/repo#1", reviewer: "nope" }, {})).content)
    expect(unknown.ok).toBe(false)
    expect(unknown.error).toContain("unknown reviewer")

    const added = JSON.parse(
      (await tools.get("checker_scope_add").execute({ name: "docs", paths: ["docs/**"] }, {})).content,
    )
    expect(added.ok).toBe(true)
    const saved = JSON.parse(readFileSync(join(root, ".opencode/checker/scopes.json"), "utf8"))
    expect(saved.scopes.docs).toEqual(["docs/**"])

    const invalidScope = JSON.parse(
      (await tools.get("checker_scope_add").execute({ name: "general", paths: ["**"] }, {})).content,
    )
    expect(invalidScope.ok).toBe(false)

    const listed = JSON.parse((await tools.get("checker_list").execute({}, {})).content)
    expect(listed.ok).toBe(true)
    expect(listed.reviewers).toEqual(["docs", "general"])

    const rpc = await contracts[0]!.handlers.list({})
    expect(rpc.ok).toBe(true)
    expect(rpc.reviewers).toEqual(["docs", "general"])

    const retired = JSON.parse((await tools.get("checker_retire").execute({ name: "docs" }, {})).content)
    expect(retired).toMatchObject({ ok: true, retired: false })
  })
})
