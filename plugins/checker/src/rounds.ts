/**
 * Checker operations: the synchronous review round, listing, scope edits,
 * retire, close and the merged/closed sweep. The host boundary is narrow
 * (ctx.session plus a process runner and fetch) so tests and the sandbox
 * fixture can drive the real logic with fakes.
 */
import { randomUUID } from "node:crypto"
import { resolve } from "node:path"

import { forkSession, type ForkResult } from "./fork.ts"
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
  type BaseEntry,
  type ForkEntry,
  type ForkState,
  type Ledger,
  type ModelRef,
  type VerdictRecord,
} from "./ledger.ts"
import { defaultRunner, type Runner } from "./runner.ts"
import { readScopes, scopeAdd, scopesFile } from "./scopes.ts"
import {
  buildPrimePrompt,
  buildPrSummary,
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
  scopeSignature,
  validateScopeName,
  type PrData,
  type ScopesConfig,
  type VerdictEvent,
  type VerificationOutcome,
} from "./shared.ts"

export interface CheckerDeps {
  env?: Record<string, string | undefined>
  runner?: Runner
  fetchImpl?: typeof fetch
  which?: (command: string) => string | null | undefined
  now?: () => number
  token?: () => string
  readFile?: (path: string) => string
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
  base?: { scope: string; sessionID: string; size: number; compacted?: boolean; created?: boolean }
  fork?: { sessionID?: string; via?: string; reused?: boolean }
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
  const fetchImpl = deps.fetchImpl ?? (globalThis.fetch ? globalThis.fetch.bind(globalThis) : undefined)
  const now = deps.now ?? (() => Date.now())
  const tokenGen = deps.token ?? (() => randomUUID())
  const readFile = deps.readFile
  const defaultLeadSessionID = typeof deps.leadSessionID === "string" && deps.leadSessionID ? deps.leadSessionID : undefined
  const which = deps.which ?? ((command: string) => Bun.which(command))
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

  async function synthetic(sessionID: string, text: string): Promise<void> {
    await ctx.session.synthetic({ sessionID, text, resume: false })
  }

  async function removeSession(sessionID: string): Promise<void> {
    if (typeof ctx?.session?.remove !== "function") return
    await ctx.session.remove({ sessionID })
  }

  async function maybeCompactBase(scope: string, repo: string, config: ScopesConfig): Promise<{ compacted: boolean; size: number; warning?: string }> {
    const dir = projectDir()
    const ledger = readLedger(dir, repo, env, now())
    const base = ledger.bases[scope]
    if (!base) return { compacted: false, size: 0 }
    const size = await sessionSize(base.sessionID)
    const existing = await lookupSession(base.sessionID)
    if (existing.kind !== "found") {
      mutateLedger(dir, repo, env, now(), (current) => {
        const entry = current.bases[scope]
        if (entry) {
          entry.size = size
          entry.lastUsed = now()
          entry.updatedAt = now()
        }
        return { result: undefined }
      })
      if (existing.kind === "error") {
        return { compacted: false, size, warning: `could not read base session ${base.sessionID}: ${existing.error}` }
      }
      return { compacted: false, size }
    }
    let compacted = false
    let warning: string | undefined
    if (size > config.settings.maxBaseBytes) {
      if (typeof ctx?.session?.compact === "function") {
        try {
          await ctx.session.compact({ sessionID: base.sessionID })
          await waitSession(base.sessionID)
          compacted = true
        } catch (error) {
          warning = `base compaction failed: ${errorMessage(error)}`
        }
      } else {
        warning = "base compaction unavailable: ctx.session.compact is not a function"
      }
    }
    const finalSize = compacted ? await sessionSize(base.sessionID) : size
    mutateLedger(dir, repo, env, now(), (current) => {
      const entry = current.bases[scope]
      if (entry) {
        entry.size = finalSize
        entry.lastUsed = now()
        entry.updatedAt = now()
        if (compacted) entry.compactedAt = now()
      }
      return { result: undefined }
    })
    return { compacted, size: finalSize, ...(warning ? { warning } : {}) }
  }

