/**
 * Picking the answer out of the transcript. The trigger prompt asks for the
 * text to copy inside <copy> tags so the rest of the reply stays out of the
 * clipboard; a reply without the tags copies whole.
 */

export interface MessagePart {
  type?: string
  text?: string
}

export interface Message {
  id?: string
  type?: string
  time?: { created?: number }
  content?: MessagePart[]
}

export function textOf(message: Message): string {
  const parts = Array.isArray(message.content) ? message.content : []
  return parts
    .map((part) => (part?.type === "text" && typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim()
}

/**
 * The newest assistant text answering the prompt `messageID`, tags removed.
 * A queued prompt is admitted while another turn still writes, so time alone
 * would pick up that turn's reply; only text after the prompt's own message
 * counts, up to the next user message. Without an ID, text newer than `since`.
 */
export function answerFrom(messages: unknown, since: number, messageID?: string): string | undefined {
  if (!Array.isArray(messages)) return undefined
  let list = messages as Message[]
  if (messageID) {
    const at = list.findIndex((message) => message?.id === messageID)
    if (at < 0) return undefined
    list = list.slice(at + 1)
  }
  let best: { created: number; text: string } | undefined
  for (const raw of list) {
    if (messageID && best && raw?.type === "user") break
    if (!raw || raw.type !== "assistant") continue
    const created = Number(raw.time?.created)
    if (!Number.isFinite(created) || (!messageID && created <= since)) continue
    const text = textOf(raw)
    if (!text) continue
    if (!best || created > best.created) best = { created, text }
  }
  return best ? clip(best.text) : undefined
}

/** The text inside the first <copy> block, or the whole reply when absent. */
export function clip(text: string): string {
  const match = text.match(/<copy>([\s\S]*?)<\/copy>/i)
  return (match ? match[1] : text).trim()
}
