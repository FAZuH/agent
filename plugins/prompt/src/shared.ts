/**
 * Shared rules for the prompt plugin: the record a `prompt_user` call writes
 * and the fields the host's inline form shows. Pure data and formatting only.
 *
 * A prompt used to be plain text at the end of a reply. Here it is a record:
 * the agent calls the tool, the user answers in the Prompts view, and the
 * reply keeps only the answer.
 */

export interface Question {
  title: string
  body: string
  recommendation?: string
}

export interface Procedure {
  title: string
  description?: string
  steps: string[]
}

/** The content a prompt carries: procedures to run and questions to answer. */
export interface Prompts {
  procedures?: Procedure[]
  questions?: Question[]
}

/** A new prompt carries one kind. Records from before the split can carry both. */
export type PromptKind = "question" | "procedure" | "mixed"

export type PromptStatus = "pending" | "answered" | "dismissed" | "deferred" | "reported" | "unconfirmed"

/** The quick outcomes the report dialog offers. None is selected by default. */
export const OUTCOME_CHOICES = [
  { value: "worked", label: "Worked as expected" },
  { value: "issue", label: "Hit an issue" },
  { value: "couldnt-run", label: "Couldn't run it" },
] as const

export type OutcomeChoice = (typeof OUTCOME_CHOICES)[number]["value"]

export function isOutcomeChoice(value: unknown): value is OutcomeChoice {
  return OUTCOME_CHOICES.some((choice) => choice.value === value)
}

export function outcomeChoiceLabel(choice: OutcomeChoice | undefined): string | undefined {
  return OUTCOME_CHOICES.find((item) => item.value === choice)?.label
}

/** A procedure outcome the user sent, kept apart from question answers. */
export interface PromptOutcome {
  /** A quick outcome, when the user picked one. */
  choice?: OutcomeChoice
  /** Free-text notes, or the whole report when no choice was picked. */
  comment: string
  at: number
}

/** One field of a native host form, the inline card the question tool uses. */
export interface FormField {
  key: string
  title: string
  description?: string
  type: "string"
  required?: boolean
  custom?: boolean
  placeholder?: string
  options?: { value: string; label: string }[]
}

export interface Prompt {
  id: string
  sessionID: string
  /** Epoch milliseconds. */
  at: number
  /** One line for lists: the first question, else the first procedure. */
  title: string
  /** A short label for the slot, max 35 characters. */
  description?: string
  prompts?: Prompts
  /** The user's answers, keyed by question index. */
  answers?: Record<string, string>
  /** When the user answered the prompts. */
  answeredAt?: number
  /** When the user dismissed the prompts without answering them. */
  dismissedAt?: number
  deferredAt?: number
  /** Seconds until expiry, or null for no timer. Absent on pre-timer records, which also mean no timer. */
  timer?: number | null
  /** Epoch milliseconds when the current timer expires. Absent when there is no timer. */
  timerExpiresAt?: number
  /** Epoch milliseconds when the timer expired with the prompt still unanswered. Cleared on reopen. */
  expiredAt?: number
  /** Set while one report is being delivered, so parallel reports cannot send twice. */
  reportingAt?: number
  /** Identifies one delivery claim, so a late result cannot overwrite a newer attempt. */
  reportToken?: string
  /** The outcome being delivered, kept so an uncertain send can be reconciled without retyping. */
  pendingOutcome?: PromptOutcome
  /** When the user's procedure outcome was delivered to the agent. */
  reportedAt?: number
  /** The procedure outcome the user sent. Never a question answer. */
  outcome?: PromptOutcome
  revision?: number
}

const NOT_ANSWERED = "Not answered"

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "")

function list(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map(text).filter(Boolean)
}

function procedures(value: unknown): Procedure[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return []
    const row = item as Record<string, unknown>
    const title = text(row.title)
    const steps = list(row.steps)
    if (!title && steps.length === 0) return []
    return [{ title, description: text(row.description) || undefined, steps }]
  })
}

/**
 * The `question` tool's fields are aliases here: `header` for `title`,
 * `question` for `body`, and `options` listed in the body. An options label
 * ending "(Recommended)" also becomes the recommendation, which the card
 * shows as its first option. A caller who copies a `question` call verbatim
 * lands here, so the alias keeps their text instead of dropping the row as
 * empty.
 */
