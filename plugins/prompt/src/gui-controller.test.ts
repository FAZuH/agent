/**
 * RPC failures reach the GUI as plain objects. They must render as text, not
 * "[object Object]".
 *
 *   bun test src/gui-controller.test.ts
 */
import { describe, expect, test } from "bun:test"

import { createPromptView, errorText, type PromptDialogs, type PromptRPC, type PromptViewState } from "./gui-controller.ts"
import type { Prompt } from "./shared.ts"

const prompt: Prompt = {
  id: "desktop-check",
  sessionID: "ses_child",
  at: 1,
  title: "Which delivery?",
  description: "Desktop check",
  prompts: { questions: [{ title: "Which delivery?", body: "Choose a lane." }] },
}

function harness(overrides: Partial<PromptRPC> = {}, dialogOverrides: Partial<PromptDialogs> = {}) {
  const states: PromptViewState[] = []
  const errors: string[] = []
  const rpc: PromptRPC = {
    list: async () => ({ prompts: [prompt] }),
    reopen: async () => ({ ok: true }),
    dismiss: async () => ({ ok: true }),
    dismissAll: async () => ({ ok: true, count: 0 }),
    report: async () => ({ ok: true, reported: true }),
    resolveReport: async () => ({ ok: true }),
    getSettings: async () => ({
      sidebar: true,
      showPrompts: true,
      discordWebhookConfigured: false,
      discordWebhookHint: "",
    }),
    setSetting: async () => ({ ok: true }),
    setDiscordWebhook: async () => ({ ok: true }),
    testDiscordWebhook: async () => ({ ok: true }),
    subscribe: () => () => {},
    ...overrides,
  }
  const dialogs: PromptDialogs = {
    update: (state) => states.push(state),
    error: (message) => errors.push(message),
    ...dialogOverrides,
  }
  return { view: createPromptView(rpc, dialogs), states, errors }
}

describe("errorText", () => {
  test("reads an Error message", () => {
    expect(errorText(new Error("boom"))).toBe("boom")
  })

  test("reads a plain RPC error object", () => {
    expect(errorText({ _tag: "RpcError", type: "rpc.invalid_input", message: "Expected object" })).toBe(
      "Expected object",
    )
  })

  test("reads a nested error object", () => {
    expect(errorText({ reason: { message: "server unreachable" } })).toBe("server unreachable")
  })

  test("falls back to String for unknown values", () => {
    expect(errorText(42)).toBe("42")
  })
})

describe("dismiss", () => {
  test("sends the prompt id and reloads the family on success", async () => {
    const sent: unknown[] = []
    let lists = 0
    let records = [prompt]
    const { view, states } = harness({
      list: async () => {
        lists++
        return { prompts: records }
      },
      dismiss: async (input) => {
        sent.push(input)
        records = [{ ...prompt, dismissedAt: 2 }]
        return { ok: true }
      },
    })
    await view.load(["ses_child"])
    expect(lists).toBe(1)

    await view.dismiss("ses_child", "desktop-check")

    expect(sent).toEqual([{ sessionID: "ses_child", promptID: "desktop-check" }])
    expect(lists).toBe(2)
    expect(states.at(-1)?.prompts[0]?.dismissedAt).toBe(2)
    view.dispose()
  })

  test("reports a plain-object failure without changing state", async () => {
    const { view, errors, states } = harness({
      list: async () => ({ prompts: [prompt] }),
      dismiss: async () => {
        throw { message: "Server unreachable" }
      },
    })
    await view.load(["ses_child"])

    await view.dismiss("ses_child", "desktop-check")

    expect(errors).toEqual(["Server unreachable"])
    expect(states.at(-1)?.prompts[0]?.dismissedAt).toBeUndefined()
    view.dispose()
  })

  test("shows the server reason when a dismissal is refused", async () => {
    const { view, errors, states } = harness({
      list: async () => ({ prompts: [prompt] }),
      dismiss: async () => ({ ok: false, error: "An outcome is being sent. Mark it sent or retry it first." }),
    })
    await view.load(["ses_child"])

    await view.dismiss("ses_child", "desktop-check")

    expect(errors).toEqual(["An outcome is being sent. Mark it sent or retry it first."])
    expect(states.at(-1)?.prompts[0]?.dismissedAt).toBeUndefined()
    view.dispose()
  })
})

