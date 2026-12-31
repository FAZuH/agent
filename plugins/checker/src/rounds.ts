/**
 * Checker operations: the synchronous review round, listing, scope edits,
 * close and the merged/closed sweep. The host boundary is narrow
 * (ctx.session plus a process runner) so tests and the sandbox fixture can
 * drive the real logic with fakes.
 */
import { randomUUID } from "node:crypto"
import { resolve } from "node:path"

import {
  ensureWorktree,
  gatherPr,
  ghPrHead,
  ghPrState,
  githubBotReviewScript,
  postReview,
  prAllowed,
  removeWorktree,
  resolveDefaultRepo,
  reviewPostArgv,
  writeBodyFile,
  removeBodyFile,
} from "./github.ts"
import {
  acquireRoundLock,
  dryRunBodyFile,
  lockIsLive,
  mutateLedger,
  readLedger,
  readProjectLedgers,
  recordUnmatched,
  releaseRoundLock,
  tempBodyFile,
  type Ledger,
  type ModelRef,
  type ReviewEntry,
  type VerdictRecord,
} from "./ledger.ts"
import { defaultRunner, type Runner } from "./runner.ts"
import { readScopes, scopeAdd, scopesFile } from "./scopes.ts"
import {
  buildRoundPrompt,
  GENERAL,
  lastAssistantText,
  matchesAny,
  messageCount,
  newestMessageTime,
  outOfScopePaths,
  parseReviewerModel,
  parsePrRef,
  parseVerdict,
  resolveReviewerPaths,
  scopeNamesMatching,
  type PrData,
  type ScopesConfig,
  type VerdictEvent,
  type VerificationOutcome,
} from "./shared.ts"

export interface CheckerDeps {
  env?: Record<string, string | undefined>
  runner?: Runner
  now?: () => number
  token?: () => string
  leadSessionID?: string
}

export interface CallContext {
  leadSessionID?: string
}

