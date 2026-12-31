import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  acquireRoundLock,
  checkerStateDir,
  emptyLedger,
  ledgerFile,
  lockFile,
  lockIsLive,
  mutateLedger,
  projectKey,
  readLedger,
  readProjectLedgers,
  recordUnmatched,
  releaseRoundLock,
  ROUND_LOCK_STALE_MS,
  writeLedger,
} from "./ledger.ts"

const ledgerModulePath = fileURLToPath(new URL("./ledger.ts", import.meta.url))

async function runChild(script: string, extraEnv: Record<string, string>) {
  const child = Bun.spawn([process.execPath, "-e", script], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...extraEnv },
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { code, stdout, stderr }
}

function tempProject() {
  const root = mkdtempSync(join(tmpdir(), "checker-ledger-"))
  const projectDir = join(root, "project")
  const env = {
    HOME: join(root, "home"),
    XDG_STATE_HOME: join(root, "xdg"),
    OPENCODE_CHECKER_STATE_HOME: join(root, "state"),
  }
  return {
    root,
    projectDir,
    env,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

const lockInput = (env: any, projectDir: string, now: number, token: string) => ({
  projectDir,
  repo: "owner/repo",
  pr: 7,
  key: "owner/repo#7",
  reviewer: "docs",
  env,
  now,
  token,
})

describe("ledger files", () => {
  test("state dir honours the override, else XDG state", () => {
    expect(checkerStateDir({ OPENCODE_CHECKER_STATE_HOME: "/custom/state" })).toBe("/custom/state")
    expect(checkerStateDir({ XDG_STATE_HOME: "/xdg", HOME: "/home/u" })).toBe("/xdg/opencode/checker")
    expect(checkerStateDir({ HOME: "/home/u" })).toBe("/home/u/.local/state/opencode/checker")
  })

  test("ledger path is keyed by project and repo", () => {
    const env = { XDG_STATE_HOME: "/state", HOME: "/home" }
    const a = ledgerFile("/projects/a", "owner/repo", env)
    const b = ledgerFile("/projects/b", "owner/repo", env)
    const c = ledgerFile("/projects/a", "owner/other", env)
    expect(a).not.toBe(b)
    expect(a).not.toBe(c)
    expect(a).toContain(projectKey("/projects/a"))
    expect(a).toContain("owner__repo.json")
  })

  test("missing or corrupt ledger reads as empty; written ledger round-trips with mode 0600", () => {
    const { projectDir, env, cleanup } = tempProject()
    try {
      const empty = readLedger(projectDir, "owner/repo", env, 1000)
      expect(empty).toEqual(emptyLedger(projectDir, "owner/repo", 1000))

      const ledger = emptyLedger(projectDir, "owner/repo", 1000)
      ledger.reviews["owner/repo#1"] = {
        key: "owner/repo#1",
        repo: "owner/repo",
        pr: 1,
        reviewer: "docs",
        sessionID: "ses_reviewer",
        head: "a".repeat(40),
        size: 10,
        lastUsed: 1000,
        state: "reviewed",
        createdAt: 900,
        updatedAt: 1000,
      }
      writeLedger(projectDir, "owner/repo", ledger, env, 1000)
      const file = ledgerFile(projectDir, "owner/repo", env)
      expect(statSync(file).mode & 0o777).toBe(0o600)
      const read = readLedger(projectDir, "owner/repo", env, 1000)
      expect(read.reviews["owner/repo#1"]!.sessionID).toBe("ses_reviewer")
      expect(read.reviews["owner/repo#1"]!.head).toBe("a".repeat(40))

      const warnings: string[] = []
      writeFileSync(file, "{broken")
      expect(readLedger(projectDir, "owner/repo", env, 1000, (warning) => warnings.push(warning)).reviews).toEqual({})
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain("was corrupt")
      expect(warnings[0]).toContain("preserved at")
      const backup = warnings[0]!.match(/preserved at (.+); starting empty/)![1]!
      expect(readFileSync(backup, "utf8")).toBe("{broken")
      expect(readProjectLedgers(projectDir, env, 1000)).toEqual([])
      expect(readLedger(projectDir, "owner/repo", env, 1000, (warning) => warnings.push(warning)).reviews).toEqual({})
      expect(warnings).toHaveLength(1)

      mutateLedger(projectDir, "owner/repo", env, 1000, (ledger) => {
        ledger.unmatched["src/a.ts"] = { path: "src/a.ts", repo: "owner/repo", pr: 1, at: 1000, count: 1 }
        return { result: undefined }
      })
      expect(readFileSync(backup, "utf8")).toBe("{broken")
      expect(readLedger(projectDir, "owner/repo", env, 1000).unmatched["src/a.ts"]!.count).toBe(1)
    } finally {
      cleanup()
    }
  })

  test("an unreadable ledger path is moved aside and warned instead of overwritten", () => {
    const { projectDir, env, cleanup } = tempProject()
    try {
      const file = ledgerFile(projectDir, "owner/repo", env)
      mkdirSync(file, { recursive: true })
      writeFileSync(join(file, "sentinel"), "keep")
      const warnings: string[] = []
      const ledger = readLedger(projectDir, "owner/repo", env, 1000, (warning) => warnings.push(warning))
      expect(ledger.reviews).toEqual({})
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain("could not be read")
      expect(warnings[0]).toContain("moved to")
      const moved = warnings[0]!.match(/moved to (.+); starting empty/)![1]!
      expect(readFileSync(join(moved, "sentinel"), "utf8")).toBe("keep")
      expect(readLedger(projectDir, "owner/repo", env, 1000, (warning) => warnings.push(warning)).reviews).toEqual({})
      expect(warnings).toHaveLength(1)
    } finally {
      cleanup()
    }
  })

  test("readProjectLedgers lists this project's ledgers only", () => {
    const { projectDir, env, cleanup } = tempProject()
    try {
      const repoA = emptyLedger(projectDir, "owner/a", 1)
      repoA.reviews["owner/a#1"] = {
        key: "owner/a#1",
        repo: "owner/a",
        pr: 1,
        reviewer: "x",
        sessionID: "ses_a",
        size: 1,
        lastUsed: 1,
        state: "reviewed",
        createdAt: 1,
        updatedAt: 1,
      }
      writeLedger(projectDir, "owner/a", repoA, env, 1)
      const repoB = emptyLedger("/another/project", "owner/b", 1)
      repoB.reviews["owner/b#2"] = {
        ...repoA.reviews["owner/a#1"]!,
        key: "owner/b#2",
        repo: "owner/b",
        pr: 2,
        reviewer: "y",
        sessionID: "ses_b",
      }
      writeLedger("/another/project", "owner/b", repoB, env, 1)
      const ledgers = readProjectLedgers(projectDir, env, 1)
      expect(ledgers.map((ledger) => ledger.repo)).toEqual(["owner/a"])
    } finally {
      cleanup()
    }
  })
})

describe("round lock", () => {
  test("acquire records the lock in the ledger and creates the lock file; a second acquire is refused", () => {
    const { projectDir, env, cleanup } = tempProject()
    try {
      const first = acquireRoundLock(lockInput(env, projectDir, 1000, "token-a"))
      expect(first.ok).toBe(true)
      const ledger = readLedger(projectDir, "owner/repo", env, 1000)
      expect(ledger.reviews["owner/repo#7"]!.lock).toEqual({ token: "token-a", at: 1000 })
      expect(ledger.reviews["owner/repo#7"]!.state).toBe("in-progress")
      expect(lockIsLive(ledger.reviews["owner/repo#7"]!.lock, 1001)).toBe(true)
      expect(lockIsLive(ledger.reviews["owner/repo#7"]!.lock, 1000 + ROUND_LOCK_STALE_MS + 1)).toBe(false)

      const second = acquireRoundLock(lockInput(env, projectDir, 1001, "token-b"))
      expect(second.ok).toBe(false)
      if (!second.ok) {
        expect(second.error).toContain("already running")
        expect(second.holder?.token).toBe("token-a")
      }
      expect(readLedger(projectDir, "owner/repo", env, 1001).reviews["owner/repo#7"]!.lock?.token).toBe("token-a")
    } finally {
      cleanup()
    }
  })

  test("release clears both the lock file and ledger lock only for the matching token", () => {
    const { projectDir, env, cleanup } = tempProject()
    try {
      acquireRoundLock(lockInput(env, projectDir, 1000, "token-a"))
      const wrong = releaseRoundLock({
        projectDir,
        repo: "owner/repo",
        pr: 7,
        key: "owner/repo#7",
        env,
        now: 1001,
        token: "token-other",
      })
      expect(wrong).toBeUndefined()
      expect(readLedger(projectDir, "owner/repo", env, 1001).reviews["owner/repo#7"]!.lock?.token).toBe("token-a")
      releaseRoundLock({
        projectDir,
        repo: "owner/repo",
        pr: 7,
        key: "owner/repo#7",
        env,
        now: 1002,
        token: "token-a",
      })
      expect(readLedger(projectDir, "owner/repo", env, 1002).reviews["owner/repo#7"]!.lock).toBeUndefined()
      expect(acquireRoundLock(lockInput(env, projectDir, 1003, "token-b")).ok).toBe(true)
    } finally {
      cleanup()
    }
  })

  test("a stale lock file and ledger lock are replaced", () => {
    const { projectDir, env, cleanup } = tempProject()
    try {
      const file = lockFile(projectDir, "owner/repo", 7, env)
      const ledger = emptyLedger(projectDir, "owner/repo", 1000)
      ledger.reviews["owner/repo#7"] = {
        key: "owner/repo#7",
        repo: "owner/repo",
        pr: 7,
        reviewer: "docs",
        size: 0,
        lastUsed: 1000,
        state: "in-progress",
        lock: { token: "old", at: 1000 },
        createdAt: 1000,
        updatedAt: 1000,
      }
      writeLedger(projectDir, "owner/repo", ledger, env, 1000)
      mkdirSync(join(file, ".."), { recursive: true })
      writeFileSync(file, JSON.stringify({ token: "old", at: 1000 }))
      const now = 1000 + ROUND_LOCK_STALE_MS + 1
      const acquired = acquireRoundLock(lockInput(env, projectDir, now, "fresh"))
      expect(acquired.ok).toBe(true)
      expect(readLedger(projectDir, "owner/repo", env, now).reviews["owner/repo#7"]!.lock).toEqual({ token: "fresh", at: now })
      expect(readFileSync(file, "utf8")).toContain("fresh")
    } finally {
      cleanup()
    }
  })

  test("lock file mode is 0600", () => {
    const { projectDir, env, cleanup } = tempProject()
    try {
      acquireRoundLock(lockInput(env, projectDir, 1000, "token-a"))
      expect(statSync(lockFile(projectDir, "owner/repo", 7, env)).mode & 0o777).toBe(0o600)
    } finally {
      cleanup()
    }
  })
})

describe("ledger concurrency", () => {
  test(
    "concurrent processes mutating one ledger lose no updates",
    async () => {
      const { projectDir, env, cleanup } = tempProject()
      try {
        const stateDir = env.OPENCODE_CHECKER_STATE_HOME
        const script = `
          import { mutateLedger } from ${JSON.stringify(ledgerModulePath)}
          const projectDir = process.env.CHECKER_TEST_PROJECT
          const stateDir = process.env.CHECKER_TEST_STATE
          const child = Number(process.env.CHECKER_TEST_CHILD)
          const env = { OPENCODE_CHECKER_STATE_HOME: stateDir }
          for (let i = 0; i < 10; i++) {
            const key = "owner/repo#" + (child * 100 + i)
            mutateLedger(projectDir, "owner/repo", env, Date.now(), (ledger) => {
              ledger.reviews[key] = {
                key,
                repo: "owner/repo",
                pr: child * 100 + i,
                reviewer: "docs",
                size: 0,
                lastUsed: Date.now(),
                state: "reviewed",
                createdAt: Date.now(),
                updatedAt: Date.now(),
              }
              return { result: null }
            })
          }
        `
        const runs = await Promise.all(
          Array.from({ length: 6 }, (_, child) =>
            runChild(script, {
              CHECKER_TEST_PROJECT: projectDir,
              CHECKER_TEST_STATE: stateDir,
              CHECKER_TEST_CHILD: String(child),
            }),
          ),
        )
        for (const run of runs) {
          expect(run.code).toBe(0)
          expect(run.stderr).toBe("")
        }
        const ledger = readLedger(projectDir, "owner/repo", env, Date.now())
        expect(Object.keys(ledger.reviews)).toHaveLength(60)
      } finally {
        cleanup()
      }
    },
    20000,
  )

  test(
    "concurrent waiters take over a stale round lock exactly once",
    async () => {
      const { projectDir, env, cleanup } = tempProject()
      try {
        const file = lockFile(projectDir, "owner/repo", 7, env)
        mkdirSync(join(file, ".."), { recursive: true })
        const staleAt = 1000
        const now = staleAt + ROUND_LOCK_STALE_MS + 1000
        writeFileSync(file, JSON.stringify({ token: "old", at: staleAt }))
        const script = `
          import { acquireRoundLock } from ${JSON.stringify(ledgerModulePath)}
          const result = acquireRoundLock({
            projectDir: process.env.CHECKER_TEST_PROJECT,
            repo: "owner/repo",
            pr: 7,
            key: "owner/repo#7",
            reviewer: "docs",
            env: { OPENCODE_CHECKER_STATE_HOME: process.env.CHECKER_TEST_STATE },
            now: Number(process.env.CHECKER_TEST_NOW),
            token: process.env.CHECKER_TEST_TOKEN,
          })
          console.log(JSON.stringify({ ok: result.ok }))
        `
        const runs = await Promise.all(
          Array.from({ length: 4 }, (_, index) =>
            runChild(script, {
              CHECKER_TEST_PROJECT: projectDir,
              CHECKER_TEST_STATE: env.OPENCODE_CHECKER_STATE_HOME,
              CHECKER_TEST_NOW: String(now),
              CHECKER_TEST_TOKEN: `token-${index}`,
            }),
          ),
        )
        for (const run of runs) {
          expect(run.code).toBe(0)
          expect(run.stderr).toBe("")
        }
        const results = runs.map((run) => JSON.parse(run.stdout.trim()).ok as boolean)
        expect(results.filter(Boolean)).toHaveLength(1)
        const ledger = readLedger(projectDir, "owner/repo", env, now)
        expect(ledger.reviews["owner/repo#7"]!.lock?.at).toBe(now)
        expect(ledger.reviews["owner/repo#7"]!.lock?.token).not.toBe("old")
        expect(readFileSync(file, "utf8")).toContain(String(now))
      } finally {
        cleanup()
      }
    },
    20000,
  )

  test("a non-session-specific round lock waiter is refused once a new holder has the lock", () => {
    const { projectDir, env, cleanup } = tempProject()
    try {
      const first = acquireRoundLock(lockInput(env, projectDir, 1000, "token-a"))
      expect(first.ok).toBe(true)
      const second = acquireRoundLock(lockInput(env, projectDir, 1000, "token-b"))
      expect(second.ok).toBe(false)
    } finally {
      cleanup()
    }
  })
})

describe("unmatched paths", () => {
  test("records and counts unmatched paths per repo/pr, capped", () => {
    const { projectDir, env, cleanup } = tempProject()
    try {
      recordUnmatched(projectDir, "owner/repo", 7, ["src/a.ts", "src/b.ts"], env, 1000)
      recordUnmatched(projectDir, "owner/repo", 7, ["src/a.ts"], env, 2000)
      const ledger = readLedger(projectDir, "owner/repo", env, 2000)
      expect(ledger.unmatched["src/a.ts"]).toEqual({ path: "src/a.ts", repo: "owner/repo", pr: 7, at: 2000, count: 2 })
      expect(ledger.unmatched["src/b.ts"]!.count).toBe(1)
    } finally {
      cleanup()
    }
  })
})