  async function ensureBase(
    reviewer: string,
    paths: string[],
    config: ScopesConfig,
    repo: string,
    leadSessionID?: string,
  ): Promise<{ base: BaseEntry; created: boolean; updated: boolean }> {
    const dir = projectDir()
    const signature = scopeSignature(reviewer, paths)
    const current = readLedger(dir, repo, env, now())
    const existing = current.bases[reviewer]

    if (existing) {
      const lookup = await lookupSession(existing.sessionID)
      if (lookup.kind === "error") {
        throw new Error(`could not read base session ${existing.sessionID}: ${lookup.error}`)
      }
      const migrateToLead = Boolean(leadSessionID) && existing.parentID === undefined
      if (lookup.kind === "found" && migrateToLead) {
        try {
          await removeSession(existing.sessionID)
        } catch (error) {
          if (!isSessionNotFound(error)) {
            throw new Error(
              `could not migrate base session ${existing.sessionID} under lead ${leadSessionID}: removing the old base failed: ${errorMessage(error)}`,
            )
          }
        }
      }
      if (lookup.kind === "found" && !migrateToLead) {
        let updated = false
        if (existing.scopeSignature !== signature) {
          const text = [
            `Scope '${reviewer}' paths updated:`,
            ...paths.map((pattern) => `- ${pattern}`),
            "Use these paths as the scope for later review rounds.",
          ].join("\n")
          await synthetic(existing.sessionID, text)
          updated = true
        }
        const size = await sessionSize(existing.sessionID)
        let nextEntry: BaseEntry = existing
        mutateLedger(dir, repo, env, now(), (ledger) => {
          const entry = ledger.bases[reviewer]
          if (!entry) return { result: undefined }
          entry.lastUsed = now()
          entry.size = size
          entry.updatedAt = now()
          if (updated) entry.scopeSignature = signature
          nextEntry = entry
          return { result: undefined }
        })
        return { base: nextEntry, created: false, updated }
      }
    }

    const modelParsed = parseReviewerModel(config.settings.reviewerModel)
    if (!modelParsed.ok) throw new Error(modelParsed.error)
    const model: ModelRef | undefined = modelParsed.model
    const created: any = await ctx.session.create({
      ...(leadSessionID ? { parentID: leadSessionID } : {}),
      agent: "review",
      title: `checker base: ${repo} ${reviewer}`,
      location: { directory: dir },
      ...(model ? { model } : {}),
    })
    const sessionID = sessionIdOf(created)
    if (!sessionID) throw new Error("ctx.session.create returned no base session id")
    let createdDir = sessionDirectoryOf(created)
    if (!createdDir) {
      const createdLookup = await lookupSession(sessionID)
      if (createdLookup.kind === "found") createdDir = sessionDirectoryOf(createdLookup.info)
    }
    if (createdDir && !sameDirectory(createdDir, dir)) {
      try {
        await removeSession(sessionID)
      } catch {}
      throw new Error(
        `base session ${sessionID} was created in ${createdDir}, not the project directory ${dir}; a base created with parentID inherits its lead session's location, so call check_pr from a lead in the project directory`,
      )
    }
    const baseDirectory = createdDir ?? dir
    const prompt = buildPrimePrompt({ repo, scope: reviewer, paths })
    await promptSession(sessionID, prompt)
    await waitSession(sessionID)
    const size = await sessionSize(sessionID)
    const entry: BaseEntry = {
      scope: reviewer,
      sessionID,
      ...(leadSessionID ? { parentID: leadSessionID } : {}),
      directory: baseDirectory,
      agent: "review",
      ...(model ? { model } : {}),
      scopeSignature: signature,
      size,
      lastUsed: now(),
      primedAt: now(),
      updatedAt: now(),
    }
    mutateLedger(dir, repo, env, now(), (ledger) => {
      ledger.bases[reviewer] = entry
      return { result: undefined }
    })
    return { base: entry, created: true, updated: false }
  }

