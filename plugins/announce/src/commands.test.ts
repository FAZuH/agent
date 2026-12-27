/**
 * Command-level behavior for /announce-global and /announce-session. The host
 * boundary is faked at Bun.spawn and ctx.session, so the real target selection,
 * settings read, framing, and delivery path run end to end.
 *
 *   bun test src/commands.test.ts
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import plugin from "./index.ts"
import { RUNNING_JOBS_PATH, SESSION_INDEX_PATH } from "./shared.ts"

let dir: string
let priorOverride: string | undefined
let originalSpawn: typeof Bun.spawn
let originalWhich: typeof Bun.which

beforeEach(() => {
  priorOverride = process.env.OPENCODE_ANNOUNCE_STATE_HOME
  originalSpawn = Bun.spawn
  originalWhich = Bun.which
  ;(Bun as any).which = (command: string) => (command === "opencode2" ? "/bin/opencode2" : null)
  dir = mkdtempSync(join(tmpdir(), "announce-commands-"))
  process.env.OPENCODE_ANNOUNCE_STATE_HOME = dir
})

afterEach(() => {
  ;(Bun as any).spawn = originalSpawn
  ;(Bun as any).which = originalWhich
  if (priorOverride === undefined) delete process.env.OPENCODE_ANNOUNCE_STATE_HOME
  else process.env.OPENCODE_ANNOUNCE_STATE_HOME = priorOverride
  rmSync(dir, { recursive: true, force: true })
})

function fakeProc(stdout: string, stderr = "", exit = 0) {
  return {
    stdout: new Response(stdout).body,
    stderr: new Response(stderr).body,
    exited: Promise.resolve(exit),
  }
}

function mockSpawn(routes: Record<string, { stdout: string; stderr?: string; exit?: number } | Array<{ stdout: string; stderr?: string; exit?: number }>>) {
  const paths: string[] = []
  const argvs: string[][] = []
  ;(Bun as any).spawn = (argv: string[]) => {
    argvs.push(argv)
    const path = argv[argv.length - 1]
    paths.push(path)
    const route = routes[path]
    if (!route) return fakeProc("", "unexpected path " + path, 1)
    if (Array.isArray(route)) {
      const index = paths.filter((p) => p === path).length - 1
      const entry = route[Math.min(index, route.length - 1)]
      return fakeProc(entry.stdout, entry.stderr ?? "", entry.exit ?? 0)
    }
    return fakeProc(route.stdout, route.stderr ?? "", route.exit ?? 0)
  }
  return Object.assign(paths, { argvs })
}

async function setupHost() {
  const commands = new Map<string, any>()
  const prompts: Array<{ sessionID: string; text: string; delivery?: string }> = []
  const lists: Array<any> = []
  const ctx = {
    command: {
      transform: async (fn: any) => fn({ add: (command: any) => commands.set(command.name, command) }),
    },
    session: {
      list: async (query: any) => {
        lists.push(query)
        return { data: [] }
      },
      prompt: async (input: any) => {
        prompts.push(input)
      },
    },
    rpc: {
      register: async () => ({ events: { emit: async () => {} } }),
    },
  }
  await plugin.setup(ctx)
  return { commands, prompts, lists }
}

const NOW = Date.now()
const MINUTE = 60_000

function globalRoutes(overrides: Record<string, any> = {}) {
  return {
    "/api/session/active": {
      stdout: JSON.stringify({
        data: {
          ses_running: { type: "running" },
          ses_idle: { type: "idle" },
        },
      }),
    },
    [RUNNING_JOBS_PATH]: {
      stdout: JSON.stringify({
        data: [
          { kind: "shell", id: "job_shell", sessionID: "ses_shell_owner", status: "running" },
          {
            kind: "subagent",
            id: "job_sub",
            sessionID: "ses_subagent_owner",
            childSessionID: "ses_child_only",
            status: "running",
          },
          { kind: "shell", id: "job_done", sessionID: "ses_done_owner", status: "completed" },
          { kind: "image", id: "job_missing_status", sessionID: "ses_missing_status_owner" },
          { kind: "image", id: "job_image", sessionID: "ses_image_owner", status: "running" },
        ],
      }),
    },
    ...overrides,
  }
}

function rootIndexRoute(now: number) {
  return {
    stdout: JSON.stringify({
      data: [
        { id: "ses_recent_updated", time: { created: now - 30 * MINUTE, updated: now - 5 * MINUTE } },
        { id: "ses_recent_created", time: { created: now - 2 * MINUTE } },
        { id: "ses_old", time: { created: now - 60 * MINUTE, updated: now - 40 * MINUTE } },
        { id: "ses_subagent_row", parentID: "ses_parent", time: { created: now - 1000, updated: now - 1000 } },
      ],
      cursor: {},
    }),
  }
}

describe("/announce-global", () => {
  test("targets caller, running, recent roots, and running job owners with no childSessionID duplicates", async () => {
    const paths = mockSpawn(
      globalRoutes({
        [SESSION_INDEX_PATH]: rootIndexRoute(NOW),
      }),
    )
    const host = await setupHost()
    const command = host.commands.get("announce-global")
    expect(command.description).toContain("recently active")

    await command.execute({
      sessionID: "ses_caller",
      prompt: { text: "  hello world  " },
    })

    expect(paths.sort()).toEqual(["/api/session/active", RUNNING_JOBS_PATH, SESSION_INDEX_PATH].sort())
    expect(host.lists).toEqual([])
    const ids = host.prompts.map((p) => p.sessionID).sort()
    expect(ids).toEqual(
      [
        "ses_caller",
        "ses_running",
        "ses_recent_updated",
        "ses_recent_created",
        "ses_shell_owner",
        "ses_subagent_owner",
        "ses_image_owner",
      ].sort(),
    )
    expect(ids).not.toContain("ses_missing_status_owner")
    expect(host.prompts.every((p) => p.delivery === "steer")).toBe(true)
    expect(host.prompts.every((p) => p.text === "[announce global from user]\nhello world")).toBe(true)
  })

  test("reads recentActivityMinutes fresh for every invocation", async () => {
    mockSpawn(
      globalRoutes({
        [SESSION_INDEX_PATH]: {
          stdout: JSON.stringify({
            data: [{ id: "ses_two_minutes", time: { created: NOW - 3 * MINUTE, updated: NOW - 2 * MINUTE } }],
            cursor: {},
          }),
        },
      }),
    )
    const host = await setupHost()
    const command = host.commands.get("announce-global")

    writeFileSync(join(dir, "settings.json"), JSON.stringify({ recentActivityMinutes: 1 }))
    await command.execute({ sessionID: "ses_caller", prompt: { text: "one" } })
    expect(host.prompts.map((p) => p.sessionID)).not.toContain("ses_two_minutes")
    host.prompts.length = 0

    writeFileSync(join(dir, "settings.json"), JSON.stringify({ recentActivityMinutes: 15 }))
    await command.execute({ sessionID: "ses_caller", prompt: { text: "two" } })
    expect(host.prompts.map((p) => p.sessionID)).toContain("ses_two_minutes")
  })

  test("a failed root session lookup fails the command with the stderr reason", async () => {
    mockSpawn(
      globalRoutes({
        [SESSION_INDEX_PATH]: { stdout: "", stderr: "connection refused", exit: 1 },
      }),
    )
    const host = await setupHost()
    const command = host.commands.get("announce-global")
    await expect(command.execute({ sessionID: "ses_caller", prompt: { text: "hello" } })).rejects.toThrow(
      "announce failed: session list lookup failed: connection refused",
    )
    expect(host.prompts).toEqual([])
  })

  test("an unavailable job endpoint warns and still delivers to the other global targets", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      mockSpawn(
        globalRoutes({
          [SESSION_INDEX_PATH]: rootIndexRoute(NOW),
          [RUNNING_JOBS_PATH]: { stdout: "", stderr: "opencode2: 404 Not Found", exit: 1 },
        }),
      )
      const host = await setupHost()
      const command = host.commands.get("announce-global")
      await command.execute({ sessionID: "ses_caller", prompt: { text: "hello" } })
      expect(host.prompts.map((p) => p.sessionID).sort()).toEqual(
        ["ses_caller", "ses_running", "ses_recent_updated", "ses_recent_created"].sort(),
      )
      const lines = error.mock.calls.map((call) => String(call[0]))
      expect(lines.some((line) => line.includes("[announce]") && line.includes("404"))).toBe(true)
    } finally {
      error.mockRestore()
    }
  })
})

describe("CLI resolution", () => {
  test("falls back to opencode when opencode2 is not on PATH", async () => {
    ;(Bun as any).which = (command: string) => (command === "opencode" ? "/bin/opencode" : null)
    const paths = mockSpawn({ "/api/session/active": { stdout: JSON.stringify({ data: {} }) } })
    const host = await setupHost()
    await host.commands.get("announce-session").execute({ sessionID: "ses_caller", prompt: { text: "hi" } })
    expect(paths.argvs).toEqual([["opencode", "api", "get", "/api/session/active"]])
    expect(host.prompts.map((p) => p.sessionID)).toEqual(["ses_caller"])
  })

  test("fails with a clear error naming the commands when neither CLI is on PATH", async () => {
    ;(Bun as any).which = () => null
    const paths = mockSpawn({})
    const host = await setupHost()
    await expect(
      host.commands.get("announce-session").execute({ sessionID: "ses_caller", prompt: { text: "hi" } }),
    ).rejects.toThrow(/opencode2.*opencode/)
    expect(paths).toEqual([])
    expect(host.prompts).toEqual([])
  })
})

describe("/announce-session", () => {
  test("keeps the descendant path and ignores recent roots and jobs", async () => {
    const paths = mockSpawn({
      "/api/session/active": {
        stdout: JSON.stringify({
          data: {
            ses_running: { type: "running" },
            ses_running_child: { type: "running" },
            ses_other: { type: "running" },
          },
        }),
      },
    })
    const ctxList = async () => ({
      data: [
        { id: "ses_caller" },
        { id: "ses_running", parentID: "ses_caller" },
        { id: "ses_running_child", parentID: "ses_running" },
        { id: "ses_idle_child", parentID: "ses_caller" },
        { id: "ses_other", parentID: "ses_elsewhere" },
      ],
      cursor: {},
    })
    const commands = new Map<string, any>()
    const prompts: any[] = []
    const ctx = {
      command: { transform: async (fn: any) => fn({ add: (c: any) => commands.set(c.name, c) }) },
      session: { list: ctxList, prompt: async (input: any) => prompts.push(input) },
      rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    }
    await plugin.setup(ctx)
    await commands.get("announce-session").execute({ sessionID: "ses_caller", prompt: { text: "hi" } })

    expect(paths).toEqual(["/api/session/active"])
    expect(prompts.map((p) => p.sessionID).sort()).toEqual(["ses_caller", "ses_running", "ses_running_child"].sort())
    expect(prompts.every((p) => p.text === "[announce session from ses_caller]\nhi")).toBe(true)
    expect(prompts.every((p) => p.delivery === "steer")).toBe(true)
  })

  test("does not read settings or log a malformed settings file", async () => {
    writeFileSync(join(dir, "settings.json"), "{ not json")
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      mockSpawn({
        "/api/session/active": { stdout: JSON.stringify({ data: {} }) },
      })
      const host = await setupHost()
      await host.commands.get("announce-session").execute({ sessionID: "ses_caller", prompt: { text: "hi" } })
      expect(host.prompts.map((p) => p.sessionID)).toEqual(["ses_caller"])
      expect(error).not.toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })
})
