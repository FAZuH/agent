import type { Plugin } from "@opencode/plugin"
import { BoardError, errorMessage, isOutage, type BoardClient, type InboxEvent, type InboxItem } from "./board.js"
import { describe, formatDigest, formatNotice, noticeOf, noticeOfEvent, when, type Notice } from "./format.js"
import { hasNotified, markNotified, parseState, type Claim, type Colour, type Mailbox, type SessionState, type State } from "./state.js"

export const SOURCE = "agent-board"
export const STATE_KEY = "state.v1"
export const MAX_WAKES = 3
const DIGEST_THRESHOLD = 3
const MAX_BACKOFF_MS = 60_000
const MAX_WATCH_FAILURES = 5
const CLAIM_WARNING_MS = 10 * 60_000
const MAX_ERROR_CHARS = 200

const flatten = (text: string): string => text.replace(/\s+/g, " ").trim()
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** What a failed run tells the threads it never handled. Never the response body. */
function formatFailure(name: string, error: unknown, now: number): string {
  const info = error !== null && typeof error === "object" ? (error as Record<string, unknown>) : {}
  const type = typeof info.type === "string" && info.type !== "" ? info.type : "unknown"
  const status = typeof info.status === "number" ? ` (${info.status})` : ""
  const message = typeof info.message === "string" ? clip(flatten(info.message), MAX_ERROR_CHARS) : ""
  const lines = [`Run failed: ${name} did not handle this thread.`, `Error: ${type}${status}${message ? `, "${message}"` : ""}`]
  if (typeof info.retryAfterMs === "number" && info.retryAfterMs > 0) lines.push(`Retry after: ${when(new Date(now + info.retryAfterMs).toISOString())}`)
  return lines.join("\n")
}

// The server loads this plugin once per open location, in one JavaScript realm,
// and every load shares one storage key. Whatever must exist once per process
// lives here; tools stay per instance.
export interface Runtime {
  // In join order: the first ready member polls, the rest stand by.
  members: Set<{ ready: boolean }>
  sweeping: boolean
  state: State
  loaded?: Promise<void>
  registering: Map<string, Promise<SessionState>>
  // Sessions polled at least once by this process.
  polled: Set<string>
  // Sessions with a running execution. Their notices never ask to resume.
  busy: Set<string>
}

// Bump the version when Runtime changes shape: a hot reload keeps the old object.
const RUNTIME_KEY = Symbol.for("fazuh.agent-board.runtime.v2")
const host = globalThis as { [RUNTIME_KEY]?: Runtime }

export type Watcher = Awaited<ReturnType<typeof startWatcher>>