  async function ensureFork(input: {
    ref: { repo: string; number: number; key: string }
    reviewer: string
    base: BaseEntry
    head: string
    worktree: string
  }): Promise<{ fork: ForkEntry; reused: boolean; via?: string }> {
    const dir = projectDir()
    const ledger = readLedger(dir, input.ref.repo, env, now())
    let existing: ForkEntry | undefined = ledger.forks[input.ref.key]
    if (existing?.sessionID && existing.baseScope && existing.baseScope !== input.reviewer) {
      if (existing.lastVerdict) {
        throw new Error(
          `PR ${input.ref.key} already has a reviewed fork on reviewer '${existing.baseScope}'; pick '${existing.baseScope}' or close it first`,
        )
      }
      const old = await lookupSession(existing.sessionID)
      if (old.kind === "error") {
        throw new Error(`could not read fork session ${existing.sessionID}: ${old.error}`)
      }
      if (old.kind === "found") {
        try {
          await removeSession(existing.sessionID)
        } catch (error) {
          if (!isSessionNotFound(error)) {
            throw new Error(
              `could not switch PR ${input.ref.key} from reviewer '${existing.baseScope}' to '${input.reviewer}': removing old fork session failed: ${errorMessage(error)}`,
            )
          }
        }
      }
      existing = mutateLedger(dir, input.ref.repo, env, now(), (current) => {
        const fork = current.forks[input.ref.key]
        if (!fork) return { result: undefined }
        delete fork.sessionID
        delete fork.lastRound
        fork.baseScope = input.reviewer
        fork.state = "in-progress"
        fork.updatedAt = now()
        return { result: fork }
      })
    }
    if (existing?.sessionID) {
      const lookup = await lookupSession(existing.sessionID)
      if (lookup.kind === "error") {
        throw new Error(`could not read fork session ${existing.sessionID}: ${lookup.error}`)
      }
      if (lookup.kind === "found") {
        let next: ForkEntry = existing
        mutateLedger(dir, input.ref.repo, env, now(), (current) => {
          const fork = current.forks[input.ref.key]
          if (!fork) return { result: undefined }
          fork.head = input.head
          fork.worktree = input.worktree
          fork.lastUsed = now()
          fork.updatedAt = now()
          next = fork
          return { result: undefined }
        })
        return { fork: next, reused: true }
      }
    }

    if (!fetchImpl && input.base.sessionID) {
      // fetchImpl may be undefined only in an unusual host; the CLI fallback can still work.
    }
    const forked: ForkResult = await forkSession(input.base.sessionID, {
      env,
      runner,
      which,
      ...(fetchImpl ? { fetchImpl } : {}),
      ...(readFile ? { readFile } : {}),
    })
    const childLookup = await lookupSession(forked.id)
    if (childLookup.kind === "error") {
      throw new Error(`could not read forked session ${forked.id}: ${childLookup.error}`)
    }
    if (childLookup.kind === "missing") {
      throw new Error(`forked session ${forked.id} is not readable through ctx.session.get`)
    }
    const childInfo = childLookup.info
    const childDir = sessionDirectoryOf(childInfo)
    if (childDir && !sameDirectory(childDir, input.base.directory)) {
      throw new Error(
        `forked session ${forked.id} is in ${childDir}, expected the base directory ${input.base.directory}; cache would break`,
      )
    }
    let next: ForkEntry | undefined
    mutateLedger(dir, input.ref.repo, env, now(), (current) => {
      const previous = current.forks[input.ref.key]
      const entry: ForkEntry = {
        key: input.ref.key,
        repo: input.ref.repo,
        pr: input.ref.number,
        baseScope: input.reviewer,
        sessionID: forked.id,
        head: input.head,
        worktree: input.worktree,
        size: 0,
        lastUsed: now(),
        state: "in-progress",
        createdAt: previous?.createdAt ?? now(),
        updatedAt: now(),
        ...(previous?.lock ? { lock: previous.lock } : {}),
      }
      current.forks[input.ref.key] = entry
      next = entry
      return { result: undefined }
    })
    return { fork: next!, reused: false, via: forked.via }
  }

  function updateFork(
    repo: string,
    key: string,
    patch: (fork: ForkEntry) => void,
  ): ForkEntry | undefined {
    return mutateLedger(projectDir(), repo, env, now(), (ledger) => {
      const fork = ledger.forks[key]
      if (!fork) return { result: undefined, write: false }
      patch(fork)
      fork.updatedAt = now()
      return { result: fork }
    })
  }