describe("resolveReport", () => {
  test("forwards the decision and reloads on success", async () => {
    const sent: unknown[] = []
    let lists = 0
    let records = [prompt]
    const { view } = harness({
      list: async () => {
        lists++
        return { prompts: records }
      },
      resolveReport: async (input) => {
        sent.push(input)
        records = [{ ...prompt, reportedAt: 5 }]
        return { ok: true }
      },
    })
    await view.load(["ses_child"])

    expect(await view.resolveReport("ses_child", "desktop-check", true, "t1")).toBe(true)
    expect(sent).toEqual([
      { sessionID: "ses_child", promptID: "desktop-check", delivered: true, reportToken: "t1" },
    ])
    expect(lists).toBe(2)
    view.dispose()
  })

  test("keeps the record and shows the error when the resolve is refused", async () => {
    const { view, errors } = harness({
      resolveReport: async () => ({ ok: false, error: "The record changed before it could be released." }),
    })

    expect(await view.resolveReport("ses_child", "desktop-check", false)).toBe(false)
    expect(errors).toEqual(["The record changed before it could be released."])
    view.dispose()
  })

  test("a lost resolve response adopts a recorded send", async () => {
    let lists = 0
    const { view, errors } = harness({
      list: async () => {
        lists++
        return lists === 1 ? { prompts: [prompt] } : { prompts: [{ ...prompt, reportedAt: 5 }] }
      },
      resolveReport: async () => {
        throw new Error("connection reset")
      },
    })
    await view.load(["ses_child"])

    expect(await view.resolveReport("ses_child", "desktop-check", true, "t1")).toBe(true)
    expect(lists).toBe(2)
    expect(errors).toEqual([])
    view.dispose()
  })

  test("a lost resolve response adopts a cleared claim", async () => {
    let lists = 0
    const { view, errors } = harness({
      list: async () => {
        lists++
        return lists === 1
          ? { prompts: [{ ...prompt, reportingAt: 5, reportToken: "t1" }] }
          : { prompts: [prompt] }
      },
      resolveReport: async () => {
        throw new Error("connection reset")
      },
    })
    await view.load(["ses_child"])

    expect(await view.resolveReport("ses_child", "desktop-check", false, "t1")).toBe(true)
    expect(lists).toBe(2)
    expect(errors).toEqual([])
    view.dispose()
  })
})

