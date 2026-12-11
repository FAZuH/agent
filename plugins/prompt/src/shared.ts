/**
 * Shared rules for the prompt plugin: the record a `prompt_user` call writes,
 * how it reads as Markdown, and the fields the host's inline form shows. Pure
 * data and formatting only.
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

/** The list filter: mixed legacy records appear only under All. */
export type PromptKindFilter = "all" | "question" | "procedure"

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

/** Whether a prompt belongs under the selected kind filter. Mixed legacy records belong only to All. */
export function matchesKindFilter(prompt: Prompt, filter: PromptKindFilter): boolean {
  return filter === "all" || kindOf(prompt) === filter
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

export function statusLabel(status: PromptStatus): string {
  if (status === "answered") return "Answered"
  if (status === "reported") return "Outcome sent"
  if (status === "unconfirmed") return "Outcome unconfirmed"
  if (status === "dismissed") return "Dismissed"
  if (status === "deferred") return "Deferred"
  return "Awaiting"
}

/** The short label a slot shows: the required description, else the title. */
export function descriptionOf(prompt: Prompt): string {
  return prompt.description?.trim() || titleOf(prompt)
}

/** Questions and procedures as prose and lists, not bullets of bullets. */
export function promptMarkdown(
  prompts: Prompts | undefined,
  answers: Record<string, string> = {},
  outcome?: PromptOutcome,
): string {
  if (!prompts) return ""
  const parts: string[] = []
  const procedureList = prompts.procedures ?? []
  if (procedureList.length) {
    parts.push("### 🏁 Procedures")
    for (const [index, procedure] of procedureList.entries()) {
      parts.push(`**P${index + 1}: ${procedure.title}**`)
      if (procedure.description) parts.push(procedure.description)
      if (procedure.steps.length) parts.push(procedure.steps.map((step, at) => `${at + 1}. ${step}`).join("\n"))
      parts.push("")
    }
  }
  const questionList = prompts.questions ?? []
  if (questionList.length) {
    parts.push("### ❓ Questions")
    for (const [index, question] of questionList.entries()) {
      parts.push(`**Q${index + 1}: ${question.title}**`)
      if (question.body) parts.push(question.body)
      if (question.recommendation) parts.push(`> ➡️ ${question.recommendation}`)
      const answer = answers[String(index)]?.trim()
      parts.push(`> **Answer:** ${answer || NOT_ANSWERED}`)
      parts.push("")
    }
  }
  const outcomeParts = outcomeSection(outcome)
  if (outcomeParts.length) {
    parts.push("### 🏁 Outcome", ...outcomeParts, "")
  }
  return parts.join("\n").trim()
}

/** A choice label and/or notes, with no heading. */
function outcomeSection(outcome: PromptOutcome | undefined): string[] {
  const comment = outcome?.comment?.trim()
  const label = outcome?.choice ? outcomeChoiceLabel(outcome.choice) : undefined
  const parts: string[] = []
  if (label) parts.push(`**${label}**`)
  if (comment) parts.push(comment)
  return parts
}

/** The record as Markdown, for a view's Markdown renderer. */
export function markdownOf(prompt: Prompt): string {
  const parts = ["## Prompts", "", promptMarkdown(prompt.prompts, prompt.answers ?? {}, prompt.outcome)]
  if (prompt.reportingAt != null && prompt.pendingOutcome) {
    const pending = outcomeSection(prompt.pendingOutcome)
    if (pending.length) parts.push("", "### 🏁 Outcome (unconfirmed)", ...pending)
  }
  return parts.join("\n").trim()
}

/** The record has questions and no answer or dismissal yet. */
export function needsAnswer(prompt: Prompt): boolean {
  return (
    (prompt.prompts?.questions?.length ?? 0) > 0 &&
    !prompt.answeredAt &&
    !prompt.dismissedAt
  )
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

/** One group per session, oldest prompt first. */
export interface PromptGroup {
  sessionID: string
  prompts: Prompt[]
}

/** The records still waiting for the user. */
export function attentionOf(prompts: readonly Prompt[]): Prompt[] {
  return prompts.filter(needsAnswer)
}

/**
 * The next session group in a list, wrapping at the ends. With `attention`
 * set, a group with nothing needing it is skipped. Used by the history's
 * Ctrl+Up/Down, over the list the history was opened from.
 */
export function nextSessionOf(
  sessions: readonly PromptGroup[],
  currentID: string,
  delta: 1 | -1,
  attention: boolean,
): PromptGroup | undefined {
  if (sessions.length < 2) return undefined
  const from = sessions.findIndex((group) => group.sessionID === currentID)
  if (from < 0) return undefined
  for (let step = 1; step <= sessions.length; step++) {
    const at = (((from + delta * step) % sessions.length) + sessions.length) % sessions.length
    const group = sessions[at]
    if (!group || group.sessionID === currentID) continue
    if (attention && attentionOf(group.prompts).length === 0) continue
    return group
  }
  return undefined
}

export function groupBySession(prompts: readonly Prompt[]): PromptGroup[] {
  const map = new Map<string, Prompt[]>()
  for (const prompt of prompts) {
    const list = map.get(prompt.sessionID)
    if (list) list.push(prompt)
    else map.set(prompt.sessionID, [prompt])
  }
  return [...map.entries()].map(([sessionID, list]) => ({
    sessionID,
    prompts: list.slice().sort((a, b) => a.at - b.at),
  }))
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
  return [`# Prompt: ${descriptionOf(prompt)}`, ...pairs].join("\n\n").trimEnd()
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
 * with the recommendation as the first option and free text still allowed.
 */
export function formFieldsOf(prompt: Prompt): FormField[] {
  return (prompt.prompts?.questions ?? []).map((question, index) => {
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
}

/** The record's answers, from a native form's `q0` style answer map. */
export function answersOfForm(answer: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(answer ?? {})) {
    const index = String(key).replace(/^q/, "")
    if (!/^\d+$/.test(index)) continue
    const answerText = Array.isArray(value)
      ? value.map((item) => String(item)).filter(Boolean).join(", ")
      : value === undefined || value === null
        ? ""
        : String(value).trim()
    if (answerText) out[index] = answerText
  }
  return out
}

/** The first question the list can show, else the first procedure, else a default. */
export function titleOf(prompt: Prompt): string {
  const title = prompt.prompts?.questions?.[0]?.title ?? prompt.prompts?.procedures?.[0]?.title
  return title || "Prompts"
}

/** Coarse age for lists: now, 5m, 3h, 2d. */
export function ago(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return "now"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours}h`
  return `${Math.round(hours / 24)}d`
}

/** A stable id for one record: time plus a short random suffix. */
export function promptID(now = Date.now()): string {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}
