import { describe, expect, test } from "bun:test"

import { discoverService, extractSessionId, forkSession } from "./fork.ts"
import type { RunResult, Runner } from "./runner.ts"

function fileMap(files: Record<string, unknown>) {
  return (path: string) => {
    const key = Object.keys(files).find((candidate) => path === candidate || path.endsWith(candidate))
    if (key === undefined) throw new Error(`missing ${path}`)
    const value = files[key]
    return typeof value === "string" ? value : JSON.stringify(value)
  }
}

function ok(stdout = "", stderr = ""): RunResult {
  return { ok: true, code: 0, stdout, stderr }
}

function fail(code = 1, stderr = "boom", stdout = ""): RunResult {
  return { ok: false, code, stdout, stderr }
}

describe("discoverService", () => {
  test("uses only the verify-agent sandbox when VERIFY_AGENT_RUN is set and the sandbox password wins", () => {
    const env = {
      VERIFY_AGENT_RUN: "/sandbox/run",
      OPENCODE_SERVER_URL: "http://127.0.0.1:6000/",
      XDG_STATE_HOME: "/state",
      OPENCODE_SERVER_PASSWORD: "env-password",
    }
    const service = discoverService(
      env,
      fileMap({
        "/sandbox/run/server/service.json": { port: 43111, password: "sandbox-password" },
        "/state/opencode/service.json": { url: "http://127.0.0.1:4000/", password: "live-password" },
      }),
    )
    expect(service).toEqual({ url: "http://127.0.0.1:43111", password: "sandbox-password", source: "sandbox" })
  })

  test("never falls through from a missing or invalid sandbox to env or live", () => {
    const env = {
      VERIFY_AGENT_RUN: "/sandbox/run",
      OPENCODE_SERVER_URL: "http://127.0.0.1:6000/",
      XDG_STATE_HOME: "/state",
      OPENCODE_SERVER_PASSWORD: "env-password",
    }
    const liveOnly = fileMap({
      "/state/opencode/service.json": { url: "http://127.0.0.1:4000/", password: "live-password" },
    })
    expect(() => discoverService(env, liveOnly)).toThrow(/sandbox service unavailable or invalid/)
    const noPassword = fileMap({
      "/sandbox/run/server/service.json": { port: 43111 },
      "/state/opencode/service.json": { url: "http://127.0.0.1:4000/", password: "live-password" },
    })
    expect(() => discoverService(env, noPassword)).toThrow(/sandbox service unavailable or invalid/)
  })

  test("falls back to the live service file and normalizes the url", () => {
    const service = discoverService(
      { XDG_STATE_HOME: "/state" },
      fileMap({ "/state/opencode/service.json": { url: "127.0.0.1:4000/", password: "live-password" } }),
    )
    expect(service).toEqual({ url: "http://127.0.0.1:4000", password: "live-password", source: "live" })
  })

  test("uses OPENCODE_SERVER_PASSWORD and OPENCODE_SERVER_URL when given", () => {
    const service = discoverService(
      { OPENCODE_SERVER_URL: "http://127.0.0.1:5000/", OPENCODE_SERVER_PASSWORD: "pw", XDG_STATE_HOME: "/none" },
      fileMap({}),
    )
    expect(service).toEqual({ url: "http://127.0.0.1:5000", password: "pw", source: "env" })
  })

  test("returns undefined when no service file is readable", () => {
    expect(discoverService({ XDG_STATE_HOME: "/none" }, fileMap({}))).toBeUndefined()
  })
})

describe("extractSessionId", () => {
  test("unwraps data and nested session objects", () => {
    expect(extractSessionId({ data: { id: "ses_child" } })).toBe("ses_child")
    expect(extractSessionId({ id: "ses_plain" })).toBe("ses_plain")
    expect(extractSessionId({ data: { session: { id: "ses_nested" } } })).toBe("ses_nested")
    expect(extractSessionId("warning line\nses_from_text tail")).toBe("ses_from_text")
  })
})