function questions(value: unknown): Question[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return []
    const row = item as Record<string, unknown>
    const title = text(row.title) || text(row.header)
    const options = (Array.isArray(row.options) ? row.options : []).flatMap((option) => {
      if (typeof option === "string") return option.trim() ? [{ label: option.trim() }] : []
      if (!option || typeof option !== "object") return []
      const label = text((option as Record<string, unknown>).label)
      if (!label) return []
      const description = text((option as Record<string, unknown>).description)
      return [{ label, ...(description ? { description } : {}) }]
    })
    const listed = options.map(
      (option) => `- ${option.label}${option.description ? `: ${option.description}` : ""}`,
    )
    const base = text(row.body) || text(row.question)
    const body = [base, ...(listed.length ? [`Options:\n${listed.join("\n")}`] : [])]
      .filter(Boolean)
      .join("\n\n")
    if (!title && !body) return []
    const recommended = options
      .find((option) => /\(recommended\)$/i.test(option.label))
      ?.label.replace(/\s*\(recommended\)$/i, "")
      .trim()
    return [
      {
        title,
        body,
        recommendation: text(row.recommendation) || (recommended || undefined),
      },
    ]
  })
}

export function promptsOf(value: unknown): Prompts {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {}
  const proceduresList = procedures(row.procedures)
  const questionsList = questions(row.questions)
  return {
    ...(proceduresList.length ? { procedures: proceduresList } : {}),
    ...(questionsList.length ? { questions: questionsList } : {}),
  }
}

/** True when a call carries nothing the view could show. */
export function isEmpty(prompts: Prompts): boolean {
  return !prompts.procedures?.length && !prompts.questions?.length
}

/** The kind a record carries: inferred for old records, never rewritten. */
export function kindOf(prompt: Prompt): PromptKind {
  const hasQuestions = (prompt.prompts?.questions?.length ?? 0) > 0
  const hasProcedures = (prompt.prompts?.procedures?.length ?? 0) > 0
  if (hasQuestions && hasProcedures) return "mixed"
  if (hasProcedures) return "procedure"
  return "question"
}

/** The kind as a label, so the two types read apart without color. */
export function kindLabel(kind: PromptKind): string {
  if (kind === "procedure") return "Procedure"
  if (kind === "mixed") return "Question + procedure (legacy)"
  return "Question"
}

/** The default timer for a new prompt, in seconds. Applied at creation only. */
export const DEFAULT_TIMER_SECONDS = 3600

/**
 * The prompt's timer in seconds, or null for no timer. A record from before
 * timers existed has no stored value and reads as null here, never as the
 * creation default: loading a prompt never arms a retroactive timer.
 */
export function timerOf(prompt: Prompt): number | null {
  const value = prompt.timer
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null
}

/** The record's status, with a sent outcome counted apart from an answer. */
export function statusOf(prompt: Prompt): PromptStatus {
  if (prompt.reportedAt != null) return "reported"
  if (prompt.answeredAt != null) return "answered"
  if (prompt.dismissedAt != null) return "dismissed"
  if (prompt.reportingAt != null) return "unconfirmed"
  if (prompt.deferredAt != null) return "deferred"
  return "pending"
}

/** The short label a slot shows: the required description, else the title. */
export function descriptionOf(prompt: Prompt): string {
  return prompt.description?.trim() || titleOf(prompt)
}

/** What the agent reads when the user reports a procedure outcome. */
export function outcomeText(prompt: Prompt, comment: string, choice?: OutcomeChoice): string {
  const lines = [
    `# Procedure outcome: ${descriptionOf(prompt)}`,
    "",
    `Prompt ${prompt.id}: ${prompt.title?.trim() || titleOf(prompt)}`,
  ]
  const label = choice ? outcomeChoiceLabel(choice) : undefined
  if (label) lines.push("", `Outcome: ${label}`)
  const body = String(comment ?? "").trim()
  if (body) lines.push("", body)
  return lines.join("\n").trimEnd()
}

/**
 * What the agent reads after the user answers. It mirrors the host's question
 * card: a titled block, then one question with its answer under it.
 */