  async function finishFork(input: {
    projectDir: string
    repo: string
    key: string
    merged: boolean
    title?: string
    config?: ScopesConfig
    warnings: string[]
  }): Promise<{ removed: boolean; summary: boolean }> {
    const { projectDir: dir, repo, key, merged, warnings } = input
    const ledger = readLedger(dir, repo, env, now(), (warning) => warnings.push(warning))
    const fork = ledger.forks[key]
    if (!fork) return { removed: false, summary: false }
    if (lockIsLive(fork.lock, now())) {
      warnings.push(`${key} has a review round in progress; skipped`)
      return { removed: false, summary: false }
    }
    const worktree = await removeWorktree(runner, env, dir, repo, fork.pr)
    if (!worktree.ok) {
      if (worktree.warning) warnings.push(worktree.warning)
      updateFork(repo, key, (entry) => {
        entry.state = "cleanup-pending"
        entry.pendingCleanup = { at: now(), ...(worktree.warning ? { warning: worktree.warning } : {}) }
      })
      return { removed: false, summary: false }
    }
    if (fork.sessionID) {
      try {
        await removeSession(fork.sessionID)
      } catch (error) {
        if (!isSessionNotFound(error)) {
          const warning = `could not remove fork session ${fork.sessionID}: ${errorMessage(error)}`
          warnings.push(warning)
          updateFork(repo, key, (entry) => {
            entry.state = "cleanup-pending"
            entry.pendingCleanup = { at: now(), warning }
          })
          return { removed: false, summary: false }
        }
      }
    }
    let summary = false
    if (merged) {
      const base = ledger.bases[fork.baseScope]
      if (base) {
        const text = buildPrSummary({
          repo,
          pr: fork.pr,
          title: input.title ?? "",
          head: fork.head ?? "",
          url: fork.lastVerdict?.link ?? `https://github.com/${repo}/pull/${fork.pr}`,
          ...(fork.lastVerdict?.event ? { verdict: fork.lastVerdict.event } : {}),
          ...(fork.lastVerdict?.verification ? { verification: fork.lastVerdict.verification } : {}),
        })
        try {
          await synthetic(base.sessionID, text)
          summary = true
        } catch (error) {
          const warning = `could not append summary to base ${fork.baseScope}: ${errorMessage(error)}`
          warnings.push(warning)
          updateFork(repo, key, (entry) => {
            entry.state = "cleanup-pending"
            entry.pendingCleanup = { at: now(), warning }
          })
          return { removed: false, summary: false }
        }
      }
    }
    mutateLedger(dir, repo, env, now(), (current) => {
      delete current.forks[key]
      return { result: undefined }
    })
    if (merged && input.config) {
      const compact = await maybeCompactBase(fork.baseScope, repo, input.config)
      if (compact.warning) warnings.push(compact.warning)
    }
    return { removed: true, summary }
  }

