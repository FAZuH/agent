import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const pluginsDir = join(import.meta.dir, "../../..")
const workspace = JSON.parse(readFileSync(join(pluginsDir, "package.json"), "utf8"))
const pin: string = workspace.devDependencies["@opencode/plugin"]

function packageFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...packageFiles(path))
    else if (entry.name === "package.json") files.push(path)
  }
  return files
}

describe("vendored plugin API pin", () => {
  test("every nested package.json targets the workspace @opencode/plugin pin", () => {
    const nested = packageFiles(pluginsDir).filter((path) => path !== join(pluginsDir, "package.json"))
    const declaring = nested
      .map((path) => ({ path, pkg: JSON.parse(readFileSync(path, "utf8")) }))
      .filter(({ pkg }) => pkg.dependencies?.["@opencode/plugin"] || pkg.devDependencies?.["@opencode/plugin"])
    expect(declaring.map(({ path }) => path)).toContain(join(pluginsDir, "prompt/settle/package.json"))
    for (const { path, pkg } of declaring) {
      const declared = pkg.dependencies?.["@opencode/plugin"] ?? pkg.devDependencies?.["@opencode/plugin"]
      expect(declared, `${path} must match the workspace @opencode/plugin pin ${pin}`).toBe(pin)
    }
  })
})
