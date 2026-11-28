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

const { default: plugin, supervisorConfigured, supervisorState, formatAlert, buildAlertForm, alertUser, allResourcesTrusted, hostEffect, noteLateHostAsk, takeLateHostAsk, toolInput, INPUT_MAX, judgeRoute } = await import("./index.ts")
const { applyWatchdogSetting } = await import("./watchdog-settings.ts")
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

describe("the recorded tool arguments", () => {
  const event = { source: { messageID: "msg_1", id: "call_1" } }
  const contextWith = (input: unknown) => ({
    session: {
      context: async () => [{ id: "msg_1", content: [{ type: "tool", id: "call_1", state: { input } }] }],
    },
  })

  test("the exact arguments are handed over whole", async () => {
    expect(await toolInput(contextWith({ cmd: "ls -la" }), event, "ses_args")).toEqual({ text: '{"cmd":"ls -la"}', oversized: false })
  })

  test("arguments beyond the bound are reported, never clipped", async () => {
    const read = await toolInput(contextWith({ cmd: "x".repeat(INPUT_MAX) }), event, "ses_args")
    expect(read).toEqual({ oversized: true })
    expect(read.text).toBeUndefined()
  })

  test("a call with no recorded input reads as neither text nor oversized", async () => {
    expect(await toolInput(contextWith(undefined), event, "ses_args")).toEqual({ oversized: false })
  })

  test("a read that never answers is bounded and fails closed", async () => {
    const base = state.loadState()
    try {
      state.setFeatureConfig("hook_supervisor", "timeoutMs", 40)
      const hanging = { session: { context: () => new Promise(() => {}) } }
      const started = Date.now()
      const read = await toolInput(hanging, event, "ses_args_hang")
      expect(Date.now() - started).toBeLessThan(3000)
      // The arguments were not seen, so the judge must refuse rather than review
      // the call without them.
      expect(read).toEqual({ oversized: true })
    } finally {
      state.saveState({ ...state.loadState(), config: base.config })
    }
  })
})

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

  test("the supervisor keeps only its batch window and cap; timing and stages moved to the page", () => {
    const config = state.featureConfig("hook_supervisor") as Record<string, unknown>
    expect(config.standalone).toBeUndefined()
    expect(config.nonBlocking).toBeUndefined()
    expect(config.batchMs).toBe(30000)
    expect(config.batchMax).toBe(10)
  })

  test("typed readers return the stored batch values", () => {
    setBatchConfig({ batchMs: 250, batchMax: 3 })
    expect(state.supervisorBatchMs()).toBe(250)
    expect(state.supervisorBatchMax()).toBe(3)
    setBatchConfig({ batchMs: 30000, batchMax: 10 })
  })

  test("typed readers reject wrong types and non-positive windows", () => {
    setBatchConfig({ batchMs: -5 as any, batchMax: 0 as any })
    expect(state.supervisorBatchMs()).toBe(1)
    expect(state.supervisorBatchMax()).toBe(1)
    setBatchConfig({ batchMs: 30000, batchMax: 10 })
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
      session: { hook: async () => {}, context: async () => (opts.context ? opts.context() : [{ role: "user", text: "clean up the build output" }]), interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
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
      session: { hook: async () => {}, context: async () => (opts.context ? opts.context() : [{ role: "user", text: "clean up the build output" }]), interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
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
      session: { hook: async () => {}, context: async () => (opts.context ? opts.context() : [{ role: "user", text: "clean up the build output" }]), interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
      command: { transform: async () => {} },
    }
    await plugin.setup(ctx)
    expect(writers.filter((name) => name === "evaluate")).toHaveLength(2)
  })
})

const { CONFIG_PATH_ENV: NATIVE_CFG_ENV, resetAutoAcceptCache: resetNativeAutoAccept } = await import("./autopermit.ts")

