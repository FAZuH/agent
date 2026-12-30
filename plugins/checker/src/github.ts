/**
 * GitHub and worktree host access for the checker. Everything goes through the
 * injected process runner so tests can drive real round logic without gh,
 * git or the network.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { allowedPr, normalizeGithubRemote, parseIsoTime, type AllowedResult, type PrData } from "./shared.ts"
import type { Runner } from "./runner.ts"

export const PR_VIEW_FIELDS = [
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
].join(",")

function detail(result: { stdout: string; stderr: string; code: number }): string {
  const text = (result.stderr || result.stdout || `exit ${result.code}`).trim()
  return text.slice(0, 400)
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function flattenPage(value: any): any[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) return [value]
  if (value.length > 0 && value.every((row) => Array.isArray(row))) return value.flat()
  return value
}

/**
 * Rows from `gh api --paginate`: a single JSON value, a `--slurp` array of
 * page arrays, or several concatenated JSON documents (one per page).
 */
export function parseJsonPages(text: string): any[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  try {
    return flattenPage(JSON.parse(trimmed))
  } catch {}
  const rows: any[] = []
  let index = 0
  while (index < trimmed.length) {
    while (index < trimmed.length && /\s/.test(trimmed[index]!)) index++
    if (index >= trimmed.length) break
    const start = index
    let depth = 0
    let inString = false
    let escape = false
    let end = -1
    for (; index < trimmed.length; index++) {
      const ch = trimmed[index]!
      if (inString) {
        if (escape) escape = false
        else if (ch === "\\") escape = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') {
        inString = true
        continue
      }
      if (ch === "{" || ch === "[") {
        depth++
        continue
      }
      if (ch === "}" || ch === "]") {
        depth--
        if (depth === 0) {
          end = index + 1
          index++
          break
        }
      }
    }
    if (end < 0) break
    const value = parseJson(trimmed.slice(start, end))
    if (value === undefined) break
    rows.push(...flattenPage(value))
  }
  return rows
}

function apiArgv(endpoint: string, slurp = true): string[] {
  return slurp ? ["gh", "api", "--paginate", "--slurp", endpoint] : ["gh", "api", "--paginate", endpoint]
}

async function ghApiRows(
  runner: Runner,
  endpoint: string,
): Promise<{ ok: true; rows: any[] } | { ok: false; detail: string }> {
  const result = await runner(apiArgv(endpoint))
  if (result.ok) return { ok: true, rows: parseJsonPages(result.stdout) }
  const legacy = await runner(apiArgv(endpoint, false))
  if (legacy.ok) return { ok: true, rows: parseJsonPages(legacy.stdout) }
  return { ok: false, detail: detail(result) || detail(legacy) }
}

async function requireApiRows(runner: Runner, endpoint: string): Promise<any[]> {
  const res = await ghApiRows(runner, endpoint)
  if (!res.ok) throw new Error(`gh api ${endpoint} failed: ${res.detail}`)
  return res.rows
}

async function requireApiObject(runner: Runner, endpoint: string): Promise<any> {
  const result = await runner(["gh", "api", endpoint])
  if (!result.ok) throw new Error(`gh api ${endpoint} failed: ${detail(result)}`)
  const parsed = parseJson(result.stdout)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`gh api ${endpoint} returned invalid JSON`)
  }
  return parsed
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function loginOf(author: any): string {
  if (typeof author === "string") return author
  if (author && typeof author === "object") {
    return asText(author.login) || asText(author.name) || "unknown"
  }
  return "unknown"
}

function labelNames(value: any): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => (typeof item === "string" ? item : asText(item?.name)))
    .map((name) => name.trim())
    .filter(Boolean)
}

function filePaths(value: any): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => (typeof item === "string" ? item : asText(item?.filename) || asText(item?.path)))
    .map((path) => path.trim())
    .filter(Boolean)
}

function commitTimes(value: any): string[] {
  if (!Array.isArray(value)) return []
  const times: string[] = []
  for (const item of value) {
    const candidates = [
      item?.committedDate,
      item?.authoredDate,
      item?.commit?.committer?.date,
      item?.commit?.author?.date,
      item?.date,
    ]
    for (const candidate of candidates) {
      const iso = parseIsoTime(candidate)
      if (iso) {
        times.push(iso)
        break
      }
    }
  }
  return times
}

export async function ghPrView(
  runner: Runner,
  repo: string,
  pr: number,
  fields: string,
): Promise<any> {
  const result = await runner(["gh", "pr", "view", String(pr), "--repo", repo, "--json", fields])
  if (!result.ok) throw new Error(`gh pr view ${repo}#${pr} failed: ${detail(result)}`)
  const parsed = parseJson(result.stdout)
  if (!parsed || typeof parsed !== "object") throw new Error(`gh pr view ${repo}#${pr} returned invalid JSON`)
  return parsed
}

