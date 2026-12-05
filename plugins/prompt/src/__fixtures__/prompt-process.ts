/**
 * One prompt-plugin server in its own process, for the cross-process tests.
 * The parent passes the state home and the job through the environment; this
 * file is not a test and `bun test` does not run it directly.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const state = process.env.OPENCODE_PROMPT_STATE_HOME!
const action = process.env.PROMPT_ACTION ?? "report"
const sessionID = process.env.PROMPT_SESSION ?? "ses_xproc"
const promptID = process.env.PROMPT_ID ?? "proc-xproc"
const tag = process.env.PROMPT_TAG ?? String(process.pid)
const resultFile = process.env.PROMPT_RESULT!

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function waitFor(path: string | undefined): Promise<void> {
  if (!path) return
  for (let at = 0; at < 2_000 && !existsSync(path); at++) await sleep(5)
}

const writeResult = (value: unknown) => writeFileSync(resultFile, JSON.stringify(value ?? null))

async function ready(): Promise<void> {
  await waitFor(process.env.PROMPT_WAIT_FOR)
  if (process.env.PROMPT_READY) writeFileSync(process.env.PROMPT_READY, tag)
  await waitFor(process.env.PROMPT_GO)
}

if (action === "claim" || action === "hold-session") {
  const store = await import("../store.ts")
  const lock = await import("../lock.ts")
  await ready()
  if (action === "claim") {
    try {
      const claimed = await lock.withSessionLock(sessionID, () =>
        store.claimPrompt(
          sessionID,
          promptID,
          (current) => Boolean(current.answeredAt),
          (current) => ({ ...current, answeredAt: Date.now(), revision: (current.revision ?? 0) + 1 }),
        ),
      )
      writeResult({ claimed: Boolean(claimed) })
    } catch (error: any) {
      writeResult({ busy: String(error?.message ?? error) })
    }
    process.exit(0)
  }
  // Hold the session mutex until the parent kills this process.
  lock.withSessionLockSync(sessionID, () => {
    if (process.env.PROMPT_GATE) writeFileSync(process.env.PROMPT_GATE, tag)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000)
  })
  writeResult({ held: true })
  process.exit(0)
}

const plugin = (await import("../index.ts")).default

const handlers: Record<string, any> = {}
const waiters: ((result: IteratorResult<any>) => void)[] = []
const stream = {
  [Symbol.asyncIterator]() {
    return this
  },
  next() {
    return new Promise<IteratorResult<any>>((resolve) => waiters.push(resolve))
  },
}

await plugin.setup({
  tool: { transform: async (fn: any) => fn({ add: () => {} }) },
  command: { transform: async (fn: any) => fn({ add: () => {} }) },
  event: { subscribe: () => stream },
  session: {
    prompt: async () => {
      if (process.env.PROMPT_GATE) writeFileSync(process.env.PROMPT_GATE, tag)
      if (process.env.PROMPT_HOLD === "1") await sleep(30_000)
      if (process.env.PROMPT_CRASH === "before") process.exit(17)
      appendFileSync(join(state, "deliveries.log"), `${tag}\n`)
      if (process.env.PROMPT_CRASH === "after") process.exit(17)
      const delay = Number(process.env.PROMPT_SEND_MS ?? 0)
      if (delay) await sleep(delay)
    },
  },
  rpc: {
    register: async (_contract: any, registered: Record<string, any>) => {
      Object.assign(handlers, registered)
      return { events: { emit: async () => {} } }
    },
  },
})

await ready()

if (action === "resolve") {
  const stored = JSON.parse(readFileSync(join(state, "prompts", `${sessionID}.json`), "utf8")) as any[]
  const record = stored.find((item) => item.id === promptID)
  writeResult(
    await handlers.resolveReport({
      sessionID,
      promptID,
      delivered: process.env.PROMPT_DELIVERED === "1",
      reportToken: record?.reportToken,
    }),
  )
} else {
  writeResult(
    await handlers.report({
      sessionID,
      promptID,
      comment: process.env.PROMPT_COMMENT ?? "cross process",
    }),
  )
}
process.exit(0)