describe("supervisor mode wiring", () => {
  // The pre-unification call sites still name `standalone`/`nonBlocking`; they
  // map onto the one timing plus the supervisor stage flag.
  const setMode = (patch: Record<string, any>, supervisorOn = true) => {
    const base = state.loadState()
    const { standalone: _standalone, nonBlocking, root: _root, ...rest } = patch
    state.saveState({
      enabled: true,
      config: {
        ...base.config,
        hook_tool_risk: { ...base.config.hook_tool_risk, questionCards: true, actions: "shell,edit" },
        hook_supervisor: {
          ...base.config.hook_supervisor,
          protocol: "opencode",
          model: "supervisor-model",
          endpoint: "",
          batchMs: 60000,
          batchMax: 10,
          ...rest,
        },
      },
      watchdog: {
        ...base.watchdog,
        judgeMode: nonBlocking === true ? "nonblocking" : "blocking",
        judgeJev: false,
        judgeParent: false,
        judgeSupervisor: supervisorOn,
      },
    })
  }

  const harness = async (opts: { hostUnavailable?: () => boolean; parentID?: string } = {}) => {
    const { resetCardRoute } = await import("./question-cards.ts")
    resetCardRoute()
    let evaluate: any
    let beforeExecute: any
    const toolHooks: string[] = []
    // One generation on the Parent session, recorded so a test can prove which
    // session the Parent stage ran on and what it was asked.
    const generates: any[] = []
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
      location: { directory: scratch },
      permission: { hook: async (name: string, cb: any) => { if (name === "evaluate" && !evaluate) evaluate = cb }, reply: async () => {}, list: async () => [] },
      event: {
        subscribe: ({ types }: any = {}) => {
          if (opts.hostUnavailable?.()) throw new Error("host unavailable")
          return types?.includes?.("session.deleted") ? feedStream : emptyStream
        },
      },
      tool: {
        transform: async () => {},
        hook: async (name: string, cb: any) => {
          toolHooks.push(name)
          if (name === "execute.before") beforeExecute = cb
        },
      },
      session: {
        hook: async () => {},
        context: async () => (opts.context ? opts.context() : [{ role: "user", text: "clean up the build output" }]),
        interrupt: async () => {},
        synthetic: async () => {},
        get: async (input: any) => (opts.parentID ? { id: String(input?.sessionID ?? ""), parentID: opts.parentID } : {}),
        generate: async (input: any) => {
          generates.push(input)
          return { text: '{"results":[{"id":"n1","verdict":"allow","reason":"routine cleanup"}]}' }
        },
      },
      command: { transform: async () => {} },
    }
    await plugin.setup(ctx)
    return {
      evaluate: (...args: any[]) => evaluate(...args),
      generates,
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
  const stageRows = (sessionID: string) =>
    state.readLog(50).filter((row: any) => row.hook === "hook_supervisor" && row.event === "supervisor_stage" && row.sessionID === sessionID)
  const waitFor = async (predicate: () => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error("waitFor timed out before the condition held")
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  test("supervisorMode resolves from the judge route and needs an armed supervisor", async () => {
    const { supervisorMode } = await import("./index.ts")
    setMode({})
    expect(supervisorMode()).toBe("blocking")
    setMode({ standalone: true })
    expect(supervisorMode()).toBe("blocking")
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

  test("a blocking Parent-only judge holds a subagent call and reviews it on the parent session", async () => {
    setMode({}, false)
    const sessionID = "ses_blocking_parent"
    const base = state.loadState()
    const originalFetch = globalThis.fetch
    let fetches = 0
    globalThis.fetch = (async () => {
      fetches++
      throw new Error("the supervisor model must not run when only the Parent stage is selected")
    }) as any
    try {
      state.saveState({
        config: {
          ...base.config,
          hook_tool_risk: { ...base.config.hook_tool_risk, questionCards: false, actions: "shell,edit" },
          hook_supervisor: { ...base.config.hook_supervisor, protocol: "systemone", endpoint: "http://supervisor.test/v1" },
        },
        watchdog: { ...base.watchdog, judgeMode: "blocking", judgeJev: false, judgeParent: true, judgeSupervisor: false },
      })
      const h = await harness({
        parentID: "ses_blocking_parent_of",
        // The child's own record: the task turn and the exact tool invocation.
        context: () => [
          {
            id: "msg_blocking_parent",
            content: [{ type: "tool", id: "call_blocking_parent", state: { input: { cmd: "rm -rf build" } } }],
          },
          { role: "user", text: "clean up the build output" },
        ],
      })
      const event: any = { source: { type: "tool", messageID: "msg_blocking_parent", id: "call_blocking_parent" }, action: "shell", sessionID, resources: ["src/a.ts"], effect: "allow" }
      await h.evaluate(event)
      // Blocking: the call is held and reviewed before it runs.
      expect(event.effect).toBe("ask")
      expect(String(event.message)).toMatch(/^jev supervisor /)
      await waitFor(() => stageRows(sessionID).length === 1)
      expect(stageRows(sessionID)[0]).toMatchObject({ stage: "parent", resolution: "allow" })
      expect(h.generates).toHaveLength(1)
      expect(h.generates[0].sessionID).toBe("ses_blocking_parent_of")
      expect(h.generates[0].prompt).toContain("clean up the build output")
      // The held call's own arguments reach the stage, not just its action.
      expect(h.generates[0].prompt).toContain("rm -rf build")
      expect(fetches).toBe(0)
    } finally {
      globalThis.fetch = originalFetch
      state.saveState({ config: base.config, watchdog: base.watchdog })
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

  test("a batch judge with no readable task history fails closed, never allows", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_no_history"
    try {
      setWatchdogOn(true)
      const h = await judgingHarness("allow", { context: () => [] })
      const event: any = { source: { type: "tool", messageID: "msg_no_history", id: "call_no_history" }, action: "shell", sessionID, resources: ["src/a.ts"], effect: "allow" }
      await h.evaluate(event)
      expect(event.effect).toBe("allow")
      await waitFor(() => decisionRows(sessionID).length === 1)
      expect(decisionRows(sessionID)[0].resolution).toBe("propagate")
      expect(h.prompts).toHaveLength(0)
    } finally {
      state.saveState({ watchdog: { ...state.loadState().watchdog } })
      setMode({})
    }
  })

  test("a Jev-only nonblocking judge runs the Jev stage, not the supervisor stage", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_jev_only_nb"
    const watchdog = state.loadState().watchdog
    try {
      setWatchdogOn(true)
      // The route must arm on the Jev stage alone: no supervisor is selected.
      state.saveState({ watchdog: { ...state.loadState().watchdog, judgeJev: true, judgeSupervisor: false } })
      const h = await judgingHarness("allow", { context: () => [] })
      const event: any = { source: { type: "tool", messageID: "msg_jev_only", id: "call_jev_only" }, action: "shell", sessionID, resources: ["src/a.ts"], effect: "allow" }
      await h.evaluate(event)
      // True nonblocking: the call ran, and only the next call is held.
      expect(event.effect).toBe("allow")
      await waitFor(() => decisionRows(sessionID).length === 1)
      expect(decisionRows(sessionID)[0].resolution).toBe("propagate")
      const stages = state.readLog(50).filter((row: any) => row.hook === "hook_supervisor" && row.event === "supervisor_stage" && row.sessionID === sessionID)
      expect(stages).toHaveLength(1)
      expect(stages[0].stage).toBe("jev")
      expect(h.prompts).toHaveLength(0)
      expect(isHeld(sessionID)).toBe(true)
    } finally {
      setHold(sessionID, null)
      state.saveState({ watchdog })
      setMode({})
    }
  })

  test("the Jev stage runs on the host's own generate, so an opencode Jev model can review", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_jev_opencode"
    const base = state.loadState()
    try {
      setWatchdogOn(true)
      // The operator's Jev transport: the host's own generate, no endpoint.
      state.saveState({ protocol: "opencode", model: "opencode-go/deepseek-v4.1-flash", endpoint: "" })
      state.saveState({ watchdog: { ...state.loadState().watchdog, judgeJev: true, judgeSupervisor: false } })
      const h = await judgingHarness("allow", { jev: "allow" })
      const event: any = { source: { type: "tool", messageID: "msg_jev_opencode", id: "call_jev_opencode" }, action: "shell", sessionID, resources: ["src/a.ts"], effect: "allow" }
      await h.evaluate(event)
      await waitFor(() => decisionRows(sessionID).length === 1)
      // The stage answered through the host: without the ctx the ask throws and
      // the batch propagates instead of allowing.
      expect(decisionRows(sessionID)[0].resolution).toBe("allow")
      const stages = stageRows(sessionID)
      expect(stages).toHaveLength(1)
      expect(stages[0]).toMatchObject({ stage: "jev", resolution: "allow" })
      expect(h.prompts.some((prompt) => prompt.startsWith("You are a decision model."))).toBe(true)
      expect(h.models).toContainEqual({ providerID: "opencode-go", id: "deepseek-v4.1-flash" })
      expect(isHeld(sessionID)).toBe(false)
    } finally {
      setHold(sessionID, null)
      state.saveState({ protocol: base.protocol, model: base.model, endpoint: base.endpoint, watchdog: base.watchdog })
      setMode({})
    }
  })

  /** The Jev answers a delayed host call would offer: an allow for every item. */
  const jevAllowReply = (prompt: string): string =>
    JSON.stringify({
      answers: Object.fromEntries(
        [...prompt.matchAll(/^- (\S+): /gm)].map((match) => [
          match[1],
          { type: "choice", choice: "allow", probabilities: { allow: 0.94, propagate: 0.03, deny: 0.02, abort: 0.01 }, confidence: 0.94 },
        ]),
      ),
    })

  /**
   * The Jev stage's own config: opencode transport, unbounded, judge ceiling
   * 80ms. `batchMs` is unique per test because it is part of the supervisor
   * runtime key: a shared key would keep the previous harness's host.
   */
  const setJevDeadline = (timeoutMs: number, batchMs: number, jevTimeout = 0) => {
    state.saveState({ protocol: "opencode", model: "opencode-go/deepseek-v4.1-flash", endpoint: "" })
    state.setFeatureConfig("hook_tool_risk", "timeout", jevTimeout)
    state.setFeatureConfig("hook_supervisor", "timeoutMs", timeoutMs)
    state.setFeatureConfig("hook_supervisor", "batchMs", batchMs)
    state.saveState({ watchdog: { ...state.loadState().watchdog, judgeJev: true, judgeSupervisor: false } })
  }

  test("a Jev stage that never answers is bounded by the judge deadline, never a hang", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_jev_hang"
    const base = state.loadState()
    try {
      setWatchdogOn(true)
      // The operator left the Jev call unbounded; the judge deadline still holds.
      setJevDeadline(80, 1_111)
      const h = await judgingHarness("allow", { jevGenerate: () => new Promise(() => {}) })
      const event: any = { source: { type: "tool", messageID: "msg_jev_hang", id: "call_jev_hang" }, action: "shell", sessionID, resources: ["src/a.ts"], effect: "allow" }
      await h.evaluate(event)
      await waitFor(() => decisionRows(sessionID).length === 1, 5000)
      // The hang became an unavailable stage: propagate, then Human holds it.
      expect(decisionRows(sessionID)[0].resolution).toBe("propagate")
      expect(stageRows(sessionID).map((row: any) => row.stage).sort()).toEqual(["human", "jev"])
      const jevRows = stageRows(sessionID).filter((row: any) => row.stage === "jev")
      expect(jevRows).toHaveLength(1)
      expect(jevRows[0]).toMatchObject({ resolution: "propagate" })
      expect(isHeld(sessionID)).toBe(true)
    } finally {
      setHold(sessionID, null)
      state.saveState({ protocol: base.protocol, model: base.model, endpoint: base.endpoint, config: base.config, watchdog: base.watchdog })
      setMode({})
    }
  })

  test("a Jev answer that arrives after the deadline never authorizes or settles twice", async () => {
    setMode({ nonBlocking: true, batchMax: 1, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_jev_late"
    const base = state.loadState()
    try {
      setWatchdogOn(true)
      setJevDeadline(80, 2_222)
      const h = await judgingHarness("allow", {
        jevGenerate: async (payload) => {
          await new Promise((resolve) => setTimeout(resolve, 150))
          return { text: jevAllowReply(String(payload?.prompt ?? "")) }
        },
      })
      const event: any = { source: { type: "tool", messageID: "msg_jev_late", id: "call_jev_late" }, action: "shell", sessionID, resources: ["src/a.ts"], effect: "allow" }
      await h.evaluate(event)
      await waitFor(() => decisionRows(sessionID).length === 1, 5000)
      // The late allow is discarded: the settled verdict stays a propagation.
      expect(decisionRows(sessionID)[0].resolution).toBe("propagate")
      expect(stageRows(sessionID).map((row: any) => row.stage).sort()).toEqual(["human", "jev"])
      const jevRows = stageRows(sessionID).filter((row: any) => row.stage === "jev")
      expect(jevRows).toHaveLength(1)
      expect(jevRows[0]).toMatchObject({ resolution: "propagate" })
      // Let the abandoned host answer land: it must add nothing and settle nothing twice.
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(decisionRows(sessionID)).toHaveLength(1)
      expect(stageRows(sessionID)).toHaveLength(2)
      expect(isHeld(sessionID)).toBe(true)
    } finally {
      setHold(sessionID, null)
      state.saveState({ protocol: base.protocol, model: base.model, endpoint: base.endpoint, config: base.config, watchdog: base.watchdog })
      setMode({})
    }
  })

  test("a Jev stage on the unbounded legacy timeout still ends for a whole batch", async () => {
    setMode({ nonBlocking: true, batchMax: 3, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_jev_batch_zero"
    const base = state.loadState()
    try {
      setWatchdogOn(true)
      setJevDeadline(80, 3_333)
      const h = await judgingHarness("allow", { jevGenerate: () => new Promise(() => {}) })
      const started = Date.now()
      for (const n of [1, 2, 3]) {
        const event: any = { source: { type: "tool", messageID: `msg_jev_zero_${n}`, id: `call_jev_zero_${n}` }, action: "shell", sessionID, resources: [`src/${n}.ts`], effect: "allow" }
        await h.evaluate(event)
      }
      await waitFor(() => decisionRows(sessionID).length === 1, 5000)
      expect(Date.now() - started).toBeLessThan(1000)
      // The whole stage ended once, at the judge deadline, for all three calls.
      expect(decisionRows(sessionID)[0].resolution).toBe("propagate")
      expect(decisionRows(sessionID)[0].detail).toContain("batch of 3 calls")
      expect(stageRows(sessionID).map((row: any) => row.stage).sort()).toEqual(["human", "jev"])
      expect(isHeld(sessionID)).toBe(true)
    } finally {
      setHold(sessionID, null)
      state.saveState({ protocol: base.protocol, model: base.model, endpoint: base.endpoint, config: base.config, watchdog: base.watchdog })
      setMode({})
    }
  })

  test("the Jev retries share one judge deadline instead of multiplying it per item", async () => {
    setMode({ nonBlocking: true, batchMax: 3, model: "commandcode/deepseek/deepseek-v4.1-flash" })
    const sessionID = "ses_jev_batch_retry"
    const base = state.loadState()
    try {
      setWatchdogOn(true)
      // A long per-ask timeout: only the judge deadline can end the stage, so a
      // stage that cut per call would spend 300ms on the batch and 300ms per
      // retry. The single deadline ends it at 80ms with the batch ask alone.
      setJevDeadline(80, 4_444, 300)
      const h = await judgingHarness("allow", { jevGenerate: () => new Promise(() => {}) })
      const started = Date.now()
      for (const n of [1, 2, 3]) {
        const event: any = { source: { type: "tool", messageID: `msg_jev_retry_${n}`, id: `call_jev_retry_${n}` }, action: "shell", sessionID, resources: [`src/${n}.ts`], effect: "allow" }
        await h.evaluate(event)
      }
      await waitFor(() => decisionRows(sessionID).length === 1, 5000)
      expect(Date.now() - started).toBeLessThan(1000)
      // One ask for the batch: no per-item retry ever started.
      expect(h.prompts).toHaveLength(1)
      expect(decisionRows(sessionID)[0].resolution).toBe("propagate")
      expect(stageRows(sessionID).filter((row: any) => row.stage === "jev")).toHaveLength(1)
      // The retry loop is over too: after the per-ask timeout it starts no new
      // host call, so the abandoned stage reaches the model once, not four times.
      await new Promise((resolve) => setTimeout(resolve, 450))
      expect(h.prompts).toHaveLength(1)
    } finally {
      setHold(sessionID, null)
      state.saveState({ protocol: base.protocol, model: base.model, endpoint: base.endpoint, config: base.config, watchdog: base.watchdog })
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
  const judgingHarness = async (
    choice: "allow" | "propagate" = "allow",
    opts: { context?: () => unknown; jev?: "allow" | "propagate"; jevGenerate?: (payload: any) => Promise<any> } = {},
  ) => {
    const { resetCardRoute } = await import("./question-cards.ts")
    resetCardRoute()
    let evaluate: any
    const prompts: string[] = []
    const models: any[] = []
    // The Jev stage asks one question per item, keyed by the item id its prompt
    // lists, over the four labels of the call criteria. The Supervisor stage asks
    // under its own id over the nonblocking labels, so the id picks the shape.
    const replyFor = (prompt: string): string => {
      const ids = [...prompt.matchAll(/^- (\S+): /gm)].map((match) => match[1])
      const answers = Object.fromEntries(
        ids.map((id) => {
          const supervisor = id === "supervisor"
          const label = supervisor ? choice : (opts.jev ?? choice)
          const probabilities = supervisor
            ? label === "allow"
              ? { allow: 0.9, propagate: 0.04, interrupt: 0.03, abort: 0.03 }
              : { allow: 0.04, propagate: 0.9, interrupt: 0.03, abort: 0.03 }
            : label === "allow"
              ? { allow: 0.94, propagate: 0.03, deny: 0.02, abort: 0.01 }
              : { allow: 0.03, propagate: 0.94, deny: 0.02, abort: 0.01 }
          return [id, { type: "choice", choice: label, probabilities, confidence: 0.9, reason: "routine work for the task" }]
        }),
      )
      return JSON.stringify({ answers })
    }
    const ctx: any = {
      location: { directory: scratch },
      permission: { hook: async (name: string, cb: any) => { if (name === "evaluate" && !evaluate) evaluate = cb }, reply: async () => {}, list: async () => [] },
      event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
      tool: { transform: async () => {}, hook: async () => {} },
      session: { hook: async () => {}, context: async () => (opts.context ? opts.context() : [{ role: "user", text: "clean up the build output" }]), interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
      experimental: {
        generate: {
          text: async (payload: any) => {
            const prompt = String(payload?.prompt ?? "")
            prompts.push(prompt)
            models.push(payload?.model)
            // The Jev transport asks through this same host call, so one stub
            // answers both stages: the id names the question. A test that pins
            // the Jev call's own outcome takes the payload here.
            if (opts.jevGenerate && /^- (?!supervisor: )\S+: /m.test(prompt)) return await opts.jevGenerate(payload)
            return { text: replyFor(prompt) }
          },
        },
      },
      command: { transform: async () => {} },
    }
    await plugin.setup(ctx)
    return { evaluate: (event: any) => evaluate(event), prompts, models }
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
      // This path is the Jev verdict itself: no judge stage may take the call.
      watchdog: { ...base.watchdog, judgeMode: "blocking", judgeJev: false, judgeParent: false, judgeSupervisor: false },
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
      session: { hook: async () => {}, context: async () => (opts.context ? opts.context() : [{ role: "user", text: "clean up the build output" }]), interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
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
      session: { hook: async () => {}, context: async () => (opts.context ? opts.context() : [{ role: "user", text: "clean up the build output" }]), interrupt: async () => {}, synthetic: async () => {}, get: async () => ({}) },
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


describe("the effective judge route", () => {
  const gateFile = join(scratch, "chain-gate.json")
  const writeScope = (watchdog: Record<string, unknown>, features: Record<string, boolean> = { hook_supervisor: false }) => {
    writeFileSync(state.STATE_FILE, JSON.stringify({ enabled: true, features, watchdog }))
  }

  test("an env-armed chain keeps its route across an unrelated page write", () => {
    writeScope({ on: true, nodes: ["parent", "supervisor"], chain: false })
    writeFileSync(gateFile, JSON.stringify({ gate: "passed" }))
    process.env.WATCHDOG_CHAIN = "1"
    try {
      const before = judgeRoute()
      expect(before.engine).toBe("chain")
      expect(before.stages).toEqual({ jev: false, parent: true, supervisor: true })
      expect(applyWatchdogSetting({ key: "sessionCap", value: 6 }).ok).toBe(true)
      expect(judgeRoute()).toEqual(before)
    } finally {
      delete process.env.WATCHDOG_CHAIN
      rmSync(gateFile, { force: true })
    }
  })

  test("an env-disabled chain arms no engine in either mode", () => {
    writeScope({ chain: true, nodes: ["parent", "supervisor"] })
    process.env.WATCHDOG_CHAIN = "0"
    try {
      for (const mode of ["blocking", "nonblocking"] as const) {
        process.env.WATCHDOG_CHAIN_JUDGE_MODE = mode
        expect(judgeRoute()).toMatchObject({ engine: "none", mode })
      }
    } finally {
      delete process.env.WATCHDOG_CHAIN
      delete process.env.WATCHDOG_CHAIN_JUDGE_MODE
    }
  })

  test("an env-disabled chain still honours an explicit stage", () => {
    writeScope({ chain: true, nodes: ["parent"], judgeParent: true })
    process.env.WATCHDOG_CHAIN = "0"
    process.env.WATCHDOG_CHAIN_JUDGE_MODE = "blocking"
    try {
      expect(judgeRoute()).toMatchObject({
        engine: "batch",
        mode: "blocking",
        stages: { jev: false, parent: true, supervisor: false },
      })
    } finally {
      delete process.env.WATCHDOG_CHAIN
      delete process.env.WATCHDOG_CHAIN_JUDGE_MODE
    }
  })
})