export interface CheckResult {
  ok: boolean
  roundState: string
  reviewer?: string
  pr?: string
  head?: string
  currentHead?: string
  verdict?: VerdictEvent
  verification?: VerificationOutcome
  link?: string
  outOfScope?: string[]
  dryRun?: boolean
  posted?: boolean
  reviewerSession?: { sessionID: string; reused: boolean }
  error?: string
  finalMessage?: string
  warnings?: string[]
  argv?: string[]
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

function isSessionNotFound(error: unknown): boolean {
  const tag = (error as any)?._tag ?? (error as any)?.name
  if (typeof tag === "string" && /not.?found/i.test(tag)) return true
  return /\bnot found\b|\bdoes not exist\b/i.test(errorMessage(error))
}

type SessionLookup =
  | { kind: "found"; info: any }
  | { kind: "missing" }
  | { kind: "error"; error: string }

function unwrapData(value: any): any {
  let current = value
  for (let depth = 0; depth < 3; depth++) {
    if (current && typeof current === "object" && !Array.isArray(current) && "data" in current && current.data !== undefined) {
      current = current.data
    } else {
      break
    }
  }
  return current
}

function promptReceiptOf(value: any): { id?: string; created?: number } {
  const raw = unwrapData(value)
  if (!raw || typeof raw !== "object") return {}
  const id = typeof raw.id === "string" && raw.id ? raw.id : undefined
  const created = Number(raw.time?.created)
  return {
    ...(id ? { id } : {}),
    ...(Number.isFinite(created) ? { created } : {}),
  }
}

function sessionIdOf(value: any): string | undefined {
  const raw = unwrapData(value)
  if (!raw || typeof raw !== "object") return undefined
  for (const key of ["id", "sessionID", "sessionId"]) {
    if (typeof raw[key] === "string" && raw[key]) return raw[key]
  }
  return undefined
}

function sessionDirectoryOf(value: any): string | undefined {
  const raw = unwrapData(value)
  if (!raw || typeof raw !== "object") return undefined
  const directory = raw.location?.directory ?? raw.directory
  return typeof directory === "string" && directory ? directory : undefined
}

function sameDirectory(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return true
  return resolve(a) === resolve(b)
}

function dryRunEnv(env: Record<string, string | undefined>): boolean {
  const value = (env.OPENCODE_CHECKER_DRY_RUN ?? "").toLowerCase()
  return value === "1" || value === "true" || value === "yes"
}

export function createChecker(ctx: any, deps: CheckerDeps = {}) {
  const env = deps.env ?? process.env
  const runner = deps.runner ?? defaultRunner
  const now = deps.now ?? (() => Date.now())
  const tokenGen = deps.token ?? (() => randomUUID())
  const defaultLeadSessionID = typeof deps.leadSessionID === "string" && deps.leadSessionID ? deps.leadSessionID : undefined
  const projectDir = () => (typeof ctx?.location?.directory === "string" && ctx.location.directory) || process.cwd()

  async function lookupSession(sessionID: string): Promise<SessionLookup> {
    if (typeof ctx?.session?.get !== "function") return { kind: "missing" }
    try {
      const raw = await ctx.session.get({ sessionID })
      const value = unwrapData(raw)
      if (value === undefined || value === null) return { kind: "missing" }
      if (typeof value === "object" && Object.keys(value).length === 0) return { kind: "missing" }
      return { kind: "found", info: value }
    } catch (error) {
      if (isSessionNotFound(error)) return { kind: "missing" }
      return { kind: "error", error: errorMessage(error) }
    }
  }

  async function sessionContext(sessionID: string): Promise<any> {
    if (typeof ctx?.session?.context !== "function") return undefined
    return ctx.session.context({ sessionID })
  }

  async function sessionSize(sessionID: string): Promise<number> {
    try {
      const raw = await sessionContext(sessionID)
      const value = unwrapData(raw)
      if (value !== undefined && value !== null) return Buffer.byteLength(JSON.stringify(value), "utf8")
    } catch {}
    try {
      const lookup = await lookupSession(sessionID)
      if (lookup.kind === "found" && lookup.info?.tokens) {
        return Buffer.byteLength(JSON.stringify(lookup.info.tokens), "utf8")
      }
    } catch {}
    return 0
  }

  async function waitSession(sessionID: string): Promise<void> {
    if (typeof ctx?.session?.wait === "function") await ctx.session.wait({ sessionID })
  }

  async function promptSession(sessionID: string, text: string): Promise<{ id?: string; created?: number }> {
    return promptReceiptOf(await ctx.session.prompt({ sessionID, text }))
  }

  async function removeSession(sessionID: string): Promise<void> {
    if (typeof ctx?.session?.remove !== "function") return
    await ctx.session.remove({ sessionID })
  }

  async function ensureReviewerSession(input: {
    ref: { repo: string; number: number; key: string }
    reviewer: string
    config: ScopesConfig
    head: string
    worktree: string
    leadSessionID?: string
  }): Promise<{ review: ReviewEntry; reused: boolean }> {
    const dir = projectDir()
    const ledger = readLedger(dir, input.ref.repo, env, now())
    let existing: ReviewEntry | undefined = ledger.reviews[input.ref.key]
    if (existing?.sessionID && existing.reviewer !== input.reviewer) {
      if (existing.lastVerdict) {
        throw new Error(
          `PR ${input.ref.key} already has a reviewed reviewer session for '${existing.reviewer}'; pick '${existing.reviewer}' or close it first`,
        )
      }
      const old = await lookupSession(existing.sessionID)
      if (old.kind === "error") {
        throw new Error(`could not read reviewer session ${existing.sessionID}: ${old.error}`)
      }
      if (old.kind === "found") {
        try {
          await removeSession(existing.sessionID)
        } catch (error) {
          if (!isSessionNotFound(error)) {
            throw new Error(
              `could not switch PR ${input.ref.key} from reviewer '${existing.reviewer}' to '${input.reviewer}': removing old reviewer session failed: ${errorMessage(error)}`,
            )
          }
        }
      }
      existing = mutateLedger(dir, input.ref.repo, env, now(), (current) => {
        const review = current.reviews[input.ref.key]
        if (!review) return { result: undefined }
        delete review.sessionID
        delete review.lastRound
        review.reviewer = input.reviewer
        review.state = "in-progress"
        review.updatedAt = now()
        return { result: review }
      })
    }
    if (existing?.sessionID) {
      const lookup = await lookupSession(existing.sessionID)
      if (lookup.kind === "error") {
        throw new Error(`could not read reviewer session ${existing.sessionID}: ${lookup.error}`)
      }
      if (lookup.kind === "found") {
        const existingDir = sessionDirectoryOf(lookup.info)
        if (existingDir && !sameDirectory(existingDir, dir)) {
          throw new Error(
            `reviewer session ${existing.sessionID} is in ${existingDir}, not the project directory ${dir}; call check_pr from a lead in the project directory`,
          )
        }
        let next: ReviewEntry = existing
        mutateLedger(dir, input.ref.repo, env, now(), (current) => {
          const review = current.reviews[input.ref.key]
          if (!review) return { result: undefined }
          review.reviewer = input.reviewer
          review.head = input.head
          review.worktree = input.worktree
          review.lastUsed = now()
          review.updatedAt = now()
          next = review
          return { result: undefined }
        })
        return { review: next, reused: true }
      }
    }

    if (!input.leadSessionID) {
      throw new Error("cannot create a reviewer session without the calling lead session id")
    }
    const modelParsed = parseReviewerModel(input.config.settings.reviewerModel)
    if (!modelParsed.ok) throw new Error(modelParsed.error)
    const model: ModelRef | undefined = modelParsed.model
    const created: any = await ctx.session.create({
      parentID: input.leadSessionID,
      agent: "review",
      title: `checker reviewer: ${input.ref.key} ${input.reviewer}`,
      ...(model ? { model } : {}),
    })
    const sessionID = sessionIdOf(created)
    if (!sessionID) throw new Error("ctx.session.create returned no reviewer session id")
    let createdDir = sessionDirectoryOf(created)
    if (!createdDir) {
      const createdLookup = await lookupSession(sessionID)
      if (createdLookup.kind === "found") {
        createdDir = sessionDirectoryOf(createdLookup.info)
      } else if (createdLookup.kind === "error") {
        try {
          await removeSession(sessionID)
        } catch {}
        throw new Error(`could not read created reviewer session ${sessionID} to check its directory: ${createdLookup.error}`)
      }
    }
    if (!createdDir) {
      try {
        await removeSession(sessionID)
      } catch {}
      throw new Error(`created reviewer session ${sessionID} reported no directory; expected the project directory ${dir}`)
    }
    if (!sameDirectory(createdDir, dir)) {
      try {
        await removeSession(sessionID)
      } catch {}
      throw new Error(
        `reviewer session ${sessionID} was created in ${createdDir}, not the project directory ${dir}; a reviewer child inherits its lead session's location, so call check_pr from a lead in the project directory`,
      )
    }
    let next: ReviewEntry | undefined
    mutateLedger(dir, input.ref.repo, env, now(), (current) => {
      const previous = current.reviews[input.ref.key]
      const entry: ReviewEntry = {
        key: input.ref.key,
        repo: input.ref.repo,
        pr: input.ref.number,
        reviewer: input.reviewer,
        sessionID,
        head: input.head,
        worktree: input.worktree,
        size: 0,
        lastUsed: now(),
        state: "in-progress",
        createdAt: previous?.createdAt ?? now(),
        updatedAt: now(),
        ...(previous?.lock ? { lock: previous.lock } : {}),
      }
      current.reviews[input.ref.key] = entry
      next = entry
      return { result: undefined }
    })
    return { review: next!, reused: false }
  }

  function updateReview(
    repo: string,
    key: string,
    patch: (review: ReviewEntry) => void,
  ): ReviewEntry | undefined {
    return mutateLedger(projectDir(), repo, env, now(), (ledger) => {
      const review = ledger.reviews[key]
      if (!review) return { result: undefined, write: false }
      patch(review)
      review.updatedAt = now()
      return { result: review }
    })
  }

  async function finishReview(input: {
    projectDir: string
    repo: string
    key: string
    warnings: string[]
  }): Promise<{ removed: boolean }> {
    const { projectDir: dir, repo, key, warnings } = input
    const ledger = readLedger(dir, repo, env, now(), (warning) => warnings.push(warning))
    const review = ledger.reviews[key]
    if (!review) return { removed: false }
    if (lockIsLive(review.lock, now())) {
      warnings.push(`${key} has a review round in progress; skipped`)
      return { removed: false }
    }
    const worktree = await removeWorktree(runner, env, dir, repo, review.pr)
    if (!worktree.ok) {
      if (worktree.warning) warnings.push(worktree.warning)
      updateReview(repo, key, (entry) => {
        entry.state = "cleanup-pending"
        entry.pendingCleanup = { at: now(), ...(worktree.warning ? { warning: worktree.warning } : {}) }
      })
      return { removed: false }
    }
    if (review.sessionID) {
      try {
        await removeSession(review.sessionID)
      } catch (error) {
        if (!isSessionNotFound(error)) {
          const warning = `could not remove reviewer session ${review.sessionID}: ${errorMessage(error)}`
          warnings.push(warning)
          updateReview(repo, key, (entry) => {
            entry.state = "cleanup-pending"
            entry.pendingCleanup = { at: now(), warning }
          })
          return { removed: false }
        }
      }
    }
    mutateLedger(dir, repo, env, now(), (current) => {
      delete current.reviews[key]
      return { result: undefined }
    })
    return { removed: true }
  }

  async function sweep(dir: string, repo: string): Promise<string[]> {
    const warnings: string[] = []
    const ledger = readLedger(dir, repo, env, now(), (warning) => warnings.push(warning))
    for (const key of Object.keys(ledger.reviews)) {
      const review = ledger.reviews[key]
      if (!review) continue
      if (lockIsLive(review.lock, now())) continue
      let state
      try {
        state = await ghPrState(runner, repo, review.pr)
      } catch {
        continue
      }
      if (review.state === "cleanup-pending" && state.state !== "MERGED" && state.state !== "CLOSED") {
        const worktree = await removeWorktree(runner, env, dir, repo, review.pr)
        if (worktree.ok) {
          updateReview(repo, key, (entry) => {
            delete entry.pendingCleanup
            entry.state = entry.lastVerdict ? "reviewed" : "active"
          })
        } else if (worktree.warning) {
          warnings.push(worktree.warning)
        }
        continue
      }
      if (state.state === "MERGED" || state.state === "CLOSED") {
        await finishReview({ projectDir: dir, repo, key, warnings })
      }
    }
    return warnings
  }

  function buildListState(sweptWarnings: string[] = []) {
    const dir = projectDir()
    const scopesRes = readScopes(dir)
    if (!scopesRes.ok) return { ok: false as const, error: scopesRes.error }
    const config = scopesRes.config
    const ledgers = readProjectLedgers(dir, env, now(), (warning) => sweptWarnings.push(warning))
    const repos = ledgers.map((ledger) => ledger.repo)
    const reviews = ledgers.flatMap((ledger) =>
      Object.values(ledger.reviews).map((review) => ({
        key: review.key,
        repo: review.repo,
        pr: review.pr,
        reviewer: review.reviewer,
        sessionID: review.sessionID,
        head: review.head,
        worktree: review.worktree,
        size: review.size,
        lastUsed: review.lastUsed,
        state: review.state,
        locked: lockIsLive(review.lock, now()),
        ...(review.lock ? { lockAt: review.lock.at } : {}),
        ...(review.lastVerdict ? { lastVerdict: review.lastVerdict } : {}),
        ...(review.lastRound ? { lastRound: review.lastRound } : {}),
        ...(review.pendingCleanup ? { pendingCleanup: review.pendingCleanup } : {}),
      })),
    )
    const unmatched = ledgers.flatMap((ledger) =>
      Object.values(ledger.unmatched).map((entry) => ({
        path: entry.path,
        repo: entry.repo,
        pr: entry.pr,
        at: entry.at,
        count: entry.count,
        matchingScopes: scopeNamesMatching(entry.path, config.scopes),
        generalMatches: matchesAny(entry.path, config.generalPaths),
      })),
    )
    return {
      ok: true as const,
      repo: repos.length === 1 ? repos[0] : null,
      repos,
      reviewers: Object.keys(config.scopes).concat(GENERAL).filter((name, index, all) => all.indexOf(name) === index).sort(),
      scopes: config.scopes,
      generalPaths: config.generalPaths,
      settings: {
        reviewerModel: config.settings.reviewerModel,
        dryRun: config.settings.dryRun || dryRunEnv(env),
      },
      reviews,
      unmatched,
      ...(sweptWarnings.length ? { warnings: sweptWarnings } : {}),
    }
  }

  async function list(options: { sweep?: boolean } = {}) {
    const warnings: string[] = []
    if (options.sweep !== false) {
      const dir = projectDir()
      const scopesRes = readScopes(dir)
      if (scopesRes.ok) {
        const ledgers = readProjectLedgers(dir, env, now(), (warning) => warnings.push(warning))
        for (const ledger of ledgers) {
          if (Object.keys(ledger.reviews).length === 0) continue
          warnings.push(...(await sweep(dir, ledger.repo)))
        }
      }
    }
    return buildListState(warnings)
  }

  async function checkPr(input: any, call?: CallContext): Promise<CheckResult> {
    const dir = projectDir()
    const leadSessionID = call?.leadSessionID ?? defaultLeadSessionID
    const prInput = input?.pr
    const reviewerInput = typeof input?.reviewer === "string" ? input.reviewer.trim() : ""
    if (!reviewerInput) return { ok: false, roundState: "error", error: "reviewer is required (a scope name or 'general')" }
    const scopesRes = readScopes(dir)
    if (!scopesRes.ok) return { ok: false, roundState: "error", reviewer: reviewerInput, error: scopesRes.error }
    const config = scopesRes.config
    const pathsRes = resolveReviewerPaths(config, reviewerInput)
    if (!pathsRes.ok) return { ok: false, roundState: "error", reviewer: reviewerInput, error: pathsRes.error }
    const reviewer = reviewerInput

    let refRes = parsePrRef(prInput)
    if (!refRes.ok) {
      const prText = typeof prInput === "string" || typeof prInput === "number" ? String(prInput).trim() : ""
      const bare = prText ? prText.replace(/^#/, "").match(/^\d+$/) : undefined
      if (bare) {
        const defaultRepo = await resolveDefaultRepo(runner, dir)
        if (defaultRepo) refRes = parsePrRef(String(prInput), defaultRepo)
      }
    }
    if (!refRes.ok) return { ok: false, roundState: "error", reviewer, error: refRes.error }
    const ref = refRes.ref
    const warnings: string[] = []

    warnings.push(...(await sweep(dir, ref.repo)))

    let data: PrData
    try {
      data = await gatherPr(runner, ref.repo, ref.number)
    } catch (error) {
      return { ok: false, roundState: "error", reviewer, pr: ref.key, error: errorMessage(error), warnings }
    }
    if (data.state && data.state !== "OPEN") {
      return {
        ok: false,
        roundState: "not-open",
        reviewer,
        pr: ref.key,
        link: data.url,
        error: `PR ${ref.key} is ${data.state}; not reviewing a closed PR`,
        warnings,
      }
    }
    const allowed = prAllowed(data)
    if (!allowed.allowed) {
      return {
        ok: false,
        roundState: "refused",
        reviewer,
        pr: ref.key,
        link: data.url,
        error: `refusing to review ${ref.key}: ${allowed.reason}`,
        warnings,
      }
    }

    const token = tokenGen()
    const lock = acquireRoundLock({
      projectDir: dir,
      repo: ref.repo,
      pr: ref.number,
      key: ref.key,
      reviewer,
      env,
      now: now(),
      token,
    })
    if (!lock.ok) {
      return {
        ok: false,
        roundState: "locked",
        reviewer,
        pr: ref.key,
        link: data.url,
        error: lock.error,
        warnings,
      }
    }

    try {
      const outOfScope = outOfScopePaths(data.files, pathsRes.paths)
      if (outOfScope.length) recordUnmatched(dir, ref.repo, ref.number, outOfScope, env, now())

      const existingReview = readLedger(dir, ref.repo, env, now()).reviews[ref.key]
      if (
        existingReview?.sessionID &&
        existingReview.reviewer !== reviewer &&
        existingReview.lastVerdict
      ) {
        const message = `PR ${ref.key} already has a reviewed reviewer session for '${existingReview.reviewer}'; pick '${existingReview.reviewer}' or close it first`
        updateReview(ref.repo, ref.key, (review) => {
          review.state = "session-failed"
          review.lastRound = { state: "session-failed", at: now(), head: data.head, error: message }
        })
        return {
          ok: false,
          roundState: "session-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          error: message,
          warnings,
        }
      }

      const beforeReview = readLedger(dir, ref.repo, env, now()).reviews[ref.key]
      if (beforeReview?.head && beforeReview.head !== data.head) {
        const removed = await removeWorktree(runner, env, dir, ref.repo, ref.number)
        if (!removed.ok && removed.warning) warnings.push(removed.warning)
      }

      let worktree: string
      try {
        worktree = await ensureWorktree(runner, env, dir, ref.repo, ref.number, data.head)
      } catch (error) {
        updateReview(ref.repo, ref.key, (review) => {
          review.state = "worktree-failed"
          review.lastRound = { state: "worktree-failed", at: now(), head: data.head, error: errorMessage(error) }
        })
        return {
          ok: false,
          roundState: "worktree-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          error: errorMessage(error),
          warnings,
        }
      }

      let reviewerInfo
      try {
        reviewerInfo = await ensureReviewerSession({
          ref,
          reviewer,
          config,
          head: data.head,
          worktree,
          ...(leadSessionID ? { leadSessionID } : {}),
        })
      } catch (error) {
        updateReview(ref.repo, ref.key, (review) => {
          review.state = "session-failed"
          review.lastRound = { state: "session-failed", at: now(), head: data.head, error: errorMessage(error) }
        })
        return {
          ok: false,
          roundState: "session-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          error: errorMessage(error),
          warnings,
        }
      }
      const reviewerSessionID = reviewerInfo.review.sessionID!
      const reviewerSession = { sessionID: reviewerSessionID, reused: reviewerInfo.reused }

      const roundPrompt = buildRoundPrompt({
        repo: ref.repo,
        pr: ref.number,
        url: data.url,
        title: data.title,
        body: data.body,
        head: data.head,
        baseRefName: data.baseRefName,
        worktree,
        reviewer,
        scopePaths: pathsRes.paths,
        outOfScope,
        changedFiles: data.files,
        linkedIssues: data.linkedIssues,
        comments: data.comments,
        reviews: data.reviews,
      })

      let beforeCount = 0
      let beforeTime: number | undefined
      try {
        const beforeContext = await sessionContext(reviewerSessionID)
        beforeCount = messageCount(beforeContext)
        beforeTime = newestMessageTime(beforeContext)
      } catch {
        beforeCount = 0
      }
      let receipt: { id?: string; created?: number } = {}
      try {
        receipt = await promptSession(reviewerSessionID, roundPrompt)
        await waitSession(reviewerSessionID)
      } catch (error) {
        updateReview(ref.repo, ref.key, (review) => {
          review.state = "prompt-failed"
          review.lastRound = { state: "prompt-failed", at: now(), head: data.head, error: errorMessage(error) }
        })
        return {
          ok: false,
          roundState: "prompt-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          reviewerSession,
          error: errorMessage(error),
          warnings,
        }
      }

      let finalContext: any
      try {
        finalContext = await sessionContext(reviewerSessionID)
      } catch (error) {
        updateReview(ref.repo, ref.key, (review) => {
          review.state = "unparsed"
          review.lastRound = { state: "unparsed", at: now(), head: data.head, error: errorMessage(error) }
        })
        return {
          ok: false,
          roundState: "unparsed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          reviewerSession,
          error: `could not read the reviewer's final message: ${errorMessage(error)}`,
          warnings,
        }
      }
      const sentAt = beforeTime ?? receipt.created
      const finalText = lastAssistantText(finalContext, {
        ...(receipt.id ? { messageID: receipt.id } : {}),
        ...(sentAt !== undefined ? { sentAt } : {}),
        sinceIndex: beforeCount,
      })
      const parsed = parseVerdict(finalText ?? "")
      if (!parsed.ok) {
        updateReview(ref.repo, ref.key, (review) => {
          review.head = data.head
          review.worktree = worktree
          review.lastUsed = now()
          review.state = "unparsed"
          review.lastRound = { state: "unparsed", at: now(), head: data.head, error: parsed.error }
        })
        return {
          ok: false,
          roundState: "unparsed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          reviewerSession,
          error: parsed.error,
          ...(finalText ? { finalMessage: finalText.slice(0, 2000) } : {}),
          warnings,
        }
      }

      let currentHead: string
      try {
        currentHead = await ghPrHead(runner, ref.repo, ref.number)
      } catch (error) {
        updateReview(ref.repo, ref.key, (review) => {
          review.head = data.head
          review.worktree = worktree
          review.lastUsed = now()
          review.state = "head-moved"
          review.lastRound = { state: "head-moved", at: now(), head: data.head, error: `head check failed: ${errorMessage(error)}` }
        })
        return {
          ok: false,
          roundState: "head-check-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          verdict: parsed.value.verdict,
          verification: parsed.value.verification,
          outOfScope,
          reviewerSession,
          posted: false,
          error: `could not confirm PR head before posting: ${errorMessage(error)}`,
          warnings,
        }
      }
      if (currentHead !== data.head) {
        updateReview(ref.repo, ref.key, (review) => {
          review.head = data.head
          review.worktree = worktree
          review.lastUsed = now()
          review.state = "head-moved"
          review.lastRound = {
            state: "head-moved",
            at: now(),
            head: data.head,
            error: `PR head moved to ${currentHead}; verdict not posted`,
          }
        })
        return {
          ok: false,
          roundState: "head-moved",
          reviewer,
          pr: ref.key,
          head: data.head,
          currentHead,
          link: data.url,
          verdict: parsed.value.verdict,
          verification: parsed.value.verification,
          outOfScope,
          reviewerSession,
          posted: false,
          error: `PR head moved from ${data.head} to ${currentHead} while reviewing; verdict not posted`,
          warnings,
        }
      }

      const dryRun = config.settings.dryRun || dryRunEnv(env)
      const event = parsed.value.verdict
      const body = parsed.value.body
      const script = githubBotReviewScript(env)
      let argv: string[]
      let posted = false
      let bodyFile: string

      if (dryRun) {
        bodyFile = dryRunBodyFile(dir, ref.repo, ref.number, data.head, env)
        writeBodyFile(bodyFile, body)
        argv = reviewPostArgv({ script, repo: ref.repo, pr: ref.number, head: data.head, event, bodyFile })
      } else {
        bodyFile = tempBodyFile(dir, ref.repo, ref.number, token, env)
        writeBodyFile(bodyFile, body)
        argv = reviewPostArgv({ script, repo: ref.repo, pr: ref.number, head: data.head, event, bodyFile })
      }

      let postError: string | undefined
      if (!dryRun) {
        try {
          const result = await postReview(runner, argv)
          if (!result.ok) postError = result.error ?? `github-bot-review exited ${result.code}`
          else posted = true
        } catch (error) {
          postError = errorMessage(error)
        } finally {
          removeBodyFile(bodyFile)
        }
      }

      const verdictRecord: VerdictRecord = {
        repo: ref.repo,
        pr: ref.number,
        head: data.head,
        event,
        verification: parsed.value.verification,
        mode: dryRun ? "dry-run" : "posted",
        posted,
        dryRun,
        argv,
        body,
        ...(dryRun ? { bodyFile } : {}),
        link: data.url,
        at: now(),
        ...(postError ? { error: postError } : {}),
      }

      if (!dryRun && !posted) {
        mutateLedger(dir, ref.repo, env, now(), (ledger) => {
          ledger.verdicts.push(verdictRecord)
          const review = ledger.reviews[ref.key]
          if (review) {
            review.head = data.head
            review.worktree = worktree
            review.lastUsed = now()
            review.state = "post-failed"
            review.lastRound = { state: "post-failed", at: now(), head: data.head, error: postError }
          }
          return { result: undefined }
        })
        return {
          ok: false,
          roundState: "post-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          verdict: event,
          verification: parsed.value.verification,
          outOfScope,
          reviewerSession,
          posted: false,
          dryRun: false,
          argv,
          error: `posting verdict failed: ${postError}`,
          warnings,
        }
      }

      const size = await sessionSize(reviewerSessionID)
      mutateLedger(dir, ref.repo, env, now(), (ledger) => {
        ledger.verdicts.push(verdictRecord)
        const review = ledger.reviews[ref.key]
        if (review) {
          review.head = data.head
          review.worktree = worktree
          review.size = size
          review.lastUsed = now()
          review.state = "reviewed"
          review.lastVerdict = {
            event,
            verification: parsed.value.verification,
            head: data.head,
            at: now(),
            posted,
            dryRun,
            link: data.url,
          }
          review.lastRound = { state: "reviewed", at: now(), head: data.head }
        }
        return { result: undefined }
      })

      return {
        ok: true,
        roundState: "reviewed",
        reviewer,
        pr: ref.key,
        head: data.head,
        link: data.url,
        verdict: event,
        verification: parsed.value.verification,
        outOfScope,
        dryRun,
        posted,
        reviewerSession,
        argv,
        ...(warnings.length ? { warnings } : {}),
      }
    } catch (error) {
      const message = errorMessage(error)
      try {
        updateReview(ref.repo, ref.key, (review) => {
          review.state = "error"
          review.lastRound = { state: "error", at: now(), head: data?.head, error: message }
        })
      } catch {}
      return {
        ok: false,
        roundState: "error",
        reviewer,
        pr: ref.key,
        link: data?.url,
        error: message,
        warnings,
      }
    } finally {
      releaseRoundLock({ projectDir: dir, repo: ref.repo, pr: ref.number, key: ref.key, env, now: now(), token })
    }
  }

  function addScope(input: any) {
    return scopeAdd(projectDir(), input?.name, input?.paths)
  }

  async function close(input: any): Promise<{
    ok: boolean
    pr?: string
    closed?: boolean
    merged?: boolean
    error?: string
    warnings?: string[]
    note?: string
  }> {
    const dir = projectDir()
    const warnings: string[] = []
    let refRes = parsePrRef(input?.pr)
    if (!refRes.ok) {
      const prText = typeof input?.pr === "string" || typeof input?.pr === "number" ? String(input.pr).trim() : ""
      const bare = prText ? prText.replace(/^#/, "").match(/^\d+$/) : undefined
      if (bare) {
        const defaultRepo = await resolveDefaultRepo(runner, dir)
        if (defaultRepo) refRes = parsePrRef(String(input.pr), defaultRepo)
      }
    }
    if (!refRes.ok) return { ok: false, error: refRes.error }
    const ref = refRes.ref
    const ledger = readLedger(dir, ref.repo, env, now(), (warning) => warnings.push(warning))
    const review = ledger.reviews[ref.key]
    if (!review) return { ok: true, pr: ref.key, closed: false, note: "no reviewer session in the ledger" }
    if (lockIsLive(review.lock, now())) {
      return { ok: false, pr: ref.key, error: `a review round is running for ${ref.key}; close after it finishes`, warnings }
    }
    let state
    try {
      state = await ghPrState(runner, ref.repo, ref.number)
    } catch (error) {
      return { ok: false, pr: ref.key, error: `could not read PR state: ${errorMessage(error)}`, warnings }
    }
    if (state.state === "OPEN") {
      return { ok: false, pr: ref.key, error: `PR ${ref.key} is still open; close it on GitHub first`, warnings }
    }
    if (state.state !== "MERGED" && state.state !== "CLOSED") {
      return {
        ok: false,
        pr: ref.key,
        error: `unknown PR state '${state.state || "(empty)"}' for ${ref.key}; expected MERGED or CLOSED`,
        warnings,
      }
    }
    const result = await finishReview({
      projectDir: dir,
      repo: ref.repo,
      key: ref.key,
      warnings,
    })
    return {
      ok: true,
      pr: ref.key,
      closed: result.removed,
      merged: state.state === "MERGED",
      ...(warnings.length ? { warnings } : {}),
    }
  }

  return {
    projectDir,
    scopesFile: () => scopesFile(projectDir()),
    checkPr,
    list,
    listLocal: async () => buildListState([]),
    addScope,
    close,
  }
}

export type Checker = ReturnType<typeof createChecker>