export function answerText(prompt: Prompt, answers: Record<string, string>): string {
  const pairs: string[] = []
  for (const [index, question] of (prompt.prompts?.questions ?? []).entries()) {
    const answer = answers[String(index)]?.trim() || NOT_ANSWERED
    pairs.push(`${question.title.trim()}\n${answer}`)
  }
  const lines = [`# Prompt: ${descriptionOf(prompt)}`, ...pairs]
  const note = answers.note?.trim()
  if (note) lines.push(`Note: ${note}`)
  return lines.join("\n\n").trimEnd()
}

function minuteStamp(at: number): string {
  return `${new Date(at).toISOString().slice(0, 16)}Z`
}

function dismissalTitles(prompt: Prompt): string[] {
  const lines: string[] = []
  const questions = (prompt.prompts?.questions ?? [])
    .map((question) => question.title?.trim())
    .filter(Boolean)
  if (questions.length) lines.push(`Questions: ${questions.join("; ")}`)
  const procedures = (prompt.prompts?.procedures ?? [])
    .map((procedure) => procedure.title?.trim())
    .filter(Boolean)
  if (procedures.length) lines.push(`Procedures: ${procedures.join("; ")}`)
  return lines
}

/** What the agent reads when the user dismisses one prompt without answering it. */
export function dismissalText(
  prompt: Prompt,
  dismissedAt: number = prompt.dismissedAt ?? Date.now(),
): string {
  const title = titleOf(prompt)
  const lines = [`# Prompt dismissed: ${title}`, "", `Prompt ${prompt.id}: ${title}`]
  const description = prompt.description?.trim()
  if (description && description !== title) lines.push(`Description: ${description}`)
  lines.push(`Kind: ${kindLabel(kindOf(prompt))}`, ...dismissalTitles(prompt))
  lines.push(
    `Dismissed: ${minuteStamp(dismissedAt)}. The user dismissed this prompt without answering it. A dismissal grants no approval and is not an answer.`,
  )
  return lines.join("\n")
}

/** What the agent reads when a prompt's timer expires with the prompt still unanswered. */
export function expiryText(
  prompt: Prompt,
  expiredAt: number = prompt.expiredAt ?? Date.now(),
): string {
  const title = titleOf(prompt)
  const lines = [`# Prompt expired unanswered: ${title}`, "", `Prompt ${prompt.id}: ${title}`]
  const description = prompt.description?.trim()
  if (description && description !== title) lines.push(`Description: ${description}`)
  lines.push(`Kind: ${kindLabel(kindOf(prompt))}`, ...dismissalTitles(prompt))
  lines.push(
    `Expired: ${minuteStamp(expiredAt)}. The timer expired with this prompt still unanswered. Expiry is not an answer and grants no approval: the prompt is still open and can be answered, dismissed, or deferred.`,
  )
  return lines.join("\n")
}

/** How many dismissed prompts one batch notice lists; the rest point at prompt_list. */
const DISMISSALS_LISTED_MAX = 10

/** What the agent reads when the user dismisses prompts in bulk in one session: one notice, earliest first. */
export function dismissalsText(prompts: readonly Prompt[]): string {
  const sorted = prompts.slice().sort((a, b) => a.at - b.at)
  const listed = sorted.slice(-DISMISSALS_LISTED_MAX)
  const omitted = sorted.length - listed.length
  // The header counts the prompts this notice names; dismissAll passes only non-blocking ones.
  const lines = [
    `# Prompts dismissed: ${sorted.length}`,
    "",
    `The user dismissed ${sorted.length} prompt${sorted.length === 1 ? "" : "s"} in this session without answering them. A dismissal grants no approval and is not an answer.`,
    "",
    ...listed.map((prompt) => `- ${minuteStamp(prompt.at)} ${titleOf(prompt)} (${prompt.id})`),
  ]
  if (omitted > 0) {
    lines.push(`[and ${omitted} more older than ${minuteStamp(listed[0]!.at)}]`)
  }
  lines.push(
    'Use prompt_list with status "dismissed" to recover every dismissed prompt in this session.',
  )
  return lines.join("\n")
}

/** Our form ids carry the prompt id behind this prefix; other forms do not. */
const FORM_PREFIX = "frm_prompt_"