export async function resolveDefaultRepo(runner: Runner, projectDir: string): Promise<string | undefined> {
  const result = await runner(["git", "remote", "get-url", "origin"], { cwd: projectDir })
  if (!result.ok) return undefined
  return normalizeGithubRemote(result.stdout.trim())
}

export async function ghPrHead(runner: Runner, repo: string, pr: number): Promise<string> {
  const parsed = await ghPrView(runner, repo, pr, "headRefOid")
  if (typeof parsed.headRefOid !== "string" || !parsed.headRefOid) throw new Error(`gh returned no head for ${repo}#${pr}`)
  return parsed.headRefOid
}

export async function ghPrState(
  runner: Runner,
  repo: string,
  pr: number,
): Promise<{ state: string; mergedAt?: string; title?: string }> {
  const parsed = await ghPrView(runner, repo, pr, "state,mergedAt,title")
  return {
    state: asText(parsed.state).toUpperCase(),
    ...(asText(parsed.mergedAt) ? { mergedAt: parsed.mergedAt } : {}),
    ...(asText(parsed.title) ? { title: parsed.title } : {}),
  }
}

export async function ghLabelAddedAt(
  runner: Runner,
  repo: string,
  pr: number,
  label = "ready-for-agent",
): Promise<string | undefined> {
  const res = await ghApiRows(runner, `repos/${repo}/issues/${pr}/timeline`)
  if (!res.ok) return undefined
  let latest: string | undefined
  for (const event of res.rows) {
    if (!event || typeof event !== "object") continue
    if (event.event !== "labeled") continue
    const name = asText(event.label?.name) || asText(event.label)
    if (name !== label) continue
    const at = parseIsoTime(event.created_at) ?? parseIsoTime(event.createdAt)
    if (at && (!latest || Date.parse(at) > Date.parse(latest))) latest = at
  }
  return latest
}

function sortByTime<T extends { at: string }>(rows: T[]): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const ta = Date.parse(a.row.at)
      const tb = Date.parse(b.row.at)
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb
      return a.index - b.index
    })
    .map(({ row }) => row)
}

export async function gatherPr(runner: Runner, repo: string, pr: number): Promise<PrData> {
  const data = await ghPrView(runner, repo, pr, PR_VIEW_FIELDS)
  const pull = await requireApiObject(runner, `repos/${repo}/pulls/${pr}`)
  const labels = labelNames(data.labels)
  const authorAssociation = asText(pull.author_association).toUpperCase()
  const fileRows = await requireApiRows(runner, `repos/${repo}/pulls/${pr}/files`)
  const commitRows = await requireApiRows(runner, `repos/${repo}/pulls/${pr}/commits`)
  const commentRows = await requireApiRows(runner, `repos/${repo}/issues/${pr}/comments`)
  const inlineCommentRows = await requireApiRows(runner, `repos/${repo}/pulls/${pr}/comments`)
  const reviewRows = await requireApiRows(runner, `repos/${repo}/pulls/${pr}/reviews`)
  const times = commitTimes(commitRows)
  let headCommittedAt = times.length
    ? times.reduce((latest, value) => (Date.parse(value) > Date.parse(latest) ? value : latest), times[0]!)
    : parseIsoTime(data.headCommittedAt) ?? parseIsoTime(data.committedDate)

  let labelAddedAt: string | undefined
  if (authorAssociation !== "OWNER" && authorAssociation !== "MEMBER" && labels.includes("ready-for-agent")) {
    labelAddedAt = await ghLabelAddedAt(runner, repo, pr)
  }

  const refs = Array.isArray(data.closingIssuesReferences) ? data.closingIssuesReferences : []
  const linkedIssues: PrData["linkedIssues"] = []
  for (const ref of refs.slice(0, 5)) {
    const number = Number(ref?.number)
    if (!Number.isSafeInteger(number) || number <= 0) continue
    let issue = {
      number,
      title: asText(ref?.title) || `#${number}`,
      url: asText(ref?.url) || `https://github.com/${repo}/issues/${number}`,
      ...(asText(ref?.body) ? { body: ref.body } : {}),
      ...(asText(ref?.state) ? { state: asText(ref.state).toUpperCase() } : {}),
    }
    const viewed = await runner(["gh", "issue", "view", String(number), "--repo", repo, "--json", "number,title,body,state"])
    if (viewed.ok) {
      const parsed = parseJson(viewed.stdout)
      if (parsed && typeof parsed === "object") {
        issue = {
          number,
          title: asText(parsed.title) || issue.title,
          url: issue.url,
          ...(asText(parsed.body) ? { body: parsed.body } : issue.body ? { body: issue.body } : {}),
          ...(asText(parsed.state) ? { state: asText(parsed.state).toUpperCase() } : issue.state ? { state: issue.state } : {}),
        }
      }
    }
    linkedIssues.push(issue)
  }

  const comments = sortByTime(
    [...commentRows, ...inlineCommentRows]
      .map((comment: any) => ({
        author: loginOf(comment?.user ?? comment?.author),
        body: asText(comment?.body).trim(),
        at: asText(comment?.created_at) || asText(comment?.createdAt),
      }))
      .filter((comment: any) => comment.body),
  ).slice(-20)

  const reviews = sortByTime(
    reviewRows.map((review: any) => {
      const commit = asText(review?.commit_id) || asText(review?.commit?.oid) || asText(review?.commit)
      return {
        author: loginOf(review?.user ?? review?.author),
        state: asText(review?.state).toUpperCase() || "COMMENTED",
        body: asText(review?.body).trim(),
        at:
          asText(review?.submitted_at) ||
          asText(review?.submittedAt) ||
          asText(review?.created_at) ||
          asText(review?.createdAt),
        ...(commit ? { commit } : {}),
      }
    }),
  ).slice(-20)

  return {
    repo,
    number: Number.isSafeInteger(Number(data.number)) ? Number(data.number) : pr,
    url: asText(data.url) || `https://github.com/${repo}/pull/${pr}`,
    title: asText(data.title),
    body: asText(data.body),
    author: loginOf(data.author),
    authorAssociation,
    labels,
    head: asText(data.headRefOid),
    baseRefName: asText(data.baseRefName) || "main",
    state: asText(data.state).toUpperCase() || "OPEN",
    isDraft: data.isDraft === true,
    files: filePaths(fileRows),
    ...(headCommittedAt ? { headCommittedAt } : {}),
    ...(labelAddedAt ? { labelAddedAt } : {}),
    linkedIssues,
    comments,
    reviews,
  }
}

