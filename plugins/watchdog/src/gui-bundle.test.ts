import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

const realRequire = createRequire(import.meta.url)
const Panel = { registry: "panel" }
const MenuItem = { registry: "menu-item" }

test("the shipped GUI registers jev-view-v1 and its session panel launcher", () => {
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
    if (name === "solid-js/web") return { template: () => () => {}, delegateEvents: () => {} }
    return realRequire(name)
  }
  new Function("require", "module", "exports", code)(require, module, module.exports)
  module.exports.default.setup({
    id: "fazuh.watchdog",
    add: (registry: unknown, item: any) => {
      if (registry === Panel) panels.push(item)
      if (registry === MenuItem) menus.push(item)
    },
    sessions: { current: () => session },
    layout: { state: () => "closed", open: (...args: unknown[]) => opened.push(args) },
  })

  const panel = panels.find((item) => item.id === "jev-view-v1")
  expect(panel?.region).toBe("side")
  expect(panel.list({ open: ["jev-view-v1"] })).toEqual([
    { id: "jev-view-v1", title: "Jev", closable: "compact" },
  ])
  expect(panel.list({ open: [] })).toEqual([])
  const menu = menus[0]()
  expect(menu.menu).toBe("session.panel")
  menu.run()
  expect(opened).toEqual([["fazuh.watchdog:jev-view-v1", session]])
})

test("the shipped GUI renders friendly setting titles and OpenCode-style rows", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("Minimum probability")
  expect(code).toContain("Toast outcomes")
  expect(code).toContain("data-component=settings-list")
  expect(code).toContain("data-slot=settings-row-description")
})

test("the shipped GUI offers both tool-ban actions and friendly audit labels", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("Lift tool ban")
  expect(code).toContain("Lift tool ban & resume")
  expect(code).toContain("Tool ban ·")
  expect(code).toContain("Raw verdict")
  expect(code).toContain("Decision note")
})

test("the shipped GUI offers both ban kinds and both lift paths", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("Session bans (abort operations)")
  expect(code).toContain("Session ban (abort operation) ·")
  expect(code).toContain("Lift session ban")
  expect(code).toContain("No active abort operations recorded.")
  expect(code).toContain("Session-ban coverage could not be read")
  expect(code).toContain("Coverage comes from abort operations, not the raw session-ban store")
  expect(code).toContain("Session ban: covered by")
  expect(code).toContain("abortOperations")
  expect(code).toContain("releaseOperation")
  expect(code).toContain("liftSessionBan")
})

test("the shipped GUI registers the Watchdog page as its own panel with its own launcher", () => {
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
    if (name === "solid-js/web") return { template: () => () => {}, delegateEvents: () => {} }
    return realRequire(name)
  }
  new Function("require", "module", "exports", code)(require, module, module.exports)
  module.exports.default.setup({
    id: "fazuh.watchdog",
    add: (registry: unknown, item: any) => {
      if (registry === Panel) panels.push(item)
      if (registry === MenuItem) menus.push(item)
    },
    sessions: { current: () => session },
    layout: { state: () => "closed", open: (...args: unknown[]) => opened.push(args) },
  })

  expect(panels.map((item) => item.id)).toEqual(["jev-view-v1", "watchdog-view-v1"])
  const panel = panels.find((item) => item.id === "watchdog-view-v1")
  expect(panel?.region).toBe("side")
  expect(panel?.mobile.order).toBe(52)
  expect(panel.list({ open: ["watchdog-view-v1"] })).toEqual([
    { id: "watchdog-view-v1", title: "Watchdog", closable: "compact" },
  ])
  expect(panel.list({ open: ["jev-view-v1"] })).toEqual([])
  const menu = menus[1]()
  expect(menu.menu).toBe("session.panel")
  expect(menu.title).toBe("Watchdog")
  menu.run()
  expect(opened).toEqual([["fazuh.watchdog:watchdog-view-v1", session]])
})

test("the shipped Watchdog page carries the status chips, the overlap honesty sentence, and the recovery actions", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("Pending review")
  expect(code).toContain("Admission waiting")
  expect(code).toContain("Effective bans")
  expect(code).toContain("Incomplete containment")
  expect(code).toContain("Releasing one operation keeps every other covering operation's ban in force")
  expect(code).toContain("Release & continue")
  expect(code).toContain("Turn Watchdog on")
  expect(code).toContain("Receipts webhook")
  expect(code).toContain("Supervisor endpoint")
  expect(code).toContain("Judge mode")
  expect(code).toContain("Supervisor judge")
  expect(code).toContain("Admission cap")
  expect(code).toContain("Jev collection window")
  expect(code).toContain("Supervisor collection window")
  expect(code).toContain("Loading Watchdog…")
})

test("the shipped Watchdog page carries the corrected alert gate, focus CSS, and empty fallbacks", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  // The alert's compiled gate reads the view state's operationsReadable field;
  // the attempt-1 bundle shipped a gate on a status-only field, which is
  // undefined on the view state, so the alert fired on every healthy load.
  expect(code).toMatch(/get when\(\)\{return![a-z]+\(\)\.operationsReadable\}/)
  expect(code).not.toMatch(/get when\(\)\{return![a-z]+\(\)\.recordsReadable\}/)
  // The healthy-load default travels into the bundle: readable until a load
  // says otherwise, so the alert cannot fire before the first load.
  expect(code).toContain("operationsReadable:!0")
  expect(code).toContain(".fazuh-wd button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }")
  expect(code).toContain(
    '.fazuh-wd [data-component="text-input-v2"]:focus-visible, .fazuh-wd [data-component="select-v2"]:focus-visible { outline: 2px solid var(--v2-border-border-focus, #e0a458); outline-offset: -1px; }',
  )
  expect(code).toContain("No abort operations recorded")
  expect(code).toContain("No session is covered by more than one active operation")
})

