// fazuh.prompt — user prompts as records, not as plain text at the
// end of a reply. The server owns the tool, the record store, and the native
// question card; the Rune Prompts panel only reads and answers through RPC.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { cancelNativeForm, openNativeForm } from "./form.ts"
import {
  Contract,
  DEFAULT_SETTINGS,
  NUMERIC_SETTING_KEYS,
  SETTING_KEYS,
  type NumericSettingKey,
  type SettingKey,
  type SettingsInfo,
} from "./rpc.ts"
import {
  answerText,
  answersOfForm,
  DEFAULT_TIMER_SECONDS,
  dismissalText,
  dismissalsText,
  expiryText,
  isEmpty,
  isOutcomeChoice,
  kindOf,
  outcomeText,
  promptsOf,
  promptID,
  promptIDOfForm,
  statusOf,
  timerOf,
  type OutcomeChoice,
  type Prompt,
  type PromptOutcome,
  type Prompts,
} from "./shared.ts"
import {
  discordPayloadOf,
  discordTestPayload,
  discordWebhookHint,
  sendDiscordWebhook,
  validateDiscordWebhookUrl,
} from "./discord.ts"
import { acquireSendLease, PromptLockError, sendInFlight, withSessionLock, withSessionLockSync } from "./lock.ts"
import { dismissOldDecks, setupSettle, waitingDecks } from "../settle/plugin/src/server.ts"
import {
  appendPrompt,
  claimPrompt,
  promptsDir,
  readAllPromptsBySession,
  readMany,
  readUnresolved,
  readPrompts,
  updatePrompt,
} from "./store.ts"

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const DAY_MS = 24 * 60 * 60 * 1000
const SWEEP_INTERVAL_MS = 60 * 60 * 1000

/** The visibility toggles live beside the prompt records, in the current state home. */
function settingsFile(): string {
  return join(dirname(promptsDir()), "settings.json")
}

/** What settings.json holds, including the stored-only webhook URL. */
interface StoredSettings {
  openOnNewPrompt: boolean
  narrowNoAutoOpen: boolean
  discordWebhookEnabled: boolean
  autoDismissDays: number
  hideOldHours: number
  discordWebhookUrl?: string
}

function nonNegativeNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback
}

/** The stored settings. The URL stays here, server-side only. Removed keys are ignored. */
function readStoredSettings(): StoredSettings {
  try {
    const row = JSON.parse(readFileSync(settingsFile(), "utf8")) as Record<string, unknown> | null
    const url = typeof row?.discordWebhookUrl === "string" ? row.discordWebhookUrl.trim() : ""
    return {
      // Opt-in, so a missing or partial file means off here, unlike the
      // visibility defaults around it.
      openOnNewPrompt: row?.openOnNewPrompt === true,
      narrowNoAutoOpen: row?.narrowNoAutoOpen !== false,
      discordWebhookEnabled: row?.discordWebhookEnabled !== false,
      autoDismissDays: nonNegativeNumber(row?.autoDismissDays, DEFAULT_SETTINGS.autoDismissDays),
      hideOldHours: nonNegativeNumber(row?.hideOldHours, DEFAULT_SETTINGS.hideOldHours),
      ...(url ? { discordWebhookUrl: url } : {}),
    }
  } catch {
    return {
      openOnNewPrompt: DEFAULT_SETTINGS.openOnNewPrompt,
      narrowNoAutoOpen: DEFAULT_SETTINGS.narrowNoAutoOpen,
      discordWebhookEnabled: DEFAULT_SETTINGS.discordWebhookEnabled,
      autoDismissDays: DEFAULT_SETTINGS.autoDismissDays,
      hideOldHours: DEFAULT_SETTINGS.hideOldHours,
    }
  }
}

function writeStoredSettings(next: StoredSettings): void {
  const file = settingsFile()
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  renameSync(temp, file)
}

/**
 * The wire settings: the toggles, the retention numbers, and the webhook's
 * presence and hint.
 * The URL itself never leaves the server. Missing, partial, or broken
 * settings fall back to the shipped defaults.
 */
export function readSettings(): SettingsInfo {
  const stored = readStoredSettings()
  const validated = stored.discordWebhookUrl ? validateDiscordWebhookUrl(stored.discordWebhookUrl) : undefined
  const configured = validated?.ok === true
  return {
    openOnNewPrompt: stored.openOnNewPrompt,
    narrowNoAutoOpen: stored.narrowNoAutoOpen,
    discordWebhookEnabled: stored.discordWebhookEnabled,
    autoDismissDays: stored.autoDismissDays,
    hideOldHours: stored.hideOldHours,
    discordWebhookConfigured: configured,
    discordWebhookHint: configured ? discordWebhookHint(validated.href) : "",
  }
}

/** Validate one setting and persist it atomically, preserving the stored webhook URL. */
export function writeSetting(key: unknown, value: unknown): { ok: boolean; error?: string } {
  if (!SETTING_KEYS.includes(key as SettingKey)) return { ok: false, error: "invalid setting key" }
  if (NUMERIC_SETTING_KEYS.includes(key as NumericSettingKey)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      return { ok: false, error: "value must be a non-negative number" }
    }
  } else if (typeof value !== "boolean") {
    return { ok: false, error: "value must be a boolean" }
  }
  // Spread the raw stored settings, not the wire shape: the wire shape has no
  // URL, so spreading it here would drop a stored webhook on every flip. Old
  // removed keys are not part of StoredSettings and are dropped on write.
  writeStoredSettings({ ...readStoredSettings(), [key as SettingKey]: value })
  return { ok: true }
}

/** Store or clear the Discord webhook URL. Empty clears; errors never echo the value. */
export function writeDiscordWebhook(value: unknown): { ok: boolean; error?: string } {
  if (typeof value !== "string") return { ok: false, error: "Expected a Discord webhook URL like https://discord.com/api/webhooks/<id>/<token>." }
  const trimmed = value.trim()
  const rest: StoredSettings = { ...readStoredSettings() }
  delete rest.discordWebhookUrl
  if (!trimmed) {
    writeStoredSettings(rest)
    return { ok: true }
  }
  const validated = validateDiscordWebhookUrl(trimmed)
  if (!validated.ok) return { ok: false, error: validated.error }
  writeStoredSettings({ ...rest, discordWebhookUrl: validated.href })
  return { ok: true }
}

type BlockOutcome =
  | { type: "answered"; answers: Record<string, string> }
  | { type: "dismissed" }
  | { type: "deferred" }
  | { type: "aborted" }

type ChangedEvent =
  | { topic: "prompt"; sessionID: string; prompt: Prompt; created?: boolean }
  | { topic: "settings" }
  | { topic: "settle"; sessionID: string; deckID: string }