describe("forkSession", () => {
  const service = { url: "http://127.0.0.1:45678", password: "secret-password", source: "live" as const }

  test("POSTs the fork over HTTP with Basic auth and returns the child id", async () => {
    const requests: { url: string; init: any }[] = []
    const fetchImpl = (async (url: any, init: any) => {
      requests.push({ url: String(url), init })
      return new Response(JSON.stringify({ data: { id: "ses_child_1" } }), { status: 200 })
    }) as any
    const result = await forkSession("ses_base_1", { service, fetchImpl, runner: async () => fail() })
    expect(result).toEqual({ id: "ses_child_1", via: "http" })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.url).toBe("http://127.0.0.1:45678/api/session/ses_base_1/fork")
    expect(requests[0]!.init.method).toBe("POST")
    expect(requests[0]!.init.headers.authorization).toBe(
      `Basic ${Buffer.from("opencode:secret-password").toString("base64")}`,
    )
    expect(JSON.parse(requests[0]!.init.body)).toEqual({ boundary: { type: "through" } })
  })

  test("falls back to the CLI when HTTP fails, passing --server and the password env", async () => {
    const captures: { argv: string[]; opts: any }[] = []
    const runner: Runner = async (argv, opts) => {
      captures.push({ argv, opts })
      return ok(JSON.stringify({ data: { id: "ses_child_cli" } }), "warning")
    }
    const fetchImpl = (async () => {
      throw new Error("connection refused")
    }) as any
    const result = await forkSession("ses_base_1", { service, fetchImpl, runner, which: (cmd) => (cmd === "opencode2" ? "/bin/opencode2" : null) })
    expect(result.id).toBe("ses_child_cli")
    expect(result.via).toBe("cli")
    expect(result.httpError).toContain("connection refused")
    expect(captures).toHaveLength(1)
    expect(captures[0]!.argv.slice(0, 4)).toEqual(["opencode2", "api", "--server", "http://127.0.0.1:45678"])
    expect(captures[0]!.argv).toContain("post")
    expect(captures[0]!.argv).toContain("/api/session/ses_base_1/fork")
    expect(captures[0]!.argv).toContain("--data")
    expect(JSON.parse(captures[0]!.argv[captures[0]!.argv.indexOf("--data") + 1]!)).toEqual({ boundary: { type: "through" } })
    expect(captures[0]!.opts.env).toEqual({ OPENCODE_SERVER_PASSWORD: "secret-password" })
  })

  test("HTTP non-2xx also falls back to the CLI and parses a text session id", async () => {
    const runner: Runner = async () => ok("created ses_text_child\n")
    const fetchImpl = (async () => new Response("nope", { status: 401 })) as any
    const result = await forkSession("ses_base_1", { service, fetchImpl, runner, which: () => "/bin/opencode2" })
    expect(result.id).toBe("ses_text_child")
    expect(result.via).toBe("cli")
    expect(result.httpError).toContain("HTTP 401")
  })

  test("without a discovered service it uses the CLI directly, trying opencode2 then opencode", async () => {
    const seen: string[][] = []
    const runner: Runner = async (argv) => {
      seen.push(argv)
      return ok(JSON.stringify({ data: { id: "ses_child" } }))
    }
    const result = await forkSession("ses_base_1", {
      service: null,
      runner,
      which: (cmd) => (cmd === "opencode" ? "/usr/bin/opencode" : null),
    })
    expect(result).toEqual({ id: "ses_child", via: "cli" })
    expect(seen[0]!.slice(0, 3)).toEqual(["opencode", "api", "post"])
    expect(seen[0]).not.toContain("--server")
  })

  test("reports both failures when neither path finds a session id", async () => {
    const runner: Runner = async () => ok("{}")
    const fetchImpl = (async () => new Response("bad", { status: 500 })) as any
    await expect(
      forkSession("ses_base_1", { service, fetchImpl, runner, which: () => "/bin/opencode2" }),
    ).rejects.toThrow(/returned no session id/)
  })

  test("names both HTTP and CLI when no CLI exists", async () => {
    const fetchImpl = (async () => {
      throw new Error("refused")
    }) as any
    await expect(
      forkSession("ses_base_1", { service, fetchImpl, which: () => null }),
    ).rejects.toThrow(/HTTP \(refused\) and CLI/)
  })

  test("a CLI exit error carries stderr and the HTTP reason", async () => {
    const runner: Runner = async () => fail(2, "InvalidRequestError: Cannot fork empty session")
    const fetchImpl = (async () => new Response("unauthorized", { status: 401 })) as any
    await expect(
      forkSession("ses_empty", { service, fetchImpl, runner, which: () => "/bin/opencode2" }),
    ).rejects.toThrow(/Cannot fork empty session/)
  })
})
