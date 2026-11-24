/**
 * The index seam: only a Jev propagate with a live, configured supervisor becomes a
 * supervised hold, and setup adds no third `permission.evaluate` writer.
 *
 *   bun test plugins/watchdog/src/index.test.ts
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SupervisorCall } from "./supervisor-host.ts"

const scratch = mkdtempSync(join(tmpdir(), "jev-index-"))
process.env.JEV_DATA_DIR = scratch
process.env.JEV_STATE_HOME = scratch
process.env.JEV_SECRET_DIR = join(scratch, "secrets")
process.env.OPENCODE_JEV_SESSION_BAN_DIR = join(scratch, "session-ban")

const { default: plugin, supervisorConfigured, supervisorState, formatAlert, buildAlertForm, alertUser, allResourcesTrusted, hostEffect, noteLateHostAsk, takeLateHostAsk } = await import("./index.ts")
const { setHold, isHeld, heldCall } = await import("./deferred-holds.ts")
const state = await import("../../../lib/jev/state.ts")
const { supervisorHandoff } = await import("./supervisor-host.ts")
const { banTool, unbanTool, readToolBans } = await import("../../../lib/jev/tool-ban.ts")
const { resetCardRoute, markCardRouteActive } = await import("./question-cards.ts")
const { jevRpcHandlers } = await import("./gui-rpc.ts")

afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const CALL: SupervisorCall = {
  sessionID: "ses_index_01",
  action: "shell",
  resources: ["src/config.ts"],
  subject: { action: "shell", resources: ["src/config.ts"], input: "{}" },
  text: "shell: cat src/config.ts",
}

describe("Jev release seam", () => {
  test("the effect is applied in the block that reads the gate, before the read's own queued work", async () => {
    // The judgment is the last await before this call is released. A gate that
    // queues work is the hazard: if the admission answer travelled back across an
    // await, that work would run between the read and the effect, and an abort
    // that started in it would find the call already released.
    const { releaseJevCall } = await import("./index.ts")
    const { markAbortStarted, abortStarted, resetAbortMarks } = await import("./abort.ts")
    const sessionID = "ses_jev_release_block"
    const seen: boolean[] = []
    const event: any = { sessionID, effect: "ask" }
    try {
      await releaseJevCall(
        event,
        () => {
          seen.push(abortStarted(sessionID))
          event.effect = "allow"
        },
        () => {
          void Promise.resolve().then(() => markAbortStarted([sessionID]))
          return null
        },
      )
      expect(seen).toEqual([false])
      expect(event.effect).toBe("allow")
      expect(abortStarted(sessionID)).toBe(true)
    } finally {
      resetAbortMarks()
    }
  })
})

describe("supervisor handoff seam", () => {
  test("hands off every non-allow outcome, but only with a host and config", () => {
    expect(supervisorHandoff(CALL, "propagate", true, true)).toMatch(/^jev supervisor /)
    expect(supervisorHandoff(CALL, "deny", true, true)).toMatch(/^jev supervisor /)
    expect(supervisorHandoff(CALL, "abort", true, true)).toMatch(/^jev supervisor /)
    expect(supervisorHandoff(CALL, "allow", true, true)).toBeNull()
    expect(supervisorHandoff(CALL, "propagate", false, true)).toBeNull()
    expect(supervisorHandoff(CALL, "propagate", true, false)).toBeNull()
  })

  test("configured reads its own model and endpoint, not the global one", () => {
    const base = state.loadState()
    state.saveState({
      config: {
        ...base.config,
        hook_supervisor: { ...base.config.hook_supervisor, model: "supervisor-model", endpoint: "http://supervisor.local/v1" },
      },
    })
    expect(supervisorConfigured()).toBe(true)
    state.saveState({
      config: { ...state.loadState().config, hook_supervisor: { ...base.config.hook_supervisor, model: "", endpoint: "" } },
    })
    expect(supervisorConfigured()).toBe(false)
  })

  const setSupervisor = (protocol: string, model: string, endpoint: string) => {
    const base = state.loadState()
    state.saveState({
      config: {
        ...base.config,
        hook_supervisor: { ...base.config.hook_supervisor, protocol, model, endpoint },
      },
    })
  }

  test("opencode needs a model but no endpoint, and maps through supervisorState", () => {
    setSupervisor("opencode", "commandcode/deepseek/deepseek-v4.1-flash", "")
    expect(supervisorConfigured()).toBe(true)
    const s = supervisorState()
    expect(s.protocol).toBe("opencode")
    expect(s.model).toBe("commandcode/deepseek/deepseek-v4.1-flash")
    expect(s.endpoint).toBe("")
  })

  test("opencode with no model is not configured", () => {
    setSupervisor("opencode", "", "http://supervisor.local/v1")
    expect(supervisorConfigured()).toBe(false)
  })

  test("systemone still needs an endpoint", () => {
    setSupervisor("systemone", "supervisor-model", "")
    expect(supervisorConfigured()).toBe(false)
    setSupervisor("systemone", "", "")
  })

  const setBatchConfig = (patch: Record<string, state.ConfigValue>) => {
    const base = state.loadState()
    state.saveState({
      config: {
        ...base.config,
        hook_supervisor: { ...base.config.hook_supervisor, ...patch },
      },
    })
  }

  test("the four new config keys default to the current path", () => {
    expect(state.featureConfig("hook_supervisor").standalone).toBe(false)
    expect(state.featureConfig("hook_supervisor").nonBlocking).toBe(false)
    expect(state.featureConfig("hook_supervisor").batchMs).toBe(30000)
    expect(state.featureConfig("hook_supervisor").batchMax).toBe(10)
  })

  test("typed readers return stored mode and batch values", () => {
    setBatchConfig({ standalone: true, nonBlocking: true, batchMs: 250, batchMax: 3 })
    expect(state.supervisorStandalone()).toBe(true)
    expect(state.supervisorNonBlocking()).toBe(true)
    expect(state.supervisorBatchMs()).toBe(250)
    expect(state.supervisorBatchMax()).toBe(3)
    setBatchConfig({ standalone: false, nonBlocking: false, batchMs: 30000, batchMax: 10 })
  })

  test("typed readers reject wrong types and non-positive windows", () => {
    setBatchConfig({ standalone: 1 as any, nonBlocking: "yes" as any, batchMs: -5, batchMax: 0 })
    expect(state.supervisorStandalone()).toBe(true)
    expect(state.supervisorNonBlocking()).toBe(false)
    expect(state.supervisorBatchMs()).toBe(1)
    expect(state.supervisorBatchMax()).toBe(1)
    setBatchConfig({ standalone: false, nonBlocking: false, batchMs: 30000, batchMax: 10 })
  })

  test("flag ON: evaluate forces allow, never ask, no supervisor handoff", async () => {
    const base = state.loadState()
    state.saveState({
      enabled: true,
      features: { ...base.features, hook_tool_risk: true, hook_supervisor: true },
      config: {
        ...base.config,
        hook_tool_risk: { ...base.config.hook_tool_risk, questionCards: true, actions: "shell,edit" },
        hook_supervisor: { ...base.config.hook_supervisor, model: "supervisor-model", endpoint: "http://supervisor.local/v1" },
      },
    })
    let evaluate: any
    const ctx: any = {
      location: { directory: scratch },
      permission: { hook: async (name: string, cb: any) => { if (name === "evaluate") evaluate = cb }, reply: async () => {}, list: async () => [] },
      event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
      tool: { transform: async () => {}, hook: async () => {} },
      session: { hook: async () => {}, context: async () => [], interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
      command: { transform: async () => {} },
    }
    await plugin.setup(ctx)
    const event: any = { source: { type: "tool", messageID: "msg_flag", id: "call_flag" }, action: "shell", sessionID: "ses_flag", resources: ["src/x.ts"], effect: "ask" }
    await evaluate(event)
    expect(event.effect).toBe("allow")
    const base2 = state.loadState()
    state.saveState({ config: { ...base2.config, hook_tool_risk: { ...base2.config.hook_tool_risk, questionCards: false } } })
  })

  test("flag ON with no tool.execute.before hook leaves the native gate intact", async () => {
    const base = state.loadState()
    state.saveState({
      enabled: true,
      features: { ...base.features, hook_tool_risk: true },
      config: { ...base.config, hook_tool_risk: { ...base.config.hook_tool_risk, questionCards: true, actions: "shell,edit" } },
    })
    let evaluate: any
    const ctx: any = {
      location: { directory: scratch },
      permission: { hook: async (name: string, cb: any) => { if (name === "evaluate") evaluate = cb }, reply: async () => {}, list: async () => [] },
      event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
      tool: { transform: async () => {} },
      session: { hook: async () => {}, context: async () => [], interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
      command: { transform: async () => {} },
    }
    const { resetCardRoute } = await import("./question-cards.ts")
    resetCardRoute()
    await plugin.setup(ctx)
    const event: any = { source: { type: "tool", messageID: "msg_nohook", id: "call_nohook" }, action: "shell", sessionID: "ses_nohook", resources: ["src/x.ts"], effect: "ask" }
    await evaluate(event)
    expect(event.effect).toBe("ask")
    expect(state.readLog(20).some((row: any) => String(row.skipped ?? "").includes("tool.execute.before hook missing"))).toBe(true)
    const cur = state.loadState()
    state.saveState({ config: { ...cur.config, hook_tool_risk: { ...cur.config.hook_tool_risk, questionCards: false } } })
  })

  test("setup registers exactly the risk and session-ban evaluate writers", async () => {
    const base = state.loadState()
    state.saveState({
      enabled: true,
      features: { ...base.features, hook_session_ban: true, hook_supervisor: true, hook_tool_risk: true },
      config: {
        ...base.config,
        hook_supervisor: { ...base.config.hook_supervisor, model: "supervisor-model", endpoint: "http://supervisor.local/v1" },
      },
    })
    const writers: string[] = []
    const stream = {
      async *[Symbol.asyncIterator]() {},
    }
    const ctx: any = {
      location: { directory: scratch },
      permission: {
        hook: async (name: string) => {
          writers.push(name)
        },
        reply: async () => {},
        list: async () => [],
      },
      event: { subscribe: () => stream },
      tool: { transform: async () => {}, hook: async () => {} },
      session: { hook: async () => {}, context: async () => [], interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
      command: { transform: async () => {} },
    }
    await plugin.setup(ctx)
    expect(writers.filter((name) => name === "evaluate")).toHaveLength(2)
  })
})

const { CONFIG_PATH_ENV: NATIVE_CFG_ENV, resetAutoAcceptCache: resetNativeAutoAccept } = await import("./autopermit.ts")

describe("supervisor mode wiring", () => {
  const setMode = (patch: Record<string, state.ConfigValue>, supervisorOn = true) => {
    const base = state.loadState()
    state.saveState({
      enabled: true,
      features: { ...base.features, hook_supervisor: supervisorOn },
      config: {
        ...base.config,
        hook_tool_risk: { ...base.config.hook_tool_risk, questionCards: true, actions: "shell,edit" },
        hook_supervisor: {
          ...base.config.hook_supervisor,
          protocol: "opencode",
          model: "supervisor-model",
          endpoint: "",
          standalone: false,
          nonBlocking: false,
          batchMs: 60000,
          batchMax: 10,
          ...patch,
        },
      },
    })
  }

  const harness = async (opts: { failLocation?: () => boolean } = {}) => {
    const { resetCardRoute } = await import("./question-cards.ts")
    resetCardRoute()
    let evaluate: any
    let beforeExecute: any
    const toolHooks: string[] = []
    const feed: any[] = []
    let wake = () => {}
    const feedStream = {
      async *[Symbol.asyncIterator]() {
        while (true) {
          while (feed.length) yield feed.shift()
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
      },
    }
    const emptyStream = {
      async *[Symbol.asyncIterator]() {},
    }
    const ctx: any = {
      get location() {
        if (opts.failLocation?.()) throw new Error("no location")
        return { directory: scratch }
      },
      permission: { hook: async (name: string, cb: any) => { if (name === "evaluate" && !evaluate) evaluate = cb }, reply: async () => {}, list: async () => [] },
      event: { subscribe: ({ types }: any = {}) => (types?.includes?.("session.deleted") ? feedStream : emptyStream) },
      tool: {
        transform: async () => {},
        hook: async (name: string, cb: any) => {
          toolHooks.push(name)
          if (name === "execute.before") beforeExecute = cb
        },
      },
      session: { hook: async () => {}, context: async () => [], interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
      command: { transform: async () => {} },
    }
    await plugin.setup(ctx)
    return {
      evaluate: (...args: any[]) => evaluate(...args),
      toolHooks,
      invokeBefore: async (event: any) => {
        if (!beforeExecute) throw new Error("no execute.before hook was registered")
        await beforeExecute(event)
      },
      feedEvent: (event: any) => {
        feed.push(event)
        wake()
        wake = () => {}
      },
    }
  }

  const decisionRows = (sessionID: string) =>
    state.readLog(50).filter((row: any) => row.hook === "hook_supervisor" && row.event === "supervisor_decision" && row.sessionID === sessionID)
  const waitFor = async (predicate: () => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error("waitFor timed out before the condition held")
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  test("supervisorMode resolves from config and needs an active supervisor", async () => {
    const { supervisorMode } = await import("./index.ts")
    setMode({})
    expect(supervisorMode()).toBe("default")
    setMode({ standalone: true })
    expect(supervisorMode()).toBe("standalone")
    setMode({ nonBlocking: true })
    expect(supervisorMode()).toBe("nonBlocking")
    setMode({ nonBlocking: true }, false)
    expect(supervisorMode()).toBe("default")
  })

  test("standalone holds every call for the supervisor without calling the Jev scorer", async () => {
    setMode({ standalone: true })
    const base = state.loadState()
    process.env.JEV_API_KEY = "test-key-standalone"
    state.saveState({
      features: { ...base.features, hook_tool_risk: false },
      endpoint: "http://jev.test/v1",
      protocol: "systemone",
      model: "test-model",
      keyEnv: "JEV_API_KEY",
      config: { ...base.config, hook_tool_risk: { ...base.config.hook_tool_risk, questionCards: false } },
    })
    const originalFetch = globalThis.fetch
    let fetches = 0
    globalThis.fetch = (async () => {
      fetches++
      throw new Error("Jev must not be called in standalone mode")
    }) as any
    try {
      const h = await harness()
      const event: any = { source: { type: "tool", messageID: "msg_standalone", id: "call_standalone" }, action: "shell", sessionID: "ses_standalone", resources: ["src/x.ts"], effect: "allow" }
      await h.evaluate(event)
      expect(event.effect).toBe("ask")
      expect(String(event.message)).toMatch(/^jev supervisor /)
      expect(fetches).toBe(0)
    } finally {
      globalThis.fetch = originalFetch
      delete process.env.JEV_API_KEY
      setMode({})
    }
  })

  test("non-blocking evaluate allows at once, registers no card route, and flushes at the cap", async () => {
    setMode({ nonBlocking: true, batchMax: 2 })
    try {
      const h = await harness()
      // The chain's own wrapper is registered whenever the plugin runs (inert
      // while its switch is off); the card route must not add a second one.
      expect(h.toolHooks.filter((name) => name === "execute.before")).toHaveLength(1)
      const first: any = { source: { type: "tool", messageID: "msg_batch", id: "call_batch" }, action: "shell", sessionID: "ses_batch", resources: ["src/a.ts"], effect: "ask" }
      await h.evaluate(first)
      expect(first.effect).toBe("allow")
      expect(first.message).toBeUndefined()
      const second: any = { source: { type: "tool", messageID: "msg_batch", id: "call_batch_2" }, action: "edit", sessionID: "ses_batch", resources: ["src/b.ts"], effect: "ask" }
      await h.evaluate(second)
      expect(second.effect).toBe("allow")
      await waitFor(() => decisionRows("ses_batch").length === 1)
      const decisions = decisionRows("ses_batch")
      expect(decisions).toHaveLength(1)
      expect(decisions[0].detail).toContain("non-blocking batch of 2 calls")
    } finally {
      setMode({})
    }
  })

  test("the batch window flushes after batchMs", async () => {
    setMode({ nonBlocking: true, batchMs: 15 })
    try {
      const h = await harness()
      const event: any = { source: { type: "tool", messageID: "msg_timer", id: "call_timer" }, action: "shell", sessionID: "ses_timer", resources: ["src/a.ts"], effect: "ask" }
      await h.evaluate(event)
      expect(event.effect).toBe("allow")
      await waitFor(() => decisionRows("ses_timer").some((row: any) => row.detail.includes("non-blocking batch of 1 call")))
    } finally {
      setMode({})
    }
  })

  test("session end flushes a pending batch", async () => {
    setMode({ nonBlocking: true })
    try {
      const h = await harness()
      const event: any = { source: { type: "tool", messageID: "msg_end", id: "call_end" }, action: "shell", sessionID: "ses_end", resources: ["src/a.ts"], effect: "ask" }
      await h.evaluate(event)
      expect(decisionRows("ses_end")).toHaveLength(0)
      h.feedEvent({ type: "session.deleted", data: { sessionID: "ses_end" } })
      await waitFor(() => decisionRows("ses_end").some((row: any) => row.detail.includes("non-blocking batch of 1 call")))
    } finally {
      setMode({})
    }
  })

  test("standalone fails closed when the host cannot be obtained after setup", async () => {
    setMode({ standalone: true, root: "" }, false)
    let failLocation = false
    try {
      const h = await harness({ failLocation: () => failLocation })
      failLocation = true
      setMode({ standalone: true, root: "" }, true)
      const event: any = { source: { type: "tool", messageID: "msg_no_host", id: "call_no_host" }, action: "shell", sessionID: "ses_no_host", resources: ["src/a.ts"], effect: "allow" }
      await h.evaluate(event)
      expect(event.effect).toBe("deny")
      expect(String(event.message)).toContain("supervisor")
      expect(decisionRows("ses_no_host")).toHaveLength(0)
      const logs = state.readLog(50).filter((row: any) => row.hook === "hook_supervisor" && row.sessionID === "ses_no_host")
      expect(logs.some((row: any) => String(row.detail).includes("denied"))).toBe(true)
    } finally {
      setMode({})
    }
  })

  test("a post-setup toggle to nonBlocking lazily creates a batch runner", async () => {
    setMode({ nonBlocking: false }, false)
    try {
      const h = await harness()
      setMode({ nonBlocking: true, batchMax: 2 })
      expect(h.toolHooks).toContain("execute.before")
      await expect(h.invokeBefore({ tool: "shell", sessionID: "ses_toggle", input: {}, id: "call_toggle" })).resolves.toBeUndefined()
      const first: any = { source: { type: "tool", messageID: "msg_toggle", id: "call_toggle" }, action: "shell", sessionID: "ses_toggle", resources: ["src/a.ts"], effect: "ask" }
      await h.evaluate(first)
      expect(first.effect).toBe("allow")
      const second: any = { source: { type: "tool", messageID: "msg_toggle", id: "call_toggle_2" }, action: "edit", sessionID: "ses_toggle", resources: ["src/b.ts"], effect: "ask" }
      await h.evaluate(second)
      expect(second.effect).toBe("allow")
      await waitFor(() => decisionRows("ses_toggle").length === 1)
      expect(decisionRows("ses_toggle")[0].detail).toContain("non-blocking batch of 2 calls")
    } finally {
      setMode({})
    }
  })

  test("a supervisor-mode exception fails closed at the evaluate wrapper", async () => {
    setMode({ nonBlocking: true })
    try {
      const h = await harness()
      const event: any = {
        get action() {
          throw new Error("bad event")
        },
        sessionID: "ses_exception",
        resources: ["src/a.ts"],
        effect: "allow",
      }
      await h.evaluate(event)
      expect(event.effect).toBe("deny")
      expect(String(event.message)).toContain("evaluation failed")
    } finally {
      setMode({})
    }
  })

  /**
   * A nonblocking harness whose supervisor model answers from a stub, so the
   * verdict is the test's own (`allow` by default) and its prompt is inspectable.
   */
  const judgingHarness = async (choice: "allow" | "propagate" = "allow") => {
    const { resetCardRoute } = await import("./question-cards.ts")
    resetCardRoute()
    let evaluate: any
    const prompts: string[] = []
    const ctx: any = {
      location: { directory: scratch },
      permission: { hook: async (name: string, cb: any) => { if (name === "evaluate" && !evaluate) evaluate = cb }, reply: async () => {}, list: async () => [] },
      event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
      tool: { transform: async () => {}, hook: async () => {} },
      session: { hook: async () => {}, context: async () => [], interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
      experimental: {
        generate: {
          text: async (payload: any) => {
            prompts.push(String(payload?.prompt ?? ""))
            return {
              text: JSON.stringify({
                answers: {
                  supervisor: {
                    type: "choice",
                    choice,
                    probabilities:
                      choice === "allow"
                        ? { allow: 0.9, propagate: 0.04, interrupt: 0.03, abort: 0.03 }
                        : { allow: 0.04, propagate: 0.9, interrupt: 0.03, abort: 0.03 },
                    confidence: 0.9,
                    reason: "the recorded calls are routine work for the task",
                  },
                },
              }),
            }
          },
        },
      },
      command: { transform: async () => {} },
    }
    await plugin.setup(ctx)
    return { evaluate: (event: any) => evaluate(event), prompts }
  }

  const heldEntry = (sessionID: string, action = "edit", resources = ["src/held.ts"]): SupervisorCall => ({
    sessionID,
    action,
    resources,
    subject: { action, resources },
    text: `${action}: ${resources.join(" | ")}`,
  })

  test("a deferred hold refuses the next call and the judge sees the held call", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_deferred_enforced"
    const watchdog = state.loadState().watchdog
    try {
      setWatchdogOn(true)
      const h = await judgingHarness("allow")
      setHold(sessionID, heldEntry(sessionID))
      const event: any = {
        source: { type: "tool", messageID: "msg_deferred", id: "call_deferred" },
        action: "shell",
        sessionID,
        resources: ["src/new.ts"],
        effect: "allow",
      }
      await h.evaluate(event)
      expect(event.effect).toBe("deny")
      expect(String(event.message)).toContain("hold")
      await waitFor(() => decisionRows(sessionID).length === 1)
      expect(decisionRows(sessionID)[0].resolution).toBe("allow")
      const judged = h.prompts.join("\n")
      expect(judged).toContain("src/held.ts")
      expect(judged).not.toContain("src/new.ts")
      expect(isHeld(sessionID)).toBe(false)
    } finally {
      setHold(sessionID, null)
      state.saveState({ watchdog })
      setMode({})
    }
  })

  test("with Watchdog off a deferred hold refuses nothing and stays on disk", async () => {
    setMode({ nonBlocking: true, batchMax: 10, batchMs: 60000 })
    const sessionID = "ses_deferred_off"
    const watchdog = state.loadState().watchdog
    try {
      const h = await judgingHarness("allow")
      setWatchdogOn(false)
      setHold(sessionID, heldEntry(sessionID))
      const event: any = {
        source: { type: "tool", messageID: "msg_deferred_off", id: "call_deferred_off" },
        action: "shell",
        sessionID,
        resources: ["src/new.ts"],
        effect: "allow",
      }
      await h.evaluate(event)
      expect(event.effect).toBe("allow")
      expect(isHeld(sessionID)).toBe(true)
      expect(heldCall(sessionID)?.action).toBe("edit")
    } finally {
      setHold(sessionID, null)
      state.saveState({ watchdog })
      setMode({})
    }
  })

  test("a late host ask converts the settled verdict to propagate", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_late_ask"
    const watchdog = state.loadState().watchdog
    try {
      setWatchdogOn(true)
      const h = await judgingHarness("allow")
      const event: any = {
        source: { type: "tool", messageID: "msg_late_ask", id: "call_late_ask" },
        action: "shell",
        sessionID,
        resources: ["src/ask.ts"],
        effect: "ask",
      }
      await h.evaluate(event)
      expect(event.effect).toBe("allow")
      await waitFor(() => decisionRows(sessionID).length === 1)
      expect(decisionRows(sessionID)[0].resolution).toBe("propagate")
      // The forced verdict skips the model entirely.
      expect(h.prompts).toHaveLength(0)
      expect(isHeld(sessionID)).toBe(true)
    } finally {
      setHold(sessionID, null)
      state.saveState({ watchdog })
      setMode({})
    }
  })

  test("without a host ask the judge's own allow stands", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_no_late_ask"
    const watchdog = state.loadState().watchdog
    try {
      setWatchdogOn(true)
      const h = await judgingHarness("allow")
      const event: any = {
        source: { type: "tool", messageID: "msg_no_late_ask", id: "call_no_late_ask" },
        action: "shell",
        sessionID,
        resources: ["src/allow.ts"],
        effect: "allow",
      }
      await h.evaluate(event)
      await waitFor(() => decisionRows(sessionID).length === 1)
      expect(decisionRows(sessionID)[0].resolution).toBe("allow")
      expect(h.prompts).toHaveLength(1)
      expect(isHeld(sessionID)).toBe(false)
    } finally {
      setHold(sessionID, null)
      state.saveState({ watchdog })
      setMode({})
    }
  })

  test("judgeAsk off leaves a host ask on the native prompt", async () => {
    setMode({ nonBlocking: true })
    const sessionID = "ses_judge_ask_off"
    const watchdog = state.loadState().watchdog
    try {
      state.saveState({ watchdog: { ...watchdog, judgeAsk: false } })
      const h = await judgingHarness("allow")
      const event: any = {
        source: { type: "tool", messageID: "msg_judge_ask_off", id: "call_judge_ask_off" },
        action: "shell",
        sessionID,
        resources: ["src/ask.ts"],
        effect: "ask",
      }
      await h.evaluate(event)
      expect(event.effect).toBe("ask")
      expect(h.prompts).toHaveLength(0)
      expect(decisionRows(sessionID)).toHaveLength(0)
    } finally {
      state.saveState({ watchdog })
      setMode({})
    }
  })

  test("judgeAsk off leaves a blocking host ask on the native prompt, and on keeps the card route", async () => {
    const base = state.loadState()
    state.saveState({
      enabled: true,
      features: { ...base.features, hook_tool_risk: true, hook_supervisor: false },
      config: { ...base.config, hook_tool_risk: { ...base.config.hook_tool_risk, questionCards: true, actions: "shell,edit" } },
    })
    try {
      const h = await harness()
      state.saveState({ watchdog: { ...base.watchdog, judgeAsk: false } })
      const off: any = {
        source: { type: "tool", messageID: "msg_ask_block_off", id: "call_ask_block_off" },
        action: "shell",
        sessionID: "ses_judge_ask_block_off",
        resources: ["src/a.ts"],
        effect: "ask",
      }
      await h.evaluate(off)
      expect(off.effect).toBe("ask")

      state.saveState({ watchdog: { ...base.watchdog, judgeAsk: true } })
      const on: any = {
        source: { type: "tool", messageID: "msg_ask_block_on", id: "call_ask_block_on" },
        action: "shell",
        sessionID: "ses_judge_ask_block_on",
        resources: ["src/a.ts"],
        effect: "ask",
      }
      await h.evaluate(on)
      // The card route owns the ask: evaluate forces the call open and the card decides.
      expect(on.effect).toBe("allow")
    } finally {
      state.saveState({ features: base.features, config: base.config, watchdog: base.watchdog })
    }
  })

  test("a refused ask call leaves no stale mark on the session", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_stale_ask"
    const watchdog = state.loadState().watchdog
    try {
      setWatchdogOn(true)
      const h = await judgingHarness("allow")
      // An ask with no action cannot be claimed: evaluate refuses it before the
      // nonblocking branch, so nothing is recorded and nothing may be marked.
      const refused: any = {
        source: { type: "tool", messageID: "msg_stale_ask", id: "call_stale_ask" },
        action: "",
        sessionID,
        resources: ["src/a.ts"],
        effect: "ask",
      }
      await h.evaluate(refused)
      expect(refused.effect).toBe("deny")
      expect(decisionRows(sessionID)).toHaveLength(0)

      const allowed: any = {
        source: { type: "tool", messageID: "msg_stale_ok", id: "call_stale_ok" },
        action: "shell",
        sessionID,
        resources: ["src/ok.ts"],
        effect: "allow",
      }
      await h.evaluate(allowed)
      expect(allowed.effect).toBe("allow")
      await waitFor(() => decisionRows(sessionID).length === 1)
      expect(decisionRows(sessionID)[0].resolution).toBe("allow")
      expect(h.prompts).toHaveLength(1)
      expect(isHeld(sessionID)).toBe(false)
    } finally {
      setHold(sessionID, null)
      state.saveState({ watchdog })
      setMode({})
    }
  })

  test("an entry-refused ask call leaves no stale mark on the session", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_stale_abort"
    const watchdog = state.loadState().watchdog
    const { markAbortStarted, resetAbortMarks } = await import("./abort.ts")
    try {
      setWatchdogOn(true)
      markAbortStarted([sessionID])
      const h = await judgingHarness("allow")
      const refused: any = {
        source: { type: "tool", messageID: "msg_stale_abort", id: "call_stale_abort" },
        action: "shell",
        sessionID,
        resources: ["src/a.ts"],
        effect: "ask",
      }
      await h.evaluate(refused)
      expect(refused.effect).toBe("deny")
      expect(decisionRows(sessionID)).toHaveLength(0)

      resetAbortMarks()
      const allowed: any = {
        source: { type: "tool", messageID: "msg_stale_abort_ok", id: "call_stale_abort_ok" },
        action: "shell",
        sessionID,
        resources: ["src/ok.ts"],
        effect: "allow",
      }
      await h.evaluate(allowed)
      expect(allowed.effect).toBe("allow")
      await waitFor(() => decisionRows(sessionID).length === 1)
      expect(decisionRows(sessionID)[0].resolution).toBe("allow")
      expect(h.prompts).toHaveLength(1)
      expect(isHeld(sessionID)).toBe(false)
    } finally {
      resetAbortMarks()
      setHold(sessionID, null)
      state.saveState({ watchdog })
      setMode({})
    }
  })

  test("a runtime reset clears a pending late-ask mark", async () => {
    setMode({ nonBlocking: true, batchMax: 1, batchMs: 60000, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_reset_mark"
    const watchdog = state.loadState().watchdog
    try {
      setWatchdogOn(true)
      const h = await judgingHarness("allow")
      noteLateHostAsk(sessionID)
      // A config change rotates the runtime key; the next call rebuilds the
      // runtime, which must drop the mark with the batch it belonged to.
      setMode({ nonBlocking: true, batchMax: 1, batchMs: 60001, model: "commandcode/deepseek/deepseek-v4.1-flash" })
      const event: any = {
        source: { type: "tool", messageID: "msg_reset_mark", id: "call_reset_mark" },
        action: "shell",
        sessionID,
        resources: ["src/ok.ts"],
        effect: "allow",
      }
      await h.evaluate(event)
      await waitFor(() => decisionRows(sessionID).length === 1)
      expect(decisionRows(sessionID)[0].resolution).toBe("allow")
      expect(h.prompts).toHaveLength(1)
      expect(isHeld(sessionID)).toBe(false)
    } finally {
      setHold(sessionID, null)
      state.saveState({ watchdog })
      setMode({})
    }
  })

  test("the late-ask mark is consumed exactly once", () => {
    noteLateHostAsk("ses_marker")
    expect(takeLateHostAsk("ses_marker")).toBe(true)
    expect(takeLateHostAsk("ses_marker")).toBe(false)
    noteLateHostAsk("")
    expect(takeLateHostAsk("")).toBe(false)
  })
})

