import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

const realRequire = createRequire(import.meta.url)
const Panel = { registry: "panel" }
const MenuItem = { registry: "menu-item" }

test("the shipped GUI registers prompt-view-v2 and its session panel launcher", () => {
  const panels: any[] = []
  const menus: any[] = []
  const opened: unknown[] = []
  const session = { id: "ses_desktop", server: { id: "sidecar" } }
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  const module = { exports: {} as any }
  const host = {
    Plugin: { define: (plugin: unknown) => plugin },
    Panel,
    MenuItem,
    Style: {},
  }
  const require = (name: string) => {
    if (name === "@opencode/plugin/gui") return host
    // Registration never renders; the host supplies the DOM when a panel mounts.
    if (name === "solid-js/web") return { template: () => () => {}, delegateEvents: () => {} }
    return realRequire(name)
  }
  new Function("require", "module", "exports", code)(require, module, module.exports)
  module.exports.default.setup({
    id: "fazuh.prompt",
    add: (registry: unknown, item: any) => {
      if (registry === Panel) panels.push(item)
      if (registry === MenuItem) menus.push(item)
    },
    sessions: { current: () => session },
    layout: { state: () => "closed", open: (...args: unknown[]) => opened.push(args) },
  })

  const panel = panels.find((item) => item.id === "prompt-view-v2")
  expect(panel?.region).toBe("side")
  expect(panel.list({ open: ["prompt-view-v2"] })).toEqual([
    { id: "prompt-view-v2", title: "Prompts", closable: "compact" },
  ])
  expect(panel.list({ open: [] })).toEqual([])
  const menu = menus[0]()
  expect(menu.menu).toBe("session.panel")
  menu.run()
  expect(opened).toEqual([["fazuh.prompt:prompt-view-v2", session]])
})

test("the shipped GUI renders OpenCode-style settings rows", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("Panel visibility")
  expect(code).toContain("Control which prompt sections appear.")
  expect(code).toContain("data-component=settings-list")
  expect(code).toContain("data-slot=settings-row-description")
})

test("the shipped GUI wraps tabs and action labels instead of breaking words", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain(".fazuh-prompts-tabs { display: flex; flex-wrap: wrap;")
  expect(code).toContain(
    ".fazuh-prompts-tab { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--text-weak); font-size: 13px; flex-shrink: 0; max-width: 100%; }",
  )
  expect(code).toContain(".fazuh-prompts-actions { display: flex; flex-wrap: wrap;")
  expect(code).toContain(".fazuh-prompts-actions > * { flex-shrink: 0; max-width: 100%; }")
})

test("the shipped GUI links Escape handlers on the report dialog body and footer", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain(".fazuh-prompts-report-body, .fazuh-prompts-report-footer { display: contents; }")
  expect(code).toContain('key!=="Escape"||')
  expect(code).toContain("isComposing")
  expect(code).toContain("fazuh-prompts-report-footer>")
})

test("the shipped GUI resolves an unconfirmed outcome and links a subagent header", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("Mark outcome sent")
  expect(code).toContain("Retry outcome")
  expect(code).toContain("Outcome unconfirmed")
  expect(code).toContain("No question prompts in ")
  expect(code).toContain("fazuh-prompts-head-link")
  expect(code).toContain(".fazuh-prompts-badge[data-state=unconfirmed]")
  expect(code).toContain("data-status=unconfirmed")
})

test("the shipped GUI separates prompt kinds, filters them, and reports outcomes", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("Question + procedure (legacy)")
  expect(code).toContain("Open question card")
  expect(code).toContain("Report outcome")
  expect(code).toContain("What happened?")
  expect(code).toContain("Send to agent")
  expect(code).toContain("Worked as expected")
  expect(code).toContain("Hit an issue")
  expect(code).toContain("Couldn't run it")
  expect(code).toContain("Add notes (optional)")
  expect(code).toContain("Main session")
  expect(code).toContain("Responses")
  expect(code).toContain("Show all types")
})