describe("report", () => {
  test("sends the record's owning session, prompt id, and comment, then reloads", async () => {
    const sent: unknown[] = []
    let lists = 0
    let records = [prompt]
    const { view, states } = harness({
      list: async () => {
        lists++
        return { prompts: records }
      },
      report: async (input) => {
        sent.push(input)
        records = [
          {
            ...prompt,
            prompts: { procedures: [{ title: "run", steps: ["one"] }] },
            reportedAt: 2,
            outcome: { comment: input.comment, at: 2 },
          },
        ]
        return { ok: true, reported: true }
      },
    })
    await view.load(["ses_child"])
    expect(lists).toBe(1)

    expect(await view.report("ses_child", "desktop-check", "Worked.\nDone.")).toEqual({
      ok: true,
      reported: true,
    })

    expect(sent).toEqual([{ sessionID: "ses_child", promptID: "desktop-check", comment: "Worked.\nDone." }])
    expect(lists).toBe(2)
    expect(states.at(-1)?.prompts[0]?.reportedAt).toBe(2)
    view.dispose()
  })

  test("forwards an explicit quick choice with its notes", async () => {
    const sent: unknown[] = []
    const { view } = harness({
      report: async (input) => {
        sent.push(input)
        return { ok: true, reported: true }
      },
    })

    expect(await view.report("ses_child", "desktop-check", "Took a retry.", "issue")).toEqual({
      ok: true,
      reported: true,
    })
    expect(sent).toEqual([
      {
        sessionID: "ses_child",
        promptID: "desktop-check",
        comment: "Took a retry.",
        choice: "issue",
      },
    ])
    view.dispose()
  })

  test("a report with no choice sends no choice", async () => {
    const sent: any[] = []
    const { view } = harness({
      report: async (input) => {
        sent.push(input)
        return { ok: true, reported: true }
      },
    })

    await view.report("ses_child", "desktop-check", "Only notes.")

    expect(sent[0].choice).toBeUndefined()
    view.dispose()
  })

  test("a duplicate report counts as done and reloads", async () => {
    let lists = 0
    const { view, errors } = harness({
      list: async () => {
        lists++
        return { prompts: [prompt] }
      },
      report: async () => ({ ok: false, duplicate: true, error: "already" }),
    })
    await view.load(["ses_child"])

    expect(await view.report("ses_child", "desktop-check", "done")).toEqual({
      ok: true,
      duplicate: true,
      error: "already",
    })
    expect(lists).toBe(2)
    expect(errors).toEqual([])
    view.dispose()
  })

  test("an unconfirmed report keeps the error and reloads to show the claim", async () => {
    let lists = 0
    const { view, errors } = harness({
      list: async () => {
        lists++
        return { prompts: [prompt] }
      },
      report: async () => ({
        ok: false,
        unconfirmed: true,
        error: "An earlier outcome may have been sent. Check the record before retrying.",
      }),
    })
    await view.load(["ses_child"])

    const result = await view.report("ses_child", "desktop-check", "retry")

    expect(result.ok).toBe(false)
    expect(result.unconfirmed).toBe(true)
    expect(lists).toBe(2)
    expect(errors).toEqual(["An earlier outcome may have been sent. Check the record before retrying."])
    view.dispose()
  })

  test("an unconfirmed report reconciles to the stored reported record as done", async () => {
    let lists = 0
    const { view, errors } = harness({
      list: async () => {
        lists++
        return lists === 1 ? { prompts: [prompt] } : { prompts: [{ ...prompt, reportedAt: 5 }] }
      },
      report: async () => ({
        ok: false,
        unconfirmed: true,
        error: "An earlier outcome may have been sent. Check the record before retrying.",
      }),
    })
    await view.load(["ses_child"])

    expect(await view.report("ses_child", "desktop-check", "retry")).toEqual({
      ok: true,
      duplicate: true,
    })
    expect(lists).toBe(2)
    expect(errors).toEqual([])
    view.dispose()
  })

  test("a thrown report failure is shown and the draft stays with the caller", async () => {
    const { view, errors } = harness({
      report: async () => {
        throw { message: "Server unreachable" }
      },
    })

    expect(await view.report("ses_child", "desktop-check", "retry")).toEqual({
      ok: false,
      error: "Server unreachable",
    })
    expect(errors).toEqual(["Server unreachable"])
    view.dispose()
  })

  test("a lost report response adopts a stored sent outcome", async () => {
    let lists = 0
    const { view, errors } = harness({
      list: async () => {
        lists++
        return lists === 1 ? { prompts: [prompt] } : { prompts: [{ ...prompt, reportedAt: 5 }] }
      },
      report: async () => {
        throw new Error("connection reset")
      },
    })
    await view.load(["ses_child"])

    expect(await view.report("ses_child", "desktop-check", "retry")).toEqual({
      ok: true,
      duplicate: true,
    })
    expect(lists).toBe(2)
    expect(errors).toEqual([])
    view.dispose()
  })

  test("a lost report response adopts the stored unconfirmed claim", async () => {
    const { view, errors } = harness({
      list: async () => ({ prompts: [{ ...prompt, reportingAt: 5, reportToken: "t1" }] }),
      report: async () => {
        throw new Error("connection reset")
      },
    })
    await view.load(["ses_child"])

    const result = await view.report("ses_child", "desktop-check", "retry")

    expect(result.ok).toBe(false)
    expect(result.unconfirmed).toBe(true)
    expect(result.error).toBe("connection reset")
    expect(errors).toEqual(["connection reset"])
    view.dispose()
  })
})

