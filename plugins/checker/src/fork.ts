/**
 * Forking a session from a plugin. OpenCode exposes no `ctx.session.fork`, so
 * this calls the server over HTTP (`POST /api/session/{id}/fork`) using the
 * local service registration (live or verify-agent sandbox), then falls back
 * to the CLI (`opencode2 api post ...`, then `opencode`) when HTTP cannot be
 * used.
 */
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { resolveCli, type Runner } from "./runner.ts"

export interface ServiceInfo {
  url: string
  password: string
  source: "sandbox" | "env" | "live"
}

export interface ForkResult {
  id: string
  via: "http" | "cli"
  httpError?: string
}

export interface ForkDeps {
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  runner?: Runner
  which?: (command: string) => string | null | undefined
  readFile?: (path: string) => string
  service?: ServiceInfo | null
}

function normalizeUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "")
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

function readJson(file: string, readFile: (path: string) => string): any {
  try {
    return JSON.parse(readFile(file))
  } catch {
    return undefined
  }
}

/**
 * The server the plugin should talk to. When VERIFY_AGENT_RUN is set only the
 * sandbox service is used (never the env or live service; a broken sandbox
 * throws). Otherwise an explicit OPENCODE_SERVER_URL/password pair wins over
 * the live service file at $XDG_STATE_HOME/opencode/service.json.
 */
export function discoverService(
  env: Record<string, string | undefined> = process.env,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): ServiceInfo | undefined {
  const envPassword = env.OPENCODE_SERVER_PASSWORD

  const runDir = env.VERIFY_AGENT_RUN
  if (runDir) {
    const file = join(runDir, "server", "service.json")
    const row = readJson(file, readFile)
    const port = row?.port
    const validPort = typeof port === "number" || (typeof port === "string" && /^\d+$/.test(port))
    if (!row || !validPort || typeof row.password !== "string" || !row.password) {
      throw new Error(`verify-agent sandbox service unavailable or invalid at ${file}`)
    }
    return { url: `http://127.0.0.1:${port}`, password: row.password, source: "sandbox" }
  }

  if (env.OPENCODE_SERVER_URL && envPassword) {
    return { url: normalizeUrl(env.OPENCODE_SERVER_URL), password: envPassword, source: "env" }
  }

  const stateHome = env.XDG_STATE_HOME ?? join(env.HOME ?? homedir(), ".local", "state")
  const live = readJson(join(stateHome, "opencode", "service.json"), readFile)
  const url = typeof live?.url === "string" ? live.url : undefined
  const password = envPassword ?? (typeof live?.password === "string" ? live.password : undefined)
  if (url && password) return { url: normalizeUrl(url), password, source: "live" }

  return undefined
}

function unwrap(value: any): any {
  let current = value
  for (let depth = 0; depth < 3; depth++) {
    if (current && typeof current === "object" && !Array.isArray(current) && "data" in current) {
      current = current.data
    } else {
      break
    }
  }
  return current
}

const SESSION_ID = /ses_[A-Za-z0-9_]+/

export function extractSessionId(value: unknown): string | undefined {
  const unwrapped = unwrap(value)
  if (typeof unwrapped === "string" && /^ses_[A-Za-z0-9_]+$/.test(unwrapped.trim())) return unwrapped.trim()
  if (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped)) {
    const row = unwrapped as Record<string, unknown>
    for (const key of ["id", "sessionID", "sessionId", "childSessionID"]) {
      const candidate = row[key]
      if (typeof candidate === "string" && candidate.length > 0) return candidate
    }
    const nested = row.session
    if (nested && typeof nested === "object") {
      const id = (nested as Record<string, unknown>).id
      if (typeof id === "string" && id.length > 0) return id
    }
  }
  if (typeof value === "string") {
    const match = value.match(SESSION_ID)
    if (match) return match[0]
  }
  return undefined
}

export function forkUrl(baseID: string, service: ServiceInfo): string {
  return `${service.url}/api/session/${encodeURIComponent(baseID)}/fork`
}

export async function forkSession(baseID: string, deps: ForkDeps = {}): Promise<ForkResult> {
  const id = typeof baseID === "string" ? baseID.trim() : ""
  if (!id) throw new Error("fork failed: base session id is empty")
  const env = deps.env ?? process.env
  const readFile = deps.readFile ?? ((path: string) => readFileSync(path, "utf8"))
  const service = deps.service === undefined ? discoverService(env, readFile) : deps.service
  const runner = deps.runner
  const which = deps.which ?? ((command: string) => Bun.which(command))
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const payload = JSON.stringify({ boundary: { type: "through" } })

  let httpError: string | undefined
  if (service) {
    try {
      const auth = `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`
      const response = await fetchImpl(forkUrl(id, service), {
        method: "POST",
        headers: { authorization: auth, "content-type": "application/json" },
        body: payload,
        signal: AbortSignal.timeout(15_000),
      })
      const text = await response.text()
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`)
      let json: unknown
      try {
        json = text ? JSON.parse(text) : undefined
      } catch {
        json = text
      }
      const child = extractSessionId(json)
      if (!child) throw new Error(`response has no session id: ${text.slice(0, 200)}`)
      return { id: child, via: "http" }
    } catch (error) {
      httpError = error instanceof Error ? error.message : String(error)
    }
  }

  let cli: string
  try {
    cli = resolveCli(which)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    if (httpError) throw new Error(`fork failed over HTTP (${httpError}) and CLI (${reason})`)
    throw new Error(`fork failed: ${reason}`)
  }
  if (!runner) throw new Error("fork failed: no process runner available for the CLI fallback")

  const path = `/api/session/${encodeURIComponent(id)}/fork`
  const argv = service
    ? [cli, "api", "--server", service.url, "post", path, "--data", payload]
    : [cli, "api", "post", path, "--data", payload]
  const runEnv = service ? { OPENCODE_SERVER_PASSWORD: service.password } : undefined
  let result
  try {
    result = await runner(argv, runEnv ? { env: runEnv } : undefined)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`fork failed: CLI ${cli} could not run (${reason})${httpError ? `; HTTP: ${httpError}` : ""}`)
  }
  if (!result.ok) {
    const detail = (result.stderr || result.stdout || `exit ${result.code}`).trim().slice(0, 300)
    throw new Error(`fork failed: CLI ${cli} exited ${result.code}: ${detail}${httpError ? `; HTTP: ${httpError}` : ""}`)
  }
  let parsed: unknown
  const stdout = result.stdout.trim()
  if (stdout) {
    try {
      parsed = JSON.parse(stdout)
    } catch {
      parsed = stdout
    }
  }
  const child = extractSessionId(parsed) ?? extractSessionId(stdout)
  if (!child) throw new Error(`fork failed: CLI ${cli} returned no session id: ${stdout.slice(0, 200)}`)
  return { id: child, via: "cli", ...(httpError ? { httpError } : {}) }
}
