/**
 * Guards for the TUI half's entry wiring. The host resolves a local dir
 * plugin's TUI module as <dir>/tui and only mounts it when the server entry
 * declares tui: true; missing either leaves the TUI half silently unloaded.
 * Both were missing, so these read the sources directly.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const src = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8")
const root = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8")

describe("Prompt TUI entry", () => {
  test("a root tui.ts re-exports the TUI module's default export", () => {
    const tui = root("tui.ts")
    expect(tui, "root entry must re-export the default export").toMatch(
      /export\s*\{\s*default\s*\}\s*from\s*["']\.\/src\/tui\.tsx["']/,
    )
    expect(tui, "root entry must forward the named exports too").toMatch(/export\s*\*\s*from\s*["']\.\/src\/tui\.tsx["']/)
  })

  test("the server entry declares tui: true", () => {
    const index = src("index.ts")
    const at = index.indexOf("export default")
    expect(at, "index.ts must have a default export").toBeGreaterThan(-1)
    expect(index.slice(at, at + 120), "default export must opt in to the TUI half").toMatch(
      /id:\s*["']fazuh\.prompt["'],\s*tui:\s*true,/,
    )
  })

  test("package.json exports ./tui at the JSX module the root entry forwards", () => {
    const pkg = JSON.parse(root("package.json"))
    expect(pkg.exports["./tui"]).toBe("./src/tui.tsx")
  })

  test("the TUI module mounts itself into the sidebar content slot", () => {
    const tui = src("tui.tsx")
    expect(tui).toMatch(/append:\s*["']sidebar\.content["']/)
    expect(tui).toMatch(/id:\s*["']fazuh\.prompt-tui["']/)
  })
})
