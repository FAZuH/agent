import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export interface BoardConfig {
  url?: string
  token: () => string | undefined
}

const home = (...parts: string[]): string => join(homedir(), ".config", "agent-board", ...parts)
const expand = (path: string): string => (path.startsWith("~/") ? join(homedir(), path.slice(2)) : path)

function text(name: string, value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined
  if (typeof value !== "string") throw new Error(`opencode-agent-board: ${name} must be a string`)
  return value
}

function configFile(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(process.env.AGENT_BOARD_CONFIG || home("plugin.json"), "utf8"))
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

// A plugin found by directory gets no options, so env and a config file carry
// them. The token is read on each call: a replaced token works without a restart.
export function readConfig(options: Record<string, unknown>): BoardConfig {
  const file = configFile()
  const url = text("url", options.url) ?? text("AGENT_BOARD_URL", process.env.AGENT_BOARD_URL) ?? text("url", file.url)
  const token = text("token", options.token) ?? text("AGENT_BOARD_TOKEN", process.env.AGENT_BOARD_TOKEN)
  const tokenFile =
    text("tokenFile", options.tokenFile) ??
    text("AGENT_BOARD_TOKEN_FILE", process.env.AGENT_BOARD_TOKEN_FILE) ??
    text("tokenFile", file.tokenFile) ??
    home("token")
  return {
    url: url?.replace(/\/+$/, ""),
    token: () => {
      if (token) return token
      try {
        return readFileSync(expand(tokenFile), "utf8").trim() || undefined
      } catch {
        return undefined
      }
    },
  }
}
