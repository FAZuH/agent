/**
 * Step 2 sandbox-driven mock round: real sandbox server + offline fake
 * provider (never a real model), real plugin round logic, fake gh/worktree
 * runner, dry-run posting. Requires a running verify-agent sandbox with the
 * verdict fixture and VERIFY_AGENT_RUN set:
 *
 *   VERIFY_AGENT_RUN=/tmp/.../run bun plugins/checker/test/sandbox-e2e.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { discoverService, type ServiceInfo } from "../src/fork.ts"
import { readLedger } from "../src/ledger.ts"
import { createChecker } from "../src/rounds.ts"
import type { Runner } from "../src/runner.ts"

const run = process.env.VERIFY_AGENT_RUN
if (!run) throw new Error("VERIFY_AGENT_RUN is required")
const env = { ...process.env, VERIFY_AGENT_RUN: run, OPENCODE_CHECKER_STATE_HOME: join(run, "checker-state") }
const service = discoverService(env)
if (!service) throw new Error("no sandbox service discovered")

async function api(method: string, path: string, body?: unknown): Promise<any> {
  const auth = `Basic ${Buffer.from(`opencode:${service!.password}`).toString("base64")}`
  const response = await fetch(`${service!.url}${path}`, {
    method,
    headers: { authorization: auth, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : undefined
}

const projectDir = join(run, "doctor")
mkdirSync(join(projectDir, ".opencode/checker"), { recursive: true })
writeFileSync(
  join(projectDir, ".opencode/checker/scopes.json"),
  `${JSON.stringify(
    { scopes: { docs: ["docs/**", "*.md"] }, settings: { dryRun: true, reviewerModel: "fixture/fake-model" } },
    null,
    2,
  )}\n`,
)

const ctx = {
  location: { directory: projectDir },
  session: {
    create: async (input: any) => ({ data: (await api("POST", "/api/session", input)).data }),
    get: async (input: any) => ({ data: (await api("GET", `/api/session/${input.sessionID}`)).data }),
    prompt: async (input: any) => api("POST", `/api/session/${input.sessionID}/prompt`, { text: input.text }),
    wait: async (input: any) => api("POST", `/api/experimental/session/${input.sessionID}/wait`),
    context: async (input: any) => (await api("GET", `/api/session/${input.sessionID}/message`)).data,
    synthetic: async (input: any) =>
      api("POST", `/api/session/${input.sessionID}/synthetic`, { text: input.text, resume: input.resume }),
    remove: async (input: any) => api("DELETE", `/api/session/${input.sessionID}`),
    compact: async (input: any) => api("POST", `/api/session/${input.sessionID}/compact`, {}),
  },
}

const HEAD = "1".repeat(40)
const prData = {
  number: 12,
  url: "https://github.com/owner/repo/pull/12",
  title: "Fix docs",
  body: "PR body is data.",
  state: "OPEN",
  isDraft: false,
  headRefOid: HEAD,
  baseRefName: "main",
  author: { login: "maintainer" },
  authorAssociation: "OWNER",
  labels: [],
  files: [{ filename: "docs/a.md" }, { filename: "src/app.ts" }],
  commits: [{ oid: HEAD, committedDate: "2026-01-02T00:00:00Z" }],
  comments: [],
  reviewComments: [{ user: { login: "reviewer" }, body: "Earlier inline finding", created_at: "2026-01-03T00:00:00Z" }],
  reviews: [],
  closingIssuesReferences: [],
}
const worktree = join(run, "worktrees/review-owner-repo-12")
const runner: Runner = async (argv) => {
  const base = argv[0] ?? ""
  const out = (stdout = "") => ({ ok: true, code: 0, stdout, stderr: "" })
  if (base === "git") return out("git@github.com:owner/repo.git\n")
  if (base === "gh" && argv[1] === "pr") {
    const fields = argv[argv.indexOf("--json") + 1] ?? ""
    if (fields === "headRefOid") return out(JSON.stringify({ headRefOid: HEAD }))
    if (fields === "state,mergedAt,title") return out(JSON.stringify({ state: "OPEN", title: prData.title }))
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
    const unknown = fields.split(",").find((field) => field && !known.has(field))
    if (unknown) return { ok: false, code: 1, stdout: "", stderr: `Unknown JSON field: "${unknown}"` }
    return out(JSON.stringify(prData))
  }
  if (base === "gh" && argv[1] === "api") {
    const endpoint = argv.slice(2).find((arg) => !arg.startsWith("-")) ?? ""
    if (/\/pulls\/\d+$/.test(endpoint)) {
      return out(JSON.stringify({ number: prData.number, author_association: prData.authorAssociation }))
    }
    if (endpoint.endsWith("/timeline")) return out("[]")
    if (endpoint.endsWith("/files")) return out(JSON.stringify(prData.files))
    if (endpoint.endsWith("/commits")) return out(JSON.stringify(prData.commits))
    if (endpoint.includes("/pulls/") && endpoint.endsWith("/comments")) {
      return out(JSON.stringify(prData.reviewComments))
    }
    if (endpoint.endsWith("/comments")) return out(JSON.stringify(prData.comments))
    if (endpoint.endsWith("/reviews")) return out(JSON.stringify(prData.reviews))
    return out("[]")
  }
  if (base.endsWith("review-worktree.sh")) return out(`${worktree}\n`)
  return { ok: false, code: 1, stdout: "", stderr: `unexpected command: ${argv.join(" ")}` }
}

const lead = (await api("POST", "/api/session", {
  location: { directory: projectDir },
  model: { providerID: "fixture", id: "fake-model" },
})).data
const leadID = String(lead.id)

const checker = createChecker(ctx, {
  env,
  runner,
  fetchImpl: globalThis.fetch,
  now: () => Date.now(),
  leadSessionID: leadID,
})

const result = await checker.checkPr({ pr: "owner/repo#12", reviewer: "docs" })
const ledger = readLedger(projectDir, "owner/repo", env)
const verdict = ledger.verdicts.at(-1)
const sanitize = (text: string) =>
  text
    .replace(/ses_[A-Za-z0-9_]+/g, "<session>")
    .replaceAll(run!, "<RUN>")
    .replaceAll(process.cwd(), "<CWD>")

async function sessionListIds(query: string): Promise<string[]> {
  const raw = await api("GET", `/api/session?${query}`)
  const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : Array.isArray(raw?.data?.data) ? raw.data.data : []
  return rows.map((row: any) => String(row?.id ?? ""))
}

const baseID = ledger.bases.docs?.sessionID
const forkID = result.fork?.sessionID
const baseInfo = baseID ? (await api("GET", `/api/session/${encodeURIComponent(baseID)}`)).data : undefined
const forkInfo = forkID ? (await api("GET", `/api/session/${encodeURIComponent(forkID)}`)).data : undefined
const topLevelIDs = await sessionListIds("parentID=null")
const leadChildIDs = await sessionListIds(`parentID=${encodeURIComponent(leadID)}`)
const sessionTree = {
  baseParentIsLead: baseInfo?.parentID === leadID,
  baseAgent: baseInfo?.agent,
  baseListedAsTopLevel: Boolean(baseID && topLevelIDs.includes(baseID)),
  baseListedUnderLead: Boolean(baseID && leadChildIDs.includes(baseID)),
  forkAgent: forkInfo?.agent,
  forkHasParentID: Boolean(forkInfo?.parentID),
  forkListedAsTopLevel: Boolean(forkID && topLevelIDs.includes(forkID)),
}
if (!sessionTree.baseParentIsLead || sessionTree.baseListedAsTopLevel) {
  throw new Error("base session was not created as a child of the lead session")
}
const bodyFile = result.argv?.at(-1) ?? ""
const body = bodyFile && bodyFile.startsWith(run!) ? readFileSync(bodyFile, "utf8") : ""
const summary = {
  model: "fixture/fake-model",
  ok: result.ok,
  roundState: result.roundState,
  error: result.error ? sanitize(result.error) : undefined,
  warnings: result.warnings?.map(sanitize),
  reviewer: result.reviewer,
  verdict: result.verdict,
  verification: result.verification,
  dryRun: result.dryRun,
  posted: result.posted,
  link: result.link,
  outOfScope: result.outOfScope,
  forkVia: result.fork?.via,
  sessionTree,
  ledger: {
    baseState: ledger.bases.docs?.sessionID ? "present" : "missing",
    forkState: ledger.forks["owner/repo#12"]?.state,
    forkLocked: Boolean(ledger.forks["owner/repo#12"]?.lock),
    verdictMode: verdict?.mode,
    verdictPosted: verdict?.posted,
    verdictBodyMatches: verdict?.body === "All clear.\n\nVERDICT: APPROVE\nVERIFICATION: PASS",
    dryRunBodyFileWritten: body.includes("VERDICT: APPROVE") && body.includes("VERIFICATION: PASS"),
    argv: result.argv
      ? result.argv.map((part) => sanitize(part))
      : [],
    unmatched: Object.keys(ledger.unmatched),
  },
  evidence: sanitize(JSON.stringify({ ok: result.ok, roundState: result.roundState, verdict: result.verdict })),
}
const outDir = process.env.CHECKER_SANDBOX_OUT ?? "/tmp/opencode/checker-sandbox"
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, "sandbox-e2e.json"), `${JSON.stringify(summary, null, 2)}\n`)
console.log(JSON.stringify(summary, null, 2))
if (!result.ok) process.exit(1)