/**
 * Host state that must outlive one plugin setup. The server loads the plugin
 * per location, so a `prompt_user` call can run in one instance while its
 * answer RPC or form event lands on another. The waiter would then never
 * resolve and the session would stay blocked.
 */
interface PromptRuntime {
  blocked: Map<string, (outcome: BlockOutcome) => void>
  forms: Map<string, string>
  timers: Map<string, ReturnType<typeof setTimeout>>
  emit?: (event: ChangedEvent) => Promise<void>
  sweepTimer?: ReturnType<typeof setInterval>
}

const runtimeKey = Symbol.for("fazuh.prompt.runtime")
// A hot reload keeps the old global object on globalThis. Fill missing fields
// instead of replacing it, so pending waiters from the previous code survive.
const previous: Partial<PromptRuntime> = (globalThis as any)[runtimeKey] ?? {}
const runtime: PromptRuntime = ((globalThis as any)[runtimeKey] = {
  blocked: previous.blocked ?? new Map(),
  forms: previous.forms ?? new Map(),
  timers: previous.timers ?? new Map(),
  emit: previous.emit,
  sweepTimer: previous.sweepTimer,
})

const promptInput = {
  type: "object",
  properties: {
    description: { type: "string", minLength: 1, maxLength: 35 },
    block: {
      type: "boolean",
      default: false,
      description:
        "Wait for the answer in this turn. Off by default: omit it so the call returns immediately and the answer arrives as a new message. Set it only when the user explicitly asks to wait. Requires at least one question; the tool result then carries the answer, dismissal, or deferral.",
    },
    timer: {
      type: ["number", "null"],
      minimum: 0,
      description:
        "Seconds until an expiry notice if the prompt is still unanswered. Omit for the 3600-second default; null disables the timer. Expiry only notifies the owning session: it never answers, closes, dismisses, or approves the prompt, which stays answerable afterwards.",
    },
    procedures: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          steps: { type: "array", items: { type: "string" } },
        },
        required: ["title", "steps"],
        additionalProperties: false,
      },
    },
    questions: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          body: { type: "string" },
          recommendation: { type: "string" },
          // Aliases from the `question` tool, mapped in promptsOf: header is
          // title, question is body, options are listed in the body.
          header: { type: "string" },
          question: { type: "string" },
          options: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: { type: "string" },
                description: { type: "string" },
              },
              required: ["label"],
              additionalProperties: false,
            },
          },
          multiple: { type: "boolean" },
          custom: { type: "boolean" },
        },
        additionalProperties: false,
      },
    },
  },
  required: ["description"],
  // No top-level oneOf: execute() enforces one kind per call and refuses both
  // properties even when one array is empty. The Code Mode catalog rendered
  // this tool's signature as `unknown` (2026-12-11), so the tool description
  // carries the shape and an example either way.
  additionalProperties: false,
} as const

/** The required short label: trimmed, non-empty, at most 35 characters. */
function shortDescription(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.trim() : ""
  return text && text.length <= 35 ? text : undefined
}

/** The timer a call asks for: omitted means the default, null means none, otherwise non-negative seconds. */
function timerInput(value: unknown): { ok: true; timer: number | null } | { ok: false } {
  if (value === undefined) return { ok: true, timer: DEFAULT_TIMER_SECONDS }
  if (value === null) return { ok: true, timer: null }
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return { ok: true, timer: value }
  return { ok: false }
}

