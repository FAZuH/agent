import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { readScopes, reviewerNames, scopeAdd, scopesFile, SCOPES_RELATIVE } from "./scopes.ts"

function tempProject(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "checker-scopes-"))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function putScopes(dir: string, value: unknown): void {
  mkdirSync(dirname(scopesFile(dir)), { recursive: true })
  writeFileSync(scopesFile(dir), typeof value === "string" ? value : JSON.stringify(value))
}

describe("readScopes", () => {
  test("a missing file is the default: no scopes, general over everything, dryRun off", () => {
    const { dir, cleanup } = tempProject()
    try {
      const result = readScopes(dir)
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.exists).toBe(false)
        expect(result.config).toEqual({
          scopes: {},
          generalPaths: ["**"],
          settings: { maxBaseBytes: 400_000, dryRun: false },
        })
      }
    } finally {
      cleanup()
    }
  })

  test("reads scopes, generalPaths and settings", () => {
    const { dir, cleanup } = tempProject()
    try {
      putScopes(dir, {
        scopes: { docs: ["docs/**", "*.md"], src: ["src/**"] },
        generalPaths: ["src/**", "docs/**"],
        settings: { reviewerModel: "provider/model#high", maxBaseBytes: 12000, dryRun: true },
      })
      const result = readScopes(dir)
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.config.scopes).toEqual({ docs: ["docs/**", "*.md"], src: ["src/**"] })
        expect(result.config.generalPaths).toEqual(["src/**", "docs/**"])
        expect(result.config.settings).toEqual({ reviewerModel: "provider/model#high", maxBaseBytes: 12000, dryRun: true })
        expect(reviewerNames(result.config)).toEqual(["docs", "general", "src"])
      }
    } finally {
      cleanup()
    }
  })

  test("invalid JSON, names, globs and settings fail with the file name", () => {
    const { dir, cleanup } = tempProject()
    try {
      putScopes(dir, "{nope")
      expect(readScopes(dir).ok).toBe(false)
      putScopes(dir, ({ scopes: { general: ["**"] } }))
      const reserved = readScopes(dir)
      expect(reserved.ok).toBe(false)
      if (!reserved.ok) expect(reserved.error).toContain("reserved")
      putScopes(dir, ({ scopes: { docs: ["../x"] } }))
      expect(readScopes(dir).ok).toBe(false)
      putScopes(dir, ({ settings: { maxBaseBytes: 0 } }))
      expect(readScopes(dir).ok).toBe(false)
      putScopes(dir, ({ settings: { dryRun: "yes" } }))
      expect(readScopes(dir).ok).toBe(false)
      putScopes(dir, ({ generalPaths: [] }))
      expect(readScopes(dir).ok).toBe(false)
    } finally {
      cleanup()
    }
  })
})

describe("scopeAdd", () => {
  test("creates .opencode/checker/scopes.json and preserves existing settings and scopes", () => {
    const { dir, cleanup } = tempProject()
    try {
      putScopes(dir, {
        scopes: { docs: ["docs/**"] },
        generalPaths: ["docs/**", "src/**"],
        settings: { reviewerModel: "provider/model", dryRun: true },
        extra: "kept",
      })
      const result = scopeAdd(dir, "plugins", ["plugins/**", "plugins/**"])
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.updated).toBe(false)
        expect(result.file).toBe(SCOPES_RELATIVE)
        expect(result.paths).toEqual(["plugins/**"])
      }
      const saved = JSON.parse(readFileSync(scopesFile(dir), "utf8"))
      expect(saved.scopes).toEqual({ docs: ["docs/**"], plugins: ["plugins/**"] })
      expect(saved.generalPaths).toEqual(["docs/**", "src/**"])
      expect(saved.settings).toEqual({ reviewerModel: "provider/model", dryRun: true })
      expect(saved.extra).toBe("kept")
    } finally {
      cleanup()
    }
  })

  test("creates the directory when adding the first scope", () => {
    const { dir, cleanup } = tempProject()
    try {
      const file = scopesFile(dir)
      expect(existsSync(join(dir, ".opencode"))).toBe(false)
      expect(scopeAdd(dir, "docs", ["docs/**"]).ok).toBe(true)
      expect(existsSync(file)).toBe(true)
      const saved = JSON.parse(readFileSync(file, "utf8"))
      expect(saved).toEqual({ scopes: { docs: ["docs/**"] } })
    } finally {
      cleanup()
    }
  })

  test("replacing an existing scope reports updated", () => {
    const { dir, cleanup } = tempProject()
    try {
      scopeAdd(dir, "docs", ["docs/**"])
      const again = scopeAdd(dir, "docs", ["docs/**", "*.md"])
      expect(again.ok).toBe(true)
      if (again.ok) expect(again.updated).toBe(true)
      const read = readScopes(dir)
      expect(read.ok && read.config.scopes.docs).toEqual(["docs/**", "*.md"])
    } finally {
      cleanup()
    }
  })

  test.each([
    ["general", ["docs/**"], /reserved/],
    ["Bad Name", ["docs/**"], /lowercase/],
    ["docs", [], /non-empty/],
    ["docs", ["/abs/**"], /repo-relative/],
    ["docs", ["../x"], /'\.\.'/],
    ["docs", "docs/**", /non-empty/],
  ] as const)("rejects invalid scope %p without writing", (name, paths, pattern) => {
    const { dir, cleanup } = tempProject()
    try {
      const result = scopeAdd(dir, name, paths as any)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(pattern)
      expect(existsSync(scopesFile(dir))).toBe(false)
    } finally {
      cleanup()
    }
  })

  test("refuses to overwrite a corrupt scopes file", () => {
    const { dir, cleanup } = tempProject()
    try {
      putScopes(dir, "not json")
      const result = scopeAdd(dir, "docs", ["docs/**"])
      expect(result.ok).toBe(false)
      expect(readFileSync(scopesFile(dir), "utf8")).toBe("not json")
    } finally {
      cleanup()
    }
  })
})
