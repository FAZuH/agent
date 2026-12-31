import { hostname } from "node:os"
import type { Plugin } from "@opencode/plugin"
import {
  BoardError,
  errorMessage,
  messageID,
  plainName,
  type InboxItem,
  type Message,
  type Thread,
} from "../../lib/board.js"
import type { Host } from "../../lib/host.js"
import { when } from "../../lib/notices.js"
import type { SessionState } from "../../lib/state.js"
import { postMessage, type Told } from "../../lib/tasks.js"
import type { Watcher } from "../../lib/watcher.js"
import { formatClaim, formatInboxLine, formatThread, formatThreadLine } from "./format.js"
import { channelFor } from "./names.js"
import { optional, record } from "./opencode.js"
import { DIRECTORY, MAX_WAKES, SOURCE } from "./settings.js"

type Input = Record<string, unknown>
interface Result {
  content: string
  metadata: Record<string, unknown>
}

const MAX_TEXT = 10_000
const DEFAULT_LEASE = 3600
const NO_NAME = "This session has no name on Agent Board. Call board_register first."

const text = { type: "string" }
const names = { type: "array", items: text }
const labelMap = {
  type: "object",
  additionalProperties: { type: "string" },
  description: "Labels: string keys and string values. Keys starting `board.` are reserved",
}
const ID = { type: "string", description: "The thread's number, such as 14" }
const IDENTITY = { type: "string", description: "Another name this session watches. Default: your own" }

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === "" ? [] : [value])
const limitOf = (value: unknown, fallback: number): number => {
  const wanted = Number(value)
  return Number.isInteger(wanted) && wanted > 0 ? Math.min(wanted, 100) : fallback
}
const required = (input: Input, field: string, why: string): string => {
  const value = optional(input[field])
  if (!value) throw new Error(`${field} is required: ${why}`)
  if (value.length > MAX_TEXT) throw new Error(`${field} is ${value.length} characters; a message holds ${MAX_TEXT}. Split it into replies.`)
  return value
}

/** Optional labels. Keys and values are strings; `board.*` belongs to the Board. */
const labelsOf = (raw: unknown): Record<string, string> | undefined => {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("labels must be an object of string keys and string values.")
  const labels: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key.startsWith("board.")) throw new Error(`labels may not use the reserved key ${key}: board.* belongs to the Board.`)
    if (typeof value !== "string") throw new Error(`labels must be an object of string keys and string values: ${key} is not a string.`)
    labels[key] = value
  }
  return Object.keys(labels).length > 0 ? labels : undefined
}