test("the shipped Watchdog page renders the unreadable delivery queue as its own state", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("The delivery queue could not be read")
  expect(code).toMatch(/get when\(\)\{return![a-z]+\(\)\.deliveryReadable\}/)
  expect(code).toContain("deliveryReadable:!0")
})

test("the shipped Watchdog page is gated off by default and never binds a secret value", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  // The off gate travels into the bundle: every chain control and secret below
  // the enablement switch binds the page's off state to its disabled prop; the
  // supervisor rows add the in-flight check beside it (pinned separately).
  const gated = code.match(/get disabled\(\)\{return ?[a-z]\(\)/g) ?? []
  expect(gated.length).toBeGreaterThanOrEqual(15)
  // Secret fields render a presence state, never a stored value: no binding
  // ever reads the webhook itself. (The Contract schema's `value` property name
  // near the enum is not a binding.)
  expect(code).toContain("MISSING")
  expect(code).not.toMatch(/value[:=][^,;]{0,20}receiptsWebhook/i)
})

test("the shipped Watchdog page carries the review switch and the ask-routing control", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  // The two activation controls survive the build with their titles, the switch
  // reading persisted state, and the routing options the page offers.
  expect(code).toContain("Review chain")
  expect(code).toContain("Ask routing")
  expect(code).toContain("Judged")
  expect(code).toContain("Immediate")
  // The bindings travel too: a build from stale source can keep the literals and
  // still bind the wrong field, so the switch must read and write the effective
  // value (what the environment override would win with), like the rest.
  expect(code).toContain("effective.chain")
  expect(code).not.toContain("persisted.chain")
  expect(code).toContain("effective.askMode")
  // The gate state sentence and the off line are the page's own words: a build
  // that dropped the new description would drop these literals too.
  expect(code).toContain("Capability: not checked while the review switch is off.")
  expect(code).toContain("Capability: the capability gate passed.")
  expect(code).toContain("Review chain off: the review switch is off")
  // A passed gate on an unwired host reads as not wired, not as available.
  expect(code).toContain("Review chain not wired")
  // The gate claim beside the note is guarded by the chain's status and reads
  // `wired` as the registration: the built file must carry both, in that order.
  // (The bundle at HEAD carries neither, so this pin fails on stale source.)
  expect(code).toMatch(/"passed"&&[A-Za-z_$]+\.chain\.wired/)
})

test("the shipped Watchdog page carries the judge ask switch and the failure-verdict control", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  expect(code).toContain("Judge host asks")
  expect(code).toContain("Failed judge answer")
  // The bindings travel: the controls read the effective value, which is what
  // the environment override would win with.
  expect(code).toContain("effective.judgeAsk")
  expect(code).toContain("effective.judgeFailureVerdict")
  expect(code).toMatch(/onSelect:\w+=>\w+\("judgeFailureVerdict",\w+\)/)
})

test("the shipped Watchdog page lists pending human reviews, marks interrupted ones, and reopens through the contract", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  // The section, its two distinct empty states, and the row's own words survive
  // the build: a stale bundle carries none of them.
  expect(code).toContain("Pending human reviews")
  expect(code).toContain("No pending human reviews.")
  expect(code).toContain("this list may be incomplete, not empty")
  expect(code).toContain("Interrupted by a restart")
  expect(code).toContain("age unknown")
  expect(code).toContain("Reopen card")
  // The reopen is the contract method, not a locally posted card.
  expect(code).toContain("reopenPendingReview")
})

test("the shipped Watchdog page carries the Supervisor section and its seven exposed keys", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  // Only the supervisor section reads the shared snapshot, and its write helper
  // sits beside that getter.
  const getter = code.indexOf("config.hook_supervisor")
  expect(getter).toBeGreaterThan(-1)
  expect(code.slice(getter, getter + 260)).toContain('setFeature("hook_supervisor"')
  const end = code.indexOf("Receipts webhook")
  // The last supervisor binding before the secrets section is the section's own
  // settingMeta closure: the page's snapshot getter and write helper sit above it.
  const start = code.lastIndexOf('("hook_supervisor",', end)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  const section = code.slice(start, end)
  for (const key of ["model", "protocol", "timeoutMs", "askWaitMs", "toast", "batchMs", "batchMax"]) {
    expect(section).toContain(`"${key}").label`)
    expect(section).toContain(`"${key}").description`)
  }
  // Seven rows, each disabled while the page is off or a write is in flight:
  // `.busy` appears in the section only through that gate.
  expect(section.match(/get disabled\(\)\{return \w+\(\)\}/g) ?? []).toHaveLength(7)
  expect(section).toContain(".busy")
  expect(section).toContain("System One")
  // Credential pointers and the write-only endpoint stay out of the section.
  expect(section).not.toContain("keyEnv")
  expect(section).not.toContain("endpoint")
})

test("the shipped watchdog feature writer carries the supervisor's per-feature scope", () => {
  const code = readFileSync(join(import.meta.dir, "../dist/gui-experimental.cjs"), "utf8")
  // `feature:${...}` is the watchdog controller's mutate key for a feature write;
  // the Settings tab's wrapper has no such key, so this anchor is local to the
  // path the supervisor rows call.
  const at = code.indexOf("`feature:${")
  expect(at).toBeGreaterThan(-1)
  const writer = code.slice(at, at + 220)
  expect(writer).toContain('scope:"feature"')
  expect(writer).toContain("setSetting")
})
