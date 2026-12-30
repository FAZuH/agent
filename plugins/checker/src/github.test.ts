import { describe, expect, test } from "bun:test"

import { gatherPr, PR_VIEW_FIELDS, parseJsonPages, prAllowed } from "./github.ts"
import type { RunResult, Runner } from "./runner.ts"

function ok(stdout: string): RunResult {
  return { ok: true, code: 0, stdout, stderr: "" }
}

function fail(code = 1, stderr = "boom"): RunResult {
  return { ok: false, code, stdout: "", stderr }
}

const PR = {
  number: 12,
  url: "https://github.com/owner/repo/pull/12",
  title: "Fix docs",
  body: "Body",
  state: "OPEN",
  isDraft: false,
  headRefOid: "a".repeat(40),
  baseRefName: "main",
  author: { login: "contributor" },
  labels: [{ name: "ready-for-agent" }],
  closingIssuesReferences: [],
}

const REST_PULL = { number: 12, author_association: "CONTRIBUTOR" }

function endpointOf(argv: string[]): string {
  return argv.slice(2).find((arg) => !arg.startsWith("-")) ?? ""
}

describe("parseJsonPages", () => {
  test("handles a single page, slurped nested pages, concatenated arrays and objects", () => {
    expect(parseJsonPages(JSON.stringify([{ n: 1 }, { n: 2 }]))).toEqual([{ n: 1 }, { n: 2 }])
    expect(parseJsonPages(JSON.stringify([[{ n: 1 }], [{ n: 2 }, { n: 3 }]]))).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
    expect(parseJsonPages(`${JSON.stringify([{ n: 1 }])}\n${JSON.stringify([{ n: 2 }])}`)).toEqual([{ n: 1 }, { n: 2 }])
    expect(parseJsonPages(`${JSON.stringify({ n: 1 })}\n${JSON.stringify({ n: 2 })}`)).toEqual([{ n: 1 }, { n: 2 }])
    expect(parseJsonPages("[]")).toEqual([])
    expect(parseJsonPages("")).toEqual([])
    expect(parseJsonPages("not json")).toEqual([])
  })
})

