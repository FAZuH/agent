import { DEFAULT_SETTINGS, type SettingKey, type SettingsInfo } from "./rpc.ts"
import { statusOf, type OutcomeChoice, type Prompt, type PromptKindFilter } from "./shared.ts"

const MAX_SESSION_IDS = 200

export type PromptTab = "awaiting" | "answered" | "dismissed" | "settings"
export { type SettingsInfo } from "./rpc.ts"

/** Both a question answer and a procedure outcome land in Responses. */
export function tabOf(prompt: Prompt): PromptTab {
  const status = statusOf(prompt)
  if (status === "answered" || status === "reported") return "answered"
  if (status === "dismissed") return "dismissed"
  return "awaiting"
}

/** The list's no-match message names the active type filter and tab. */
export function emptyTextOf(kind: PromptKindFilter, tabLabel: string): string {
  if (kind === "question") return `No question prompts in ${tabLabel}.`
  if (kind === "procedure") return `No procedure prompts in ${tabLabel}.`
  return `No prompts in ${tabLabel}.`
}

export interface PromptReportResult {
  ok: boolean
  reported?: boolean
  delivered?: boolean
  duplicate?: boolean
  unconfirmed?: boolean
  error?: string
}

export interface PromptChangedEvent {
  topic?: string
  sessionID?: string
  prompt?: Prompt
}

export interface PromptRPC {
  list(input: { sessionIDs: string[] }): Promise<{ prompts: Prompt[] }>
  reopen(input: { sessionID: string; promptID?: string }): Promise<{ ok: boolean; reason?: string }>
  dismiss(input: { sessionID: string; promptID: string }): Promise<{ ok: boolean; error?: string }>
  dismissAll(input: { sessionIDs: string[] }): Promise<{ ok: boolean; count: number }>
  report(input: {
    sessionID: string
    promptID: string
    comment: string
    choice?: OutcomeChoice
  }): Promise<PromptReportResult>
  resolveReport(input: {
    sessionID: string
    promptID: string
    delivered: boolean
    reportToken?: string
  }): Promise<{ ok: boolean; error?: string }>
  getSettings(): Promise<SettingsInfo>
  setSetting(input: { key: SettingKey; value: boolean }): Promise<{ ok: boolean; error?: string }>
  setDiscordWebhook(input: { value: string }): Promise<{ ok: boolean; error?: string }>
  testDiscordWebhook(): Promise<{ ok: boolean; error?: string }>
  subscribe(listener: (event: PromptChangedEvent) => void): () => void
}

export interface PromptViewState {
  prompts: Prompt[]
  loading: boolean
  error?: string
  settings?: SettingsInfo
}

export interface PromptDialogs {
  update(state: PromptViewState): void
  error(message: string): void
}

/**
 * RPC failures reach the GUI as plain objects, not Error instances. String()
 * on those gives "[object Object]", so read the message they carry instead.
 */
export function errorText(error: unknown, depth = 0): string {
  if (error instanceof Error) return error.message || error.name
  if (typeof error === "string") return error
  if (error && typeof error === "object" && depth < 3) {
    const value = error as Record<string, unknown>
    for (const key of ["message", "error", "reason", "description"]) {
      const text = value[key]
      if (typeof text === "string" && text.trim()) return text
      if (text && typeof text === "object") {
        const nested = errorText(text, depth + 1)
        if (nested && nested !== "[object Object]") return nested
      }
    }
  }
  return String(error)
}

