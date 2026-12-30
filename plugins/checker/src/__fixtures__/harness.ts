/**
 * Round harness: temp project, fake ctx, a scripted gh/worktree/posting runner
 * and an HTTP fork stub that registers the forked child in the fake ctx.
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { makeFakeCtx, makeTempProject, type FakeCtx } from "./fake-ctx.ts"
import { createChecker } from "../rounds.ts"
import type { RunResult, Runner } from "../runner.ts"

export const PR_HEAD = "a".repeat(40)
export const NEW_HEAD = "b".repeat(40)
export const OLD_COMMIT = "e".repeat(40)
export const VERDICT_APPROVE = "Findings: all clear.\n\nVERDICT: APPROVE\nVERIFICATION: PASS"
export const VERDICT_CHANGES = "Must fix: lost data.\n\nVERDICT: REQUEST_CHANGES\nVERIFICATION: NOT VERIFIED"
export const VERDICT_BLOCKED = "Tool could not run.\n\nVERDICT: COMMENT\nVERIFICATION: BLOCKED"

export interface RunnerCall {
  argv: string[]
  opts?: any
}

export interface HarnessOptions {
  prData?: Record<string, any>
  reviews?: number
  state?: string
  title?: string
  settings?: Record<string, any>
  scopes?: Record<string, string[]>
  writeScopes?: boolean
}

export interface HarnessState {
  prState: string
  prStateByNumber: Record<number, string>
  mergedAt?: string
  title: string
  titleByNumber: Record<number, string>
  prData: Record<string, any>
  prDataByNumber: Record<number, any>
  guardHead: string
  guardHeadByNumber: Record<number, string>
  timeline: any[]
  issueViewFails: boolean
  postFails: boolean
  worktreeCreateFails: boolean
  worktreeRemoveFails: boolean
  throwOnWorktreeRemove: boolean
  forkDirectory?: string
  forkFetchFails: boolean
  forkIds: string[]
  leadSessionID: string
}

export function ok(stdout = "", stderr = ""): RunResult {
  return { ok: true, code: 0, stdout, stderr }
}

export function fail(code = 1, stderr = "boom", stdout = ""): RunResult {
  return { ok: false, code, stdout, stderr }
}

export function defaultPrData(overrides: Record<string, any> = {}) {
  return {
    number: 12,
    url: "https://github.com/owner/repo/pull/12",
    title: "Fix docs",
    body: "Body text.",
    state: "OPEN",
    isDraft: false,
    headRefOid: PR_HEAD,
    baseRefName: "main",
    author: { login: "maintainer" },
    authorAssociation: "OWNER",
    labels: [{ name: "ready-for-agent" }],
    files: [{ filename: "docs/a.md" }, { filename: "src/app.ts" }],
    commits: [{ oid: PR_HEAD, committedDate: "2026-01-02T00:00:00Z" }],
    comments: [{ author: { login: "commenter" }, body: "earlier reply", createdAt: "2026-01-03T00:00:00Z" }],
    reviews: [
      {
        author: { login: "reviewer" },
        state: "CHANGES_REQUESTED",
        body: "earlier finding",
        submittedAt: "2026-01-03T00:00:00Z",
        commit: { oid: OLD_COMMIT },
      },
    ],
    reviewComments: [
      {
        user: { login: "reviewer" },
        body: "earlier inline finding",
        created_at: "2026-01-03T00:00:00Z",
      },
    ],
    closingIssuesReferences: [{ number: 9, title: "Issue nine", url: "https://github.com/owner/repo/issues/9" }],
    ...overrides,
  }
}

export function makeHarness(options: HarnessOptions = {}) {
  const temp = makeTempProject("checker-rounds-")
  const fake: FakeCtx = makeFakeCtx({ directory: temp.projectDir })
  const calls: RunnerCall[] = []
  const fetchCalls: { url: string; body: string }[] = []
  const postedBodies: { file: string; body: string; existsAfter?: boolean }[] = []
  const state: HarnessState = {
    prState: options.state ?? "OPEN",
    prStateByNumber: {},
    title: options.title ?? "Fix docs",
    titleByNumber: {},
    prData: options.prData ?? defaultPrData(),
    prDataByNumber: {},
    guardHead: PR_HEAD,
    guardHeadByNumber: {},
    timeline: [],
    issueViewFails: false,
    postFails: false,
    worktreeCreateFails: false,
    worktreeRemoveFails: false,
    throwOnWorktreeRemove: false,
    forkFetchFails: false,
    forkIds: [],
    leadSessionID: "ses_lead",
  }
  fake.addSession({ id: state.leadSessionID, directory: temp.projectDir, agent: "build" })
  let clock = 1_700_000_000_000
  let tokenCounter = 0
  let forkCounter = 0

  temp.writeService()
  if (options.writeScopes !== false) {
    temp.writeScopes({
      scopes: options.scopes ?? { docs: ["docs/**", "*.md"], src: ["src/**"] },
      settings: { dryRun: true, ...(options.settings ?? {}) },
    })
  }

  const prFor = (number: number) => {
    if (state.prDataByNumber[number]) return state.prDataByNumber[number]
    if (Number(state.prData.number) === number) return state.prData
    const url = typeof state.prData.url === "string" ? state.prData.url.replace(/\/pull\/\d+/, `/pull/${number}`) : undefined
    return { ...state.prData, number, ...(url ? { url } : {}) }
  }

  const runner: Runner = async (argv, opts) => {
    calls.push({ argv, opts })
    const base = argv[0] ?? ""
    if (base === "git" && argv.includes("remote")) return ok("git@github.com:owner/repo.git\n")
    if (base === "gh" && argv[1] === "pr" && argv[2] === "view") {
      const number = Number(argv[3])
      const fields = argv[argv.indexOf("--json") + 1] ?? ""
      if (fields === "headRefOid") {
        return ok(JSON.stringify({ headRefOid: state.guardHeadByNumber[number] ?? state.guardHead }))
      }
      if (fields === "state,mergedAt,title") {
        return ok(
          JSON.stringify({
            state: state.prStateByNumber[number] ?? state.prState,
            mergedAt: state.mergedAt,
            title: state.titleByNumber[number] ?? state.title,
          }),
        )
      }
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
        "mergedAt",
      ])
      const unknown = fields.split(",").find((field) => field && !known.has(field))
      if (unknown) return fail(1, `Unknown JSON field: "${unknown}"`)
      return ok(JSON.stringify(prFor(number)))
    }
    if (base === "gh" && argv[1] === "issue" && argv[2] === "view") {
      if (state.issueViewFails) return fail(1, "issue view failed")
      const number = Number(argv[3])
      return ok(JSON.stringify({ number, title: `Issue ${number}`, body: `Issue body ${number}`, state: "OPEN" }))
    }
    if (base === "gh" && argv[1] === "api") {
      const endpoint = argv.slice(2).find((arg) => !arg.startsWith("-")) ?? ""
      if (endpoint.endsWith("/timeline")) return ok(JSON.stringify(state.timeline))
      const match = endpoint.match(/\/(?:pulls|issues)\/(\d+)/)
      const number = match ? Number(match[1]) : Number(state.prData.number)
      const pr = prFor(number)
      if (/\/pulls\/\d+$/.test(endpoint)) {
        return ok(JSON.stringify({ number, author_association: pr.authorAssociation ?? "NONE" }))
      }
      if (endpoint.endsWith("/files")) return ok(JSON.stringify(pr.files ?? []))
      if (endpoint.endsWith("/commits")) return ok(JSON.stringify(pr.commits ?? []))
      if (endpoint.includes("/pulls/") && endpoint.endsWith("/comments")) {
        return ok(JSON.stringify(pr.reviewComments ?? []))
      }
      if (endpoint.endsWith("/comments")) return ok(JSON.stringify(pr.comments ?? []))
      if (endpoint.endsWith("/reviews")) return ok(JSON.stringify(pr.reviews ?? []))
      return fail(1, `unexpected gh api endpoint: ${endpoint}`)
    }
    if (base.endsWith("review-worktree.sh")) {
      if (argv.includes("remove")) {
        if (state.throwOnWorktreeRemove) throw new Error("worktree remove exploded")
        if (state.worktreeRemoveFails) return fail(2, "worktree has modified files")
        return ok("/cache/review-owner-repo-12\n")
      }
      if (state.worktreeCreateFails) return fail(2, "worktree create failed")
      const prArg = argv.find((arg) => /^\d+$/.test(arg)) ?? "12"
      return ok(`/cache/review-owner-repo-${prArg}\n`)
    }
    if (base.endsWith("github-bot-review")) {
      const file = argv[argv.indexOf("--body-file") + 1] ?? ""
      const body = file && existsSync(file) ? readFileSync(file, "utf8") : ""
      postedBodies.push({ file, body })
      if (state.postFails) return fail(1, "review post failed")
      const prArg = argv[2] ?? "12"
      return ok(`review 1 APPROVED: https://github.com/owner/repo/pull/${prArg}#pullrequestreview-1\n`)
    }
    if (base === "opencode2" || base === "opencode") {
      const id = state.forkIds.shift() ?? `ses_cli_fork_${++forkCounter}`
      if (!fake.sessions.has(id)) {
        fake.addSession({ id, directory: state.forkDirectory ?? temp.projectDir, agent: "review" })
      }
      return ok(JSON.stringify({ data: { id, location: { directory: state.forkDirectory ?? temp.projectDir } } }))
    }
    return fail(1, `unexpected command: ${argv.join(" ")}`)
  }

  const fetchImpl = (async (url: any, init: any) => {
    const body = String(init?.body ?? "")
    fetchCalls.push({ url: String(url), body })
    if (state.forkFetchFails) throw new Error("fork HTTP failed")
    const id = state.forkIds.shift() ?? `ses_fork_${++forkCounter}`
    if (!fake.sessions.has(id)) {
      fake.addSession({
        id,
        directory: state.forkDirectory ?? temp.projectDir,
        agent: "review",
      })
    } else {
      fake.sessions.get(id)!.location.directory = state.forkDirectory ?? temp.projectDir
    }
    return new Response(JSON.stringify({ data: { id, location: { directory: state.forkDirectory ?? temp.projectDir } } }), {
      status: 200,
    })
  }) as any

  const checker = createChecker(fake.ctx, {
    env: temp.env,
    runner,
    fetchImpl,
    which: (command: string) => (command === "opencode2" ? "/usr/bin/opencode2" : undefined),
    now: () => clock,
    token: () => `tok_${++tokenCounter}`,
    leadSessionID: state.leadSessionID,
  })

  return {
    temp,
    fake,
    state,
    calls,
    fetchCalls,
    postedBodies,
    checker,
    tick: (ms = 1000) => {
      clock += ms
    },
    now: () => clock,
    cleanup: () => temp.cleanup(),
    runnerCallsMatching: (pattern: string | RegExp) =>
      calls.filter((call) => {
        const joined = call.argv.join(" ")
        return typeof pattern === "string" ? joined.includes(pattern) : pattern.test(joined)
      }),
    postCalls: () => calls.filter((call) => call.argv[0]?.endsWith("github-bot-review")),
    worktreeCalls: () => calls.filter((call) => call.argv[0]?.endsWith("review-worktree.sh")),
  }
}

export type Harness = ReturnType<typeof makeHarness>
