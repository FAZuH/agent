import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

const realRequire = createRequire(import.meta.url)
const Panel = { registry: "panel" }
const MenuItem = { registry: "menu-item" }
const Command = { registry: "command" }

test("the shipped GUI registers both panels, the session panel launcher and the settle command", () => {
  const panels: any[] = []
  const menus: any[] = []
  const commands: any[] = []
  const opened: unknown[] = []
  const session = { id: "ses_desktop", server: { id: "remote-server" } }
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  const module = { exports: {} as any }
  const host = {
    Plugin: { define: (plugin: unknown) => plugin },
    Panel,
    MenuItem,
    Command,
    createKeyed: () => {},
    Style: {},
  }
  const require = (name: string) => {
    if (name === "@opencode/plugin/gui") return host
    if (name === "@opencode/plugin/rpc") return { Rpc: { define: (definition: unknown) => definition } }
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
      if (registry === Command) commands.push(item)
    },
    t: (key: string) => key,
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

  const deck = panels.find((item) => item.id === "deck")
  expect(deck?.region).toBe("side")
  expect(deck?.width).toBe(624)
  expect(deck.list({ open: ["deck-dk_abc"] }).map((tab: any) => tab.id)).toEqual(["deck-dk_abc"])
  expect(deck.list({ open: [] })).toEqual([])
  expect(panels.map((item) => item.id)).toEqual(["prompt-view-v2", "deck"])
  expect(menus).toHaveLength(1)
  expect(commands).toHaveLength(1)
  expect(commands[0]().slash).toEqual({ name: "settle" })
})

test("the settle GUI subscribes through the listed servers, with no hardcoded sidecar", () => {
  const source = readFileSync(join(import.meta.dir, "../settle/plugin/src/gui.tsx"), "utf8")
  expect(source).not.toContain('"sidecar"')
  expect(source).not.toContain("'sidecar'")
  expect(source).toContain("ctx.servers.list()")
  expect(source).toContain("props.session.server")
})

test("the shipped GUI renders OpenCode-style settings rows", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("Panel visibility")
  expect(code).toContain("Control which prompt sections appear.")
  expect(code).toContain("data-component=settings-list")
  expect(code).toContain("data-slot=settings-row-description")
})

test("the shipped GUI carries the settle deck styles", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain(".settle-card")
  expect(code).toContain(".settle-actions")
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

function loadSettleCommand(decks: { id: string; title: string; status: string }[]) {
  const commands: any[] = []
  const opened: unknown[] = []
  const toasts: unknown[] = []
  const session = {
    id: "ses_desktop",
    directory: "/work",
    server: {
      id: "remote-server",
      client: { rpc: () => ({ list: async () => ({ decks }) }) },
    },
  }
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  const module = { exports: {} as any }
  const host = {
    Plugin: { define: (plugin: unknown) => plugin },
    Panel,
    MenuItem,
    Command,
    createKeyed: () => {},
    Style: {},
  }
  const require = (name: string) => {
    if (name === "@opencode/plugin/gui") return host
    if (name === "@opencode/plugin/rpc") return { Rpc: { define: (definition: unknown) => definition } }
    if (name === "solid-js/web") return { template: () => () => {}, delegateEvents: () => {} }
    return realRequire(name)
  }
  new Function("require", "module", "exports", code)(require, module, module.exports)
  module.exports.default.setup({
    id: "fazuh.prompt",
    add: (registry: unknown, item: any) => {
      if (registry === Command) commands.push(item)
    },
    t: (key: string) => key,
    sessions: { current: () => session },
    layout: { state: () => "closed", open: (...args: unknown[]) => opened.push(args) },
    toast: { show: (input: unknown) => void toasts.push(input) },
  })
  return { session, opened, toasts, run: () => commands[0]()!.run() }
}

test("the settle command opens nothing when only dismissed and sent decks exist", async () => {
  const { opened, toasts, run } = loadSettleCommand([
    { id: "dk_dismissed", title: "Dismissed deck", status: "dismissed" },
    { id: "dk_sent", title: "Sent deck", status: "sent" },
  ])
  await run()
  expect(opened).toEqual([])
  expect(toasts).toEqual([{ title: "toast.none" }])
})

test("the settle command still opens an open deck", async () => {
  const { session, opened, toasts, run } = loadSettleCommand([
    { id: "dk_dismissed", title: "Dismissed deck", status: "dismissed" },
    { id: "dk_open", title: "Open deck", status: "open" },
  ])
  await run()
  expect(opened).toEqual([["fazuh.prompt:deck-dk_open", session, { tab: "select", background: true }]])
  expect(toasts).toEqual([])
})