describe("gatherPr pagination", () => {
  test("reads a multi-page timeline and keeps the newest ready-for-agent label time", async () => {
    const calls: string[][] = []
    const timelinePages = [
      JSON.stringify([
        { event: "labeled", label: { name: "ready-for-agent" }, created_at: "2026-01-04T00:00:00Z" },
      ]),
      JSON.stringify([
        { event: "labeled", label: { name: "ready-for-agent" }, created_at: "2026-01-03T00:00:00Z" },
        { event: "unlabeled", label: { name: "ready-for-agent" }, created_at: "2026-01-05T00:00:00Z" },
      ]),
    ].join("\n")
    const runner: Runner = async (argv) => {
      calls.push(argv)
      if (argv[1] === "pr" && argv[2] === "view") return ok(JSON.stringify(PR))
      const endpoint = endpointOf(argv)
      if (endpoint === "repos/owner/repo/pulls/12") return ok(JSON.stringify(REST_PULL))
      if (endpoint.endsWith("/files")) return ok(JSON.stringify([{ filename: "docs/a.md" }]))
      if (endpoint.endsWith("/commits")) {
        return ok(JSON.stringify([{ commit: { committer: { date: "2026-01-02T00:00:00Z" } } }]))
      }
      if (endpoint.endsWith("/comments") || endpoint.endsWith("/reviews")) return ok("[]")
      if (endpoint.endsWith("/timeline")) return ok(timelinePages)
      return fail(1, `unexpected ${argv.join(" ")}`)
    }
    const data = await gatherPr(runner, "owner/repo", 12)
    expect(data.labelAddedAt).toBe("2026-01-04T00:00:00Z")
    expect(data.headCommittedAt).toBe("2026-01-02T00:00:00Z")
    expect(prAllowed(data)).toMatchObject({ allowed: true })
    const timelineCall = calls.find((argv) => argv.includes("repos/owner/repo/issues/12/timeline"))
    expect(timelineCall).toBeDefined()
    expect(timelineCall).toContain("--paginate")
    expect(timelineCall).toContain("--slurp")
  })

  test("keeps every changed file when a PR spans more than 100 files", async () => {
    const pages = [
      Array.from({ length: 60 }, (_, index) => ({ filename: `src/f${String(index + 1).padStart(3, "0")}.ts` })),
      Array.from({ length: 90 }, (_, index) => ({ filename: `src/f${String(index + 61).padStart(3, "0")}.ts` })),
    ]
    const calls: string[][] = []
    const runner: Runner = async (argv) => {
      calls.push(argv)
      if (argv[1] === "pr" && argv[2] === "view") return ok(JSON.stringify(PR))
      const endpoint = endpointOf(argv)
      if (endpoint === "repos/owner/repo/pulls/12") return ok(JSON.stringify(REST_PULL))
      if (endpoint.endsWith("/files")) return ok(JSON.stringify(pages))
      if (endpoint.endsWith("/commits")) return ok("[]")
      if (endpoint.endsWith("/comments") || endpoint.endsWith("/reviews") || endpoint.endsWith("/timeline")) return ok("[]")
      return fail(1, `unexpected ${argv.join(" ")}`)
    }
    const data = await gatherPr(runner, "owner/repo", 12)
    expect(data.files).toHaveLength(150)
    expect(data.files[0]).toBe("src/f001.ts")
    expect(data.files[149]).toBe("src/f150.ts")
    const filesCall = calls.find((argv) => argv.includes("repos/owner/repo/pulls/12/files"))
    expect(filesCall).toContain("--paginate")
    expect(filesCall).toContain("--slurp")
  })

  test("reads REST filename entries, preferring filename over a legacy path field", async () => {
    const runner: Runner = async (argv) => {
      if (argv[1] === "pr" && argv[2] === "view") return ok(JSON.stringify(PR))
      const endpoint = endpointOf(argv)
      if (endpoint === "repos/owner/repo/pulls/12") return ok(JSON.stringify(REST_PULL))
      if (endpoint.endsWith("/files")) {
        return ok(
          JSON.stringify([
            { filename: "docs/renamed.md", path: "docs/old-name.md", status: "renamed" },
            { path: "docs/legacy.md" },
          ]),
        )
      }
      if (endpoint.endsWith("/commits") || endpoint.endsWith("/comments") || endpoint.endsWith("/reviews") || endpoint.endsWith("/timeline")) {
        return ok("[]")
      }
      return fail(1, `unexpected ${argv.join(" ")}`)
    }
    const data = await gatherPr(runner, "owner/repo", 12)
    expect(data.files).toEqual(["docs/renamed.md", "docs/legacy.md"])
  })

  test("uses the newest commit and keeps the newest 20 comments and reviews after paginating", async () => {
    const commitPages = [
      JSON.stringify([{ commit: { committer: { date: "2026-01-02T00:00:00Z" } } }]),
      JSON.stringify([
        { commit: { committer: { date: "2026-01-03T00:00:00Z" } } },
        { commit: { committer: { date: "2026-02-01T00:00:00Z" } } },
      ]),
    ]
    const commentPages = [
      JSON.stringify(
        Array.from({ length: 15 }, (_, index) => ({
          user: { login: `c${index + 1}` },
          body: `comment ${index + 1}`,
          created_at: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
        })),
      ),
      JSON.stringify(
        Array.from({ length: 10 }, (_, index) => ({
          user: { login: `c${index + 16}` },
          body: `comment ${index + 16}`,
          created_at: `2026-01-${String(index + 16).padStart(2, "0")}T00:00:00Z`,
        })),
      ),
    ]
    const reviewPages = [
      JSON.stringify(
        Array.from({ length: 12 }, (_, index) => ({
          user: { login: `r${index + 1}` },
          state: "COMMENTED",
          body: `review ${index + 1}`,
          submitted_at: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
          commit_id: `commit-${index + 1}`,
        })),
      ),
      JSON.stringify(
        Array.from({ length: 10 }, (_, index) => ({
          user: { login: `r${index + 13}` },
          state: "APPROVED",
          body: `review ${index + 13}`,
          submitted_at: `2026-01-${String(index + 13).padStart(2, "0")}T00:00:00Z`,
          commit_id: `commit-${index + 13}`,
        })),
      ),
    ].join("\n")
    const runner: Runner = async (argv) => {
      if (argv[1] === "pr" && argv[2] === "view") return ok(JSON.stringify(PR))
      const endpoint = endpointOf(argv)
      if (endpoint === "repos/owner/repo/pulls/12") return ok(JSON.stringify(REST_PULL))
      if (endpoint.endsWith("/files")) return ok(JSON.stringify([{ filename: "docs/a.md" }]))
      if (endpoint.endsWith("/commits")) return ok(commitPages.join("\n"))
      if (endpoint.endsWith("/issues/12/comments")) return ok(commentPages.join("\n"))
      if (endpoint.endsWith("/pulls/12/comments")) return ok("[]")
      if (endpoint.endsWith("/reviews")) return ok(reviewPages)
      if (endpoint.endsWith("/timeline")) return ok("[]")
      return fail(1, `unexpected ${argv.join(" ")}`)
    }
    const data = await gatherPr(runner, "owner/repo", 12)
    expect(data.headCommittedAt).toBe("2026-02-01T00:00:00Z")
    expect(data.comments).toHaveLength(20)
    expect(data.comments[0]).toMatchObject({ author: "c6", body: "comment 6" })
    expect(data.comments[19]).toMatchObject({ author: "c25", body: "comment 25" })
    expect(data.reviews).toHaveLength(20)
    expect(data.reviews[0]).toMatchObject({ author: "r3", body: "review 3", commit: "commit-3" })
    expect(data.reviews[19]).toMatchObject({ author: "r22", state: "APPROVED", body: "review 22" })
  })

  test("reads author association from the REST pull object and gh pr view rejects invalid fields", async () => {
    const calls: string[][] = []
    const runner: Runner = async (argv) => {
      calls.push(argv)
      if (argv[1] === "pr" && argv[2] === "view") {
        const fields = argv[argv.indexOf("--json") + 1] ?? ""
        const known = new Set([
          "number",
          "url",
          "title",
          "body",
          "state",
          "isDraft",
          "headRefOid",
          "baseRefName",
          "author",
          "labels",
          "closingIssuesReferences",
        ])
        const unknown = fields.split(",").find((field) => !known.has(field))
        if (unknown) return fail(1, `Unknown JSON field: "${unknown}"`)
        return ok(JSON.stringify(PR))
      }
      const endpoint = endpointOf(argv)
      if (endpoint === "repos/owner/repo/pulls/12") {
        return ok(JSON.stringify({ number: 12, author_association: "MEMBER" }))
      }
      if (endpoint.endsWith("/timeline")) return ok("[]")
      if (
        endpoint.endsWith("/files") ||
        endpoint.endsWith("/commits") ||
        endpoint.endsWith("/comments") ||
        endpoint.endsWith("/reviews")
      ) {
        return ok("[]")
      }
      return fail(1, `unexpected ${argv.join(" ")}`)
    }
    const data = await gatherPr(runner, "owner/repo", 12)
    expect(data.authorAssociation).toBe("MEMBER")
    expect(prAllowed(data)).toMatchObject({ allowed: true })
    const viewCall = calls.find((argv) => argv[1] === "pr" && argv[2] === "view")
    expect(viewCall).toBeDefined()
    const fields = viewCall![viewCall!.indexOf("--json") + 1]!
    expect(fields.split(",")).not.toContain("authorAssociation")
    expect(PR_VIEW_FIELDS.split(",")).not.toContain("authorAssociation")
    const pullCall = calls.find((argv) => endpointOf(argv) === "repos/owner/repo/pulls/12")
    expect(pullCall).toBeDefined()
  })

  test("paginates inline review comments and merges them into earlier comments by time", async () => {
    const calls: string[][] = []
    const inlinePages = [
      JSON.stringify([
        { user: { login: "bot" }, body: "first inline finding", created_at: "2026-01-04T00:00:00Z" },
      ]),
      JSON.stringify([
        { user: { login: "author" }, body: "reply to inline", created_at: "2026-01-05T00:00:00Z", in_reply_to_id: 99 },
      ]),
    ].join("\n")
    const runner: Runner = async (argv) => {
      calls.push(argv)
      if (argv[1] === "pr" && argv[2] === "view") return ok(JSON.stringify(PR))
      const endpoint = endpointOf(argv)
      if (endpoint === "repos/owner/repo/pulls/12") return ok(JSON.stringify(REST_PULL))
      if (endpoint.endsWith("/files")) return ok(JSON.stringify([{ filename: "docs/a.md" }]))
      if (endpoint.endsWith("/commits")) return ok("[]")
      if (endpoint.endsWith("/issues/12/comments")) {
        return ok(
          JSON.stringify([
            { user: { login: "commenter" }, body: "issue reply", created_at: "2026-01-03T00:00:00Z" },
          ]),
        )
      }
      if (endpoint.endsWith("/pulls/12/comments")) return ok(inlinePages)
      if (endpoint.endsWith("/reviews") || endpoint.endsWith("/timeline")) return ok("[]")
      return fail(1, `unexpected ${argv.join(" ")}`)
    }
    const data = await gatherPr(runner, "owner/repo", 12)
    expect(data.comments.map((comment) => comment.body)).toEqual([
      "issue reply",
      "first inline finding",
      "reply to inline",
    ])
    expect(data.comments[1]).toMatchObject({ author: "bot", at: "2026-01-04T00:00:00Z" })
    const inlineCall = calls.find((argv) => endpointOf(argv) === "repos/owner/repo/pulls/12/comments")
    expect(inlineCall).toBeDefined()
    expect(inlineCall).toContain("--paginate")
    expect(inlineCall).toContain("--slurp")
  })

  test("throws a clear error when a paginated endpoint fails on both slurp and plain paginate", async () => {
    const runner: Runner = async (argv) => {
      if (argv[1] === "pr" && argv[2] === "view") return ok(JSON.stringify(PR))
      const endpoint = endpointOf(argv)
      if (endpoint === "repos/owner/repo/pulls/12") return ok(JSON.stringify(REST_PULL))
      if (endpoint.endsWith("/files")) return fail(1, "files endpoint denied")
      return fail(1, "unexpected")
    }
    await expect(gatherPr(runner, "owner/repo", 12)).rejects.toThrow(/gh api repos\/owner\/repo\/pulls\/12\/files failed/)
  })
})
