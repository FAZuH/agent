/**
 * Local checker ledger: bases per scope, forks per PR, unmatched paths,
 * post/verdict records and the one-round-per-PR lock. Not committed. One JSON
 * file per project/repo under $XDG_STATE_HOME/opencode/checker, written
 * atomically with mode 0600.
 */
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"

export const ROUND_LOCK_STALE_MS = 2 * 60 * 60 * 1000
export const LEDGER_LOCK_STALE_MS = 30_000
const LEDGER_LOCK_WAIT_MS = 10_000
const sleepCell = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms: number): void {
  Atomics.wait(sleepCell, 0, 0, ms)
}

export interface ModelRef {
  providerID: string
  id: string
  variant?: string
}

export interface LockInfo {
  token: string
  at: number
}

export interface BaseEntry {
  scope: string
  sessionID: string
  parentID?: string
  directory: string
  agent: string
  model?: ModelRef
  scopeSignature: string
  size: number
  lastUsed: number
  primedAt: number
  compactedAt?: number
  updatedAt?: number
}

export type ForkState =
  | "active"
  | "in-progress"
  | "reviewed"
  | "head-moved"
  | "unparsed"
  | "post-failed"
  | "prompt-failed"
  | "worktree-failed"
  | "fork-failed"
  | "base-failed"
  | "cleanup-pending"
  | "error"

export interface VerdictRecord {
  repo: string
  pr: number
  head: string
  event: string
  verification?: string
  mode: "posted" | "dry-run"
  posted: boolean
  dryRun: boolean
  argv: string[]
  body: string
  bodyFile?: string
  link?: string
  at: number
  error?: string
}

export interface ForkEntry {
  key: string
  repo: string
  pr: number
  baseScope: string
  sessionID?: string
  head?: string
  worktree?: string
  size: number
  lastUsed: number
  state: ForkState
  lock?: LockInfo
  lastVerdict?: {
    event: string
    verification: string
    head: string
    at: number
    posted: boolean
    dryRun: boolean
    link?: string
  }
  lastRound?: {
    state: ForkState
    at: number
    head?: string
    error?: string
  }
  pendingCleanup?: {
    at: number
    warning?: string
  }
  createdAt: number
  updatedAt: number
}

export interface UnmatchedEntry {
  path: string
  repo: string
  pr: number
  at: number
  count: number
}

export interface Ledger {
  version: 1
  repo: string
  projectDir: string
  bases: Record<string, BaseEntry>
  forks: Record<string, ForkEntry>
  unmatched: Record<string, UnmatchedEntry>
  verdicts: VerdictRecord[]
  updatedAt: number
}

export function checkerStateDir(env: Record<string, string | undefined> = process.env): string {
  if (env.OPENCODE_CHECKER_STATE_HOME) return env.OPENCODE_CHECKER_STATE_HOME
  const state = env.XDG_STATE_HOME ?? join(env.HOME ?? homedir(), ".local", "state")
  return join(state, "opencode", "checker")
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, "__").replace(/^_+|_+$/g, "") || "x"
}

export function projectKey(projectDir: string): string {
  return createHash("sha256").update(resolve(projectDir)).digest("hex").slice(0, 12)
}

export function repoKey(repo: string): string {
  return safeSegment(repo)
}

export function ledgerFile(projectDir: string, repo: string, env: Record<string, string | undefined> = process.env): string {
  return join(checkerStateDir(env), "ledgers", `${projectKey(projectDir)}-${repoKey(repo)}.json`)
}

export function lockFile(projectDir: string, repo: string, pr: number, env: Record<string, string | undefined> = process.env): string {
  return join(checkerStateDir(env), "locks", `${projectKey(projectDir)}-${repoKey(repo)}-${pr}.lock`)
}

export function dryRunBodyFile(
  projectDir: string,
  repo: string,
  pr: number,
  head: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return join(
    checkerStateDir(env),
    "dry-run",
    `${projectKey(projectDir)}-${repoKey(repo)}-${pr}-${head.slice(0, 12)}.md`,
  )
}

export function tempBodyFile(
  projectDir: string,
  repo: string,
  pr: number,
  token: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return join(checkerStateDir(env), "tmp", `${projectKey(projectDir)}-${repoKey(repo)}-${pr}-${safeSegment(token)}.md`)
}

export function emptyLedger(projectDir: string, repo: string, now: number): Ledger {
  return {
    version: 1,
    repo,
    projectDir: resolve(projectDir),
    bases: {},
    forks: {},
    unmatched: {},
    verdicts: [],
    updatedAt: now,
  }
}

