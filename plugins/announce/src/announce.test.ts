/**
 * Self-check for the announce rules. No host and no network: the parsing,
 * target selection, and framing decide where each message goes and what it
 * says, so they hold up on their own.
 *
 *   bun test src/announce.test.ts
 */

import { describe, expect, spyOn, test } from "bun:test"

import {
  activeSet,
  allRootSessions,
  allSessions,
  deliverAll,
  descendants,
  formatAnnouncement,
  recentRootIDs,
  requireMessage,
  requireSession,
  resolveCli,
  runningIDs,
  RUNNING_JOBS_PATH,
  SESSION_INDEX_PATH,
  targets,
  workingIDs,
  workingSessionIDs,
  type SessionRow,
} from "./shared.ts"

describe("requireMessage", () => {
  test("returns the text after the command name", () => {
    expect(requireMessage("ship it")).toBe("ship it")
  })

  test("keeps inner spacing but drops outer whitespace", () => {
    expect(requireMessage("  ship   it  ")).toBe("ship   it")
  })

  test("throws a usage error for empty text", () => {
    expect(() => requireMessage("   ")).toThrow(/Usage:/)
  })
})

describe("resolveCli", () => {
  test("prefers opencode2 when it is on PATH", () => {
    expect(resolveCli((command) => (command === "opencode2" ? "/bin/opencode2" : null))).toBe("opencode2")
  })

  test("falls back to opencode when opencode2 is missing", () => {
    expect(resolveCli((command) => (command === "opencode" ? "/bin/opencode" : null))).toBe("opencode")
  })

  test("throws a clear error naming both commands when neither is found", () => {
    expect(() => resolveCli(() => null)).toThrow(/opencode2.*opencode/)
  })
})

describe("requireSession", () => {
  test("returns the caller session id", () => {
    expect(requireSession("ses_caller")).toBe("ses_caller")
  })

  test("throws when the session id is absent", () => {
    expect(() => requireSession(undefined)).toThrow("announce failed: no session.")
  })

  test("throws when the session id is empty", () => {
    expect(() => requireSession("")).toThrow("announce failed: no session.")
  })
})

describe("activeSet", () => {
  test("unwraps data and keeps only running ids", () => {
    const raw = JSON.stringify({
      data: {
        ses_6f2a: { type: "running" },
        ses_9c11: { type: "running" },
        ses_dead: { type: "idle" },
      },
    })
    expect([...activeSet(raw, "", true)].sort()).toEqual(["ses_6f2a", "ses_9c11"])
  })

  test("accepts a root object with no data wrapper", () => {
    const raw = JSON.stringify({ ses_a1: { type: "running" } })
    expect([...activeSet(raw, "", true)]).toEqual(["ses_a1"])
  })

  test("throws with stderr when the lookup fails", () => {
    expect(() => activeSet("", "opencode2: connection refused", false)).toThrow(/connection refused/)
  })

  test("throws when stdout is not JSON", () => {
    expect(() => activeSet("not json", "", true)).toThrow(/invalid json/i)
  })
})

describe("runningIDs", () => {
  test("asks for the active endpoint and parses the result", async () => {
    const paths: string[] = []
    const set = await runningIDs(async (path) => {
      paths.push(path)
      return { stdout: JSON.stringify({ data: { ses_run1: { type: "running" } } }), stderr: "", ok: true }
    })
    expect(paths).toEqual(["/api/session/active"])
    expect([...set]).toEqual(["ses_run1"])
  })
})

const row = (id: string, parentID?: string): SessionRow => ({ id, parentID })
const timed = (id: string, created: number | undefined, updated: number | undefined, parentID?: string): SessionRow => ({
  id,
  parentID,
  time: { created, updated },
})
const NOW = 1_000_000_000
const MINUTE = 60_000