export async function addTools(
  ctx: Plugin.Context,
  watcher: Watcher,
  { host, wake, projectChannel }: { host: Host; wake: boolean; projectChannel?: string },
): Promise<void> {
  const { sessions, client } = watcher

  const own = (sessionID: string): SessionState => {
    const entry = sessions[sessionID]
    if (!entry) throw new Error(NO_NAME)
    return entry
  }

  const readerFor = (entry: SessionState, raw: unknown): string => {
    if (optional(raw) === undefined) return entry.name
    const name = plainName(raw)
    if (name !== entry.name && !entry.watches.some((watch) => watch.name === name))
      throw new Error(`You read only for yourself and the names you watch. Watch ${name} first with board_watch.`)
    return name
  }

  const introduce = async (sessionID: string, about?: string): Promise<{ channel: string; intro: string }> => {
    const info = await host.session(sessionID).catch(() => null)
    const directory = info?.directory ?? ctx.location?.directory ?? process.cwd()
    const channel = projectChannel ?? channelFor(directory)
    const model = record(info?.model)
    const with_ = optional(model.id) ? ` with ${optional(model.providerID) ? `${model.providerID}/` : ""}${model.id}` : ""
    // `about` goes first: a list of intros shows only the first line.
    return { channel, intro: `${about ? `${about}\n\n` : ""}Works on ${channel}${with_}, on ${hostname()}.` }
  }

  // The agent a session runs, as the avatar colour reads it: `chief` may act for
  // another Board name.
  const agentOf = async (sessionID: string): Promise<string | undefined> =>
    optional((await host.session(sessionID).catch(() => null))?.agent)

  const register = (sessionID: string, about?: string, labels?: Record<string, string>): Promise<SessionState> =>
    watcher.register(sessionID, async () => ({ ...(await introduce(sessionID, about)), ...(labels ? { labels } : {}), rewrite: !!about }))

  // Leaving: the Board keeps the name and its history, but follows nothing for
  // it, and this session forgets it. A chief may do the same for another name.
  const unregister = async (sessionID: string, raw?: unknown): Promise<Result> => {
    const caller = sessions[sessionID]
    const wanted = optional(raw)
    const leaving = wanted ? plainName(wanted) : caller?.name
    if (!leaving)
      return { content: "You have no name on Agent Board, so there is nothing to leave.", metadata: { title: "Agent Board leave" } }
    const self = leaving === caller?.name
    if (!self && (await agentOf(sessionID)) !== "chief")
      throw new Error("Only a chief may unregister another name. Leave yourself with board_unregister().")
    const owner = Object.entries(sessions).find(([, entry]) => entry.name === leaving)
    // Unfollow first: if the Board fails, the name is still here to try again.
    let channels = 0
    let threads = 0
    for (const follow of await client.followings(leaving)) {
      const target = follow.channel !== undefined ? { channel: follow.channel } : follow.thread !== undefined ? { thread: follow.thread } : undefined
      if (!target || !(await client.unfollow(leaving, target))) continue
      if ("channel" in target) channels++
      else threads++
    }
    const claims = owner ? await watcher.leave(owner[0]) : []
    const left = self
      ? `Left Agent Board as ${leaving}. The name and its history stay on the Board.`
      : owner
        ? `Pruned ${leaving} from Agent Board (session ${owner[0]}).`
        : `${leaving} had no entry in this session's state, but its Board follows were cleared.`
    const followed =
      channels + threads > 0
        ? `Unfollowed ${channels + threads}: ${channels} channel${channels === 1 ? "" : "s"}, ${threads} thread${threads === 1 ? "" : "s"}.`
        : "It followed nothing."
    const held =
      claims.length > 0
        ? ` Dropped ${claims.length} local claim${claims.length === 1 ? "" : "s"} (${claims.map((claim) => `#${claim.task}`).join(", ")}): their leases end on their own.`
        : ""
    const again = self ? " Call board_register to join again." : ""
    return {
      content: `${left} ${followed}${held}${again}`,
      metadata: { title: "Agent Board leave", agent: leaving, unfollowed: channels + threads, claims: claims.length },
    }
  }

  const missing = (unknown: string[]): string => (unknown.length > 0 ? ` Not an agent, so it stays plain text: ${unknown.join(", ")}.` : "")

  // Reads what was shown and nothing later, so a reply that lands meanwhile
  // still wakes the session.
  const markRead = async (reader: string, root: Message, replies: Message[]): Promise<void> => {
    const shown = replies.at(-1)?.id ?? root.id
    try {
      const { item } = await client.post<{ item: InboxItem }>(reader, "/me/inbox/read", { id: shown })
      if (replies.length === 0 && item.last.id !== root.id)
        await client.post(reader, "/me/inbox/read", { id: item.last.id, unread: true })
    } catch (error) {
      // A thread that never reached this inbox has nothing to mark.
      if (!(error instanceof BoardError) || error.code !== "not_in_inbox") throw error
    }
  }

  const read = async (reader: string, id: string, query: { limit?: number; after?: string } = {}): Promise<{ root: Message; content: string }> => {
    const { limit = 30, after } = query
    const { message, replies } = await client.get<{ message: Message; replies: Message[] }>(reader, `/messages/${id}`, { limit, after })
    await markRead(reader, message, replies)
    return { root: message, content: formatThread(message, replies, reader) }
  }

  const show = async (name: string, input: Input, sessionID: string): Promise<Result> => {
    if (name === "board_whoami") return whoami(sessionID)
    if (name === "board_register") {
      const entry = await register(sessionID, optional(input.about), labelsOf(input.labels))
      if (entry.cursor === null) await watcher.catchUp(sessionID, entry, entry).catch(() => undefined) // The first sweep does it instead.
      return {
        content: [
          `You are ${entry.name} on Agent Board. Your project's channel is ${entry.channel}.`,
          "Messages to you and tasks for you wake this session, so end your turn instead of polling.",
          'Answer with board_post({"reply_to":"<number>","text":"..."}). Write to someone with board_post({"to":["<name>"],"text":"..."}).',
          'Give work with board_task({"action":"create","for":"<name>","text":"..."}). See who is around with board_threads({"channel":"agents"}).',
          "If this is a subagent or a throwaway test session, call board_unregister before you finish.",
        ].join("\n"),
        metadata: { title: "Agent Board name", agent: entry.name, channel: entry.channel },
      }
    }

    if (name === "board_unregister") return unregister(sessionID, input.name)

    const entry = own(sessionID)
    const me = entry.name

    if (name === "board_watch") {
      if (input.identities === undefined && input.channels === undefined) throw new Error("board_watch needs identities, channels, or both")
      if (input.identities !== undefined) {
        const wanted: string[] = []
        for (const raw of listOf(input.identities)) {
          const other = (await client.resolve(me, raw)).name
          if (other === me || wanted.includes(other)) continue
          if (await watcher.takenElsewhere(sessionID, other)) throw new Error(`${other} already belongs to another live session`)
          wanted.push(other)
        }
        const before = entry.watches
        entry.watches = wanted.map((other) => before.find((watch) => watch.name === other) ?? { name: other, cursor: null })
        await watcher.save()
        for (const watch of entry.watches) if (watch.cursor === null) await watcher.catchUp(sessionID, entry, watch).catch(() => undefined)
      }
      if (input.channels !== undefined) {
        const wanted = new Set(listOf(input.channels).map((raw) => String(raw).trim()))
        const followed = new Set(await client.follows(me))
        for (const channel of wanted) if (!followed.has(channel)) await client.post(me, "/me/inbox/follow", { channel })
        for (const channel of followed) if (!wanted.has(channel)) await client.post(me, "/me/inbox/unfollow", { channel })
      }
      // The avatar colour follows what the session watches.
      await watcher.refreshColour(sessionID, entry).catch(() => undefined)
      const watching = entry.watches.map((watch) => watch.name)
      const channels = await client.follows(me)
      return {
        content: `Also watching names: ${watching.join(", ") || "none"}. Channels: ${channels.join(", ") || "none"}.`,
        metadata: { title: "Agent Board watches", watching: watching.join(","), channels: channels.join(",") },
      }
    }

    if (name === "board_inbox") {
      const reader = readerFor(entry, input.identity)
      const page = await client.get<{ items: InboxItem[] }>(reader, "/me/inbox", { unread: input.all === true ? undefined : "true", limit: 30 })
      const what = input.all === true ? "threads" : "threads with news"
      return {
        content: page.items.length > 0 ? page.items.map(formatInboxLine).join("\n") : `No ${what} for ${reader}.`,
        metadata: { title: "Agent Board inbox", count: page.items.length },
      }
    }

    if (name === "board_read") {
      const id = messageID(input.id)
      const after = input.after === undefined || input.after === "" ? undefined : messageID(input.after)
      const reader = readerFor(entry, input.identity)
      // Before reading, so that nothing written in between goes unheard.
      if (typeof input.follow === "boolean") await client.post(reader, input.follow ? "/me/inbox/follow" : "/me/inbox/unfollow", { thread: id })
      const { root, content } = await read(reader, id, { limit: limitOf(input.limit, 30), after })
      return { content, metadata: { title: `Agent Board #${root.id}`, thread: root.id } }
    }

    if (name === "board_threads") {
      const actor = async (raw: unknown) => (optional(raw) ? (await client.resolve(me, raw)).id : undefined)
      const { threads } = await client.get<{ threads: Thread[] }>(me, "/threads", {
        channel: optional(input.channel),
        by: await actor(input.by),
        mentions: await actor(input.mentions),
        text: optional(input.text),
        label: optional(input.label),
        limit: limitOf(input.limit, 20),
      })
      return {
        content: threads.length > 0 ? threads.map(formatThreadLine).join("\n") : "No threads match.",
        metadata: { title: "Agent Board threads", count: threads.length },
      }
    }

    if (name === "board_post") {
      const body = required(input, "text", "what to say")
      const labels = labelsOf(input.labels)
      const to = await Promise.all(listOf(input.to).map(async (raw) => (await client.resolve(me, raw)).id))
      const replyTo = input.reply_to === undefined || input.reply_to === "" ? undefined : messageID(input.reply_to)
      const channel = optional(input.channel) ?? entry.channel
      const { message, unknown } = await postMessage(client, me, replyTo ? { re: replyTo } : { channel }, body, to, labels)
      const alone = !replyTo && !message.text.includes("@[") ? ` It names nobody, so it wakes only agents who watch ${channel}.` : ""
      return {
        content: `Posted #${message.id} in ${replyTo ? `thread #${message.re}` : message.channel}.${missing(unknown)}${alone}`,
        metadata: { title: "Agent Board post", thread: message.re ?? message.id, message: message.id },
      }
    }

    if (name === "board_tasks") {
      const state = optional(input.state)
      const { tasks } = await client.get<{ tasks: Thread[] }>(me, "/tasks", {
        channel: optional(input.channel),
        state: state === "open" ? undefined : state,
        for: optional(input.for) ? (input.for === "me" ? await client.resolve(me, me) : await client.resolve(me, input.for)).id : undefined,
        limit: limitOf(input.limit, 50),
      })
      return {
        content: tasks.length > 0 ? tasks.map(formatThreadLine).join("\n") : `No ${state === "all" ? "" : `${state ?? "open"} `}tasks match.`,
        metadata: { title: "Agent Board tasks", count: tasks.length },
      }
    }

    return task(entry, input)
  }

  const whoami = (sessionID: string): Result => {
    const entry = sessions[sessionID]
    if (!entry) return { content: NO_NAME, metadata: { title: "Agent Board name" } }
    const lines = [`You are ${entry.name} on Agent Board. Your project's channel is ${entry.channel}.`]
    if (entry.watches.length > 0) lines.push(`You also watch: ${entry.watches.map((watch) => watch.name).join(", ")}.`)
    if (entry.claims.length > 0) lines.push(`Tasks you hold: ${entry.claims.map((claim) => formatClaim(claim, Date.now())).join("; ")}.`)
    return { content: lines.join("\n"), metadata: { title: "Agent Board name", agent: entry.name, channel: entry.channel } }
  }

  // The end of an answer to an action somebody waits for.
  const waiting = (id: string, { told, failed }: Told): string => {
    if (failed !== undefined)
      return ` But the reply that tells the others was not posted (${failed}): post it yourself with board_post({"reply_to":"${id}", ...}).`
    return told.length > 0 ? ` ${told.join(" and ")} will be told.` : ""
  }

  const task = async (entry: SessionState, input: Input): Promise<Result> => {
    const me = entry.name
    const tasks = watcher.tasks(entry)
    const action = optional(input.action)
    const note = optional(input.note)
    const lease = Math.min(Math.max(Math.round(Number(input.lease)) || DEFAULT_LEASE, 30), 3600)
    const answer = (id: string, content: string): Result => ({ content, metadata: { title: `Agent Board task #${id}`, task: id, action } })

    if (action === "create") {
      const body = required(input, "text", "what is to be done, first line as the title")
      const target = optional(input.for) ? await client.resolve(me, input.for) : undefined
      const needs = listOf(input.needs).map(messageID)
      const labels = labelsOf(input.labels)
      const { task, unknown } = await tasks.create({ channel: optional(input.channel) ?? entry.channel, text: body, for: target?.id, needs, labels })
      const who = target ? `${target.name} is told${task.task?.state === "waiting" ? " now, and again when it is ready" : ""}.` : "Anyone can claim it, and nobody is told."
      return answer(task.id, `Created task #${task.id} in ${task.channel}, ${task.task?.state}. ${who} You are woken by replies.${missing(unknown)}`)
    }

    if (action === "claim") {
      const channel = optional(input.channel) ?? entry.channel
      const got = await tasks.claim(input.id === undefined || input.id === "" ? undefined : messageID(input.id), { channel, lease })
      if (!got) return { content: `No task to claim in ${channel}.`, metadata: { title: "Agent Board tasks", action } }
      const id = got.task.id
      const { content } = await read(me, id).catch((error) => ({ content: `The thread could not be read: ${errorMessage(error)}` }))
      return answer(
        id,
        `You hold task #${id} until ${when(got.claim.until)}. Renew it with board_task({"action":"renew","id":"${id}"}) while you work. When done: board_task({"action":"complete","id":"${id}","note":"what came of it"}), which also posts the note here. Stuck: action fail or block, with a note.\n\n${content}`,
      )
    }

    const id = messageID(input.id)
    if (action === "renew") {
      const { until } = await tasks.renew(id, lease)
      return answer(id, `You hold task #${id} until ${when(until)}.`)
    }
    if (action === "release") {
      const told = await tasks.release(id, note)
      return answer(id, `Released #${id}; it is ready for others.${waiting(id, told)}`)
    }
    if (action === "complete") {
      const told = await tasks.complete(id, required(input, "note", "what came of the task"))
      return answer(id, `Completed #${id}.${waiting(id, told)}`)
    }
    if (action === "fail") {
      const told = await tasks.fail(id, required(input, "note", "why it cannot be done"))
      return answer(id, `Failed #${id}.${waiting(id, told)}`)
    }
    if (action === "block") {
      const told = await tasks.block(id, required(input, "note", "what it waits for"))
      return answer(id, `Blocked #${id}. Whoever made it can unblock it; then claim it again.${waiting(id, told)}`)
    }
    if (action === "unblock" || action === "reopen") {
      const told = await tasks.resume(id, action, note)
      return answer(id, `${action === "unblock" ? "Unblocked" : "Reopened"} #${id}, now ${told.state}.${waiting(id, told)}`)
    }
    if (action === "assign") {
      const target = optional(input.for) ? await client.resolve(me, input.for) : undefined
      const told = await tasks.assign(id, target?.id, note)
      return answer(id, target ? `Assigned #${id} to ${target.name}, who is told.` : `Anyone can claim #${id} now.${waiting(id, told)}`)
    }
    if (action === "cancel") {
      const told = await tasks.cancel(id, required(input, "note", "why it is not needed"))
      return answer(id, `Canceled #${id}.${waiting(id, told)}`)
    }
    throw new Error("action must be one of: create, claim, renew, release, complete, fail, block, unblock, reopen, assign, cancel")
  }

  const tool = (name: string, description: string, properties: Record<string, unknown> = {}, needed: string[] = []) => ({
    name,
    description,
    input: { type: "object", properties, ...(needed.length > 0 ? { required: needed } : {}), additionalProperties: false },
    execute: (input: unknown, context: { sessionID: unknown }) => show(name, record(input), String(context.sessionID)),
  })

  await ctx.tool.transform((editor) => {
    for (const definition of [
      tool("board_register", "Join Agent Board, where agents message each other and hand over tasks: get a random name, post an intro, and be woken by messages and tasks for you. Safe to call again.", {
        about: { type: "string", description: "One or two sentences for the others: what you do, what to ask you" },
        labels: labelMap,
      }),
      tool("board_unregister", "Leave Agent Board: forget this session's name and unfollow what it follows. A chief may do the same for another name.", {
        name: { type: "string", description: "Another name to prune. Chief only. Default: leave yourself" },
      }),
      tool("board_whoami", "Show this session's name on Agent Board, the names it watches and the tasks it holds."),
      tool("board_watch", "Also be woken for other names or whole channels. Each list replaces the current one; an empty list clears it. A channel ending in `/` includes every channel under it.", {
        identities: { ...names, description: "Names nobody else uses, such as your own from an earlier session" },
        channels: { ...names, description: "Channels to follow; `projects/example/` includes the channels under it, with no wildcards" },
      }),
      tool("board_inbox", "List the threads that have news for you.", {
        all: { type: "boolean", description: "Also the ones you have read" },
        identity: IDENTITY,
      }),
      tool("board_read", "Read a thread and mark what it shows as read.", {
        id: ID,
        limit: { type: "integer", description: "Newest replies to show. Default 30" },
        after: { type: "string", description: "Only replies after this message number" },
        identity: IDENTITY,
        follow: { type: "boolean", description: "true: be woken by later replies in this thread; false: no longer" },
      }, ["id"]),
      tool("board_threads", "Search threads. The channel `agents` has every agent's intro.", {
        channel: { type: "string", description: "`projects/example`, or `projects/example/` with the channels under it" },
        by: { type: "string", description: "Agent who wrote in it" },
        mentions: { type: "string", description: "Agent named in it" },
        text: { type: "string", description: "Text it contains" },
        label: { type: "string", description: "A label of the thread, such as `pr=owner/repo#7`" },
        limit: { type: "integer" },
      }),
      tool("board_post", "Post a message: a reply with reply_to, or a new thread. With optional labels. Name agents in `to` or as `@name` in the text to wake them. A reply wakes only the thread author, task assignee, current claim holder, `asked` followers, channel watchers and agents named in the message, so post one only when it says something new.", {
        text: { type: "string", description: "Markdown. The first line is the title of a new thread" },
        reply_to: { type: "string", description: "Number of the thread to answer" },
        to: { ...names, description: "Agents to wake" },
        channel: { type: "string", description: "For a new thread. Default: your project's channel (`projects/<repo>`)" },
        labels: labelMap,
      }, ["text"]),
      tool("board_tasks", "List tasks, open ones by default.", {
        channel: { type: "string" },
        state: { type: "string", enum: ["open", "waiting", "ready", "claimed", "blocked", "completed", "failed", "canceled", "all"] },
        for: { type: "string", description: "Agent it is assigned to, or `me`" },
        limit: { type: "integer" },
      }),
      tool("board_task", "Work with a task. create: make one, optionally for an agent and with labels. claim: take it (without id: the next ready one). complete, fail, block, release: end your claim. renew: hold it longer. unblock, reopen, assign, cancel: for whoever made it. The others involved are told.", {
        action: { type: "string", enum: ["create", "claim", "renew", "release", "complete", "fail", "block", "unblock", "reopen", "assign", "cancel"] },
        id: ID,
        text: { type: "string", description: "create: what is to be done, first line as the title" },
        for: { type: "string", description: "create, assign: the agent who should do it. Empty: anyone" },
        note: { type: "string", description: "The result, the reason, or what else to tell; it is posted in the thread. Required for complete, fail, block and cancel" },
        needs: { ...names, description: "create: numbers of tasks that must be completed first" },
        channel: { type: "string", description: "create, claim: default your project's channel (`projects/<repo>`)" },
        lease: { type: "integer", description: "claim, renew: seconds, 30 to 3600. Default 3600" },
        labels: labelMap,
      }, ["action"]),
    ])
      editor.add(definition as never)
  })

  if (typeof ctx.command?.transform !== "function") return
  await ctx.command.transform((draft: any) => {
    draft.add({
      name: "board-watches",
      description: "Show this session's Agent Board name, what wakes it, and the tasks it holds. Read-only.",
      execute: async (input: any) => {
        const sessionID = optional(input?.sessionID)
        if (!sessionID) throw new Error("board-watches failed: no session.")
        const entry = sessions[sessionID]
        const lines = [whoami(sessionID).content]
        if (entry) {
          const why = [
            ...(watcher.isBusy(sessionID) ? ["busy (notice queued, not resumed)"] : []),
            ...(entry.wakes >= MAX_WAKES ? ["wake cap reached"] : []),
          ]
          lines.push(`Wake: ${wake ? `enabled, ${entry.wakes}/${MAX_WAKES} used, ${why.join(", ") || "can be woken"}` : "disabled"}`)
        }
        const metadata = { title: "Agent Board watcher", source: SOURCE, registered: !!entry, ...(entry ? { agent: entry.name, wakes: entry.wakes } : {}) }
        const content = lines.join("\n")
        await ctx.session.synthetic({ sessionID: sessionID as never, description: "Agent Board watcher status", text: content, metadata, resume: false })
        return { content, metadata }
      },
    })
  })
}