export function createPromptView(rpc: PromptRPC, dialogs: PromptDialogs) {
  let family: string[] = []
  let generation = 0
  let disposed = false
  let state: PromptViewState = { prompts: [], loading: false }
  const update = (next: PromptViewState) => {
    state = next
    dialogs.update(state)
  }

  async function load(sessionIDs: string[]) {
    if (disposed) return
    const request = ++generation
    const same = family.join("\0") === sessionIDs.join("\0")
    family = sessionIDs.slice()
    update({ ...state, prompts: same ? state.prompts : [], loading: true, error: undefined })
    try {
      // The list contract accepts at most 200 session ids per call. A large
      // session family would otherwise fail validation and blank the panel.
      const ids = [...new Set(sessionIDs)]
      const batches: string[][] = []
      for (let at = 0; at < ids.length; at += MAX_SESSION_IDS) {
        batches.push(ids.slice(at, at + MAX_SESSION_IDS))
      }
      const results = await Promise.all(batches.map((batch) => rpc.list({ sessionIDs: batch })))
      if (disposed || request !== generation) return
      update({ ...state, prompts: results.flatMap((result) => result.prompts), loading: false, error: undefined })
    } catch (error) {
      if (disposed || request !== generation) return
      update({ ...state, prompts: state.prompts, loading: false, error: errorText(error) })
    }
  }

  async function loadSettings(): Promise<boolean> {
    if (disposed) return false
    try {
      const settings = await rpc.getSettings()
      update({ ...state, settings })
      return true
    } catch (error) {
      dialogs.error(errorText(error))
      return false
    }
  }

  const unsubscribe = rpc.subscribe((event) => {
    if (disposed) return
    if (event.topic === "settings") {
      void loadSettings()
      return
    }
    if (event.sessionID && family.includes(event.sessionID)) void load(family)
  })

  return {
    load,
    loadSettings,
    async setSetting(key: SettingKey, value: boolean) {
      try {
        const result = await rpc.setSetting({ key, value })
        if (!result.ok) {
          dialogs.error(result.error || "Could not save the setting")
          return
        }
        update({ ...state, settings: { ...(state.settings ?? DEFAULT_SETTINGS), [key]: value } })
      } catch (error) {
        dialogs.error(errorText(error))
      }
    },
    /**
     * Save or clear the Discord webhook URL (empty clears). The URL is
     * write-only: on success the masked state is reloaded from the server,
     * never derived from the submitted value.
     */
    async setDiscordWebhook(value: string): Promise<boolean> {
      try {
        const result = await rpc.setDiscordWebhook({ value })
        if (!result.ok) {
          dialogs.error(result.error || "Could not save the webhook URL")
          return false
        }
        // The write succeeded, but success is only reported once the masked
        // state reloads: otherwise the panel would clear the field and claim
        // "saved" while still showing the stale status. loadSettings has
        // already surfaced the reload error.
        return loadSettings()
      } catch (error) {
        dialogs.error(errorText(error))
        return false
      }
    },
    /** Post the test embed through the stored webhook URL. */
    async testDiscordWebhook(): Promise<boolean> {
      try {
        const result = await rpc.testDiscordWebhook()
        if (!result.ok) {
          dialogs.error(result.error || "Could not send the test notification")
          return false
        }
        return true
      } catch (error) {
        dialogs.error(errorText(error))
        return false
      }
    },
    /** Reopen one prompt or the latest in the family as a native question card. */
    async reopen(sessionID: string, promptID?: string) {
      try {
        const result = await rpc.reopen({ sessionID, promptID })
        if (!result.ok) {
          dialogs.error(result.reason || "Could not reopen the question card")
          return
        }
        if (family.length) await load(family)
      } catch (error) {
        dialogs.error(errorText(error))
      }
    },
    /** Dismiss one prompt and refresh the family. */
    async dismiss(sessionID: string, promptID: string) {
      try {
        const result = await rpc.dismiss({ sessionID, promptID })
        if (!result.ok) {
          dialogs.error(result.error || "Could not dismiss the prompt")
          return
        }
        if (family.length) await load(family)
      } catch (error) {
        dialogs.error(errorText(error))
      }
    },
    /** Mark an uncertain outcome sent, or release it, scoped to the claim token. */
    async resolveReport(sessionID: string, promptID: string, delivered: boolean, reportToken?: string) {
      try {
        const result = await rpc.resolveReport({ sessionID, promptID, delivered, reportToken })
        if (!result.ok) {
          dialogs.error(result.error || "Could not resolve the outcome")
          if (family.length) await load(family)
          return false
        }
        if (family.length) await load(family)
        return true
      } catch (error) {
        // A lost response is not a lost change. The stored record decides, as
        // the report path does: a recorded send or a cleared claim is done.
        const message = errorText(error)
        if (family.length) {
          await load(family)
          const stored = state.prompts.find(
            (prompt) => prompt.sessionID === sessionID && prompt.id === promptID,
          )
          if (delivered ? stored?.reportedAt != null : stored?.reportingAt == null) return true
        }
        dialogs.error(message)
        return false
      }
    },
    /**
     * Send one procedure outcome from the record's own session and refresh.
     * A duplicate means the record already reports; treat it as done.
     */
    async report(
      sessionID: string,
      promptID: string,
      comment: string,
      choice?: OutcomeChoice,
    ): Promise<PromptReportResult> {
      try {
        const result = await rpc.report({ sessionID, promptID, comment, choice })
        if (result.ok || result.duplicate) {
          if (family.length) await load(family)
          return { ...result, ok: true }
        }
        // Delivery might have landed before the response was lost. The stored
        // record decides: a reported record is done, an unconfirmed one is not.
        if (result.unconfirmed && family.length) {
          await load(family)
          const stored = state.prompts.find(
            (prompt) => prompt.sessionID === sessionID && prompt.id === promptID,
          )
          if (stored?.reportedAt != null) return { ok: true, duplicate: true }
        }
        const message = result.error || "Could not send the outcome"
        dialogs.error(message)
        return { ...result, error: message }
      } catch (error) {
        // A lost response is not a lost send: reload and let the stored record
        // decide, as the returned-unconfirmed branch does.
        const message = errorText(error)
        if (family.length) {
          await load(family)
          const stored = state.prompts.find(
            (prompt) => prompt.sessionID === sessionID && prompt.id === promptID,
          )
          if (stored?.reportedAt != null) return { ok: true, duplicate: true }
          if (stored?.reportingAt != null) {
            dialogs.error(message)
            return { ok: false, unconfirmed: true, error: message }
          }
        }
        dialogs.error(message)
        return { ok: false, error: message }
      }
    },
    /** Dismiss every awaiting prompt in the family and refresh once. */
    async dismissAll(sessionIDs: string[]): Promise<number> {
      try {
        const ids = [...new Set(sessionIDs)]
        let count = 0
        for (let at = 0; at < ids.length; at += MAX_SESSION_IDS) {
          const result = await rpc.dismissAll({ sessionIDs: ids.slice(at, at + MAX_SESSION_IDS) })
          count += result.count
        }
        if (family.length) await load(family)
        return count
      } catch (error) {
        dialogs.error(errorText(error))
        return 0
      }
    },
    dispose() {
      disposed = true
      unsubscribe()
    },
  }
}
