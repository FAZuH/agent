/**
 * Two real plugin servers on one state directory. The SQLite mutex must keep a
 * claim and a delivery unique across processes, refuse a mid-send resolution,
 * and release automatically when a holder dies (even by SIGKILL).
 *
 *   bun test src/cross-process.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = join(import.meta.dir, "__fixtures__", "prompt-process.ts")
const SESSION = "ses_xproc"
const PROMPT = "proc-xproc"
const PROMPT_STEPS = ["one"]
let root: string

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "prompt-xproc-"))
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function setup(name: string): string {
  const dir = join(root, name)
  mkdirSync(join(dir, "prompts"), { recursive: true })
  return dir
}

function seed(dir: string, overrides: Record<string, unknown> = {}): void {
  const record = {
    id: PROMPT,
    sessionID: SESSION,
    at: Date.now(),
    title: "Cross process",
    description: "Cross process",
    prompts: { procedures: [{ title: "Cross process", steps: PROMPT_STEPS }] },
    ...overrides,
  }
  writeFileSync(join(dir, "prompts", `${SESSION}.json`), JSON.stringify([record]))
}

function readRecord(dir: string): any {
  const list = JSON.parse(readFileSync(join(dir, "prompts", `${SESSION}.json`), "utf8"))
  return list.find((item: any) => item.id === PROMPT)
}

function deliveries(dir: string): string[] {
  try {
    return readFileSync(join(dir, "deliveries.log"), "utf8").split("\n").filter(Boolean)
  } catch {
    return []
  }
}

async function waitFor(path: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`)
    await sleep(10)
  }
}

interface Job {
  dir: string
  tag: string
  action?: "report" | "resolve" | "claim" | "hold-session"
  delivered?: boolean
  sendMs?: number
  crash?: "before" | "after"
  hold?: boolean
  gate?: string
  ready?: string
  go?: string
  comment?: string
  overrides?: Record<string, unknown>
}

interface Handle {
  dir: string
  tag: string
  resultFile: string
  proc: ReturnType<typeof Bun.spawn>
}

function start(job: Job): Handle {
  const resultFile = join(job.dir, `result.${job.tag}.json`)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value
  }
  Object.assign(env, {
    OPENCODE_PROMPT_STATE_HOME: job.dir,
    OPENCODE_PROMPT_NO_NATIVE_FORM: "1",
    PROMPT_ACTION: job.action ?? "report",
    PROMPT_TAG: job.tag,
    PROMPT_RESULT: resultFile,
    PROMPT_SESSION: SESSION,
    PROMPT_ID: PROMPT,
  })
  if (job.delivered !== undefined) env.PROMPT_DELIVERED = job.delivered ? "1" : "0"
  if (job.sendMs !== undefined) env.PROMPT_SEND_MS = String(job.sendMs)
  if (job.crash) env.PROMPT_CRASH = job.crash
  if (job.hold) env.PROMPT_HOLD = "1"
  if (job.gate) env.PROMPT_GATE = job.gate
  if (job.ready) env.PROMPT_READY = job.ready
  if (job.go) env.PROMPT_GO = job.go
  if (job.comment) env.PROMPT_COMMENT = job.comment

  const proc = Bun.spawn(["bun", "run", SCRIPT], {
    cwd: join(import.meta.dir, ".."),
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  return { dir: job.dir, tag: job.tag, resultFile, proc }
}

async function finish(handle: Handle): Promise<{ code: number; result: any; stderr: string }> {
  const code = await handle.proc.exited
  const stderr = await new Response(handle.proc.stderr).text()
  let result: any
  try {
    result = JSON.parse(readFileSync(handle.resultFile, "utf8"))
  } catch {
    result = undefined
  }
  return { code, result, stderr }
}

async function runChild(job: Job) {
  return finish(start(job))
}

describe("cross-process outcome delivery", () => {
  test("two processes reporting at once deliver exactly one outcome", async () => {
    const dir = setup("concurrent")
    seed(dir)
    const go = join(dir, "go")
    const readyA = join(dir, "ready.a")
    const readyB = join(dir, "ready.b")

    const a = start({ dir, tag: "a", sendMs: 500, ready: readyA, go })
    const b = start({ dir, tag: "b", sendMs: 500, ready: readyB, go })
    await Promise.all([waitFor(readyA), waitFor(readyB)])
    writeFileSync(go, "go")
    const [ra, rb] = await Promise.all([finish(a), finish(b)])

    const results = [ra.result, rb.result]
    expect(results.filter((result) => result?.ok === true)).toHaveLength(1)
    for (const result of results) {
      if (result?.ok !== true) expect(result?.unconfirmed === true || result?.duplicate === true).toBe(true)
    }
    expect(deliveries(dir)).toHaveLength(1)
    expect(readRecord(dir).reportedAt).toBeGreaterThan(0)
  })

  test("a release from another process is refused while the send is open", async () => {
    const dir = setup("mid-send")
    seed(dir)
    const gate = join(dir, "send.started")

    const sender = start({ dir, tag: "a", sendMs: 700, gate })
    await waitFor(gate)
    const released = await runChild({ dir, tag: "b", action: "resolve", delivered: false })

    expect(released.result).toEqual({
      ok: false,
      error: "The outcome is still being sent. Wait for it to finish.",
    })
    expect(deliveries(dir)).toHaveLength(1)
    await finish(sender)
    expect(readRecord(dir).reportedAt).toBeGreaterThan(0)
    expect(deliveries(dir)).toHaveLength(1)
  })

  test("a sender that crashes before delivering is released, retried, and sent once", async () => {
    const dir = setup("crash-before")
    seed(dir)

    const crashed = await runChild({ dir, tag: "a", crash: "before" })
    expect(crashed.code).toBe(17)
    expect(deliveries(dir)).toHaveLength(0)
    expect(readRecord(dir).reportingAt).toBeGreaterThan(0)

    const released = await runChild({ dir, tag: "b", action: "resolve", delivered: false })
    expect(released.result).toEqual({ ok: true })
    expect(readRecord(dir).reportingAt).toBeUndefined()

    const retried = await runChild({ dir, tag: "c" })
    expect(retried.result).toEqual({ ok: true, reported: true })
    expect(deliveries(dir)).toHaveLength(1)
    expect(readRecord(dir).reportedAt).toBeGreaterThan(0)
  })

  test("a sender that crashes after delivering is marked sent without a resend", async () => {
    const dir = setup("crash-after")
    seed(dir)

    const crashed = await runChild({ dir, tag: "a", crash: "after" })
    expect(crashed.code).toBe(17)
    expect(deliveries(dir)).toHaveLength(1)

    const marked = await runChild({ dir, tag: "b", action: "resolve", delivered: true })
    expect(marked.result).toEqual({ ok: true })
    const stored = readRecord(dir)
    expect(stored.reportingAt).toBeUndefined()
    expect(stored.reportedAt).toBeGreaterThan(0)
    expect(stored.outcome?.comment).toBe("cross process")

    const duplicate = await runChild({ dir, tag: "c" })
    expect(duplicate.result?.ok).toBe(false)
    expect(duplicate.result?.duplicate).toBe(true)
    expect(deliveries(dir)).toHaveLength(1)
  })

  test("a delivery mutex held by a killed process is reclaimed", async () => {
    const dir = setup("kill-delivery")
    seed(dir)
    const gate = join(dir, "send.started")

    const holder = start({ dir, tag: "h", gate, hold: true })
    await waitFor(gate)
    holder.proc.kill("SIGKILL")
    await finish(holder)
    expect(deliveries(dir)).toHaveLength(0)

    const released = await runChild({ dir, tag: "r", action: "resolve", delivered: false })
    expect(released.result).toEqual({ ok: true })
    const retried = await runChild({ dir, tag: "c" })
    expect(retried.result).toEqual({ ok: true, reported: true })
    expect(deliveries(dir)).toHaveLength(1)
  })

  test("a session mutex held by a killed process is reclaimed", async () => {
    const dir = setup("kill-session")
    seed(dir)
    const gate = join(dir, "locked")

    const holder = start({ dir, tag: "h", action: "hold-session", gate })
    await waitFor(gate)
    holder.proc.kill("SIGKILL")
    await finish(holder)

    const claimed = await runChild({ dir, tag: "c", action: "claim" })
    expect(claimed.result).toEqual({ claimed: true })
    expect(readRecord(dir).revision).toBe(1)
  })

  test("six processes claiming at once produce exactly one claim, ten times", async () => {
    for (let trial = 0; trial < 10; trial++) {
      const dir = setup(`claim-stress-${trial}`)
      seed(dir)
      const go = join(dir, "go")
      const jobs = Array.from({ length: 6 }, (_, index) => ({
        tag: `p${index}`,
        ready: join(dir, `ready.${index}`),
      }))
      const handles = jobs.map((job) => start({ dir, tag: job.tag, action: "claim", ready: job.ready, go }))
      await Promise.all(jobs.map((job) => waitFor(job.ready)))
      writeFileSync(go, "go")
      const results = await Promise.all(handles.map(finish))

      expect(results.filter((result) => result.result?.claimed === true)).toHaveLength(1)
      expect(readRecord(dir).revision).toBe(1)
    }
  })

  test("a claim written by an older version still resolves", async () => {
    const dir = setup("compat")
    seed(dir, {
      reportingAt: 10,
      reportToken: "old",
      pendingOutcome: { comment: "from before", at: 5 },
    })

    const released = await runChild({ dir, tag: "a", action: "resolve", delivered: false })
    expect(released.result).toEqual({ ok: true })
    const stored = readRecord(dir)
    expect(stored.reportingAt).toBeUndefined()
    expect(stored.pendingOutcome?.comment).toBe("from before")
    expect(deliveries(dir)).toHaveLength(0)
  })
})