describe("settings", () => {
  test("loadSettings puts the fetched values into view state", async () => {
    const { view, states } = harness({
      getSettings: async () => ({ sidebar: false, showPrompts: true, discordWebhookConfigured: false, discordWebhookHint: "" }),
    })
    await view.loadSettings()
    expect(states.at(-1)?.settings).toEqual({
      sidebar: false,
      showPrompts: true,
      discordWebhookConfigured: false,
      discordWebhookHint: "",
    })
    view.dispose()
  })

  test("setSetting forwards the key and value and updates only that field", async () => {
    const sent: unknown[] = []
    const { view, states } = harness({
      getSettings: async () => ({ sidebar: true, showPrompts: true, discordWebhookConfigured: false, discordWebhookHint: "" }),
      setSetting: async (input) => {
        sent.push(input)
        return { ok: true }
      },
    })
    await view.loadSettings()
    await view.setSetting("showPrompts", false)
    expect(sent).toEqual([{ key: "showPrompts", value: false }])
    expect(states.at(-1)?.settings).toEqual({
      sidebar: true,
      showPrompts: false,
      discordWebhookConfigured: false,
      discordWebhookHint: "",
    })
    view.dispose()
  })

  test("setSetting reports a rejected write without changing state", async () => {
    const { view, errors, states } = harness({
      getSettings: async () => ({ sidebar: true, showPrompts: true, discordWebhookConfigured: false, discordWebhookHint: "" }),
      setSetting: async () => ({ ok: false, error: "invalid setting key" }),
    })
    await view.loadSettings()
    await view.setSetting("sidebar", false)
    expect(errors).toEqual(["invalid setting key"])
    expect(states.at(-1)?.settings).toEqual({
      sidebar: true,
      showPrompts: true,
      discordWebhookConfigured: false,
      discordWebhookHint: "",
    })
    view.dispose()
  })

  test("setDiscordWebhook forwards the value, reloads the masked settings, and reports success", async () => {
    const sent: unknown[] = []
    let configured = false
    const { view, states, errors } = harness({
      getSettings: async () => ({
        sidebar: true,
        showPrompts: true,
        discordWebhookConfigured: configured,
        discordWebhookHint: configured ? "wxyz" : "",
      }),
      setDiscordWebhook: async (input) => {
        sent.push(input)
        configured = input.value.trim().length > 0
        return { ok: true }
      },
    })
    await view.loadSettings()

    expect(await view.setDiscordWebhook("https://discord.com/api/webhooks/1234567890/FAKEtokenwxyz")).toBe(true)

    expect(sent).toEqual([{ value: "https://discord.com/api/webhooks/1234567890/FAKEtokenwxyz" }])
    expect(errors).toEqual([])
    expect(states.at(-1)?.settings).toEqual({
      sidebar: true,
      showPrompts: true,
      discordWebhookConfigured: true,
      discordWebhookHint: "wxyz",
    })
    view.dispose()
  })

  test("setDiscordWebhook with an empty value clears and reloads", async () => {
    const sent: unknown[] = []
    let configured = true
    const { view, states } = harness({
      getSettings: async () => ({
        sidebar: true,
        showPrompts: true,
        discordWebhookConfigured: configured,
        discordWebhookHint: configured ? "wxyz" : "",
      }),
      setDiscordWebhook: async (input) => {
        sent.push(input)
        configured = false
        return { ok: true }
      },
    })
    await view.loadSettings()

    expect(await view.setDiscordWebhook("")).toBe(true)

    expect(sent).toEqual([{ value: "" }])
    expect(states.at(-1)?.settings?.discordWebhookConfigured).toBe(false)
    expect(states.at(-1)?.settings?.discordWebhookHint).toBe("")
    view.dispose()
  })

  test("setDiscordWebhook reports a rejected write without changing state", async () => {
    const { view, errors, states } = harness({
      getSettings: async () => ({
        sidebar: true,
        showPrompts: true,
        discordWebhookConfigured: false,
        discordWebhookHint: "",
      }),
      setDiscordWebhook: async () => ({ ok: false, error: "Expected a Discord webhook URL" }),
    })
    await view.loadSettings()

    expect(await view.setDiscordWebhook("http://discord.com/api/webhooks/1/FAKEtokenwxyz")).toBe(false)

    expect(errors).toEqual(["Expected a Discord webhook URL"])
    expect(states.at(-1)?.settings?.discordWebhookConfigured).toBe(false)
    view.dispose()
  })


  test("setDiscordWebhook does not report success when the masked-state reload fails", async () => {
    let loads = 0
    const { view, errors, states } = harness({
      getSettings: async () => {
        loads++
        if (loads > 1) throw { message: "reload boom" }
        return {
          sidebar: true,
          showPrompts: true,
          discordWebhookConfigured: false,
          discordWebhookHint: "",
        }
      },
      setDiscordWebhook: async () => ({ ok: true }),
    })
    await view.loadSettings()

    expect(await view.setDiscordWebhook("https://discord.com/api/webhooks/1234567890/FAKEtokenwxyz")).toBe(false)

    expect(errors).toEqual(["reload boom"])
    expect(states.at(-1)?.settings?.discordWebhookConfigured).toBe(false)
    view.dispose()
  })
  test("testDiscordWebhook forwards and reports success and status-only failure", async () => {
    let calls = 0
    let failing = false
    const { view, errors } = harness({
      testDiscordWebhook: async () => {
        calls++
        return failing ? { ok: false, error: "Discord webhook failed with status 500" } : { ok: true }
      },
    })

    expect(await view.testDiscordWebhook()).toBe(true)
    failing = true
    expect(await view.testDiscordWebhook()).toBe(false)

    expect(calls).toBe(2)
    expect(errors).toEqual(["Discord webhook failed with status 500"])
    view.dispose()
  })

  test("a settings changed event reloads settings without refetching prompts", async () => {
    let listener: ((event: any) => void) | undefined
    let lists = 0
    let loads = 0
    const { view } = harness({
      list: async () => {
        lists++
        return { prompts: [] }
      },
      getSettings: async () => {
        loads++
        return { sidebar: false, showPrompts: false, discordWebhookConfigured: false, discordWebhookHint: "" }
      },
      subscribe: (fn) => {
        listener = fn
        return () => {}
      },
    })
    await view.load(["ses_child"])
    expect(lists).toBe(1)
    listener?.({ topic: "settings" })
    expect(loads).toBe(1)
    expect(lists).toBe(1)
    view.dispose()
  })
})