describe("descendants", () => {
  test("finds children and grandchildren", () => {
    const rows = [row("ses_root"), row("ses_a", "ses_root"), row("ses_b", "ses_a"), row("ses_c", "ses_root")]
    const found = descendants(rows, "ses_root")
    expect(found.map((r) => r.id)).toEqual(["ses_a", "ses_c", "ses_b"])
    expect(found.map((r) => r.depth)).toEqual([1, 1, 2])
  })

  test("leaves out unrelated sessions", () => {
    const rows = [row("ses_root"), row("ses_a", "ses_root"), row("ses_other", "ses_elsewhere")]
    expect(descendants(rows, "ses_root").map((r) => r.id)).toEqual(["ses_a"])
  })

  test("never returns the root itself", () => {
    const rows = [row("ses_root", "ses_parent"), row("ses_a", "ses_root")]
    expect(descendants(rows, "ses_root").map((r) => r.id)).toEqual(["ses_a"])
  })

  test("stops at a self-parent cycle", () => {
    expect(descendants([row("ses_loop", "ses_loop")], "ses_loop")).toEqual([])
  })
})

describe("targets", () => {
  const rows = [
    row("ses_caller"),
    row("ses_a", "ses_caller"),
    row("ses_b", "ses_a"),
    row("ses_c", "ses_caller"),
    row("ses_other", "ses_elsewhere"),
  ]

  test("global selects the caller plus every running id, subagents included", () => {
    const running = new Set(["ses_a", "ses_other"])
    expect(targets("global", "ses_caller", running, rows)).toEqual(["ses_caller", "ses_a", "ses_other"])
  })

  test("global adds recent root ids and working job owners", () => {
    const running = new Set(["ses_a"])
    expect(
      targets("global", "ses_caller", running, rows, new Set(["ses_recent"]), new Set(["ses_owner"])),
    ).toEqual(["ses_caller", "ses_a", "ses_recent", "ses_owner"])
  })

  test("global dedupes across every source and drops blank ids", () => {
    const running = new Set(["ses_caller", "ses_a", ""])
    expect(
      targets(
        "global",
        "ses_caller",
        running,
        rows,
        new Set(["ses_a", "ses_recent", "  "]),
        new Set(["ses_recent", "ses_owner", ""]),
      ),
    ).toEqual(["ses_caller", "ses_a", "ses_recent", "ses_owner"])
  })

  test("session selects the caller plus only running descendants", () => {
    const running = new Set(["ses_a", "ses_c", "ses_other"])
    expect(targets("session", "ses_caller", running, rows)).toEqual(["ses_caller", "ses_a", "ses_c"])
  })

  test("session ignores recent and working ids", () => {
    expect(
      targets("session", "ses_caller", new Set(["ses_a"]), rows, new Set(["ses_other"]), new Set(["ses_owner"])),
    ).toEqual(["ses_caller", "ses_a"])
  })

  test("session keeps the caller even when it is not running", () => {
    expect(targets("session", "ses_caller", new Set(), rows)).toEqual(["ses_caller"])
  })

  test("global dedupes the caller and drops empty ids", () => {
    const running = new Set(["ses_caller", "ses_a", ""])
    expect(targets("global", "ses_caller", running, rows)).toEqual(["ses_caller", "ses_a"])
  })
})

describe("recentRootIDs", () => {
  test("includes a root session active within the window", () => {
    const rows = [timed("ses_recent", NOW - 30 * MINUTE, NOW - 5 * MINUTE)]
    expect([...recentRootIDs(rows, NOW, 15)]).toEqual(["ses_recent"])
  })

  test("excludes an old idle root session", () => {
    const rows = [timed("ses_old", NOW - 30 * MINUTE, NOW - 16 * MINUTE)]
    expect(recentRootIDs(rows, NOW, 15).size).toBe(0)
  })

  test("includes the window boundary and future timestamps", () => {
    const rows = [timed("ses_edge", NOW - 60 * MINUTE, NOW - 15 * MINUTE), timed("ses_future", NOW, NOW + MINUTE)]
    expect([...recentRootIDs(rows, NOW, 15)]).toEqual(["ses_edge", "ses_future"])
  })

  test("falls back to created when updated is missing and uses the later timestamp", () => {
    const rows = [
      timed("ses_created_recent", NOW - 2 * MINUTE, undefined),
      timed("ses_created_old", NOW - 20 * MINUTE, undefined),
      timed("ses_created_retouched", NOW - 1 * MINUTE, NOW - 40 * MINUTE),
      { id: "ses_no_time" },
    ]
    expect([...recentRootIDs(rows, NOW, 15)]).toEqual(["ses_created_recent", "ses_created_retouched"])
  })

  test("excludes subagents and blank ids defensively", () => {
    const rows = [
      timed("ses_sub", NOW - MINUTE, NOW - MINUTE, "ses_parent"),
      timed("", NOW - MINUTE, NOW - MINUTE),
      timed("   ", NOW - MINUTE, NOW - MINUTE),
    ]
    expect(recentRootIDs(rows, NOW, 15).size).toBe(0)
  })
})