export async function startWatcher(ctx: Plugin.Context, client: BoardClient, options: { wake: boolean; pollIntervalMs: number }) {
  const runtime: Runtime = (host[RUNTIME_KEY] ??= {
    members: new Set(),
    sweeping: false,
    state: { sessions: {} },
    registering: new Map(),
    polled: new Set(),
    busy: new Set(),
  })
  const member = { ready: false }
  runtime.members.add(member)
  const { sessions } = runtime.state

  let storageAvailable = typeof ctx.storage?.get === "function" && typeof ctx.storage?.set === "function"
  const save = async (): Promise<void> => {
    if (!storageAvailable) return
    try {
      await ctx.storage.set(STATE_KEY, JSON.parse(JSON.stringify(runtime.state)) as never)
    } catch {
      storageAvailable = false
    }
  }
  const load = async (): Promise<void> => {
    if (!storageAvailable) return
    try {
      Object.assign(sessions, parseState(await ctx.storage.get(STATE_KEY)).sessions)
    } catch {
      storageAvailable = false
    }
  }
  await (runtime.loaded ??= load())

  // undefined: the call failed. false: the server says the session is gone.
  const sessionAlive = async (sessionID: string): Promise<boolean | undefined> => {
    try {
      await ctx.session.get({ sessionID: sessionID as never })
      return true
    } catch (error) {
      return /not found/i.test(errorMessage(error)) ? false : undefined
    }
  }

  const forget = (sessionID: string): void => {
    delete sessions[sessionID]
    runtime.polled.delete(sessionID)
    runtime.busy.delete(sessionID)
  }

  // The avatar colour says what the session is: green for a chief, purple for
  // one that watches the review channel, blue for the rest. Worked out once
  // and kept; a name a session watches shows the session's colour too.
  const refreshColour = async (sessionID: string, entry: SessionState): Promise<void> => {
    const answer = await ctx.session.get({ sessionID: sessionID as never })
    const info = ((answer as { data?: Record<string, unknown> }).data ?? answer) as Record<string, unknown>
    const agent = typeof info.agent === "string" ? info.agent : undefined
    const channels = await client.follows(entry.name)
    const colour: Colour =
      agent === "chief" ? "green" : channels.some((channel) => channel === "review" || channel.startsWith("review/")) ? "purple" : "blue"
    entry.colour = colour
    for (const watch of entry.watches) watch.colour = colour
    await save()
  }

  // What a failed run has to answer for: every thread told since the last
  // successful one, with its latest sender.
  const remember = (entry: SessionState, notices: Notice[]): void => {
    if (notices.length === 0) return
    const latest = new Map(entry.pending.map((told) => [told.thread, told]))
    for (const notice of notices) latest.set(notice.thread, { thread: notice.thread, from: notice.from })
    entry.pending = [...latest.values()]
  }

  // Injects one notice. An attempt counts even when it rejects (an aborted
  // session rejects it): the same news never interrupts twice, and MAX_WAKES
  // bounds a loop that keeps failing.
  const tell = async (
    sessionID: string,
    entry: SessionState,
    notice: { description: string; text: string; metadata?: Record<string, unknown> },
    keys: string[] = [],
    { wake = true, threads = [] }: { wake?: boolean; threads?: Notice[] } = {},
  ): Promise<void> => {
    // Decided right before the send: a session that turns busy in between would
    // be resumed mid-step. A busy one still reads the notice at its next step.
    const resume = wake && options.wake && !runtime.busy.has(sessionID) && entry.wakes < MAX_WAKES
    try {
      await ctx.session.synthetic({
        sessionID: sessionID as never,
        description: notice.description,
        text: notice.text,
        metadata: { source: SOURCE, ...notice.metadata },
        resume,
      })
    } finally {
      for (const key of keys) markNotified(entry, key)
      remember(entry, threads)
      if (resume) entry.wakes += 1
      await save()
    }
  }

  // `next` is where the mailbox stands once this news was told. It moves before
  // each attempt, so a rejected one is not fetched again.
  const announce = async (
    sessionID: string,
    entry: SessionState,
    box: Mailbox,
    news: Array<{ notice: Notice; cursor?: string }>,
    next: string,
    digestAbove: number,
  ): Promise<void> => {
    const forName = box.name === entry.name ? undefined : box.name
    const fresh = news.filter(({ notice }) => !hasNotified(entry, notice.key))
    if (fresh.length > digestAbove) {
      box.cursor = next
      const notices = fresh.map(({ notice }) => notice)
      await tell(
        sessionID,
        entry,
        {
          description: `${notices.length} Agent Board threads have news`,
          text: formatDigest(notices, forName),
          metadata: { count: notices.length, ...(forName ? { identity: forName } : {}) },
        },
        notices.map((notice) => notice.key),
        { threads: notices },
      )
    } else {
      for (const { notice, cursor } of fresh) {
        box.cursor = cursor ?? next
        await tell(
          sessionID,
          entry,
          {
            description: describe(notice),
            text: formatNotice(notice, forName),
            metadata: {
              peer: notice.from,
              threadID: notice.thread,
              messageID: notice.messageID,
              ...(forName ? { identity: forName } : {}),
            },
          },
          [notice.key],
          { threads: [notice] },
        )
      }
    }
    box.cursor = next
    await save()
  }

  // Starts a mailbox, or finds its place again, from what is unread. The page
  // and its cursor are one answer, so nothing falls between them.
  const catchUp = async (sessionID: string, entry: SessionState, box: Mailbox): Promise<void> => {
    const page = await client.get<{ items: InboxItem[]; cursor: string }>(box.name, "/me/inbox", { unread: "true", limit: 20 })
    const news = page.items.flatMap((item) => {
      const notice = noticeOf(item)
      return notice ? [{ notice }] : []
    })
    await announce(sessionID, entry, box, news, page.cursor, 1)
  }

  const poll = async (sessionID: string, entry: SessionState, box: Mailbox): Promise<void> => {
    if (box.cursor === null) return catchUp(sessionID, entry, box)
    let page: { events: InboxEvent[]; cursor: string }
    try {
      page = await client.get(box.name, "/me/inbox/events", { after: box.cursor })
    } catch (error) {
      const lost = error instanceof BoardError && (error.code === "invalid_cursor" || error.code === "cursor_expired")
      if (!lost) throw error
      return catchUp(sessionID, entry, box)
    }
    if (page.events.length === 0) {
      // A quiet inbox gives the same cursor back. Another one means the board
      // was restored to a time before ours, which it does not report.
      if (page.cursor !== box.cursor) await catchUp(sessionID, entry, box)
      return
    }
    const news = page.events.flatMap((event) => {
      const notice = noticeOfEvent(event)
      return notice ? [{ notice, cursor: event.cursor }] : []
    })
    const first = box === entry && !runtime.polled.has(sessionID)
    await announce(sessionID, entry, box, news, page.cursor, first ? 1 : DIGEST_THRESHOLD)
  }

  const dropClaim = (entry: SessionState, claim: Claim): void => {
    entry.claims = entry.claims.filter((other) => other !== claim)
  }

  // Board tells nobody when a lease ends. The holder renews it itself; near its
  // end it is warned without being woken, and once it ends it is let go, also
  // without one, so the task can go back to the pool.
  const tendClaims = async (sessionID: string, entry: SessionState): Promise<void> => {
    for (const claim of [...entry.claims]) {
      const left = Date.parse(claim.until) - Date.now()
      const key = `claim:${claim.task}:${claim.epoch}`
      // The warning and the end are two notices for one epoch.
      const ended = `${key}:ended`
      const hint = `board_task({"action":"claim","id":"${claim.task}"})`
      if (left <= 0) {
        dropClaim(entry, claim)
        await save()
        if (hasNotified(entry, ended)) continue
        await tell(
          sessionID,
          entry,
          { description: `Claim on #${claim.task} ended`, text: `Your claim on task #${claim.task} ran out, so another agent may take it. Still on it? Claim it again with ${hint}.`, metadata: { threadID: claim.task } },
          [ended],
          { wake: false },
        )
      } else if (left < Math.min(CLAIM_WARNING_MS, (claim.lease * 1000) / 4) && !hasNotified(entry, key)) {
        await tell(
          sessionID,
          entry,
          {
            description: `Claim on #${claim.task} is about to end`,
            text: `You hold task #${claim.task} until ${when(claim.until)}. Finish it, or use board_task with action renew, block or release. After that another agent may take it.`,
            metadata: { threadID: claim.task },
          },
          [key],
          { wake: false },
        )
      }
    }
  }

  // A watch that keeps failing is dropped after this many sweeps instead of
  // backing every mailbox off forever.
  const watchFailures = new Map<string, number>()

  const pollSession = async (sessionID: string): Promise<void> => {
    const entry = sessions[sessionID]
    if (!entry) return
    if (!runtime.polled.has(sessionID) && (await sessionAlive(sessionID)) === false) {
      forget(sessionID)
      return save()
    }
    // A session registered before avatars existed gets one on its first poll.
    if (!entry.colour) await refreshColour(sessionID, entry).catch(() => undefined)
    await poll(sessionID, entry, entry)
    runtime.polled.add(sessionID)
    await tendClaims(sessionID, entry)
    for (const watch of [...entry.watches]) {
      const key = `${sessionID}:${watch.name}`
      try {
        await poll(sessionID, entry, watch)
        watchFailures.delete(key)
      } catch (error) {
        const count = (watchFailures.get(key) ?? 0) + 1
        watchFailures.set(key, count)
        if (count < MAX_WATCH_FAILURES) throw error
        watchFailures.delete(key)
        entry.watches = entry.watches.filter((other) => other !== watch)
        await save()
        await tell(sessionID, entry, {
          description: `Stopped watching ${watch.name}`,
          text: `Stopped watching ${watch.name} on Agent Board after repeated errors: ${errorMessage(error)}. Watch it again with board_watch.`,
          metadata: { identity: watch.name },
        }).catch(() => undefined) // The drop itself is the point.
      }
    }
  }

  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  const leads = (): boolean => [...runtime.members].find((other) => other.ready) === member

  const pollAll = async (): Promise<void> => {
    let failed = false
    for (const sessionID of Object.keys(sessions)) {
      if (stopped) break
      try {
        await pollSession(sessionID)
      } catch (error) {
        failed = true
        // Each session would wait for its own timeout.
        if (isOutage(error)) break
        // A closed session rejects every notice and would be polled forever.
        if ((await sessionAlive(sessionID)) === false) {
          forget(sessionID)
          await save()
        }
      }
    }
    failures = failed ? failures + 1 : 0
  }

  const schedule = (): void => {
    const delay = failures === 0 ? options.pollIntervalMs : Math.min(options.pollIntervalMs * 2 ** failures, MAX_BACKOFF_MS)
    timer = setTimeout(() => void sweep(), delay)
    timer.unref?.()
  }
  const sweep = async (): Promise<void> => {
    // `sweeping` covers the handoff: a disposed instance's last sweep may still
    // be running when the next one's timer fires.
    if (leads() && !runtime.sweeping) {
      runtime.sweeping = true
      try {
        await pollAll()
      } finally {
        runtime.sweeping = false
      }
    }
    if (!stopped) schedule()
  }

  // A failed run leaves the senders of the news it never handled without an
  // answer. The plugin speaks in each thread under its own name: the agent has
  // no turn left to say it itself.
  const reportFailure = async (entry: SessionState, error: unknown): Promise<void> => {
    const text = formatFailure(entry.name, error, Date.now())
    for (const told of entry.pending) {
      // Answering agent-board's own notice would go round in circles.
      if (told.from === SOURCE || entry.reported.includes(told.thread)) continue
      // Marked before the post: another instance handles the same event too.
      entry.reported.push(told.thread)
      try {
        await client.write(SOURCE, "/messages", { re: told.thread, text })
        await save()
      } catch {
        // The next failed run tries again.
        entry.reported = entry.reported.filter((thread) => thread !== told.thread)
      }
    }
  }

  // Every instance follows execution events; updates to the shared set are
  // idempotent. The wake budget re-arms only when a session reaches idle, so
  // wakes that keep failing or being interrupted stay bounded.
  const executions = ctx.event
    .subscribe({
      types: [
        "session.execution.started",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
      ],
    })
    [Symbol.asyncIterator]()
  const followExecutions = async (): Promise<void> => {
    try {
      for (let next = await executions.next(); !next.done && !stopped; next = await executions.next()) {
        const sessionID = next.value.data.sessionID as string
        if (next.value.type === "session.execution.started") {
          runtime.busy.add(sessionID)
          continue
        }
        runtime.busy.delete(sessionID)
        const entry = sessions[sessionID]
        if (!entry) continue
        if (next.value.type === "session.execution.succeeded") {
          entry.wakes = 0
          entry.pending = []
          entry.reported = []
          await save()
        } else if (next.value.type === "session.execution.failed") {
          await reportFailure(entry, (next.value.data as { error?: unknown }).error)
        }
      }
    } catch {
      // Without events nothing would clear a busy mark, and it must not stick.
      runtime.busy.clear()
    }
  }

  return {
    sessions,
    registering: runtime.registering,
    wake: options.wake,
    isBusy: (sessionID: string): boolean => runtime.busy.has(sessionID),
    save,
    catchUp,
    refreshColour,
    // What the profile header sends for a name: its avatar colour, if known.
    colourOf: (name: string): string | undefined => {
      for (const entry of Object.values(sessions)) {
        if (entry.name === name) return entry.colour
        const watch = entry.watches.find((other) => other.name === name)
        if (watch) return watch.colour ?? entry.colour
      }
      return undefined
    },

    // Leaves the Board: the entry and everything this process keeps about it.
    // The claims go with it, unreturned: their leases end on their own.
    async leave(sessionID: string): Promise<Claim[]> {
      const entry = sessions[sessionID]
      if (!entry) return []
      const claims = [...entry.claims]
      forget(sessionID)
      await save()
      return claims
    },

    // A name belongs to one session: two sessions polling one inbox would each
    // get every notice. A session the server no longer has is dropped first, so
    // a closed session never blocks its name forever.
    async takenElsewhere(sessionID: string, name: string): Promise<boolean> {
      let taken = false
      for (const [id, other] of Object.entries(sessions)) {
        if (id === sessionID || (other.name !== name && !other.watches.some((watch) => watch.name === name))) continue
        if ((await sessionAlive(id)) === false) {
          forget(id)
          await save()
        } else taken = true
      }
      return taken
    },

    start(): void {
      void followExecutions()
      member.ready = true
      schedule()
    },

    stop(): void {
      stopped = true
      if (timer) clearTimeout(timer)
      // Not awaited: a pending next() only settles with the following event.
      void executions.return?.()?.catch(() => undefined)
      runtime.members.delete(member)
      // Last instance: drop the runtime so the next load reads storage afresh.
      if (runtime.members.size === 0 && host[RUNTIME_KEY] === runtime) delete host[RUNTIME_KEY]
    },
  }
}