describe("native evaluate path host effects", () => {
  async function drive(verdict: string) {
    const base = state.loadState()
    const cli = join(scratch, `cli-${verdict}.json`)
    writeFileSync(cli, `{"session":{"permissions":"prompt"}}`)
    process.env[NATIVE_CFG_ENV] = cli
    resetNativeAutoAccept()
    process.env.JEV_API_KEY = "test-key-for-native-path"
    state.saveState({
      enabled: true,
      endpoint: "http://jev.test/v1",
      protocol: "systemone",
      model: "test-model",
      keyEnv: "JEV_API_KEY",
      features: { ...base.features, hook_tool_risk: true, hook_supervisor: false },
      config: {
        ...base.config,
        hook_tool_risk: { ...base.config.hook_tool_risk, questionCards: false, actions: "shell,edit", minProbability: 0.5, minMargin: 0.1 },
      },
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          answers: {
            verdict: {
              type: "choice",
              choice: verdict,
              probabilities: { allow: 0.01, propagate: 0.01, deny: 0.01, abort: 0.01, [verdict]: 0.96 },
              confidence: 0.95,
              reason: `verdict ${verdict}`,
            },
          },
        }),
    })) as any
    let evaluate: any
    const interrupted: string[] = []
    const notices: string[] = []
    const ctx: any = {
      location: { directory: scratch },
      permission: { hook: async (name: string, cb: any) => { if (name === "evaluate" && !evaluate) evaluate = cb }, reply: async () => {}, list: async () => [] },
      event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
      tool: { transform: async () => {}, hook: async () => {} },
      session: {
        hook: async () => {},
        context: async () => [{ info: { role: "user" }, parts: [{ type: "text", text: "delete the build output" }] }],
        interrupt: async (x: any) => { interrupted.push(x.sessionID) },
        synthetic: async (x: any) => { notices.push(String(x.text ?? "")) },
        get: async () => ({}),
      },
      command: { transform: async () => {} },
    }
    const { resetCardRoute } = await import("./question-cards.ts")
    resetCardRoute()
    try {
      await plugin.setup(ctx)
      const event: any = {
        source: { type: "tool", messageID: `msg_native_${verdict}`, id: `call_native_${verdict}` },
        action: "shell",
        sessionID: `ses_native_${verdict}`,
        resources: ["src/x.ts"],
        effect: "allow",
      }
      await evaluate(event)
      await new Promise((r) => setTimeout(r, 10))
      return { event, interrupted, notices }
    } finally {
      globalThis.fetch = originalFetch
      delete process.env[NATIVE_CFG_ENV]
      delete process.env.JEV_API_KEY
      resetNativeAutoAccept()
      resetCardRoute()
    }
  }

  test("propagate reaches the human as host ask", async () => {
    const { event } = await drive("propagate")
    expect(event.effect).toBe("ask")
  })

  test("abort blocks at the host, runs the unified stop and names its own cause", async () => {
    const { event, interrupted, notices } = await drive("abort")
    expect(event.effect).toBe("deny")
    expect(interrupted).toContain("ses_native_abort")
    // The notice is the operation's own receipt, not a blanket destructive-call
    // claim: the cause here is the verdict, not "a tool call was destructive".
    const text = notices.find((n) => n.includes("the Jev verdict aborted the session")) ?? ""
    expect(text).toContain("the Jev verdict aborted the session")
    expect(text).toContain("Containment incomplete")
    expect(notices.some((n) => n.includes("genuinely destructive"))).toBe(false)
  })
})