describe("allRootSessions", () => {
  test("pages the root session API with cursors and dedupes rows by id", async () => {
    const paths: string[] = []
    const rows = await allRootSessions(async (path) => {
      paths.push(path)
      if (paths.length === 1) {
        return {
          stdout: JSON.stringify({ data: [timed("ses_1", 1, 2), timed("ses_2", 1, 2)], cursor: { next: "a/b" } }),
          stderr: "",
          ok: true,
        }
      }
      return { stdout: JSON.stringify({ data: [timed("ses_2", 1, 2), timed("ses_3", 1, 2)], cursor: {} }), stderr: "", ok: true }
    })
    expect(paths).toEqual([SESSION_INDEX_PATH, `${SESSION_INDEX_PATH}&cursor=a%2Fb`])
    expect(rows.map((r) => r.id)).toEqual(["ses_1", "ses_2", "ses_3"])
  })

  test("throws with stderr when the session list lookup fails", async () => {
    await expect(
      allRootSessions(async () => ({ stdout: "", stderr: "opencode2: connection refused", ok: false })),
    ).rejects.toThrow(/connection refused/)
  })

  test("throws when the session list returns invalid JSON", async () => {
    await expect(allRootSessions(async () => ({ stdout: "not json", stderr: "", ok: true }))).rejects.toThrow(
      /invalid json/i,
    )
  })
})

describe("workingSessionIDs", () => {
  test("collects the owning session of running shell, subagent, and image jobs", () => {
    const jobs = [
      { kind: "shell", id: "job_1", sessionID: "ses_shell", status: "running" },
      { kind: "subagent", id: "job_2", sessionID: "ses_owner", childSessionID: "ses_child", status: "running" },
      { kind: "image", id: "job_3", sessionID: "ses_image", status: "running" },
    ]
    expect([...workingSessionIDs(jobs)]).toEqual(["ses_shell", "ses_owner", "ses_image"])
  })

  test("ignores jobs without a running status", () => {
    const jobs = [
      { kind: "shell", sessionID: "ses_missing_status" },
      { kind: "shell", sessionID: "ses_done", status: "completed" },
      { kind: "subagent", sessionID: "ses_cancelled", childSessionID: "ses_cancelled_child", status: "cancelled" },
    ]
    expect([...workingSessionIDs(jobs)]).toEqual([])
  })

  test("dedupes owners and drops blank session ids", () => {
    const jobs = [
      { sessionID: "ses_owner", status: "running" },
      { sessionID: "ses_owner", status: "running" },
      { sessionID: "", status: "running" },
      { sessionID: "   ", status: "running" },
    ]
    expect([...workingSessionIDs(jobs)]).toEqual(["ses_owner"])
  })

  test("accepts a data wrapper", () => {
    expect([...workingSessionIDs({ data: [{ sessionID: "ses_wrapped", status: "running" }] })]).toEqual(["ses_wrapped"])
  })
})

