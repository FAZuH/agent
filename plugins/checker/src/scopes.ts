/**
 * `.opencode/checker/scopes.json` in the project checkout: scope name -> path
 * globs, plus optional general paths and settings. The plugin only edits this
 * file; committing it is the lead's normal PR work.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import {
  DEFAULT_GENERAL_PATHS,
  DEFAULT_MAX_BASE_BYTES,
  GENERAL,
  parseReviewerModel,
  type ScopesConfig,
  validateGlob,
  validateScopeName,
} from "./shared.ts"

export const SCOPES_RELATIVE = ".opencode/checker/scopes.json"

export function scopesFile(projectDir: string): string {
  return join(projectDir, ".opencode", "checker", "scopes.json")
}

export function defaultScopes(): ScopesConfig {
  return {
    scopes: {},
    generalPaths: [...DEFAULT_GENERAL_PATHS],
    settings: { maxBaseBytes: DEFAULT_MAX_BASE_BYTES, dryRun: false },
  }
}

type ReadResult = { ok: true; config: ScopesConfig; exists: boolean; raw: Record<string, unknown> } | { ok: false; error: string }

function parseScopesValue(value: unknown, source: string): ReadResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: `${source}: expected a JSON object` }
  const raw = value as Record<string, unknown>
  const config = defaultScopes()

  if (raw.scopes !== undefined) {
    if (!raw.scopes || typeof raw.scopes !== "object" || Array.isArray(raw.scopes)) {
      return { ok: false, error: `${source}: scopes must be an object mapping scope names to path glob arrays` }
    }
    for (const [name, patterns] of Object.entries(raw.scopes as Record<string, unknown>)) {
      const nameError = validateScopeName(name)
      if (nameError) return { ok: false, error: `${source}: ${nameError}` }
      if (!Array.isArray(patterns) || patterns.length === 0) {
        return { ok: false, error: `${source}: scope '${name}' must have a non-empty array of path globs` }
      }
      const clean: string[] = []
      for (const pattern of patterns) {
        const error = validateGlob(pattern)
        if (error) return { ok: false, error: `${source}: scope '${name}': ${error}` }
        const trimmed = (pattern as string).trim()
        if (!clean.includes(trimmed)) clean.push(trimmed)
      }
      config.scopes[name] = clean
    }
  }

  if (raw.generalPaths !== undefined) {
    if (!Array.isArray(raw.generalPaths) || raw.generalPaths.length === 0) {
      return { ok: false, error: `${source}: generalPaths must be a non-empty array of path globs` }
    }
    const clean: string[] = []
    for (const pattern of raw.generalPaths) {
      const error = validateGlob(pattern)
      if (error) return { ok: false, error: `${source}: generalPaths: ${error}` }
      const trimmed = (pattern as string).trim()
      if (!clean.includes(trimmed)) clean.push(trimmed)
    }
    config.generalPaths = clean
  }

  if (raw.settings !== undefined) {
    if (!raw.settings || typeof raw.settings !== "object" || Array.isArray(raw.settings)) {
      return { ok: false, error: `${source}: settings must be an object` }
    }
    const settings = raw.settings as Record<string, unknown>
    if (settings.reviewerModel !== undefined) {
      const parsed = parseReviewerModel(settings.reviewerModel)
      if (!parsed.ok) return { ok: false, error: `${source}: ${parsed.error}` }
      if (parsed.model) config.settings.reviewerModel = (settings.reviewerModel as string).trim()
    }
    if (settings.maxBaseBytes !== undefined) {
      if (
        typeof settings.maxBaseBytes !== "number" ||
        !Number.isSafeInteger(settings.maxBaseBytes) ||
        settings.maxBaseBytes < 1
      ) {
        return { ok: false, error: `${source}: settings.maxBaseBytes must be a positive integer` }
      }
      config.settings.maxBaseBytes = settings.maxBaseBytes
    }
    if (settings.dryRun !== undefined) {
      if (typeof settings.dryRun !== "boolean") {
        return { ok: false, error: `${source}: settings.dryRun must be a boolean` }
      }
      config.settings.dryRun = settings.dryRun
    }
  }

  return { ok: true, config, exists: source !== "(new)", raw }
}

export function readScopes(projectDir: string): ReadResult {
  const file = scopesFile(projectDir)
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { ok: true, config: defaultScopes(), exists: false, raw: {} }
    }
    return { ok: false, error: `${SCOPES_RELATIVE}: ${error instanceof Error ? error.message : String(error)}` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, error: `${SCOPES_RELATIVE}: invalid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  return parseScopesValue(parsed, SCOPES_RELATIVE)
}

function validatePaths(paths: unknown): { ok: true; paths: string[] } | { ok: false; error: string } {
  if (!Array.isArray(paths) || paths.length === 0) return { ok: false, error: "paths must be a non-empty array of path globs" }
  if (paths.length > 100) return { ok: false, error: "paths has too many entries (max 100)" }
  const clean: string[] = []
  for (const pattern of paths) {
    const error = validateGlob(pattern)
    if (error) return { ok: false, error }
    const trimmed = (pattern as string).trim()
    if (!clean.includes(trimmed)) clean.push(trimmed)
  }
  return { ok: true, paths: clean }
}

export function scopeAdd(
  projectDir: string,
  nameInput: unknown,
  pathsInput: unknown,
): { ok: true; name: string; paths: string[]; updated: boolean; file: string } | { ok: false; error: string } {
  const nameError = validateScopeName(typeof nameInput === "string" ? nameInput.trim() : nameInput)
  if (nameError) return { ok: false, error: nameError }
  const name = (nameInput as string).trim()
  const paths = validatePaths(pathsInput)
  if (!paths.ok) return { ok: false, error: paths.error }

  const existing = readScopes(projectDir)
  if (!existing.ok) return { ok: false, error: existing.error }
  const updated = Object.prototype.hasOwnProperty.call(existing.config.scopes, name)
  const next: ScopesConfig = {
    ...existing.config,
    scopes: { ...existing.config.scopes, [name]: paths.paths },
  }
  const output: Record<string, unknown> = {
    ...existing.raw,
    scopes: next.scopes,
  }
  if (existing.raw.generalPaths !== undefined || next.generalPaths.join(",") !== DEFAULT_GENERAL_PATHS.join(",")) {
    output.generalPaths = next.generalPaths
  }
  if (existing.raw.settings !== undefined) {
    output.settings = (existing.raw as any).settings
  }
  writeScopes(projectDir, output)
  return { ok: true, name, paths: paths.paths, updated, file: SCOPES_RELATIVE }
}

function writeScopes(projectDir: string, value: unknown): void {
  const file = scopesFile(projectDir)
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o644 })
  renameSync(temp, file)
}

export function reviewerNames(config: ScopesConfig): string[] {
  return [...Object.keys(config.scopes), GENERAL].filter((name, index, all) => all.indexOf(name) === index).sort()
}
