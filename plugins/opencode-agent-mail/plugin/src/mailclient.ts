export interface MailClientLike {
  init: () => Promise<void>
  callTool: <T = unknown>(name: string, args: Record<string, unknown>) => Promise<T>
  close?: () => Promise<void> | void
}

export type MailClientFactory = (config: { url: string; token?: string }) => MailClientLike

export class MailError extends Error {
  readonly code?: string
  readonly status?: number

  constructor(message: string, options?: { code?: string; status?: number }) {
    super(message)
    this.name = "MailError"
    this.code = options?.code
    this.status = options?.status
  }
}

export function errorCode(error: unknown): string | undefined {
  if (error !== null && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === "string" && code.length > 0) return code
  }
  return undefined
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function parseMcpResponse(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith("data:") || trimmed.includes("\ndata:")) {
    let last: unknown
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue
      const payload = line.slice("data:".length).trim()
      if (!payload || payload === "[DONE]") continue
      try {
        last = JSON.parse(payload)
      } catch {
        last = payload
      }
    }
    if (last !== undefined) return last
  }
  return JSON.parse(trimmed)
}

function parseToolText(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// One instance polls for the whole process, so a hung request would stop all mail.
const RPC_TIMEOUT_MS = 15_000

export class McpMailClient implements MailClientLike {
  private sessionID: string | undefined
  private nextID = 1
  private initPromise: Promise<void> | undefined

  constructor(
    private readonly url: string,
    private readonly token?: string,
  ) {}

  async init(): Promise<void> {
    if (this.sessionID) return
    if (this.initPromise) return this.initPromise
    this.initPromise = (async () => {
      try {
        await this.rpc("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "opencode-agent-mail", version: "0.1.0" },
        })
        await this.rpc("notifications/initialized", {}, true).catch(() => undefined)
      } finally {
        this.initPromise = undefined
      }
    })()
    return this.initPromise
  }

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    await this.init()
    try {
      const result = (await this.rpc("tools/call", { name, arguments: args })) as
        | { content?: Array<{ type?: string; text?: unknown }>; isError?: boolean; structuredContent?: unknown }
        | undefined
      const texts = (result?.content ?? [])
        .filter((item) => item.type === "text" && typeof item.text === "string")
        .map((item) => item.text as string)
      if (result?.isError) {
        const text = texts.join("\n")
        const parsed = texts.length ? parseToolText(text) : undefined
        const detail =
          parsed !== null && typeof parsed === "object" ? (parsed as { error?: { type?: unknown; message?: unknown } }).error : undefined
        if (detail && typeof detail.type === "string" && typeof detail.message === "string")
          throw new MailError(detail.message, { code: detail.type })
        throw new MailError(text || "Agent Mail tool error", { code: "TOOL_ERROR" })
      }
      if (texts.length === 1) return parseToolText(texts[0]) as T
      if (texts.length > 1) return parseToolText(texts.join("\n")) as T
      return (result?.structuredContent ?? result) as T
    } catch (error) {
      if (error instanceof MailError && error.code === "SESSION_EXPIRED") {
        this.sessionID = undefined
        await this.init().catch(() => undefined)
      }
      throw error
    }
  }

  async close(): Promise<void> {
    this.sessionID = undefined
    this.initPromise = undefined
  }

  private async rpc(method: string, params: Record<string, unknown>, notification = false): Promise<unknown> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    }
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (this.sessionID) headers["Mcp-Session-Id"] = this.sessionID
    const response = await fetch(this.url, {
      method: "POST",
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(notification ? {} : { id: this.nextID++ }),
        method,
        params,
      }),
    })
    const sid = response.headers.get("mcp-session-id")
    if (sid) this.sessionID = sid
    const text = await response.text()
    if (response.status === 404)
      throw new MailError("Agent Mail session expired (HTTP 404)", { code: "SESSION_EXPIRED", status: 404 })
    if (!response.ok)
      throw new MailError(`Agent Mail HTTP ${response.status}: ${text.slice(0, 200)}`, { code: `HTTP_${response.status}` })
    if (!text.trim()) return undefined
    const parsed = parseMcpResponse(text) as { result?: unknown; error?: { code?: unknown; message?: unknown } } | undefined
    if (parsed && typeof parsed === "object" && parsed.error) {
      const code = parsed.error.code
      throw new MailError(
        typeof parsed.error.message === "string" ? parsed.error.message : "Agent Mail RPC error",
        { code: typeof code === "string" ? code : typeof code === "number" ? `RPC_${code}` : "RPC_ERROR" },
      )
    }
    return parsed && typeof parsed === "object" && "result" in parsed ? parsed.result : parsed
  }
}