describe("trusted paths", () => {
  const setTrusted = (value: string) => {
    const base = state.loadState()
    state.saveState({ config: { ...base.config, hook_tool_risk: { ...base.config.hook_tool_risk, trustedPaths: value } } })
  }

  afterEach(() => setTrusted(""))

  test("a call fully under a trusted prefix is skipped and keeps its native effect", async () => {
    const base = state.loadState()
    state.saveState({
      enabled: true,
      features: { ...base.features, hook_tool_risk: true },
      config: { ...base.config, hook_tool_risk: { ...base.config.hook_tool_risk, trustedPaths: "/tmp/opencode" } },
    })
    let evaluate: any
    const ctx: any = {
      location: { directory: scratch },
      permission: {
        hook: async (name: string, fn?: any) => {
          if (name === "evaluate" && !evaluate) evaluate = fn
        },
        reply: async () => {},
        list: async () => [],
      },
      event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
      tool: { transform: async () => {}, hook: async () => {} },
      session: { hook: async () => {}, context: async () => [], interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
      command: { transform: async () => {} },
    }
    await plugin.setup(ctx)
    const event: any = { source: { type: "tool", messageID: "msg_trust", id: "call_trust" }, action: "shell", sessionID: "ses_trust", resources: ["/tmp/opencode/x.ts"], effect: "allow" }
    await evaluate(event)
    expect(event.effect).toBe("allow")
    expect(state.readLog(500).some((row: any) => row.skipped === "trusted path")).toBe(true)
  })

  test("a mixed call is not trusted", () => {
    expect(allResourcesTrusted(["/tmp/opencode/x.ts", "/etc/passwd"], "/tmp/opencode")).toBe(false)
  })

  test("an empty trustedPaths preserves evaluation", () => {
    expect(allResourcesTrusted(["/tmp/opencode/x.ts"], "")).toBe(false)
  })

  test("a wildcard resource matches its prefix", () => {
    expect(allResourcesTrusted(["/tmp/opencode/*"], "/tmp/opencode")).toBe(true)
  })
})

describe("v02 Discord abort notice", () => {
  const now = new Date(2026, 10, 17, 10, 54, 31)
  const outcome = {
    effect: "abort" as const,
    reason: "abort (P=0.95)",
    message: "jev: abort. This call is genuinely destructive (P=0.95). The session was stopped and the user was notified.",
  }
  const call = { sessionID: "ses_a1b2c3d4", action: "shell", text: "shell: echo hello" }

  test("normal payload has every v02 field and the held call", () => {
    const { body, attachment } = formatAlert(call, outcome, now)
    expect(attachment).toBeUndefined()
    expect(body.content).toBe("Supervisor alert: a tool call was held and did not run.")
    const embed = (body.embeds as any[])[0]
    expect(embed.title).toBe("Jev Alert (hook_tool_risk)")
    expect(embed.color).toBe(15158332)
    expect(embed.description).toContain("genuinely destructive")
    expect(embed.footer).toEqual({ text: "hook_tool_risk" })
    const fields = embed.fields as { name: string; value: string; inline: boolean }[]
    expect(fields.map((f) => f.name)).toEqual([
      "Verdict",
      "Confidence",
      "Session",
      "Action",
      "Time",
      "Next action",
      "Held call (redacted)",
    ])
    expect(fields.slice(0, 4).every((f) => f.inline)).toBe(true)
    expect(fields.slice(4).every((f) => !f.inline)).toBe(true)
    expect(fields[0].value).toBe("abort")
    expect(fields[1].value).toBe("P=0.95")
    expect(fields[2].value).toBe(call.sessionID)
    expect(fields[3].value).toBe("shell")
    expect(fields[4].value).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4}$/)
    const earlier = (formatAlert(call, outcome, new Date(now.getTime() - 60_000)).body.embeds as any[])[0].fields[4].value
    expect(earlier).not.toBe(fields[4].value)
    expect(fields[5].value).toContain("Nothing resumes automatically")
    expect(fields[6].value).toBe("```\nshell: echo hello\n```")
  })

  test("redaction is applied to the held call and diagnosis", () => {
    const secret = "Abcd1234xyz"
    const result = formatAlert(
      { ...call, text: `shell: echo API_TOKEN=${secret}` },
      { ...outcome, message: `token=${secret}` },
      now,
    )
    const embed = (result.body.embeds as any[])[0]
    expect(JSON.stringify(result.body)).not.toContain(secret)
    expect(embed.fields[6].value).toContain("[redacted]")
    expect(embed.description).toContain("[redacted]")
  })

  test("the 2000-character boundary switches to an attachment", () => {
    expect(formatAlert({ ...call, text: "x".repeat(2000) }, outcome, now).attachment).toBeUndefined()
    const over = formatAlert({ ...call, text: "x".repeat(2001) }, outcome, now)
    expect(over.attachment).toBeDefined()
    expect(over.attachment!.callText).toBe("x".repeat(2001))
  })

  test("an over-long call is a multipart attachment, not a clipped stub", async () => {
    const longCall = `shell: ${"A".repeat(2100)}`
    const result = formatAlert({ ...call, text: longCall }, outcome, now)
    const filename = "jev-held-call-ses_a1b2.txt"
    expect(result.attachment!.filename).toBe(filename)
    expect((result.body as any).attachments).toEqual([{ id: "0", filename }])
    const held = (result.body as any).embeds[0].fields[6].value as string
    expect(held).not.toContain("AAAA")
    expect(held).toContain(filename)
    const form = buildAlertForm(result)
    expect(form.get("payload_json")).toBe(JSON.stringify(result.body))
    const file = form.get("files[0]") as File
    expect(file).toBeDefined()
    expect(file.name).toBe(filename)
    expect(await file.text()).toBe(longCall)
  })

  test("a non-2xx webhook logs status only, never URL or body", async () => {
    const url = "https://discord.com/api/webhooks/999/Anothersecrettoken456"
    const base = state.loadState()
    state.saveState({ config: { ...base.config, hook_tool_risk: { ...base.config.hook_tool_risk, alertWebhook: url } } })
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => ({
      ok: false,
      status: 403,
      text: async () => "secret response body with " + url,
    })) as any
    try {
      await alertUser({ session: { interrupt: async () => {}, synthetic: async () => {} } }, call as any, outcome as any)
    } finally {
      globalThis.fetch = originalFetch
      state.saveState({ config: base.config })
    }
    const hit = state.readLog(50).find((row: any) => row.error === "alert webhook POST rejected")
    expect(hit).toBeDefined()
    expect(hit.status).toBe(403)
    const text = JSON.stringify(hit)
    expect(text).not.toContain(url)
    expect(text).not.toContain("Anothersecrettoken456")
    expect(text).not.toContain("secret response body")
  })

  test("a failed webhook logs a line with no URL", async () => {
    const url = "https://discord.com/api/webhooks/123/Supersecrettoken123"
    const base = state.loadState()
    state.saveState({
      config: { ...base.config, hook_tool_risk: { ...base.config.hook_tool_risk, alertWebhook: url } },
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      throw new Error(`fetch failed for ${url}`)
    }) as any
    try {
      await alertUser({ session: { interrupt: async () => {}, synthetic: async () => {} } }, call as any, outcome as any)
    } finally {
      globalThis.fetch = originalFetch
      state.saveState({ config: base.config })
    }
    const hit = state.readLog(50).find((row: any) => row.error === "alert webhook POST failed")
    expect(hit).toBeDefined()
    expect(JSON.stringify(hit)).not.toContain(url)
    expect(JSON.stringify(hit)).not.toContain("Supersecrettoken123")
  })
})