/** The native form id for one prompt record. */
export function formIDOf(promptID: string): string {
  return `${FORM_PREFIX}${promptID}`
}

/** A fresh card for the same record, used when the last form is still pending. */
export function reopenFormIDOf(promptID: string, nonce: number): string {
  return `${FORM_PREFIX}${promptID}_r${Math.trunc(nonce).toString(36)}`
}

/** The prompt a native form belongs to, or nothing when the form is not ours. */
export function promptIDOfForm(formID: string): string | undefined {
  const id = String(formID ?? "")
  if (!id.startsWith(FORM_PREFIX)) return undefined
  const promptID = id.slice(FORM_PREFIX.length).replace(/_r[0-9a-z]+$/, "")
  return promptID || undefined
}

/** How much of a question body the chat form shows before it points at the record. */
export const FORM_DESCRIPTION_MAX_LINES = 12
export const FORM_DESCRIPTION_MAX_CHARS = 1200

/**
 * The host draws a form field's description as plain text with no height cap
 * or scroll, so one long question body fills the chat card. Keep whole lines
 * within a small budget and point at the full text in the Prompts section.
 */
export function formDescription(body: string | undefined): string | undefined {
  const content = String(body ?? "").trim()
  if (!content) return undefined
  const kept: string[] = []
  let used = 0
  let cut = false
  for (const line of content.split("\n")) {
    if (kept.length >= FORM_DESCRIPTION_MAX_LINES) {
      cut = true
      break
    }
    const room = FORM_DESCRIPTION_MAX_CHARS - used
    if (room <= 0) {
      cut = true
      break
    }
    if (line.length > room) {
      kept.push(`${line.slice(0, Math.max(0, room - 1)).trimEnd()}…`)
      cut = true
      break
    }
    kept.push(line)
    used += line.length + 1
  }
  if (cut) kept.push("… full text in the Prompts section")
  return kept.join("\n")
}

/**
 * The inline form fields for a prompt record: one string field per question,
 * with the recommendation as the first option and free text still allowed,
 * followed by one optional trailing note field for the whole card.
 */
export function formFieldsOf(prompt: Prompt): FormField[] {
  const fields: FormField[] = (prompt.prompts?.questions ?? []).map((question, index) => {
    const recommendation = question.recommendation?.trim()
    const title = question.title?.trim() || `Question ${index + 1}`
    const body = formDescription(question.body)
    // The host renders `description ?? title` as plain text and never shows
    // `title` on its own; newlines collapse, so bracket the title to keep it
    // distinct from the body on the one line the card actually paints.
    const description = body ? `[${title}]\n\n${body}` : `[${title}]`
    return {
      key: `q${index}`,
      title,
      description,
      type: "string" as const,
      custom: true,
      ...(recommendation
        ? {
            placeholder: recommendation,
            options: [{ value: recommendation, label: `${recommendation} (Recommended)` }],
          }
        : {}),
    }
  })
  if (fields.length === 0) return fields
  fields.push({
    key: "note",
    title: "Extra note",
    description: "Extra note",
    type: "string",
    custom: true,
    required: false,
    placeholder: "Extra note (optional)…",
  })
  return fields
}

function formAnswerText(value: unknown): string {
  return Array.isArray(value)
    ? value.map((item) => String(item)).filter(Boolean).join(", ")
    : value === undefined || value === null
      ? ""
      : String(value).trim()
}

/** The record's answers, from a native form's `q0` style answer map. */
export function answersOfForm(answer: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(answer ?? {})) {
    const name = String(key)
    const text = formAnswerText(value)
    if (name === "note") {
      if (text) out.note = text
      continue
    }
    const index = name.replace(/^q/, "")
    if (!/^\d+$/.test(index)) continue
    if (text) out[index] = text
  }
  return out
}

/** The first question the list can show, else the first procedure, else a default. */
export function titleOf(prompt: Prompt): string {
  const title = prompt.prompts?.questions?.[0]?.title ?? prompt.prompts?.procedures?.[0]?.title
  return title || "Prompts"
}

/** A stable id for one record: time plus a short random suffix. */
export function promptID(now = Date.now()): string {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}