export function prAllowed(data: PrData): AllowedResult {
  return allowedPr({
    authorAssociation: data.authorAssociation,
    labels: data.labels,
    headCommittedAt: data.headCommittedAt,
    labelAddedAt: data.labelAddedAt,
  })
}

export function reviewWorktreeScript(env: Record<string, string | undefined>): string {
  if (env.CHECKER_REVIEW_WORKTREE) return env.CHECKER_REVIEW_WORKTREE
  const configHome = env.XDG_CONFIG_HOME ?? join(env.HOME ?? homedir(), ".config")
  return join(configHome, "opencode", "skills", "worktree", "scripts", "review-worktree.sh")
}

export async function ensureWorktree(
  runner: Runner,
  env: Record<string, string | undefined>,
  projectDir: string,
  repo: string,
  pr: number,
  sha: string,
): Promise<string> {
  const script = reviewWorktreeScript(env)
  const result = await runner([script, "--repo", projectDir, repo, String(pr), sha])
  if (!result.ok) throw new Error(`review worktree create failed for ${repo}#${pr} at ${sha.slice(0, 12)}: ${detail(result)}`)
  const lines = result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  const path = lines[lines.length - 1]
  if (!path) throw new Error(`review worktree create returned no path for ${repo}#${pr}`)
  return path
}

export async function removeWorktree(
  runner: Runner,
  env: Record<string, string | undefined>,
  projectDir: string,
  repo: string,
  pr: number,
): Promise<{ ok: boolean; warning?: string }> {
  const script = reviewWorktreeScript(env)
  const normal = await runner([script, "--repo", projectDir, "remove", repo, String(pr)])
  if (normal.ok) return { ok: true }
  const forced = await runner([script, "--repo", projectDir, "remove", "--force", repo, String(pr)])
  if (forced.ok) return { ok: true }
  return {
    ok: false,
    warning: `could not remove worktree for ${repo}#${pr}: ${detail(forced)}`,
  }
}

export function githubBotReviewScript(env: Record<string, string | undefined>): string {
  if (env.CHECKER_GITHUB_BOT_REVIEW) return env.CHECKER_GITHUB_BOT_REVIEW
  const moduleRelative = fileURLToPath(new URL("../../../scripts/github-bot-review", import.meta.url))
  const dataHome = env.XDG_DATA_HOME ?? join(env.HOME ?? homedir(), ".local", "share")
  const candidates = [
    moduleRelative,
    join(dataHome, "fazuh-agent", "bin", "github-bot-review"),
    join(env.HOME ?? homedir(), ".local", "bin", "github-bot-review"),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? moduleRelative
}

export function writeBodyFile(file: string, body: string): string {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, body, { encoding: "utf8", mode: 0o600 })
  return file
}

export function removeBodyFile(file: string): void {
  try {
    rmSync(file, { force: true })
  } catch {}
}

export function reviewPostArgv(input: {
  script: string
  repo: string
  pr: number
  head: string
  event: string
  bodyFile: string
}): string[] {
  return [
    input.script,
    input.repo,
    String(input.pr),
    "--commit",
    input.head,
    "--event",
    input.event,
    "--body-file",
    input.bodyFile,
  ]
}

export async function postReview(
  runner: Runner,
  argv: string[],
): Promise<{ ok: boolean; code: number; stdout: string; stderr: string; error?: string }> {
  const result = await runner(argv)
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      error: detail(result),
    }
  }
  return { ok: true, code: result.code, stdout: result.stdout, stderr: result.stderr }
}