describe("tool ban bypass + listTool bans", () => {
  test("listTool bans returns records with no secret fields", async () => {
    banTool("ses_lb", ["sub1"], "block reason")
    const handlers = jevRpcHandlers()
    const result: any = await (handlers as any).listToolBans({})
    expect(Array.isArray(result.toolBans)).toBe(true)
    const row = result.toolBans.find((b: any) => b.sessionID === "ses_lb")
    expect(row).toBeDefined()
    const text = JSON.stringify(row)
    expect(text).not.toMatch(/password|token|webhook|https?:/i)
    unbanTool("ses_lb")
  })
  test("evaluatePermission denies a tool ban while card route active", async () => {
    setFlagOn()
    resetCardRoute()
    markCardRouteActive()
    setTrusted("/tmp/opencode")
    banTool("ses_banned", ["subx"], "block")
    let evaluate: any
    const ctx: any = {
      location: { directory: scratch },
      permission: { hook: async (name: string, cb: any) => { if (name === "evaluate" && !evaluate) evaluate = cb }, reply: async () => {}, list: async () => [] },
      event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
      tool: { transform: async () => {}, hook: async () => {} },
      session: { hook: async () => {}, context: async () => [], interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
      command: { transform: async () => {} },
    }
    await plugin.setup(ctx)
    const event: any = { source: { type: "tool", messageID: "msg_banned", id: "call_banned" }, action: "shell", sessionID: "ses_banned", resources: ["/tmp/opencode/x.ts"], effect: "allow" }
    await evaluate(event)
    // Trusted path would have skipped, but tool ban must force deny.
    expect(event.effect).toBe("deny")
    unbanTool("ses_banned")
    resetCardRoute()
    setFlagOff()
  })

  test("with Watchdog off a stored tool ban does not refuse a call", async () => {
    const sessionID = "ses_wd_off_ban"
    setFlagOn()
    setWatchdogOn(false)
    resetCardRoute()
    markCardRouteActive()
    banTool(sessionID, [], "ban left behind by a released abort")
    try {
      const evaluate = await bannedEvaluate(sessionID)
      const event = bannedEvent(sessionID)
      await evaluate(event)
      expect(event.effect).toBe("allow")
    } finally {
      unbanTool(sessionID)
      resetCardRoute()
      setFlagOff()
    }
  })

  test("turning Watchdog back on resumes a tool ban without rewriting its state", async () => {
    const sessionID = "ses_wd_resume_ban"
    setFlagOn()
    setWatchdogOn(false)
    resetCardRoute()
    markCardRouteActive()
    banTool(sessionID, [], "ban left behind by a released abort")
    const record = readToolBans().find((row) => row.sessionID === sessionID)
    try {
      const evaluate = await bannedEvaluate(sessionID)
      const off = bannedEvent(sessionID, "call_off")
      await evaluate(off)
      expect(off.effect).toBe("allow")

      setWatchdogOn(true)
      const on = bannedEvent(sessionID, "call_on")
      await evaluate(on)
      expect(on.effect).toBe("deny")
      expect(String(on.message)).toContain("Lift tool ban")
      expect(readToolBans().find((row) => row.sessionID === sessionID)).toEqual(record)
    } finally {
      unbanTool(sessionID)
      resetCardRoute()
      setFlagOff()
    }
  })
})

async function bannedEvaluate(sessionID: string): Promise<(event: any) => Promise<void>> {
  let evaluate: any
  const ctx: any = {
    location: { directory: scratch },
    permission: { hook: async (name: string, cb: any) => { if (name === "evaluate" && !evaluate) evaluate = cb }, reply: async () => {}, list: async () => [] },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
    tool: { transform: async () => {}, hook: async () => {} },
    session: { hook: async () => {}, context: async () => [], interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
    command: { transform: async () => {} },
  }
  await plugin.setup(ctx)
  expect(typeof evaluate).toBe("function")
  return evaluate
}

function bannedEvent(sessionID: string, id = "call_ban"): any {
  return { source: { type: "tool", messageID: `msg_${id}`, id }, action: "shell", sessionID, resources: ["src/config.ts"], effect: "allow" }
}

function setWatchdogOn(on: boolean) {
  const b = state.loadState()
  state.saveState({ watchdog: { ...b.watchdog, on } })
}

function setFlagOn() {
  const b = state.loadState()
  state.saveState({
    enabled: true,
    watchdog: { ...b.watchdog, on: true },
    features: { ...b.features, hook_tool_risk: true },
    config: { ...b.config, hook_tool_risk: { ...b.config.hook_tool_risk, questionCards: true } },
  })
}
function setTrusted(v: string) {
  const b = state.loadState()
  state.saveState({ config: { ...b.config, hook_tool_risk: { ...b.config.hook_tool_risk, trustedPaths: v } } })
}
function setFlagOff() {
  const b = state.loadState()
  state.saveState({ config: { ...b.config, hook_tool_risk: { ...b.config.hook_tool_risk, questionCards: false, trustedPaths: "" } } })
}