describe("workingIDs", () => {
  test("asks for the running job endpoint and parses owners", async () => {
    const paths: string[] = []
    const set = await workingIDs(async (path) => {
      paths.push(path)
      return {
        stdout: JSON.stringify({ data: [{ kind: "shell", sessionID: "ses_owner", status: "running" }] }),
        stderr: "",
        ok: true,
      }
    })
    expect(paths).toEqual([RUNNING_JOBS_PATH])
    expect([...set]).toEqual(["ses_owner"])
  })

  test("logs a warning and returns empty when the job endpoint is unavailable", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      const set = await workingIDs(async () => ({ stdout: "", stderr: "opencode2: 404 Not Found", ok: false }))
      expect(set.size).toBe(0)
      expect(error).toHaveBeenCalled()
      const line = String(error.mock.calls[0]?.[0] ?? "")
      expect(line).toContain("[announce]")
      expect(line).toContain("404")
    } finally {
      error.mockRestore()
    }
  })

  test("logs a warning and returns empty when the job response is invalid JSON", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      const set = await workingIDs(async () => ({ stdout: "not json", stderr: "", ok: true }))
      expect(set.size).toBe(0)
      expect(String(error.mock.calls[0]?.[0] ?? "")).toContain("[announce]")
    } finally {
      error.mockRestore()
    }
  })

  test("logs a warning and returns empty when fetching jobs throws", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      const set = await workingIDs(async () => {
        throw new Error("spawn failed")
      })
      expect(set.size).toBe(0)
      expect(String(error.mock.calls[0]?.[0] ?? "")).toContain("spawn failed")
    } finally {
      error.mockRestore()
    }
  })
})

describe("formatAnnouncement", () => {
  test("a global announcement comes from the user, never the caller", () => {
    expect(formatAnnouncement("global", "ses_caller", "ship it")).toBe("[announce global from user]\nship it")
  })

  test("keeps the message verbatim", () => {
    const framed = formatAnnouncement("session", "ses_9c11", "line one\nline [two]   ")
    expect(framed).toBe("[announce session from ses_9c11]\nline one\nline [two]   ")
  })
})

describe("allSessions", () => {
  test("pages through cursors and dedupes by id", async () => {
    const calls: Array<{ limit: number; cursor?: string }> = []
    const rows = await allSessions(async (input) => {
      calls.push(input)
      if (!input.cursor) return { data: [row("ses_1"), row("ses_2")], cursor: { next: "cur_2" } }
      return { data: [row("ses_2"), row("ses_3")], cursor: {} }
    })
    expect(rows.map((r) => r.id)).toEqual(["ses_1", "ses_2", "ses_3"])
    expect(calls).toEqual([
      { limit: 1000, cursor: undefined },
      { limit: 1000, cursor: "cur_2" },
    ])
  })

  test("unwraps a nested data shape", async () => {
    const rows = await allSessions(async () => ({ data: { data: [row("ses_x")], cursor: {} } }))
    expect(rows.map((r) => r.id)).toEqual(["ses_x"])
  })

  test("stops when the next cursor repeats", async () => {
    let calls = 0
    const rows = await allSessions(async () => {
      calls++
      return { data: [row(`ses_${calls}`)], cursor: { next: "same" } }
    })
    expect(rows.map((r) => r.id)).toEqual(["ses_1", "ses_2"])
    expect(calls).toBe(2)
  })
})

describe("deliverAll", () => {
  test("sends the framed text to every target", async () => {
    const calls: Array<[string, string]> = []
    await deliverAll("hello", ["ses_a", "ses_b"], async (id, text) => {
      calls.push([id, text])
    })
    expect(calls).toEqual([
      ["ses_a", "hello"],
      ["ses_b", "hello"],
    ])
  })

  test("throws one error naming a failed id without blocking the others", async () => {
    const calls: string[] = []
    await expect(
      deliverAll("hello", ["ses_a", "ses_b", "ses_c"], async (id) => {
        calls.push(id)
        if (id === "ses_b") throw new Error("dead session")
      }),
    ).rejects.toThrow(/ses_b/)
    expect(calls).toEqual(["ses_a", "ses_b", "ses_c"])
  })
})