export default {
  id: "fazuh.prompt",
  setup: async (ctx: any) => {
    function emitChanged(prompt: Prompt, created = false): void {
      if (!runtime.emit) return
      void runtime
        .emit({
          topic: "prompt",
          sessionID: prompt.sessionID,
          prompt,
          ...(created ? { created: true } : {}),
        })
        .catch((cause) =>
          console.error(`[prompt] emit failed: ${message(cause)}`),
        )
    }

    function emitDeckChanged(entry: { id: string; sessionID: string }): void {
      if (!runtime.emit) return
      void runtime
        .emit({ topic: "settle", sessionID: entry.sessionID, deckID: entry.id })
        .catch((cause) => console.error(`[prompt] deck emit failed: ${message(cause)}`))
    }

    /**
     * Fire-and-forget Discord notification for one new prompt. Reads the
     * stored URL fresh, resolves the session title best-effort, and never
     * throws or delays the tool result: failures log the status only.
     */
    async function notifyNewPrompt(prompt: Prompt): Promise<void> {
      try {
        const stored = readStoredSettings()
        if (!stored.discordWebhookEnabled) return
        const url = stored.discordWebhookUrl
        if (!url) return
        const validated = validateDiscordWebhookUrl(url)
        if (!validated.ok) return
        let sessionTitle: string | undefined
        try {
          if (typeof ctx?.session?.get === "function") {
            const resolved: any = await ctx.session.get({ sessionID: prompt.sessionID })
            const info = resolved?.data ?? resolved
            if (typeof info?.title === "string" && info.title.trim()) sessionTitle = info.title
          }
        } catch {
          sessionTitle = undefined
        }
        const result = await sendDiscordWebhook(validated.href, discordPayloadOf(prompt, sessionTitle))
        if (!result.ok) console.error(`[prompt] discord notification failed: ${result.error}`)
      } catch {
        // A notification must never surface in the prompt flow.
      }
    }

    function dropForm(sessionID: string, promptID: string): void {
      const formID = runtime.forms.get(promptID)
      if (formID) void cancelNativeForm(sessionID, formID)
      runtime.forms.delete(promptID)
    }

    /**
     * The host shows one question card at a time and queues the rest. Reopening
     * a card means replacing the one on screen, so close every card this plugin
     * opened in the session before showing the new one. A prompt's record stays
     * unanswered; only its card goes away.
     */
    async function closeSessionForms(sessionID: string): Promise<void> {
      const owned = new Set(readPrompts(sessionID).map((prompt) => prompt.id))
      const pending: Promise<void>[] = []
      for (const [promptID, formID] of runtime.forms) {
        if (!owned.has(promptID)) continue
        pending.push(cancelNativeForm(sessionID, formID))
        runtime.forms.delete(promptID)
      }
      await Promise.all(pending)
    }

    /** Stop a prompt's pending expiry wakeup, if this process holds one. */
    function cancelTimer(promptID: string): void {
      const handle = runtime.timers.get(promptID)
      if (handle !== undefined) clearTimeout(handle)
      runtime.timers.delete(promptID)
    }

    /**
     * Arm one prompt's expiry wakeup from its stored deadline. The deadline,
     * not this handle, is the authority: a settle in another process, or a
     * reopen that replaced the deadline, makes the wakeup a no-op or a re-arm.
     */
    function armTimer(prompt: Prompt): void {
      cancelTimer(prompt.id)
      const deadline = prompt.timerExpiresAt
      if (timerOf(prompt) == null || deadline == null || prompt.expiredAt != null) return
      const delay = Math.max(0, deadline - Date.now())
      // setTimeout overflows past ~24.8 days; wake at the cap and re-arm.
      const handle = setTimeout(
        () => void expireTimer(prompt.sessionID, prompt.id, deadline, handle),
        Math.min(delay, 2_147_483_647),
      )
      runtime.timers.set(prompt.id, handle)
      const unref = (handle as { unref?: unknown }).unref
      if (typeof unref === "function") unref.call(handle)
    }

    /**
     * The timer fired: claim the expiry once, under the session lock, only
     * while the prompt is still pending at this deadline, then notify the
     * owning session with a non-waking synthetic, like a dismissal notice.
     * Expiry changes no status semantics: the record stays pending and
     * answerable, and the notice carries no answer or approval.
     */
    async function expireTimer(
      sessionID: string,
      promptID: string,
      deadline: number,
      handle: ReturnType<typeof setTimeout>,
    ): Promise<void> {
      const current = readPrompts(sessionID).find((item) => item.id === promptID)
      if (!current || timerOf(current) == null || current.timerExpiresAt !== deadline) return
      if (current.expiredAt != null || statusOf(current) !== "pending") return
      if (Date.now() < deadline) {
        armTimer(current)
        return
      }
      let expired: Prompt | undefined
      try {
        expired = await withSessionLock(sessionID, () =>
          claimPrompt(
            sessionID,
            promptID,
            (item) =>
              timerOf(item) == null ||
              item.timerExpiresAt !== deadline ||
              item.expiredAt != null ||
              statusOf(item) !== "pending",
            (item) => ({ ...item, expiredAt: Date.now(), revision: (item.revision ?? 0) + 1 }),
          ),
        )
      } catch (error) {
        console.error(`[prompt] timer expiry failed: ${message(error)}`)
        return
      }
      if (!expired) return
      if (runtime.timers.get(promptID) === handle) runtime.timers.delete(promptID)
      emitChanged(expired)
      try {
        await ctx.session.synthetic({ sessionID, text: expiryText(expired), resume: false })
      } catch (error) {
        console.error(`[prompt] expiry notice failed: ${message(error)}`)
      }
    }

    /** One answer per record, then either the waiter or the reporting session. */
    async function settleAnswer(
      sessionID: string,
      promptID: string,
      answers: Record<string, string>,
      mode: "steer" | "queue",
    ) {
      const prompt = readPrompts(sessionID).find((item) => item.id === promptID)
      if (!prompt) return { ok: false, delivered: false, error: "prompt not found" }
      if (prompt.reportingAt != null) {
        return { ok: false, delivered: false, error: "An outcome is being sent. Mark it sent or retry it first." }
      }
      // One answer per record. A second call comes from a repeated keybind, a
      // leaked handler, or the native card and the panel being answered both.
      // The session lock makes the read-modify-write atomic across processes,
      // and the claim check re-tests a report claim that landed in between.
      let claimed: Prompt | undefined
      try {
        claimed = await withSessionLock(sessionID, () =>
          claimPrompt(
            sessionID,
            promptID,
            (current) => Boolean(current.answeredAt) || current.reportingAt != null,
            (current) => ({
              ...current,
              // Only a released delivery leaves earlier answers: they were never sent.
              answers,
              answeredAt: Date.now(),
              revision: (current.revision ?? 0) + 1,
            }),
          ),
        )
      } catch (error) {
        if (error instanceof PromptLockError) return { ok: false, delivered: false, error: error.message }
        throw error
      }
      if (!claimed) {
        const current = readPrompts(sessionID).find((item) => item.id === promptID)
        if (current?.reportingAt != null) {
          return { ok: false, delivered: false, error: "An outcome is being sent. Mark it sent or retry it first." }
        }
        return { ok: true, delivered: false, duplicate: true }
      }
      cancelTimer(promptID)
      emitChanged(claimed)
      const waiter = runtime.blocked.get(promptID)
      if (waiter) {
        dropForm(sessionID, promptID)
        runtime.blocked.delete(promptID)
        waiter({ type: "answered", answers })
        return { ok: true, delivered: true }
      }
      let delivered = false
      let error: string | undefined
      try {
        await ctx.session.prompt({ sessionID, text: answerText(claimed, answers), delivery: mode })
        delivered = true
        // Kept until the answer is delivered: a failed send leaves it usable.
        dropForm(sessionID, promptID)
      } catch (cause) {
        error = message(cause)
        // Nothing reached the agent, so release the claim and let the next
        // answer try again.
        const released = await withSessionLock(sessionID, () =>
          updatePrompt(sessionID, promptID, (current) => ({
            ...current,
            answeredAt: undefined,
            revision: (current.revision ?? 0) + 1,
          })),
        ).catch(() => undefined)
        if (released) {
          emitChanged(released)
          armTimer(released)
        }
      }
      return { ok: true, delivered, ...(error ? { error } : {}) }
    }

    /** Why a procedure outcome cannot be sent, or nothing when it can. */
    function reportRefusal(prompt: Prompt):
      | { ok: false; duplicate?: boolean; unconfirmed?: boolean; error: string }
      | undefined {
      if (kindOf(prompt) !== "procedure") {
        return { ok: false, error: "Only procedure prompts can report an outcome." }
      }
      if (prompt.dismissedAt != null) return { ok: false, error: "The prompt was dismissed." }
      if (prompt.answeredAt != null) return { ok: false, error: "The prompt already has an answer." }
      if (prompt.reportedAt != null) {
        return { ok: false, duplicate: true, error: "The outcome was already sent." }
      }
      if (prompt.reportingAt != null) {
        return {
          ok: false,
          unconfirmed: true,
          error: "An earlier outcome may have been sent. Resolve it in the Prompts panel before retrying.",
        }
      }
      return undefined
    }

    /** Claim, then deliver; a throw can follow an enqueue, so the claim stays for manual reconcile. */
    async function settleReport(sessionID: string, promptID: string, comment: string, choice: unknown) {
      const body = String(comment ?? "").trim()
      let picked: OutcomeChoice | undefined
      if (choice !== undefined && choice !== null && choice !== "") {
        if (!isOutcomeChoice(choice)) return { ok: false, error: "Invalid outcome choice." }
        picked = choice
      }
      // A choice can stand alone; free text needs no choice.
      if (!picked && !body) {
        return { ok: false, error: "A comment is required when no outcome is chosen." }
      }
      const prompt = readPrompts(sessionID).find((item) => item.id === promptID)
      if (!prompt) return { ok: false, error: "Prompt not found in that session." }
      const refusal = reportRefusal(prompt)
      if (refusal) return refusal

      // One delivery per record across every server sharing the state dir. The
      // delivery lock is the cross-process mutex: the kernel drops a dead
      // owner's lock, and the claim it left is settled by the user, never
      // resent automatically.
      let lease: Awaited<ReturnType<typeof acquireSendLease>>
      try {
        lease = await acquireSendLease(sessionID, promptID)
      } catch (error) {
        if (error instanceof PromptLockError) return { ok: false, error: error.message }
        throw error
      }
      if (!lease) {
        const current = readPrompts(sessionID).find((item) => item.id === promptID)
        return current
          ? (reportRefusal(current) ?? {
              ok: false,
              unconfirmed: true,
              error: "Another outcome is being sent. Wait for it to finish, then check the record.",
            })
          : { ok: false, error: "Prompt not found in that session." }
      }

      const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      const pending: PromptOutcome = { ...(picked ? { choice: picked } : {}), comment: body, at: Date.now() }
      let claimed: Prompt | undefined
      let refusalNow: any
      try {
        const started = await withSessionLock(sessionID, () => {
          const current = readPrompts(sessionID).find((item) => item.id === promptID)
          if (!current) return { refusal: { ok: false as const, error: "Prompt not found in that session." } }
          const refused = reportRefusal(current)
          if (refused) return { refusal: refused }
          const next = claimPrompt(
            sessionID,
            promptID,
            (item) => reportRefusal(item) !== undefined,
            (item) => ({
              ...item,
              reportingAt: Date.now(),
              reportToken: token,
              pendingOutcome: pending,
              revision: (item.revision ?? 0) + 1,
            }),
          )
          if (!next) {
            const latest = readPrompts(sessionID).find((item) => item.id === promptID)
            return {
              refusal: latest
                ? (reportRefusal(latest) ?? { ok: false as const, error: "Could not start the report." })
                : { ok: false as const, error: "Prompt not found in that session." },
            }
          }
          return { claimed: next }
        })
        claimed = started.claimed
        refusalNow = started.refusal
      } catch (error) {
        lease.release()
        if (error instanceof PromptLockError) return { ok: false, error: error.message }
        throw error
      }
      if (!claimed) {
        lease.release()
        return refusalNow ?? { ok: false, error: "Could not start the report." }
      }

      cancelTimer(promptID)
      try {
        // The claim is stored but not announced: a mid-send reload must not
        // offer a release for a send that is still running. A settled throw is
        // announced so the user can resolve it.
        try {
          await ctx.session.prompt({
            sessionID: claimed.sessionID,
            text: outcomeText(claimed, body, picked),
            delivery: "steer",
          })
        } catch {
          emitChanged(claimed)
          return {
            ok: false,
            unconfirmed: true,
            error: "The outcome may not have reached the agent. Check the conversation, then mark it sent or retry in the Prompts panel.",
          }
        }

        const finalized = await withSessionLock(sessionID, () => {
          const at = Date.now()
          const current = readPrompts(sessionID).find((item) => item.id === promptID)
          if (!current) {
            return {
              result: {
                ok: false,
                delivered: true,
                reported: false,
                error: "The outcome reached the agent, but the record is gone. Do not resend it.",
              },
            }
          }
          if (current.reportToken === token) {
            const saved = claimPrompt(
              sessionID,
              promptID,
              (item) => item.reportToken !== token,
              (item) => ({
                ...item,
                reportingAt: undefined,
                reportToken: undefined,
                pendingOutcome: undefined,
                reportedAt: at,
                outcome: pending,
                revision: (item.revision ?? 0) + 1,
              }),
            )
            if (saved) return { saved }
          }
          if (current.reportedAt != null) return { result: { ok: true, delivered: true, reported: true } }
          if (current.reportToken != null) {
            return {
              result: {
                ok: false,
                delivered: true,
                unconfirmed: true,
                error: "The outcome was delivered while a newer attempt was in progress. Check the record.",
              },
            }
          }
          // Released as not delivered while the send was in flight; the message did land.
          const late = claimPrompt(
            sessionID,
            promptID,
            (next) =>
              next.reportedAt != null ||
              next.reportToken != null ||
              next.answeredAt != null ||
              next.dismissedAt != null,
            (next) => ({
              ...next,
              reportingAt: undefined,
              reportToken: undefined,
              pendingOutcome: undefined,
              reportedAt: at,
              outcome: pending,
              revision: (next.revision ?? 0) + 1,
            }),
          )
          if (late) return { saved: late, late: true }
          return {
            result: {
              ok: false,
              delivered: true,
              unconfirmed: true,
              error: "The outcome was delivered after the record changed. Check it before retrying.",
            },
          }
        })
        if (finalized.saved) {
          emitChanged(finalized.saved)
          return finalized.late ? { ok: true, delivered: true, reported: true } : { ok: true, reported: true }
        }
        return finalized.result
      } finally {
        lease.release()
      }
    }

    /**
     * Resolve one claim by token: mark it sent, or release it for an explicit
     * retry. A send in another process holds the delivery lock, so a released
     * claim can never race a live delivery; the kernel drops a dead owner's lock.
     */
    async function settleResolve(sessionID: string, promptID: string, delivered: boolean, reportToken?: string) {
      try {
        if (await sendInFlight(sessionID, promptID)) {
          return { ok: false, error: "The outcome is still being sent. Wait for it to finish." }
        }
      } catch (error) {
        // A delivery lock that cannot be read is not evidence that nothing is
        // being sent, so the resolve is refused rather than allowed to release
        // a live claim into a duplicate retry.
        if (error instanceof PromptLockError) return { ok: false, error: error.message }
        throw error
      }
      try {
        return await withSessionLock(sessionID, () => settleResolveLocked(sessionID, promptID, delivered, reportToken))
      } catch (error) {
        if (error instanceof PromptLockError) return { ok: false, error: error.message }
        throw error
      }
    }

    function settleResolveLocked(sessionID: string, promptID: string, delivered: boolean, reportToken?: string) {
      const prompt = readPrompts(sessionID).find((item) => item.id === promptID)
      if (!prompt) return { ok: false, error: "Prompt not found in that session." }
      if (kindOf(prompt) !== "procedure") {
        return { ok: false, error: "Only procedure prompts can report an outcome." }
      }
      if (delivered) {
        if (prompt.reportedAt != null) return { ok: true }
        if (prompt.reportingAt == null) return { ok: false, error: "No outcome is waiting to be marked sent." }
        if (prompt.reportToken != null && reportToken !== prompt.reportToken) {
          return { ok: false, error: "The claim changed. Check the record and try again." }
        }
        const pending = prompt.pendingOutcome
        if (!pending) return { ok: false, error: "No saved outcome to mark as sent." }
        const at = Date.now()
        const saved = claimPrompt(
          sessionID,
          promptID,
          (current) =>
            current.reportedAt != null ||
            current.reportingAt == null ||
            current.reportToken !== prompt.reportToken ||
            current.pendingOutcome == null,
          (current) => ({
            ...current,
            reportingAt: undefined,
            reportToken: undefined,
            pendingOutcome: undefined,
            reportedAt: at,
            outcome: pending,
            revision: (current.revision ?? 0) + 1,
          }),
        )
        if (!saved) {
          const current = readPrompts(sessionID).find((item) => item.id === promptID)
          if (current?.reportedAt != null) return { ok: true }
          return { ok: false, error: "The record changed before it could be marked sent." }
        }
        emitChanged(saved)
        return { ok: true }
      }
      if (prompt.reportingAt == null) return { ok: true }
      if (prompt.reportToken != null && reportToken !== prompt.reportToken) {
        return { ok: false, error: "The claim changed. Check the record and try again." }
      }
      const released = claimPrompt(
        sessionID,
        promptID,
        (current) => current.reportingAt == null || current.reportToken !== prompt.reportToken,
        (current) => ({
          ...current,
          reportingAt: undefined,
          reportToken: undefined,
          revision: (current.revision ?? 0) + 1,
        }),
      )
      if (!released) return { ok: false, error: "The claim changed before it could be released." }
      emitChanged(released)
      armTimer(released)
      return { ok: true }
    }

    // Dismissal notices (#28): one synthetic per dismissed prompt, or one
    // per session for dismissAll, with resume:false and no steer delivery so
    // an idle agent is not woken. A failed send leaves the dismissal standing.
    async function notifyDismissed(sessionID: string, text: string): Promise<void> {
      try {
        await ctx.session.synthetic({ sessionID, text, resume: false })
      } catch (error) {
        console.error(`[prompt] dismissal notice failed: ${message(error)}`)
      }
    }

    async function settleDismiss(
      sessionID: string,
      promptID: string,
      notify = true,
    ): Promise<{ ok: boolean; error?: string; duplicate?: boolean; prompt?: Prompt; blocked?: boolean }> {
      let updated: Prompt | undefined
      try {
        updated = await withSessionLock(sessionID, () => {
          const prompt = readPrompts(sessionID).find((item) => item.id === promptID)
          if (!prompt) return undefined
          if (prompt.reportingAt != null) return undefined
          // The claim is the first transition to dismissed: an answered,
          // reported or already-dismissed record takes no second stamp, so a
          // repeated dismissal sends no second notice.
          return claimPrompt(
            sessionID,
            promptID,
            (current) =>
              current.dismissedAt != null || current.answeredAt != null || current.reportedAt != null,
            (current) => ({
              ...current,
              dismissedAt: Date.now(),
              revision: (current.revision ?? 0) + 1,
            }),
          )
        })
      } catch (error) {
        if (error instanceof PromptLockError) return { ok: false, error: error.message }
        throw error
      }
      if (!updated) {
        const prompt = readPrompts(sessionID).find((item) => item.id === promptID)
        if (!prompt) return { ok: false, error: "Prompt not found in that session." }
        if (prompt.reportingAt != null) {
          return { ok: false, error: "An outcome is being sent. Mark it sent or retry it first." }
        }
        // Already settled: no stamp and no notice. A waiter still registered
        // here (a cross-process race) resolves as dismissed.
        const waiter = runtime.blocked.get(promptID)
        if (waiter && prompt.dismissedAt != null) {
          runtime.blocked.delete(promptID)
          waiter({ type: "dismissed" })
        }
        return { ok: true, duplicate: true }
      }
      const waiter = runtime.blocked.get(promptID)
      runtime.blocked.delete(promptID)
      dropForm(sessionID, promptID)
      cancelTimer(promptID)
      emitChanged(updated)
      waiter?.({ type: "dismissed" })
      // A blocking prompt already reports the dismissal as its tool result;
      // only a non-blocking record gets the synthetic notice.
      if (notify && !waiter) await notifyDismissed(sessionID, dismissalText(updated))
      return { ok: true, prompt: updated, blocked: waiter != null }
    }

    /**
     * Silently dismiss unresolved prompts and waiting decks older than the
     * configured autoDismissDays. Includes deferred prompts and resolves
     * blocking waiters; skips answered, reported, dismissed, and reporting
     * records, and sends no dismissal notice. 0 disables the sweep.
     */
    async function sweepOldDecisions(now = Date.now()): Promise<number> {
      const days = readSettings().autoDismissDays
      if (!(days > 0)) return 0
      const cutoff = now - days * DAY_MS
      let count = 0
      for (const { sessionID, prompts: records } of readAllPromptsBySession()) {
        for (const record of records) {
          if (!(record.at < cutoff)) continue
          if (
            record.answeredAt != null ||
            record.dismissedAt != null ||
            record.reportedAt != null ||
            record.reportingAt != null
          ) {
            continue
          }
          try {
            const result = await settleDismiss(sessionID, record.id, false)
            if (result.ok && result.prompt) count++
          } catch (error) {
            console.error(`[prompt] auto-dismiss failed for ${record.id}: ${message(error)}`)
          }
        }
      }
      try {
        count += await dismissOldDecks(ctx, cutoff, emitDeckChanged)
      } catch (error) {
        console.error(`[prompt] deck sweep failed: ${message(error)}`)
      }
      return count
    }

    async function settleDefer(sessionID: string, promptID: string) {
      let updated: Prompt | undefined
      try {
        updated = await withSessionLock(sessionID, () => {
          const prompt = readPrompts(sessionID).find((item) => item.id === promptID)
          if (!prompt) return undefined
          if (prompt.reportingAt != null) return undefined
          if (prompt.answeredAt != null || prompt.dismissedAt != null) return undefined
          return updatePrompt(sessionID, promptID, (current) => ({
            ...current,
            deferredAt: Date.now(),
            revision: (current.revision ?? 0) + 1,
          }))
        })
      } catch (error) {
        if (error instanceof PromptLockError) return { ok: false, error: error.message }
        throw error
      }
      if (!updated) {
        const prompt = readPrompts(sessionID).find((item) => item.id === promptID)
        if (prompt?.reportingAt != null) {
          return { ok: false, error: "An outcome is being sent. Mark it sent or retry it first." }
        }
        // A missing record is a no-op deferral, as before.
        return { ok: true }
      }
      const waiter = runtime.blocked.get(promptID)
      runtime.blocked.delete(promptID)
      dropForm(sessionID, promptID)
      cancelTimer(promptID)
      emitChanged(updated)
      waiter?.({ type: "deferred" })
      return { ok: true }
    }

    /** Reopen one prompt, or the newest unanswered one, as a fresh card. */
    async function reopenLatest(sessionID: string, promptID?: string): Promise<{ ok: boolean; reason?: string }> {
      if (!sessionID) return { ok: false, reason: "no session" }
      const prompts = readPrompts(sessionID)
      const target = promptID
        ? prompts.find((item) => item.id === promptID)
        : prompts
            .slice()
            .reverse()
            .find(
              (prompt) =>
                !prompt.answeredAt &&
                !prompt.dismissedAt &&
                (prompt.prompts?.questions?.length ?? 0) > 0,
            )
      if (!target) {
        return {
          ok: false,
          reason: promptID ? "That prompt is no longer available." : "No unanswered prompts in this session.",
        }
      }
      if (!(target.prompts?.questions?.length ?? 0)) {
        return { ok: false, reason: "That prompt has no questions to show as a card." }
      }
      await closeSessionForms(sessionID)
      const opened = await openNativeForm(target, true)
      if (!opened?.created) return { ok: false, reason: "Could not reopen the prompt as a question card." }
      runtime.forms.set(target.id, opened.id)
      // A successful reopen clears a deferral and any expiry, and starts
      // the prompt's timer fresh from now. A null timer stays null.
      const seconds = timerOf(target)
      if (target.deferredAt || target.expiredAt != null || seconds != null) {
        const updated = await withSessionLock(sessionID, () =>
          claimPrompt(
            sessionID,
            target.id,
            (current) => JSON.stringify(current) !== JSON.stringify(target),
            (current) => ({
              ...current,
              deferredAt: undefined,
              expiredAt: undefined,
              timerExpiresAt: seconds == null ? undefined : Date.now() + seconds * 1000,
              revision: (current.revision ?? 0) + 1,
            }),
          ),
        ).catch(() => undefined)
        if (updated) {
          emitChanged(updated)
          armTimer(updated)
        }
      }
      return { ok: true }
    }

    /**
     * What the header button lists: every unresolved prompt and waiting deck across
     * sessions, with each session's title and folder. A record whose session is
     * gone or archived waits on nobody, so it is left out.
     */
    async function pendingDecisions() {
      const prompts = readUnresolved().map(({ reportToken: _token, ...prompt }) => prompt)
      let decks: Awaited<ReturnType<typeof waitingDecks>> = []
      try {
        decks = await waitingDecks(ctx)
      } catch (error) {
        console.error(`[prompt] deck scan failed: ${message(error)}`)
      }
      const sessions = new Map<string, Record<string, unknown>>()
      const ids = [...new Set([...prompts, ...decks].map((item) => item.sessionID))]
      await Promise.all(
        ids.map(async (sessionID) => {
          try {
            const resolved: any = await ctx.session.get({ sessionID })
            const info = resolved?.data ?? resolved
            if (!info || info.time?.archived != null) return
            sessions.set(sessionID, {
              id: sessionID,
              title: typeof info.title === "string" ? info.title : "",
              directory: typeof info.location?.directory === "string" ? info.location.directory : "",
              ...(info.parentID ? { parentID: info.parentID } : {}),
            })
          } catch (error) {
            // A deleted session is expected; anything else hides real decisions.
            if ((error as { _tag?: string })?._tag !== "SessionNotFoundError") {
              console.error(`[prompt] session lookup failed for ${sessionID}: ${message(error)}`)
            }
          }
        }),
      )
      return {
        prompts: prompts.filter((item) => sessions.has(item.sessionID)),
        decks: decks.filter((item) => sessions.has(item.sessionID)),
        sessions: [...sessions.values()],
      }
    }

    if (typeof ctx.rpc?.register !== "function") {
      console.error("[prompt] ctx.rpc.register is unavailable; the view cannot list prompts")
    } else {
      try {
        const registration = await ctx.rpc.register(Contract, {
          list: async (input: any) => {
            const ids = Array.isArray(input?.sessionIDs)
              ? input.sessionIDs.filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
              : []
            return { prompts: readMany(ids.slice(0, 200)) }
          },
          pending: async () => pendingDecisions(),
          answer: async (input: any) => {
            const sessionID = String(input?.sessionID ?? "")
            const promptID = String(input?.promptID ?? "")
            const mode = input?.mode === "queue" ? "queue" : "steer"
            const raw = input?.answers && typeof input.answers === "object" ? input.answers : {}
            const answers: Record<string, string> = {}
            for (const [key, value] of Object.entries(raw)) {
              if (typeof value === "string" && value.trim()) answers[key] = value.trim()
            }
            return settleAnswer(sessionID, promptID, answers, mode)
          },
          dismiss: async (input: any) => {
            const result = await settleDismiss(
              String(input?.sessionID ?? ""),
              String(input?.promptID ?? ""),
            )
            return { ok: result.ok, ...(result.error ? { error: result.error } : {}) }
          },
          defer: async (input: any) => settleDefer(String(input?.sessionID ?? ""), String(input?.promptID ?? "")),
          resolveReport: async (input: any) =>
            settleResolve(
              String(input?.sessionID ?? ""),
              String(input?.promptID ?? ""),
              input?.delivered === true,
              typeof input?.reportToken === "string" ? input.reportToken : undefined,
            ),
          report: async (input: any) =>
            settleReport(
              String(input?.sessionID ?? ""),
              String(input?.promptID ?? ""),
              typeof input?.comment === "string" ? input.comment : "",
              input?.choice,
            ),
          reopen: async (input: any) =>
            reopenLatest(
              String(input?.sessionID ?? ""),
              typeof input?.promptID === "string" ? input.promptID : undefined,
            ),
          dismissAll: async (input: any) => {
            const ids = Array.isArray(input?.sessionIDs)
              ? input.sessionIDs.filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
              : []
            let count = 0
            for (const sessionID of ids.slice(0, 200)) {
              // Dismissals (#28) coalesce to one notice per session: claim
              // each record silently, then send a single batch naming the
              // non-blocking ones. A blocking prompt resolves its waiter as
              // dismissed and stays out of the batch.
              const noticed: Prompt[] = []
              // Read first: settleDismiss emits a changed event and closes any
              // open card, so the snapshot keeps this pass to its own prompts.
              for (const prompt of readPrompts(sessionID)) {
                if (
                  prompt.answeredAt ||
                  prompt.dismissedAt ||
                  prompt.reportedAt ||
                  prompt.reportingAt != null
                ) {
                  continue
                }
                const result = await settleDismiss(sessionID, prompt.id, false)
                if (!result.ok || !result.prompt) continue
                count++
                if (!result.blocked) noticed.push(result.prompt)
              }
              if (noticed.length) await notifyDismissed(sessionID, dismissalsText(noticed))
            }
            return { ok: true, count }
          },
          getSettings: async () => readSettings(),
          setSetting: async (input: any) => {
            const result = writeSetting(input?.key, input?.value)
            if (result.ok) {
              void registration.events.emit("changed", { topic: "settings" }).catch((cause: unknown) =>
                console.error(`[prompt] settings emit failed: ${message(cause)}`),
              )
              await sweepOldDecisions().catch((cause: unknown) =>
                console.error(`[prompt] auto-dismiss sweep failed: ${message(cause)}`),
              )
            }
            return result
          },
          setDiscordWebhook: async (input: any) => {
            const result = writeDiscordWebhook(input?.value)
            if (result.ok) {
              void registration.events.emit("changed", { topic: "settings" }).catch((cause: unknown) =>
                console.error(`[prompt] settings emit failed: ${message(cause)}`),
              )
            }
            return result
          },
          testDiscordWebhook: async () => {
            const stored = readStoredSettings().discordWebhookUrl
            const validated = stored ? validateDiscordWebhookUrl(stored) : undefined
            if (!validated?.ok) return { ok: false, error: "No Discord webhook is configured." }
            const result = await sendDiscordWebhook(validated.href, discordTestPayload())
            if (!result.ok) console.error(`[prompt] discord test failed: ${result.error}`)
            return result.ok ? { ok: true } : { ok: false, error: result.error }
          },
        })
        runtime.emit = (event) => registration.events.emit("changed", event)
      } catch (error) {
        console.error(`[prompt] RPC registration failed: ${message(error)}`)
      }
    }

    // The native card is answered on any client, including ones with no
    // plugin UI half. Settle the same record the RPC handlers settle.
    try {
      if (typeof ctx?.event?.subscribe === "function") {
        const stream = ctx.event.subscribe({ types: ["form.replied", "form.cancelled"] })
        if (stream) {
          void (async () => {
            for await (const event of stream) {
              const promptID = promptIDOfForm(String(event?.data?.id ?? ""))
              if (!promptID) continue
              const sessionID = String(event?.data?.sessionID ?? "")
              if (!sessionID) continue
              // One event that cannot be settled must not end the subscription.
              try {
                if (event.type === "form.replied") {
                  await settleAnswer(sessionID, promptID, answersOfForm(event?.data?.answer), "steer")
                } else if (event.type === "form.cancelled") {
                  await settleDefer(sessionID, promptID)
                }
              } catch (error) {
                console.error(`[prompt] ${event.type} for ${promptID} failed: ${message(error)}`)
              }
            }
          })()
        }
      }
    } catch (error) {
      console.error(`[prompt] form event subscription failed: ${message(error)}`)
    }

    function save(sessionID: string, description: string, prompts: Prompts, timer: number | null): Prompt {
      const at = Date.now()
      const prompt: Prompt = {
        id: promptID(),
        sessionID,
        at,
        title: "",
        description,
        prompts,
        timer,
        ...(timer == null ? {} : { timerExpiresAt: at + timer * 1000 }),
      }
      prompt.title = prompts.questions?.[0]?.title ?? prompts.procedures?.[0]?.title ?? "Prompts"
      withSessionLockSync(sessionID, () => appendPrompt(prompt))
      return prompt
    }

    async function openCard(prompt: Prompt, reopen = false): Promise<boolean> {
      const opened = await openNativeForm(prompt, reopen)
      if (!opened) return false
      runtime.forms.set(prompt.id, opened.id)
      return true
    }

    await ctx.tool.transform((tools: any) => {
      tools.add({
        name: "prompt_list",
        description:
          "Read stored questions, procedures, status, answers and procedure outcomes from the caller session only. Read-only: does not reopen, answer, report or dismiss prompts. Use for recovery before asking again. Pending, deferred, dismissed or missing answers never imply approval; an outcome is not an answer.",
        input: {
          type: "object",
          properties: {
            promptID: { type: "string" },
            status: { type: "string", enum: ["pending", "answered", "dismissed", "deferred", "reported", "unconfirmed"] },
            limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
            offset: { type: "integer", minimum: 0, default: 0 },
          },
          additionalProperties: false,
        },
        execute: async (input: any, tctx: any) => {
          const sessionID = typeof tctx?.sessionID === "string" ? tctx.sessionID : ""
          if (!sessionID) return { content: "prompt_list failed: no session." }
          if (
            !input ||
            typeof input !== "object" ||
            Array.isArray(input) ||
            Object.keys(input).some((key) => !["promptID", "status", "limit", "offset"].includes(key)) ||
            (input.promptID !== undefined && typeof input.promptID !== "string") ||
            (input.limit !== undefined &&
              (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50)) ||
            (input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 0))
          ) {
            return { content: JSON.stringify({ error: "invalid prompt_list filters" }) }
          }
          if (
            input?.status !== undefined &&
            !["pending", "answered", "dismissed", "deferred", "reported", "unconfirmed"].includes(input.status)
          ) {
            return { content: JSON.stringify({ error: "invalid status" }) }
          }
          const matching = readPrompts(sessionID)
            .filter((prompt) => prompt.sessionID === sessionID)
            .reverse()
            .map((prompt) => {
              const listed = { ...prompt, kind: kindOf(prompt), status: statusOf(prompt), timer: timerOf(prompt) }
              // The token is server bookkeeping; the draft is only meaningful
              // while the claim is unresolved.
              delete listed.reportToken
              if (listed.reportingAt == null) delete listed.pendingOutcome
              return listed
            })
            .filter((prompt) => input?.promptID === undefined || prompt.id === input.promptID)
            .filter((prompt) => input?.status === undefined || prompt.status === input.status)
          const offset = input.offset ?? 0
          const limit = input.limit ?? 10
          const prompts: unknown[] = []
          let cursor = offset
          for (const prompt of matching.slice(offset, offset + limit)) {
            const record =
              Buffer.byteLength(JSON.stringify(prompt)) > 60_000
                ? { id: prompt.id.slice(0, 200), status: prompt.status, kind: prompt.kind, contentOmitted: true }
                : prompt
            const candidate = JSON.stringify({
              prompts: [...prompts, record],
              nextOffset: cursor + 1 < matching.length ? cursor + 1 : null,
            })
            if (Buffer.byteLength(candidate) > 64_000) break
            prompts.push(record)
            cursor++
          }
          return {
            content: JSON.stringify({
              prompts,
              nextOffset: cursor < matching.length ? cursor : null,
            }),
          }
        },
      })
      tools.add({
        name: "prompt_user",
        description:
          "Call this instead of printing a prompt block in your reply. Prefer this over the `question` tool for follow-ups. Send exactly one kind per call: procedures or questions, never both. Each question is {title, body?, recommendation?}; each procedure is {title, steps, description?}. Example: {\"description\":\"PR base\",\"questions\":[{\"title\":\"PR base\",\"body\":\"How should the PR be based?\",\"recommendation\":\"Rebase onto origin/main\"}]}. In question `body` and procedure text, separate paragraphs with blank lines and put enumerated options or steps on their own list lines instead of packing inline markers like `(1)... (2)...` or `A)... B)...` into one paragraph. Example: body: \"First sentence.\\n\\n- Option one\\n- Option two\". The `question` tool's {header, question, options} fields are accepted as aliases: header maps to title, question to body, options are listed in the body, and an options label ending \"(Recommended)\" becomes the recommendation. Questions open as a native question card on every client; procedures are listed in the Prompts view on Desktop, where the user reports the outcome. `description` is required: the short slot label, at most 35 characters. Do not repeat them in the reply. Calls are non-blocking by default: the tool returns immediately, the answer arrives as a new message, and the task waiting on it resumes then — continue other independent work instead of idling. Set `block: true` only when the user explicitly asks to wait for the answer in this turn; blocking needs at least one question. `timer` is the seconds until an expiry notice if still unanswered (omit for 3600, null for no timer); expiry never answers, closes, or approves the prompt, which stays answerable afterwards. Use when the user must decide something or run steps.",
        input: promptInput,
        execute: async (input: any, tctx: any) => {
          const sessionID = typeof tctx?.sessionID === "string" ? tctx.sessionID : ""
          if (!sessionID) return { content: "prompt_user failed: no session." }
          const description = shortDescription(input?.description)
          if (!description) {
            return { content: "prompt_user failed: description is required and must be at most 35 characters." }
          }
          // One kind per call. Both properties mean both kinds, even when one is empty.
          if (input?.procedures !== undefined && input?.questions !== undefined) {
            return { content: "prompt_user failed: send either procedures or questions, not both." }
          }
          const prompts = promptsOf(input)
          if (isEmpty(prompts)) {
            return {
              content:
                "prompt_user failed: no procedures or questions. Expected `description` (required, at most 35 characters) plus exactly one of `questions: [{title, body?, recommendation?}]` or `procedures: [{title, steps, description?}]`. The `question` tool's `header`/`question`/`options` fields are also accepted as aliases.",
            }
          }
          const block = input?.block === true
          if (block && !(prompts.questions?.length ?? 0)) {
            return { content: "prompt_user failed: block requires at least one question." }
          }
          const parsedTimer = timerInput(input?.timer)
          if (!parsedTimer.ok) {
            return {
              content: "prompt_user failed: timer must be a non-negative number of seconds, or null for no timer.",
            }
          }
          try {
            const prompt = save(sessionID, description, prompts, parsedTimer.timer)
            armTimer(prompt)
            // Register the waiter before any await: an answer can land the
            // moment the record reaches the store.
            const waiting = block
              ? new Promise<BlockOutcome>((resolve) => {
                  runtime.blocked.set(prompt.id, resolve)
                  // The turn can be interrupted while the prompt waits. Drop
                  // the waiter and the card so a late answer falls back to a
                  // message.
                  const signal = tctx?.abort
                  if (!signal || typeof signal.addEventListener !== "function") return
                  const onAbort = () => {
                    if (runtime.blocked.get(prompt.id) !== resolve) return
                    runtime.blocked.delete(prompt.id)
                    dropForm(sessionID, prompt.id)
                    resolve({ type: "aborted" })
                  }
                  if (signal.aborted) onAbort()
                  else signal.addEventListener("abort", onAbort, { once: true })
                })
              : undefined
            const opened = await openCard(prompt)
            // created marks this emit as a new prompt record, so the Rune
            // panel can tell it apart from an update to an existing one.
            emitChanged(prompt, true)
            void notifyNewPrompt(prompt)
            if (!waiting) {
              if (kindOf(prompt) === "procedure") {
                return {
                  content: `Saved as prompt ${prompt.id}; it is in the Prompts view on Desktop, where the user reports the outcome. Do not repeat it here.`,
                }
              }
              return {
                content: opened
                  ? `Saved as prompt ${prompt.id}; it is in the Prompts view and open as a question card. Do not repeat it here.`
                  : `Saved as prompt ${prompt.id}; it is in the Prompts view. Do not repeat it here.`,
              }
            }
            const outcome = await waiting
            if (outcome.type === "answered") {
              const latest = readPrompts(sessionID).find((item) => item.id === prompt.id) ?? prompt
              return { content: answerText(latest, outcome.answers) }
            }
            if (outcome.type === "dismissed") {
              return { content: "The user dismissed the prompt without answering it." }
            }
            if (outcome.type === "aborted") {
              return {
                content: "The prompt was interrupted; the answer will arrive as a new message.",
              }
            }
            return {
              content: "The user deferred the prompt; the answer will arrive as a new message.",
            }
          } catch (error) {
            return { content: `prompt_user failed: ${message(error)}` }
          }
        },
      })
    })

    await ctx.command.transform((draft: any) => {
      draft.add({
        name: "prompt-latest",
        description: "Reopen the latest unanswered question as a question card.",
        execute: async (input: any) => {
          const sessionID = String(input?.sessionID ?? "")
          const result = await reopenLatest(sessionID)
          if (!result.ok && result.reason && sessionID) {
            await ctx.session.synthetic({ sessionID, text: result.reason, resume: false })
          }
        },
      })
    })
    await setupSettle(ctx)

    // Dismiss already-old records at startup and hourly while the server runs.
    await sweepOldDecisions().catch((cause: unknown) =>
      console.error(`[prompt] auto-dismiss sweep failed: ${message(cause)}`),
    )
    if (runtime.sweepTimer) {
      try {
        clearInterval(runtime.sweepTimer)
      } catch {
        // A fake or already-cleared timer handle is harmless.
      }
    }
    const sweepTimer = setInterval(() => {
      void sweepOldDecisions().catch((cause: unknown) =>
        console.error(`[prompt] auto-dismiss sweep failed: ${message(cause)}`),
      )
    }, SWEEP_INTERVAL_MS)
    const unrefSweep = (sweepTimer as { unref?: unknown }).unref
    if (typeof unrefSweep === "function") unrefSweep.call(sweepTimer)
    runtime.sweepTimer = sweepTimer
  },
}