  async function sweep(dir: string, repo: string, config?: ScopesConfig): Promise<string[]> {
    const warnings: string[] = []
    const ledger = readLedger(dir, repo, env, now(), (warning) => warnings.push(warning))
    for (const key of Object.keys(ledger.forks)) {
      const fork = ledger.forks[key]
      if (!fork) continue
      if (lockIsLive(fork.lock, now())) continue
      let state
      try {
        state = await ghPrState(runner, repo, fork.pr)
      } catch {
        continue
      }
      if (fork.state === "cleanup-pending" && state.state !== "MERGED" && state.state !== "CLOSED") {
        const worktree = await removeWorktree(runner, env, dir, repo, fork.pr)
        if (worktree.ok) {
          updateFork(repo, key, (entry) => {
            delete entry.pendingCleanup
            entry.state = entry.lastVerdict ? "reviewed" : "active"
          })
        } else if (worktree.warning) {
          warnings.push(worktree.warning)
        }
        continue
      }
      if (state.state === "MERGED") {
        await finishFork({ projectDir: dir, repo, key, merged: true, title: state.title, config, warnings })
      } else if (state.state === "CLOSED") {
        await finishFork({ projectDir: dir, repo, key, merged: false, title: state.title, config, warnings })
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
    const bases = ledgers.flatMap((ledger) =>
      Object.values(ledger.bases).map((base) => ({
        scope: base.scope,
        repo: ledger.repo,
        sessionID: base.sessionID,
        ...(base.parentID ? { parentID: base.parentID } : {}),
        directory: base.directory,
        model: base.model,
        size: base.size,
        lastUsed: base.lastUsed,
        primedAt: base.primedAt,
        ...(base.compactedAt ? { compactedAt: base.compactedAt } : {}),
      })),
    )
    const forks = ledgers.flatMap((ledger) =>
      Object.values(ledger.forks).map((fork) => ({
        key: fork.key,
        repo: fork.repo,
        pr: fork.pr,
        reviewer: fork.baseScope,
        sessionID: fork.sessionID,
        head: fork.head,
        worktree: fork.worktree,
        size: fork.size,
        lastUsed: fork.lastUsed,
        state: fork.state,
        locked: lockIsLive(fork.lock, now()),
        ...(fork.lock ? { lockAt: fork.lock.at } : {}),
        ...(fork.lastVerdict ? { lastVerdict: fork.lastVerdict } : {}),
        ...(fork.lastRound ? { lastRound: fork.lastRound } : {}),
        ...(fork.pendingCleanup ? { pendingCleanup: fork.pendingCleanup } : {}),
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
        maxBaseBytes: config.settings.maxBaseBytes,
        dryRun: config.settings.dryRun || dryRunEnv(env),
      },
      bases,
      totalBaseBytes: bases.reduce((sum, base) => sum + base.size, 0),
      forks,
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
          if (Object.keys(ledger.forks).length === 0) continue
          warnings.push(...(await sweep(dir, ledger.repo, scopesRes.config)))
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

    warnings.push(...(await sweep(dir, ref.repo, config)))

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

      const existingFork = readLedger(dir, ref.repo, env, now()).forks[ref.key]
      if (
        existingFork?.sessionID &&
        existingFork.baseScope &&
        existingFork.baseScope !== reviewer &&
        existingFork.lastVerdict
      ) {
        const message = `PR ${ref.key} already has a reviewed fork on reviewer '${existingFork.baseScope}'; pick '${existingFork.baseScope}' or close it first`
        updateFork(ref.repo, ref.key, (fork) => {
          fork.state = "fork-failed"
          fork.lastRound = { state: "fork-failed", at: now(), head: data.head, error: message }
        })
        return {
          ok: false,
          roundState: "fork-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          error: message,
          warnings,
        }
      }

      const beforeFork = readLedger(dir, ref.repo, env, now()).forks[ref.key]
      if (beforeFork?.head && beforeFork.head !== data.head) {
        const removed = await removeWorktree(runner, env, dir, ref.repo, ref.number)
        if (!removed.ok && removed.warning) warnings.push(removed.warning)
      }

      let worktree: string
      try {
        worktree = await ensureWorktree(runner, env, dir, ref.repo, ref.number, data.head)
      } catch (error) {
        updateFork(ref.repo, ref.key, (fork) => {
          fork.state = "worktree-failed"
          fork.lastRound = { state: "worktree-failed", at: now(), head: data.head, error: errorMessage(error) }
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

      let baseInfo
      try {
        baseInfo = await ensureBase(reviewer, pathsRes.paths, config, ref.repo, leadSessionID)
      } catch (error) {
        updateFork(ref.repo, ref.key, (fork) => {
          fork.state = "base-failed"
          fork.lastRound = { state: "base-failed", at: now(), head: data.head, error: errorMessage(error) }
        })
        return {
          ok: false,
          roundState: "base-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          error: errorMessage(error),
          warnings,
        }
      }

      let forkInfo
      try {
        forkInfo = await ensureFork({ ref, reviewer, base: baseInfo.base, head: data.head, worktree })
      } catch (error) {
        updateFork(ref.repo, ref.key, (fork) => {
          fork.state = "fork-failed"
          fork.lastRound = { state: "fork-failed", at: now(), head: data.head, error: errorMessage(error) }
        })
        return {
          ok: false,
          roundState: "fork-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          base: { scope: reviewer, sessionID: baseInfo.base.sessionID, size: baseInfo.base.size, created: baseInfo.created },
          error: errorMessage(error),
          warnings,
        }
      }
      const forkSessionID = forkInfo.fork.sessionID!
      const base: { scope: string; sessionID: string; size: number; compacted?: boolean; created?: boolean } = {
        scope: reviewer,
        sessionID: baseInfo.base.sessionID,
        size: baseInfo.base.size,
        created: baseInfo.created,
      }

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
        const beforeContext = await sessionContext(forkSessionID)
        beforeCount = messageCount(beforeContext)
        beforeTime = newestMessageTime(beforeContext)
      } catch {
        beforeCount = 0
      }
      let receipt: { id?: string; created?: number } = {}
      try {
        receipt = await promptSession(forkSessionID, roundPrompt)
        await waitSession(forkSessionID)
      } catch (error) {
        updateFork(ref.repo, ref.key, (fork) => {
          fork.state = "prompt-failed"
          fork.lastRound = { state: "prompt-failed", at: now(), head: data.head, error: errorMessage(error) }
        })
        return {
          ok: false,
          roundState: "prompt-failed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          base,
          fork: { sessionID: forkSessionID, reused: forkInfo.reused, ...(forkInfo.via ? { via: forkInfo.via } : {}) },
          error: errorMessage(error),
          warnings,
        }
      }

      let finalContext: any
      try {
        finalContext = await sessionContext(forkSessionID)
      } catch (error) {
        updateFork(ref.repo, ref.key, (fork) => {
          fork.state = "unparsed"
          fork.lastRound = { state: "unparsed", at: now(), head: data.head, error: errorMessage(error) }
        })
        return {
          ok: false,
          roundState: "unparsed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          base,
          fork: { sessionID: forkSessionID, reused: forkInfo.reused, ...(forkInfo.via ? { via: forkInfo.via } : {}) },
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
        updateFork(ref.repo, ref.key, (fork) => {
          fork.head = data.head
          fork.worktree = worktree
          fork.lastUsed = now()
          fork.state = "unparsed"
          fork.lastRound = { state: "unparsed", at: now(), head: data.head, error: parsed.error }
        })
        return {
          ok: false,
          roundState: "unparsed",
          reviewer,
          pr: ref.key,
          head: data.head,
          link: data.url,
          outOfScope,
          base,
          fork: { sessionID: forkSessionID, reused: forkInfo.reused, ...(forkInfo.via ? { via: forkInfo.via } : {}) },
          error: parsed.error,
          ...(finalText ? { finalMessage: finalText.slice(0, 2000) } : {}),
          warnings,
        }
      }

      let currentHead: string
      try {
        currentHead = await ghPrHead(runner, ref.repo, ref.number)
      } catch (error) {
        updateFork(ref.repo, ref.key, (fork) => {
          fork.head = data.head
          fork.worktree = worktree
          fork.lastUsed = now()
          fork.state = "head-moved"
          fork.lastRound = { state: "head-moved", at: now(), head: data.head, error: `head check failed: ${errorMessage(error)}` }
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
          base,
          fork: { sessionID: forkSessionID, reused: forkInfo.reused, ...(forkInfo.via ? { via: forkInfo.via } : {}) },
          posted: false,
          error: `could not confirm PR head before posting: ${errorMessage(error)}`,
          warnings,
        }
      }
      if (currentHead !== data.head) {
        updateFork(ref.repo, ref.key, (fork) => {
          fork.head = data.head
          fork.worktree = worktree
          fork.lastUsed = now()
          fork.state = "head-moved"
          fork.lastRound = {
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
          base,
          fork: { sessionID: forkSessionID, reused: forkInfo.reused, ...(forkInfo.via ? { via: forkInfo.via } : {}) },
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
          const fork = ledger.forks[ref.key]
          if (fork) {
            fork.head = data.head
            fork.worktree = worktree
            fork.lastUsed = now()
            fork.state = "post-failed"
            fork.lastRound = { state: "post-failed", at: now(), head: data.head, error: postError }
          }
          return { result: undefined }
        })
        const compact = await maybeCompactBase(reviewer, ref.repo, config)
        if (compact.compacted) base.compacted = true
        base.size = compact.size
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
          base,
          fork: { sessionID: forkSessionID, reused: forkInfo.reused, ...(forkInfo.via ? { via: forkInfo.via } : {}) },
          posted: false,
          dryRun: false,
          argv,
          error: `posting verdict failed: ${postError}`,
          warnings,
        }
      }

      const size = await sessionSize(forkSessionID)
      mutateLedger(dir, ref.repo, env, now(), (ledger) => {
        ledger.verdicts.push(verdictRecord)
        const fork = ledger.forks[ref.key]
        if (fork) {
          fork.head = data.head
          fork.worktree = worktree
          fork.size = size
          fork.lastUsed = now()
          fork.state = "reviewed"
          fork.lastVerdict = {
            event,
            verification: parsed.value.verification,
            head: data.head,
            at: now(),
            posted,
            dryRun,
            link: data.url,
          }
          fork.lastRound = { state: "reviewed", at: now(), head: data.head }
        }
        return { result: undefined }
      })
      const compact = await maybeCompactBase(reviewer, ref.repo, config)
      if (compact.compacted) base.compacted = true
      base.size = compact.size
      if (compact.warning) warnings.push(compact.warning)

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
        base,
        fork: { sessionID: forkSessionID, reused: forkInfo.reused, ...(forkInfo.via ? { via: forkInfo.via } : {}) },
        argv,
        ...(warnings.length ? { warnings } : {}),
      }
    } catch (error) {
      const message = errorMessage(error)
      try {
        updateFork(ref.repo, ref.key, (fork) => {
          fork.state = "error"
          fork.lastRound = { state: "error", at: now(), head: data?.head, error: message }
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

  async function retire(input: any): Promise<{
    ok: boolean
    name?: string
    retired?: boolean
    removedSession?: boolean
    removedBases?: number
    forksReset?: number
    warnings?: string[]
    note?: string
    error?: string
  }> {
    const rawName = typeof input?.name === "string" ? input.name.trim() : input?.name
    if (typeof rawName !== "string" || !rawName) return { ok: false, error: "name is required" }
    if (rawName !== GENERAL) {
      const invalid = validateScopeName(rawName)
      if (invalid) return { ok: false, error: invalid }
    }
    const dir = projectDir()
    const warnings: string[] = []
    const ledgers = readProjectLedgers(dir, env, now(), (warning) => warnings.push(warning))
    const activeKeys: string[] = []
    for (const ledger of ledgers) {
      for (const fork of Object.values(ledger.forks)) {
        if (fork.baseScope === rawName && lockIsLive(fork.lock, now())) activeKeys.push(fork.key)
      }
    }
    if (activeKeys.length) {
      return {
        ok: false,
        name: rawName,
        retired: false,
        ...(warnings.length ? { warnings } : {}),
        error: `a review round is running for ${activeKeys.join(", ")}; retire after it finishes`,
      }
    }
    const errors: string[] = []
    let removedBases = 0
    let removedSessions = 0
    let forksReset = 0
    for (const ledger of ledgers) {
      const base = ledger.bases[rawName]
      if (!base) continue
      let removedSession = false
      try {
        await removeSession(base.sessionID)
        removedSession = true
      } catch (error) {
        if (!isSessionNotFound(error)) {
          errors.push(`could not remove base session ${base.sessionID} in ${ledger.repo}: ${errorMessage(error)}`)
          continue
        }
      }
      if (removedSession) removedSessions++
      mutateLedger(dir, ledger.repo, env, now(), (current) => {
        delete current.bases[rawName]
        return { result: undefined }
      })
      removedBases++
      const refreshed = readLedger(dir, ledger.repo, env, now(), (warning) => warnings.push(warning))
      for (const fork of Object.values(refreshed.forks)) {
        if (!fork.sessionID) continue
        const lookup = await lookupSession(fork.sessionID)
        if (lookup.kind === "found") continue
        if (lookup.kind === "error") {
          warnings.push(`could not verify fork session ${fork.sessionID} after retiring base: ${lookup.error}`)
          continue
        }
        updateFork(ledger.repo, fork.key, (entry) => {
          delete entry.sessionID
          delete entry.lock
          entry.state = "active"
          entry.lastUsed = now()
          entry.updatedAt = now()
        })
        forksReset++
      }
    }
    if (errors.length) {
      return {
        ok: false,
        name: rawName,
        retired: removedBases > 0,
        removedSession: removedSessions > 0,
        removedBases,
        forksReset,
        ...(warnings.length ? { warnings } : {}),
        error: errors.join("; "),
      }
    }
    return {
      ok: true,
      name: rawName,
      retired: removedBases > 0,
      removedSession: removedSessions > 0,
      removedBases,
      forksReset,
      ...(warnings.length ? { warnings } : {}),
      ...(removedBases === 0 ? { note: "no base session in the ledger" } : {}),
    }
  }

  async function close(input: any): Promise<{
    ok: boolean
    pr?: string
    closed?: boolean
    merged?: boolean
    summary?: boolean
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
    const fork = ledger.forks[ref.key]
    if (!fork) return { ok: true, pr: ref.key, closed: false, note: "no fork in the ledger" }
    if (lockIsLive(fork.lock, now())) {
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
    const scopesRes = readScopes(dir)
    const config = scopesRes.ok ? scopesRes.config : undefined
    const result = await finishFork({
      projectDir: dir,
      repo: ref.repo,
      key: ref.key,
      merged: state.state === "MERGED",
      title: state.title,
      config,
      warnings,
    })
    return {
      ok: true,
      pr: ref.key,
      closed: result.removed,
      merged: state.state === "MERGED",
      summary: result.summary,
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
    retire,
    close,
  }
}

export type Checker = ReturnType<typeof createChecker>