function normalizeLedger(parsed: any, projectDir: string, repo: string, now: number): Ledger {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyLedger(projectDir, repo, now)
  return {
    version: 1,
    repo: typeof parsed.repo === "string" ? parsed.repo : repo,
    projectDir: typeof parsed.projectDir === "string" ? parsed.projectDir : resolve(projectDir),
    bases: parsed.bases && typeof parsed.bases === "object" && !Array.isArray(parsed.bases) ? parsed.bases : {},
    forks: parsed.forks && typeof parsed.forks === "object" && !Array.isArray(parsed.forks) ? parsed.forks : {},
    unmatched:
      parsed.unmatched && typeof parsed.unmatched === "object" && !Array.isArray(parsed.unmatched)
        ? parsed.unmatched
        : {},
    verdicts: Array.isArray(parsed.verdicts) ? parsed.verdicts.slice(-200) : [],
    updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : now,
  }
}

function nextCorruptBackupPath(file: string, now: number): string {
  const base = `${file}.corrupt-${now}`
  let candidate = base
  for (let suffix = 1; existsSync(candidate); suffix++) candidate = `${base}-${suffix}`
  return candidate
}

function moveCorruptLedgerAside(file: string, now: number): string | undefined {
  const candidate = nextCorruptBackupPath(file, now)
  try {
    renameSync(file, candidate)
    return candidate
  } catch {
    return undefined
  }
}

function backupCorruptLedger(file: string, raw: string, now: number): string | undefined {
  const moved = moveCorruptLedgerAside(file, now)
  if (moved) return moved
  const candidate = nextCorruptBackupPath(file, now)
  try {
    writeFileSync(candidate, raw, { encoding: "utf8", mode: 0o600 })
    return candidate
  } catch {
    return undefined
  }
}

export function readLedger(
  projectDir: string,
  repo: string,
  env: Record<string, string | undefined> = process.env,
  now: number = Date.now(),
  onWarning?: (message: string) => void,
): Ledger {
  const warn = onWarning ?? ((message: string) => console.warn(message))
  const file = ledgerFile(projectDir, repo, env)
  let raw: string
  try {
    raw = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return emptyLedger(projectDir, repo, now)
    const message = error instanceof Error ? error.message : String(error)
    const moved = moveCorruptLedgerAside(file, now)
    warn(
      moved
        ? `checker ledger ${file} could not be read (${message}); moved to ${moved}; starting empty`
        : `checker ledger ${file} could not be read (${message}); starting empty`,
    )
    return emptyLedger(projectDir, repo, now)
  }
  try {
    const parsed = JSON.parse(raw)
    return normalizeLedger(parsed, projectDir, repo, now)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const backup = backupCorruptLedger(file, raw, now)
    warn(
      backup
        ? `checker ledger ${file} was corrupt (${message}); preserved at ${backup}; starting empty`
        : `checker ledger ${file} was corrupt (${message}); could not preserve it; starting empty`,
    )
    return emptyLedger(projectDir, repo, now)
  }
}

