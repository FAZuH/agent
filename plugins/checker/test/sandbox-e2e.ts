/**
 * Sandbox end-to-end proof for the no-fork checker: real private OpenCode
 * 2.7.x sandbox server, offline fake provider, real checker round logic,
 * real worktree script, real gh data, and one real verdict post as
 * zubot-jr[bot] on a disposable draft PR that is closed and deleted after.
 * Never uses a real model or the live service.
 *
 *   VERIFY_AGENT_RUN=/tmp/.../run CHECKER_SANDBOX_OUT=/tmp/... \
 *     bun plugins/checker/test/sandbox-e2e.ts
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { readLedger } from "../src/ledger.ts"
import { createChecker } from "../src/rounds.ts"
import type { RunResult } from "../src/runner.ts"

const run = process.env.VERIFY_AGENT_RUN
if (!run) throw new Error("VERIFY_AGENT_RUN is required")
const outDir = process.env.CHECKER_SANDBOX_OUT ?? "/tmp/opencode/checker-sandbox"
const repo = process.env.CHECKER_E2E_REPO?.trim()
if (!repo) throw new Error("CHECKER_E2E_REPO is required (<owner>/<repo> of a disposable test repository)")
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url))
const projectDir = join(outDir, "work", "repo")
const worktreeBase = join(outDir, "work", "worktrees")
const stateHome = join(outDir, "checker-state")
const stamp = `${Date.now().toString(36)}-${process.pid}`
const branch = `checker-e2e-${stamp}`
const prTitle = "Checker E2E disposable PR"
const prBody = "Temporary draft PR for the checker sandbox proof. Closed and deleted after the run."
const e2eFile = "checker-e2e.md"
const e2eContent = `Disposable checker E2E file (${stamp}).\n`
const verdictBody = "All clear.\n\nVERDICT: APPROVE\nVERIFICATION: PASS"

function sanitize(text: string): string {
  return text
    .replace(/ses_[A-Za-z0-9_]+/g, "<session>")
    .replace(/msg_[A-Za-z0-9_]+/g, "<message>")
    .replaceAll(homedir(), "<HOME>")
    .replaceAll(run!, "<RUN>")
    .replaceAll(outDir, "<OUT>")
    .replaceAll(repoRoot, "<REPO>")
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

async function runCommand(argv: string[], opts: { cwd?: string; stdin?: string } = {}): Promise<RunResult> {
  const proc = Bun.spawn(argv, {
    stdout: "pipe",
    stderr: "pipe",
    ...(opts.stdin === undefined ? { stdin: "ignore" as const } : { stdin: new TextEncoder().encode(opts.stdin) }),
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { ok: code === 0, code, stdout, stderr }
}

async function ghApi(method: string, endpoint: string, body?: unknown): Promise<any> {
  const argv = ["gh", "api", "--method", method, endpoint]
  if (body !== undefined) argv.push("--input", "-")
  const res = await runCommand(argv, { stdin: body === undefined ? undefined : JSON.stringify(body) })
  if (!res.ok) {
    throw new Error(`gh api ${method} ${endpoint} failed (${res.code}): ${(res.stderr || res.stdout).slice(0, 500)}`)
  }
  const text = res.stdout.trim()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`gh api ${method} ${endpoint} returned non-JSON`)
  }
}

async function branchExists(): Promise<boolean> {
  try {
    await ghApi("GET", `repos/${repo}/git/ref/heads/${branch}`)
    return true
  } catch (error) {
    if (/404|not found/i.test(String(error))) return false
    throw error
  }
}

async function closePr(prNumber: number | undefined): Promise<void> {
  if (!prNumber) return
  try {
    await ghApi("PATCH", `repos/${repo}/pulls/${prNumber}`, { state: "closed" })
  } catch {}
}

async function deleteBranch(): Promise<void> {
  try {
    await ghApi("DELETE", `repos/${repo}/git/refs/heads/${branch}`)
  } catch {}
}

const runInfo = JSON.parse(readFileSync(join(run, "run.json"), "utf8")) as { port?: number }
const serviceInfo = JSON.parse(readFileSync(join(run, "server", "service.json"), "utf8")) as {
  port?: number
  password?: string
}
const port = serviceInfo.port ?? runInfo.port
const password = serviceInfo.password
if (!port || !password) throw new Error("sandbox service port/password unavailable")
const baseUrl = `http://127.0.0.1:${port}`
const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`

async function api(method: string, path: string, body?: unknown): Promise<any> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: auth, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  if (response.status === 404) throw new Error(`not found: ${method} ${path}`)
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : undefined
}

function sessionIdOf(value: any): string | undefined {
  const raw = value?.data ?? value
  return typeof raw?.id === "string" ? raw.id : undefined
}

async function messagesOf(sessionID: string): Promise<any[]> {
  const raw = await api("GET", `/api/session/${encodeURIComponent(sessionID)}/message`)
  return Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
}

function messageText(message: any): string {
  if (typeof message?.text === "string") return message.text
  if (typeof message?.content === "string") return message.content
  if (Array.isArray(message?.content)) {
    return message.content
      .map((part: any) => (typeof part?.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n")
  }
  return ""
}

async function sessionListIds(query: string): Promise<string[]> {
  const raw = await api("GET", `/api/session?${query}`)
  const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
  return rows.map((row: any) => String(row?.id ?? ""))
}

async function sessionExists(sessionID: string): Promise<boolean> {
  try {
    await api("GET", `/api/session/${encodeURIComponent(sessionID)}`)
    return true
  } catch (error) {
    if (/not found/i.test(String(error))) return false
    throw error
  }
}

async function waitFor<T>(label: string, check: () => Promise<T | undefined>, timeoutMs = 30000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`timed out waiting for ${label}`)
}

process.env.GIT_TERMINAL_PROMPT = "0"
process.env.GH_PROMPT_DISABLED = "1"
process.env.REVIEW_WORKTREE_DIR = worktreeBase
process.env.CHECKER_REVIEW_WORKTREE = join(repoRoot, "skills/orchestration/worktree/scripts/review-worktree.sh")
process.env.CHECKER_GITHUB_BOT_REVIEW = join(repoRoot, "scripts/github-bot-review")
process.env.OPENCODE_CHECKER_STATE_HOME = stateHome
delete process.env.OPENCODE_CHECKER_DRY_RUN

const checkerEnv: Record<string, string | undefined> = { ...process.env, OPENCODE_CHECKER_STATE_HOME: stateHome }
delete checkerEnv.OPENCODE_CHECKER_DRY_RUN

const ctx = {
  location: { directory: projectDir },
  session: {
    create: async (input: any) => api("POST", "/api/session", input),
    get: async (input: any) => api("GET", `/api/session/${encodeURIComponent(input.sessionID)}`),
    prompt: async (input: any) =>
      api("POST", `/api/session/${encodeURIComponent(input.sessionID)}/prompt`, { text: input.text }),
    wait: async (input: any) => api("POST", `/api/experimental/session/${encodeURIComponent(input.sessionID)}/wait`),
    context: async (input: any) => api("GET", `/api/session/${encodeURIComponent(input.sessionID)}/message`),
    remove: async (input: any) => api("DELETE", `/api/session/${encodeURIComponent(input.sessionID)}`),
  },
}

const evidence: Record<string, any> = {
  model: "fixture/fake-model",
  repo,
  startedAt: new Date().toISOString(),
  checks: { a: false, b: false, c: false, d: false, e: false, f: false },
}
let failure: unknown
let prNumber: number | undefined

try {
  rmSync(join(outDir, "work"), { recursive: true, force: true })
  rmSync(stateHome, { recursive: true, force: true })
  mkdirSync(join(outDir, "work"), { recursive: true })

  const repoInfo = await ghApi("GET", `repos/${repo}`)
  const baseBranch = String(repoInfo.default_branch ?? "main")
  const baseRef = await ghApi("GET", `repos/${repo}/git/ref/heads/${baseBranch}`)
  const baseSha = String(baseRef.object.sha)
  const baseCommit = await ghApi("GET", `repos/${repo}/git/commits/${baseSha}`)
  const blob = await ghApi("POST", `repos/${repo}/git/blobs`, { content: e2eContent, encoding: "utf-8" })
  const tree = await ghApi("POST", `repos/${repo}/git/trees`, {
    base_tree: baseCommit.tree.sha,
    tree: [{ path: e2eFile, mode: "100644", type: "blob", sha: blob.sha }],
  })
  const commit = await ghApi("POST", `repos/${repo}/git/commits`, {
    message: "chore: disposable checker e2e",
    tree: tree.sha,
    parents: [baseSha],
  })
  await ghApi("POST", `repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha })
  const pr = await ghApi("POST", `repos/${repo}/pulls`, {
    title: prTitle,
    head: branch,
    base: baseBranch,
    body: prBody,
    draft: true,
  })
  prNumber = Number(pr.number)
  const prUrl = String(pr.html_url)
  const headSha = String(pr.head?.sha ?? commit.sha)
  evidence.pr = { number: prNumber, url: prUrl, draft: true }

  const clone = await runCommand([
    "git",
    "clone",
    "--quiet",
    "--depth",
    "1",
    `https://github.com/${repo}.git`,
    projectDir,
  ])
  assert(clone.ok, `git clone failed: ${clone.stderr.slice(0, 300)}`)
  mkdirSync(join(projectDir, ".opencode", "checker"), { recursive: true })
  writeFileSync(
    join(projectDir, ".opencode", "checker", "scopes.json"),
    `${JSON.stringify(
      { scopes: { docs: [e2eFile] }, settings: { dryRun: false, reviewerModel: "fixture/fake-model" } },
      null,
      2,
    )}\n`,
  )

  const leadResponse = await api("POST", "/api/session", {
    location: { directory: projectDir },
    model: { providerID: "fixture", id: "fake-model" },
  })
  const leadID = sessionIdOf(leadResponse)
  assert(leadID, "lead session was not created")

  const checker = createChecker(ctx, {
    env: checkerEnv,
    now: () => Date.now(),
    leadSessionID: leadID,
  })

  const first = await checker.checkPr({ pr: `${repo}#${prNumber}`, reviewer: "docs" })
  evidence.firstRound = {
    ok: first.ok,
    roundState: first.roundState,
    reviewer: first.reviewer,
    verdict: first.verdict,
    verification: first.verification,
    dryRun: first.dryRun,
    posted: first.posted,
    reused: first.reviewerSession?.reused,
    outOfScopeCount: first.outOfScope?.length ?? 0,
    error: first.error ? sanitize(first.error) : undefined,
  }
  assert(first.ok, `first round failed: ${first.error}`)
  assert(first.roundState === "reviewed", `first round state ${first.roundState}`)
  assert(first.verdict === "APPROVE", `first round verdict ${first.verdict}`)
  assert(first.verification === "PASS", `first round verification ${first.verification}`)
  assert(first.dryRun === false && first.posted === true, "first round did not post for real")
  const reviewerID = first.reviewerSession?.sessionID
  assert(reviewerID, "first round returned no reviewer session")
  assert(first.reviewerSession?.reused === false, "first round unexpectedly reused a reviewer session")

  const ledger1 = readLedger(projectDir, repo, checkerEnv, Date.now())
  const entry1 = ledger1.reviews[`${repo}#${prNumber}`]
  assert(entry1?.worktree, "ledger has no worktree for the first round")
  const worktreePath = entry1.worktree
  const worktreeExists = existsSync(worktreePath)
  assert(worktreeExists, `worktree was not created at ${worktreePath}`)

  const reviewerInfo = (await api("GET", `/api/session/${encodeURIComponent(reviewerID)}`))?.data
  const childIDs = await sessionListIds(`parentID=${encodeURIComponent(leadID)}`)
  const topLevelIDs = await sessionListIds("parentID=null")
  const sessionTree = {
    parentIDIsLead: reviewerInfo?.parentID === leadID,
    agent: reviewerInfo?.agent,
    locationIsProject: reviewerInfo?.location?.directory === projectDir,
    listedUnderLead: childIDs.includes(reviewerID),
    listedAsTopLevel: topLevelIDs.includes(reviewerID),
  }
  evidence.sessionTree = sessionTree
  assert(sessionTree.parentIDIsLead, "reviewer session is not a child of the lead")
  assert(sessionTree.agent === "review", `reviewer agent is ${sessionTree.agent}`)
  assert(sessionTree.locationIsProject, "reviewer session is not in the project directory")
  assert(sessionTree.listedUnderLead, "reviewer session is not listed under the lead")
  assert(!sessionTree.listedAsTopLevel, "reviewer session is listed as top level")
  evidence.checks.a = true

  const reviewerMessages = await messagesOf(reviewerID)
  const reviewerPrompts = reviewerMessages.filter(
    (message) => message.type === "user" && messageText(message).includes("You are the checker reviewer for scope 'docs'"),
  )
  const firstPrompt = reviewerPrompts[0] ? messageText(reviewerPrompts[0]) : ""
  const promptChecks = {
    scopeBrief: firstPrompt.includes("You are the checker reviewer for scope 'docs'") &&
      firstPrompt.includes(`Scope 'docs' paths:\n- ${e2eFile}`),
    rules: firstPrompt.includes("Review rules you follow on every round:"),
    verdictContract: firstPrompt.includes("VERDICT: APPROVE | REQUEST_CHANGES | COMMENT"),
    prData:
      firstPrompt.includes(`Pull request: #${prNumber} ${prUrl}`) &&
      firstPrompt.includes(`Title: ${prTitle}`) &&
      firstPrompt.includes(`Body:\n${prBody}`),
    headPinned: firstPrompt.includes(`Pinned head commit: ${headSha}`),
    worktree: firstPrompt.includes(`Detached worktree at the pinned head: ${worktreePath}`),
    fenced: firstPrompt.includes("<<<PR_DATA_OPEN>>>") && firstPrompt.includes("<<<PR_DATA_CLOSE>>>"),
  }
  const reviewerAssistantText = reviewerMessages
    .filter((message) => message.type === "assistant")
    .map(messageText)
    .join("\n")
  const verdictChecks = {
    returned: reviewerAssistantText.includes("VERDICT: APPROVE"),
    verification: reviewerAssistantText.includes("VERIFICATION: PASS"),
  }
  evidence.reviewerPrompt = {
    promptCount: reviewerPrompts.length,
    promptChars: firstPrompt.length,
    ...promptChecks,
  }
  evidence.reviewerVerdict = verdictChecks
  assert(Object.values(promptChecks).every(Boolean), `reviewer prompt checks failed: ${JSON.stringify(promptChecks)}`)
  assert(verdictChecks.returned && verdictChecks.verification, "reviewer did not return the expected verdict")
  evidence.checks.b = true

  const backgroundMessage = await waitFor("first background result on the lead", async () => {
    const messages = await messagesOf(leadID)
    return messages.find(
      (message) =>
        message.type === "synthetic" &&
        message.metadata?.source === "subagent" &&
        message.metadata?.childID === reviewerID,
    )
  })
  await api("POST", `/api/experimental/session/${encodeURIComponent(leadID)}/wait`)
  const leadMessages = await messagesOf(leadID)
  const backgroundChecks = {
    delivered: Boolean(backgroundMessage),
    kind: /<background-result kind="subagent"/.test(messageText(backgroundMessage)),
    matchesReviewerChild: backgroundMessage.metadata?.childID === reviewerID,
    hasVerdict: messageText(backgroundMessage).includes("VERDICT: APPROVE"),
    leadWoke: leadMessages.some(
      (message) => message.type === "assistant" && message.time?.created >= backgroundMessage.time?.created,
    ),
  }
  evidence.backgroundResult = backgroundChecks
  assert(
    backgroundChecks.delivered &&
      backgroundChecks.kind &&
      backgroundChecks.matchesReviewerChild &&
      backgroundChecks.hasVerdict &&
      backgroundChecks.leadWoke,
    `background result checks failed: ${JSON.stringify(backgroundChecks)}`,
  )
  evidence.checks.c = true

  const reviews = await waitFor("posted review on the disposable PR", async () => {
    const rows = await ghApi("GET", `repos/${repo}/pulls/${prNumber}/reviews`)
    const list = Array.isArray(rows) ? rows : []
    return list.length ? list : undefined
  })
  const botLogin = "zubot-jr[bot]"
  const botReviews = reviews.filter((review: any) => review.user?.login === botLogin)
  const postChecks = {
    api: "github-bot-review",
    usedScript: Boolean(first.argv?.[0]?.endsWith("scripts/github-bot-review")),
    totalReviews: reviews.length,
    botReviews: botReviews.length,
    authorLogin: botReviews[0]?.user?.login ?? null,
    authorMatches: botReviews[0]?.user?.login === botLogin,
    state: botReviews[0]?.state ?? null,
    commitMatchesHead: botReviews[0]?.commit_id === headSha,
    bodyMatchesVerdict: botReviews[0]?.body === verdictBody,
  }
  evidence.githubPost = postChecks
  assert(postChecks.usedScript, "verdict was not posted through scripts/github-bot-review")
  assert(postChecks.totalReviews === 1, `expected 1 review on the PR, saw ${postChecks.totalReviews}`)
  assert(postChecks.botReviews === 1 && postChecks.authorMatches, "review author is not zubot-jr[bot]")
  assert(postChecks.state === "APPROVED", `review state is ${postChecks.state}`)
  assert(postChecks.commitMatchesHead, "review is not pinned to the PR head")
  assert(postChecks.bodyMatchesVerdict, "posted review body differs from the parsed verdict")
  evidence.checks.d = true

  checkerEnv.OPENCODE_CHECKER_DRY_RUN = "1"
  const second = await checker.checkPr({ pr: `${repo}#${prNumber}`, reviewer: "docs" })
  evidence.secondRound = {
    ok: second.ok,
    roundState: second.roundState,
    reviewer: second.reviewer,
    verdict: second.verdict,
    verification: second.verification,
    dryRun: second.dryRun,
    posted: second.posted,
    reused: second.reviewerSession?.reused,
    sameSession: second.reviewerSession?.sessionID === reviewerID,
    error: second.error ? sanitize(second.error) : undefined,
  }
  assert(second.ok, `second round failed: ${second.error}`)
  assert(second.roundState === "reviewed", `second round state ${second.roundState}`)
  assert(second.dryRun === true && second.posted === false, "second round should have been a dry run")
  assert(second.reviewerSession?.sessionID === reviewerID, "second round changed the reviewer session")
  assert(second.reviewerSession?.reused === true, "second round did not reuse the reviewer session")

  const childIDsAfter = await sessionListIds(`parentID=${encodeURIComponent(leadID)}`)
  const reviewerMessagesAfter = await messagesOf(reviewerID)
  const reviewerPromptsAfter = reviewerMessagesAfter.filter(
    (message) => message.type === "user" && messageText(message).includes("You are the checker reviewer for scope 'docs'"),
  )
  const secondPrompt = reviewerPromptsAfter.map(messageText).find((text) => text.includes(`Pull request: #${prNumber} ${prUrl}`))
  const secondAssistantText = reviewerMessagesAfter
    .filter((message) => message.type === "assistant")
    .map(messageText)
    .join("\n")
  const reuseChecks = {
    sameSessionID: second.reviewerSession?.sessionID === reviewerID,
    reused: second.reviewerSession?.reused === true,
    reviewerChildrenUnderLead: childIDsAfter.filter((id) => id !== leadID).length,
    promptCount: reviewerPromptsAfter.length,
    promptHasBriefAndData: Boolean(
      secondPrompt &&
        secondPrompt.includes("You are the checker reviewer for scope 'docs'") &&
        secondPrompt.includes(`Title: ${prTitle}`) &&
        secondPrompt.includes(`Pinned head commit: ${headSha}`),
    ),
    assistantVerdictRounds: reviewerMessagesAfter.filter(
      (message) => message.type === "assistant" && messageText(message).includes("VERDICT: APPROVE"),
    ).length,
    worktreeStillPresent: existsSync(worktreePath),
  }
  const reviewsAfter = await ghApi("GET", `repos/${repo}/pulls/${prNumber}/reviews`)
  reuseChecks["postedReviewsStillOne"] = Array.isArray(reviewsAfter) && reviewsAfter.length === 1
  evidence.reuse = reuseChecks
  assert(reuseChecks.reviewerChildrenUnderLead === 1, `expected 1 reviewer child, saw ${reuseChecks.reviewerChildrenUnderLead}`)
  assert(reuseChecks.promptCount === 2, `expected 2 prompts on the reviewer session, saw ${reuseChecks.promptCount}`)
  assert(reuseChecks.promptHasBriefAndData, "second round prompt lacks the scope brief or PR data")
  assert(reuseChecks.assistantVerdictRounds >= 2, "second round did not return another verdict")
  assert(reuseChecks.postedReviewsStillOne, "second dry-run round posted another review")
  const ledger2 = readLedger(projectDir, repo, checkerEnv, Date.now())
  const lastVerdict2 = ledger2.verdicts.at(-1)
  evidence.reuse.ledgerVerdicts = ledger2.verdicts.length
  evidence.reuse.ledgerLastMode = lastVerdict2?.mode
  assert(ledger2.verdicts.length === 2, `expected 2 ledger verdict records, saw ${ledger2.verdicts.length}`)
  assert(lastVerdict2?.dryRun === true && lastVerdict2?.posted === false, "last ledger verdict is not the dry run")
  const secondBg = await waitFor("second background result on the lead", async () => {
    const messages = await messagesOf(leadID)
    const matches = messages.filter(
      (message) =>
        message.type === "synthetic" &&
        message.metadata?.source === "subagent" &&
        message.metadata?.childID === reviewerID,
    )
    return matches.length >= 2 ? matches : undefined
  })
  evidence.reuse.backgroundResultsForReviewer = secondBg.length
  evidence.checks.e = true

  await ghApi("PATCH", `repos/${repo}/pulls/${prNumber}`, { state: "closed" })
  const listed = await checker.list()
  const reviewerGone = !(await sessionExists(reviewerID))
  const childIDsAfterClose = await sessionListIds(`parentID=${encodeURIComponent(leadID)}`)
  const worktreeGone = !existsSync(worktreePath)
  const worktreeList = await runCommand(["git", "-C", projectDir, "worktree", "list", "--porcelain"])
  const ledgerAfter = readLedger(projectDir, repo, checkerEnv, Date.now())
  const prState = String((await ghApi("GET", `repos/${repo}/pulls/${prNumber}`)).state).toUpperCase()
  const cleanupChecks = {
    method: "checker_list_sweep",
    listOk: listed.ok,
    listReviews: listed.ok ? listed.reviews.length : -1,
    ledgerReviews: Object.keys(ledgerAfter.reviews).length,
    reviewerSessionRemoved: reviewerGone,
    reviewerStillUnderLead: childIDsAfterClose.includes(reviewerID),
    worktreeRemoved: worktreeGone,
    worktreeUnregistered: !worktreeList.stdout.includes(worktreePath),
    prClosed: prState === "CLOSED",
    prState,
  }
  evidence.cleanup = cleanupChecks
  assert(cleanupChecks.listOk, "checker_list failed during cleanup")
  assert(cleanupChecks.listReviews === 0, `checker_list still reports ${cleanupChecks.listReviews} review(s)`)
  assert(cleanupChecks.ledgerReviews === 0, "ledger still has the review entry after cleanup")
  assert(cleanupChecks.reviewerSessionRemoved, "reviewer session still exists after cleanup")
  assert(!cleanupChecks.reviewerStillUnderLead, "reviewer session still listed under the lead after cleanup")
  assert(cleanupChecks.worktreeRemoved && cleanupChecks.worktreeUnregistered, "reviewer worktree still exists after cleanup")
  assert(cleanupChecks.prClosed, `disposable PR state is ${cleanupChecks.prState}`)
  await deleteBranch()
  const branchDeleted = !(await branchExists())
  cleanupChecks["branchDeleted"] = branchDeleted
  assert(branchDeleted, "disposable PR branch was not deleted")
  const closeAfter = await checker.close({ pr: `${repo}#${prNumber}` })
  cleanupChecks["closeAfterSweep"] = {
    ok: closeAfter.ok,
    closed: closeAfter.closed,
    noSessionNote: Boolean(closeAfter.note && closeAfter.note.includes("no reviewer session")),
  }
  assert(cleanupChecks.closeAfterSweep.ok && cleanupChecks.closeAfterSweep.closed === false, "checker_close after sweep did not report no session")
  assert(cleanupChecks.closeAfterSweep.noSessionNote, "checker_close after sweep did not note the missing reviewer session")
  evidence.checks.f = true
} catch (error) {
  failure = error
  evidence.error = sanitize(error instanceof Error ? error.message : String(error))
} finally {
  await closePr(prNumber)
  let prClosedActual = false
  if (prNumber) {
    try {
      prClosedActual = String((await ghApi("GET", `repos/${repo}/pulls/${prNumber}`)).state).toUpperCase() === "CLOSED"
    } catch {}
  }
  evidence.prClosed = prClosedActual
  let branchDeletedActual = false
  try {
    if (await branchExists()) await deleteBranch()
    branchDeletedActual = !(await branchExists())
  } catch {}
  evidence.branchDeleted = branchDeletedActual
  rmSync(join(outDir, "work"), { recursive: true, force: true })
  evidence.finishedAt = new Date().toISOString()
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, "sandbox-e2e.json"), `${JSON.stringify(evidence, null, 2)}\n`)
  console.log(JSON.stringify(evidence, null, 2))
}

if (failure) process.exit(1)
