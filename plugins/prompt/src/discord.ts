import { descriptionOf, kindLabel, kindOf, titleOf, type Prompt } from "./shared.ts"

// Server-only Discord webhook notifications for new prompts. Nothing in the
// shared or GUI bundles imports this module: the webhook URL is a credential
// and must never reach a panel, a log line, or an error message.

const HOSTS = new Set(["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"])
const WEBHOOK_PATH = /^\/api\/webhooks\/\d+\/[^/]+$/
export const DISCORD_URL_MAX_LENGTH = 512
const EXPECTED_SHAPE = "Expected a Discord webhook URL like https://discord.com/api/webhooks/<id>/<token>."

export type DiscordUrlValidation = { ok: true; href: string } | { ok: false; error: string }

/**
 * Validate a submitted webhook URL. Rejections name the expected shape only;
 * they never echo the submitted value, which carries the token. Success
 * returns the parsed href, so what is stored and sent is the validated form.
 */
export function validateDiscordWebhookUrl(value: unknown): DiscordUrlValidation {
  if (typeof value !== "string") return { ok: false, error: EXPECTED_SHAPE }
  const url = value.trim()
  if (!url || url.length > DISCORD_URL_MAX_LENGTH || url.includes("?") || url.includes("#")) {
    return { ok: false, error: EXPECTED_SHAPE }
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, error: EXPECTED_SHAPE }
  }
  if (
    parsed.protocol !== "https:" ||
    !HOSTS.has(parsed.hostname.toLowerCase()) ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.search ||
    parsed.hash ||
    !WEBHOOK_PATH.test(parsed.pathname)
  ) {
    return { ok: false, error: EXPECTED_SHAPE }
  }
  return { ok: true, href: parsed.href }
}

export function isValidDiscordWebhookUrl(value: unknown): boolean {
  return validateDiscordWebhookUrl(value).ok
}

/** The last 4 characters of the token: the only part a panel may ever show. */
export function discordWebhookHint(url: string): string {
  let token = url.split("/").at(-1) ?? ""
  try {
    token = new URL(url).pathname.split("/").at(-1) ?? token
  } catch {}
  return Array.from(token).slice(-4).join("")
}

export interface DiscordEmbedField {
  name: string
  value: string
  inline?: boolean
}

export interface DiscordPayload {
  embeds: [
    {
      title: string
      description?: string
      color: number
      fields: DiscordEmbedField[]
      footer: { text: string }
      timestamp: string
    },
  ]
  allowed_mentions: { parse: string[] }
}

const BLURPLE = 0x5865f2

function codePoints(value: string): string[] {
  return Array.from(value)
}

function truncate(value: string, limit: number): string {
  const text = value.trim()
  const points = codePoints(text)
  return points.length <= limit ? text : `${points.slice(0, Math.max(0, limit - 1)).join("")}…`
}

function cutTo(value: string, limit: number): string {
  if (limit <= 0) return ""
  const points = codePoints(value)
  return points.length <= limit ? value : `${points.slice(0, limit - 1).join("")}…`
}

const EMBED_TOTAL_LIMIT = 6000

/**
 * Enforce Discord's 6000-character total embed limit (title + description +
 * field names/values + footer), counted in code points. Shrink order:
 * description, Session value, Title value, Kind value, embed title, footer.
 */
function clampEmbed(embed: DiscordPayload["embeds"][number]): DiscordPayload["embeds"][number] {
  const total = () =>
    codePoints(embed.title).length +
    codePoints(embed.description ?? "").length +
    embed.fields.reduce((sum, field) => sum + codePoints(field.name).length + codePoints(field.value).length, 0) +
    codePoints(embed.footer.text).length
  let excess = total() - EMBED_TOTAL_LIMIT
  if (excess <= 0) return embed
  const shrink = (current: string): string => {
    const points = codePoints(current).length
    const cut = Math.min(excess, points)
    excess -= cut
    return cutTo(current, points - cut)
  }
  if (embed.description) embed.description = shrink(embed.description)
  for (const name of ["Session", "Title", "Kind"]) {
    if (excess <= 0) break
    const field = embed.fields.find((item) => item.name === name)
    if (field) field.value = shrink(field.value)
  }
  if (excess > 0) embed.title = shrink(embed.title)
  if (excess > 0) embed.footer.text = shrink(embed.footer.text)
  return embed
}