/** Every ledger file this project has, for listings that do not know a repo up front. */
export function readProjectLedgers(
  projectDir: string,
  env: Record<string, string | undefined> = process.env,
  now: number = Date.now(),
  onWarning?: (message: string) => void,
): Ledger[] {
  const warn = onWarning ?? ((message: string) => console.warn(message))
  const dir = join(checkerStateDir(env), "ledgers")
  const prefix = `${projectKey(projectDir)}-`
  let files: string[]
  try {
    files = readdirSync(dir)
  } catch {
    return []
  }
  const ledgers: Ledger[] = []
  for (const file of files.sort()) {
    if (!file.startsWith(prefix) || !file.endsWith(".json")) continue
    const path = join(dir, file)
    let raw: string
    try {
      raw = readFileSync(path, "utf8")
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const moved = moveCorruptLedgerAside(path, now)
      warn(
        moved
          ? `checker ledger ${path} could not be read (${message}); moved to ${moved}; skipped`
          : `checker ledger ${path} could not be read (${message}); skipped`,
      )
      continue
    }
    try {
      const parsed = JSON.parse(raw)
      const repo = typeof parsed?.repo === "string" ? parsed.repo : file.slice(prefix.length, -".json".length)
      const ledger = normalizeLedger(parsed, projectDir, repo, now)
      if (
        Object.keys(ledger.bases).length ||
        Object.keys(ledger.forks).length ||
        Object.keys(ledger.unmatched).length ||
        ledger.verdicts.length
      ) {
        ledgers.push(ledger)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const backup = backupCorruptLedger(path, raw, now)
      warn(
        backup
          ? `checker ledger ${path} was corrupt (${message}); preserved at ${backup}; skipped`
          : `checker ledger ${path} was corrupt (${message}); could not preserve it; skipped`,
      )
    }
  }
  return ledgers
}

function writeLedgerFile(
  projectDir: string,
  repo: string,
  ledger: Ledger,
  env: Record<string, string | undefined>,
  now: number,
): void {
  const file = ledgerFile(projectDir, repo, env)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const next: Ledger = { ...ledger, updatedAt: now, verdicts: ledger.verdicts.slice(-200) }
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  try {
    chmodSync(temp, 0o600)
  } catch {}
  renameSync(temp, file)
}

export function ledgerLockDir(
  projectDir: string,
  repo: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return join(checkerStateDir(env), "ledger-locks", `${projectKey(projectDir)}-${repoKey(repo)}.lock`)
}

interface LockOwner {
  token?: string
  at?: number
}

function readLockOwner(lockDir: string): LockOwner {
  try {
    const parsed = JSON.parse(readFileSync(join(lockDir, "owner.json"), "utf8"))
    return {
      ...(typeof parsed?.token === "string" ? { token: parsed.token } : {}),
      ...(typeof parsed?.at === "number" ? { at: parsed.at } : {}),
    }
  } catch {
    return {}
  }
}

function lockDirStale(lockDir: string, now: number, staleMs: number): boolean {
  const owner = readLockOwner(lockDir)
  if (typeof owner.at === "number") return now - owner.at > staleMs
  try {
    return Date.now() - statSync(lockDir).mtimeMs > staleMs
  } catch {
    return false
  }
}

/**
 * Remove a stale lock directory under a takeover guard so two waiters cannot
 * both decide it is stale and remove a freshly recreated lock.
 */
function takeoverStaleLockDir(lockDir: string, now: number, staleMs: number): boolean {
  const guard = `${lockDir}.takeover`
  try {
    mkdirSync(guard, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error
    try {
      if (Date.now() - statSync(guard).mtimeMs > staleMs) rmSync(guard, { recursive: true, force: true })
    } catch {}
    return false
  }
  try {
    if (!lockDirStale(lockDir, now, staleMs)) return false
    rmSync(lockDir, { recursive: true, force: true })
    return true
  } finally {
    try {
      rmSync(guard, { recursive: true, force: true })
    } catch {}
  }
}

function withLedgerLock<T>(
  projectDir: string,
  repo: string,
  env: Record<string, string | undefined>,
  now: number,
  fn: () => T,
): T {
  const lockDir = ledgerLockDir(projectDir, repo, env)
  mkdirSync(dirname(lockDir), { recursive: true, mode: 0o700 })
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const deadline = Date.now() + LEDGER_LOCK_WAIT_MS
  let acquired = false
  while (!acquired) {
    try {
      mkdirSync(lockDir, { mode: 0o700 })
      acquired = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error
      if (lockDirStale(lockDir, now, LEDGER_LOCK_STALE_MS)) {
        if (takeoverStaleLockDir(lockDir, now, LEDGER_LOCK_STALE_MS)) continue
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for the ledger lock for ${repo}`)
      sleepSync(2)
    }
  }
  try {
    writeFileSync(join(lockDir, "owner.json"), JSON.stringify({ token, at: now }), { encoding: "utf8", mode: 0o600 })
    return fn()
  } finally {
    const owner = readLockOwner(lockDir)
    if (owner.token === undefined || owner.token === token) {
      try {
        rmSync(lockDir, { recursive: true, force: true })
      } catch {}
    }
  }
}

export function writeLedger(
  projectDir: string,
  repo: string,
  ledger: Ledger,
  env: Record<string, string | undefined> = process.env,
  now: number = Date.now(),
): void {
  withLedgerLock(projectDir, repo, env, now, () => writeLedgerFile(projectDir, repo, ledger, env, now))
}

export function mutateLedger<T>(
  projectDir: string,
  repo: string,
  env: Record<string, string | undefined>,
  now: number,
  fn: (ledger: Ledger) => { result: T; write?: boolean },
): T {
  return withLedgerLock(projectDir, repo, env, now, () => {
    const ledger = readLedger(projectDir, repo, env, now)
    const { result, write = true } = fn(ledger)
    if (write) writeLedgerFile(projectDir, repo, ledger, env, now)
    return result
  })
}

export interface AcquireInput {
  projectDir: string
  repo: string
  pr: number
  key: string
  reviewer: string
  env: Record<string, string | undefined>
  now: number
  token: string
}

export type AcquireResult =
  | { ok: true; ledger: Ledger }
  | { ok: false; error: string; holder?: LockInfo }

function readRoundLockFile(file: string): LockInfo | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    if (typeof parsed?.token === "string" && typeof parsed?.at === "number") return { token: parsed.token, at: parsed.at }
  } catch {}
  return undefined
}

function takeoverStaleRoundLock(file: string, now: number): boolean {
  const guard = `${file}.takeover`
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  try {
    mkdirSync(guard, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error
    try {
      if (Date.now() - statSync(guard).mtimeMs > ROUND_LOCK_STALE_MS) rmSync(guard, { recursive: true, force: true })
    } catch {}
    return false
  }
  try {
    let current = readRoundLockFile(file)
    if (!current) {
      try {
        const stat = statSync(file)
        if (Date.now() - stat.mtimeMs > ROUND_LOCK_STALE_MS) current = { token: "unknown", at: now - ROUND_LOCK_STALE_MS - 1 }
      } catch {
        return true
      }
    }
    if (!current || now - current.at <= ROUND_LOCK_STALE_MS) return false
    rmSync(file, { force: true })
    return true
  } finally {
    try {
      rmSync(guard, { recursive: true, force: true })
    } catch {}
  }
}

function removeRoundLockFile(file: string, token: string): void {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    if (parsed?.token === token) rmSync(file, { force: true })
  } catch {}
}

/** Take the per-PR round lock before mutating state; a live holder blocks the round. */
export function acquireRoundLock(input: AcquireInput): AcquireResult {
  const { projectDir, repo, pr, key, reviewer, env, now, token } = input
  const file = lockFile(projectDir, repo, pr, env)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })

  let acquired = false
  for (let attempt = 0; attempt < 50 && !acquired; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ token, at: now }), { encoding: "utf8", mode: 0o600, flag: "wx" })
      acquired = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error
      const current = readRoundLockFile(file)
      const stale = current
        ? now - current.at > ROUND_LOCK_STALE_MS
        : (() => {
            try {
              return Date.now() - statSync(file).mtimeMs > ROUND_LOCK_STALE_MS
            } catch {
              return true
            }
          })()
      if (stale) {
        if (takeoverStaleRoundLock(file, now)) continue
        sleepSync(2)
        continue
      }
      const holder = current ?? { token: "unknown", at: 0 }
      return {
        ok: false,
        error: `a review round is already running for ${repo}#${pr} (lock held since ${new Date(holder.at).toISOString()})`,
        holder,
      }
    }
  }
  if (!acquired) return { ok: false, error: `could not acquire the review round lock for ${repo}#${pr}` }

  try {
    const ledger = mutateLedger(projectDir, repo, env, now, (current) => {
      const existing = current.forks[key]
      const fork: ForkEntry = existing ?? {
        key,
        repo,
        pr,
        baseScope: reviewer,
        size: 0,
        lastUsed: now,
        state: "in-progress",
        createdAt: now,
        updatedAt: now,
      }
      fork.key = key
      fork.repo = repo
      fork.pr = pr
      if (!existing || !existing.sessionID) fork.baseScope = reviewer
      fork.lock = { token, at: now }
      fork.state = "in-progress"
      delete fork.pendingCleanup
      fork.updatedAt = now
      current.forks[key] = fork
      return { result: current }
    })
    return { ok: true, ledger }
  } catch (error) {
    removeRoundLockFile(file, token)
    throw error
  }
}

export function releaseRoundLock(input: {
  projectDir: string
  repo: string
  pr: number
  key: string
  env: Record<string, string | undefined>
  now: number
  token: string
}): void {
  const { projectDir, repo, pr, key, env, now, token } = input
  const file = lockFile(projectDir, repo, pr, env)
  removeRoundLockFile(file, token)
  mutateLedger(projectDir, repo, env, now, (ledger) => {
    const fork = ledger.forks[key]
    if (!fork || fork.lock?.token !== token) return { result: undefined, write: false }
    delete fork.lock
    fork.updatedAt = now
    return { result: undefined }
  })
}

export function lockIsLive(lock: LockInfo | undefined, now: number): boolean {
  return Boolean(lock && now - lock.at <= ROUND_LOCK_STALE_MS)
}

export function recordUnmatched(
  projectDir: string,
  repo: string,
  pr: number,
  paths: readonly string[],
  env: Record<string, string | undefined>,
  now: number,
): void {
  if (paths.length === 0) return
  mutateLedger(projectDir, repo, env, now, (ledger) => {
    for (const path of paths) {
      const previous = ledger.unmatched[path]
      ledger.unmatched[path] = {
        path,
        repo,
        pr,
        at: now,
        count: previous ? previous.count + 1 : 1,
      }
    }
    const entries = Object.entries(ledger.unmatched)
    if (entries.length > 500) {
      entries.sort((a, b) => b[1].at - a[1].at)
      ledger.unmatched = Object.fromEntries(entries.slice(0, 500))
    }
    return { result: undefined }
  })
}
