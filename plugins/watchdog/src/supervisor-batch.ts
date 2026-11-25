import type { SupervisorCall } from "./supervisor-call.ts"

export type { SupervisorCall }

export type SupervisorMode = "default" | "blocking" | "nonBlocking"

/**
 * `active` is the resolved judge route arming the supervisor engine.
 *
 * In blocking the supervisor is the whole judge only when the Jev scorer is not
 * also selected. With both, Jev runs first and hands a non-allow verdict to the
 * supervisor, so the mode stays on the Jev-first path and the host is still
 * attached for the hand-off.
 */
export function resolveSupervisorMode(config: { mode: "blocking" | "nonblocking"; active: boolean; jevSelected?: boolean }): SupervisorMode {
  if (!config.active) return "default"
  if (config.mode === "nonblocking") return "nonBlocking"
  return config.jevSelected ? "default" : "blocking"
}

export interface SupervisorBatch {
  sessionID: string
  calls: SupervisorCall[]
}

export interface BatchQueue {
  /** Returns a full batch at the cap, else null. Clears what it hands out. */
  record(call: SupervisorCall): SupervisorBatch | null
  drain(sessionID: string): SupervisorBatch | null
  sessions(): string[]
  size(sessionID: string): number
}

export function createBatchQueue(batchMax: number): BatchQueue {
  const bySession = new Map<string, SupervisorCall[]>()
  const cap = Math.max(1, batchMax)
  return {
    record(call) {
      const list = bySession.get(call.sessionID) ?? []
      list.push(call)
      if (list.length < cap) {
        bySession.set(call.sessionID, list)
        return null
      }
      bySession.delete(call.sessionID)
      return { sessionID: call.sessionID, calls: list }
    },
    drain(sessionID) {
      const list = bySession.get(sessionID)
      if (!list?.length) return null
      bySession.delete(sessionID)
      return { sessionID, calls: list }
    },
    sessions() {
      return [...bySession.keys()]
    },
    size(sessionID) {
      return bySession.get(sessionID)?.length ?? 0
    },
  }
}

/** The abort target; a mixed batch names no session, so the caller must drop it. */
export function batchTargetSession(calls: SupervisorCall[]): string | null {
  const sessionID = calls[0]?.sessionID
  if (!sessionID || calls.some((call) => call.sessionID !== sessionID)) return null
  return sessionID
}

export type BatchVerdict = "allow" | "propagate" | "interrupt" | "abort"

/** `interrupt` is excluded: a malformed answer must never stop the session silently. */
export type BatchFailureVerdict = "allow" | "propagate" | "abort"

const isFailureVerdict = (value: unknown): value is BatchFailureVerdict =>
  value === "allow" || value === "propagate" || value === "abort"

/**
 * Exact lowercase `allow` is the only automatic allow. `propagate` and
 * `interrupt` keep their meaning. Everything else, including a failed model
 * answer, resolves to `failureDefault`; `allow` there is an operator opt-in
 * that weakens fail-closed.
 */
export function normalizeBatchVerdict(raw: unknown, failureDefault: BatchFailureVerdict = "propagate"): BatchVerdict {
  if (raw === "allow" || raw === "propagate" || raw === "interrupt" || raw === "abort") return raw
  return isFailureVerdict(failureDefault) ? failureDefault : "propagate"
}

export interface BatchRunnerDeps {
  batchMs: number
  batchMax: number
  onFlush: (batch: SupervisorBatch) => void
  /** Injected so a test can fire a window without a clock. Returns a cancel. */
  schedule?: (sessionID: string, ms: number, fire: () => void) => () => void
}

export interface BatchRunner {
  record(call: SupervisorCall): void
  endSession(sessionID: string): void
  close(): void
}

export function createBatchRunner(deps: BatchRunnerDeps): BatchRunner {
  const queue = createBatchQueue(deps.batchMax)
  const timers = new Map<string, () => void>()
  let closed = false
  const schedule =
    deps.schedule ??
    ((sessionID: string, ms: number, fire: () => void) => {
      const timer = setTimeout(fire, ms)
      return () => clearTimeout(timer)
    })

  const cancelTimer = (sessionID: string) => {
    const cancel = timers.get(sessionID)
    if (cancel) cancel()
    timers.delete(sessionID)
  }
  const flush = (batch: SupervisorBatch | null) => {
    if (!batch || closed) return
    cancelTimer(batch.sessionID)
    deps.onFlush(batch)
  }

  return {
    record(call) {
      if (closed) return
      // One window per session, opened by its first call and never restarted.
      if (queue.size(call.sessionID) === 0) {
        timers.set(
          call.sessionID,
          schedule(call.sessionID, deps.batchMs, () => {
            timers.delete(call.sessionID)
            flush(queue.drain(call.sessionID))
          }),
        )
      }
      flush(queue.record(call))
    },
    endSession(sessionID) {
      cancelTimer(sessionID)
      flush(queue.drain(sessionID))
    },
    close() {
      closed = true
      for (const cancel of timers.values()) cancel()
      timers.clear()
      for (const sessionID of queue.sessions()) {
        const batch = queue.drain(sessionID)
        if (batch) deps.onFlush(batch)
      }
    },
  }
}