function childTitles(prompt: Prompt): string | undefined {
  const lines: string[] = []
  for (const question of prompt.prompts?.questions ?? []) {
    const title = question.title?.trim()
    if (title) lines.push(`- ${title}`)
  }
  for (const procedure of prompt.prompts?.procedures ?? []) {
    const title = procedure.title?.trim()
    if (!title) continue
    const steps = procedure.steps?.length ?? 0
    lines.push(`- ${title} (${steps} step${steps === 1 ? "" : "s"})`)
  }
  return lines.length ? truncate(lines.join("\n"), 4096) : undefined
}

/**
 * The one embed sent per new prompt: titles and kind only. Question bodies
 * and procedure step text are never read here, so they cannot leak.
 */
export function discordPayloadOf(prompt: Prompt, sessionTitle?: string): DiscordPayload {
  const fields: DiscordEmbedField[] = [
    { name: "Title", value: truncate(prompt.title?.trim() || titleOf(prompt), 1024) },
    { name: "Kind", value: kindLabel(kindOf(prompt)) },
  ]
  const session = sessionTitle?.trim()
  if (session) fields.push({ name: "Session", value: truncate(session, 1024), inline: true })
  const description = childTitles(prompt)
  const at = Number.isFinite(prompt.at) ? prompt.at : Date.now()
  const embed: DiscordPayload["embeds"][number] = {
    title: truncate(descriptionOf(prompt), 256),
    ...(description ? { description } : {}),
    color: BLURPLE,
    fields,
    footer: { text: truncate(`prompt ${prompt.id}`, 2048) },
    timestamp: new Date(at).toISOString(),
  }
  return { embeds: [clampEmbed(embed)], allowed_mentions: { parse: [] } }
}

/** The payload the Send test action posts to the stored URL. */
export function discordTestPayload(): DiscordPayload {
  const embed: DiscordPayload["embeds"][number] = {
    title: "Prompt test notification",
    description: "This is a test message from the prompt plugin. New prompts will be sent here.",
    color: BLURPLE,
    fields: [{ name: "Kind", value: "Test" }],
    footer: { text: "prompt test" },
    timestamp: new Date().toISOString(),
  }
  return { embeds: [clampEmbed(embed)], allowed_mentions: { parse: [] } }
}

export type DiscordSendResult =
  | { ok: true; status: number }
  | { ok: false; status?: number; error: string }

export interface DiscordSenderDeps {
  fetch?: typeof fetch
  timeoutMs?: number
}

/**
 * POST one payload to the webhook. Never throws and never logs: the result
 * carries a status-only or generic error, so callers can log it safely.
 */
export async function sendDiscordWebhook(
  url: string,
  payload: DiscordPayload,
  deps: DiscordSenderDeps = {},
): Promise<DiscordSendResult> {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== "function") return { ok: false, error: "Discord webhook request failed" }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 5000)
  let response: Awaited<ReturnType<typeof fetch>> | undefined
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    if (response.ok) return { ok: true, status: response.status }
    return { ok: false, status: response.status, error: `Discord webhook failed with status ${response.status}` }
  } catch (error) {
    const timedOut =
      controller.signal.aborted ||
      (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
    return {
      ok: false,
      error: timedOut ? "Discord webhook request timed out" : "Discord webhook request failed",
    }
  } finally {
    clearTimeout(timer)
    try {
      void response?.body?.cancel()?.catch(() => {})
    } catch {}
  }
}