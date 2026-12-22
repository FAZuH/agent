// Fake of ctx.event: one bus shared by every plugin instance in a test.
export interface ExecutionEvent {
  type: string
  data: { sessionID: string; error?: unknown }
}

export function eventBus() {
  const subscribers = new Set<(event: ExecutionEvent) => Promise<void>>()

  const subscribe = () => {
    const queue: Array<[ExecutionEvent, () => void]> = []
    let notify: (() => void) | undefined
    let handled: (() => void) | undefined
    let closed = false
    const push = (event: ExecutionEvent) =>
      new Promise<void>((done) => {
        queue.push([event, done])
        notify?.()
      })
    subscribers.add(push)
    const done = { done: true as const, value: undefined }
    const iterator: AsyncIterator<ExecutionEvent> = {
      async next() {
        handled?.()
        handled = undefined
        while (queue.length === 0 && !closed) await new Promise<void>((resolve) => (notify = resolve))
        if (closed) return done
        const [value, resolve] = queue.shift()!
        handled = resolve
        return { done: false, value }
      },
      async return() {
        closed = true
        subscribers.delete(push)
        handled?.()
        for (const [, resolve] of queue.splice(0)) resolve()
        notify?.()
        return done
      },
    }
    return { [Symbol.asyncIterator]: () => iterator }
  }

  /** Resolves once every subscriber has handled the event. */
  const emit = async (outcome: "started" | "succeeded" | "failed" | "interrupted", sessionID: string, data: { error?: unknown } = {}) => {
    const event = { type: `session.execution.${outcome}`, data: { sessionID, ...data } }
    await Promise.all([...subscribers].map((push) => push(event)))
  }

  return { subscribe, emit }
}
