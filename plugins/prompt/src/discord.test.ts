/**
 * The Discord webhook module: URL validation, the pure payload builder, and
 * the sender. Fetch is stubbed only at the network boundary; every other
 * assertion is on returned values. A test must be falsifiable: dropping the
 * host allowlist, the body exclusion, or allowed_mentions must fail here.
 *
 *   bun test src/discord.test.ts
 */
import { describe, expect, test } from "bun:test"

import {
  discordPayloadOf,
  discordTestPayload,
  discordWebhookHint,
  isValidDiscordWebhookUrl,
  sendDiscordWebhook,
  validateDiscordWebhookUrl,
} from "./discord.ts"
import type { Prompt } from "./shared.ts"

const TOKEN = "FAKEtokenwxyz"
const URL_OK = `https://discord.com/api/webhooks/1234567890/${TOKEN}`

const questionPrompt: Prompt = {
  id: "prompt-abc",
  sessionID: "ses_one",
  at: 1_700_000_000_000,
  title: "@everyone pick a lane",
  description: "lane choice",
  prompts: {
    questions: [
      { title: "Which lane?", body: "BODY_SECRET_MARKER_alpha", recommendation: "fast" },
      { title: "Which region?", body: "BODY_SECRET_MARKER_beta" },
    ],
  },
}

const procedurePrompt: Prompt = {
  id: "prompt-def",
  sessionID: "ses_one",
  at: 1_700_000_100_000,
  title: "Ship it",
  description: "deploy steps",
  prompts: {
    procedures: [
      { title: "Build release", steps: ["STEP_SECRET_MARKER_one", "STEP_SECRET_MARKER_two"] },
      { title: "Tag version", steps: ["STEP_SECRET_MARKER_three"] },
    ],
  },
}

describe("validateDiscordWebhookUrl", () => {
  test.each([
    URL_OK,
    "https://discordapp.com/api/webhooks/42/FAKEtokenwxyz",
    "https://canary.discord.com/api/webhooks/42/FAKEtokenwxyz",
    "https://ptb.discord.com/api/webhooks/42/FAKEtokenwxyz",
    `  ${URL_OK}  `,
  ])("accepts a Discord webhook URL: %s", (value) => {
    expect(isValidDiscordWebhookUrl(value)).toBe(true)
    expect(validateDiscordWebhookUrl(value)).toEqual({ ok: true, href: value.trim() })
  })

  test("validation returns the parsed href, so accepted-but-mutated forms normalize", () => {
    // Explicit default port is elided by the URL parser.
    expect(validateDiscordWebhookUrl(`https://discord.com:443/api/webhooks/1234567890/${TOKEN}`)).toEqual({
      ok: true,
      href: URL_OK,
    })
    // Dot segments resolve before the path check.
    expect(validateDiscordWebhookUrl(`https://discord.com/api/x/../webhooks/1234567890/${TOKEN}`)).toEqual({
      ok: true,
      href: URL_OK,
    })
  })

  test.each([
    `http://discord.com/api/webhooks/1234567890/${TOKEN}`,
    `https://example.com/api/webhooks/1234567890/${TOKEN}`,
    `https://192.168.1.10/api/webhooks/1234567890/${TOKEN}`,
    `https://discord.com.evil.example/api/webhooks/1234567890/${TOKEN}`,
    "https://discord.com/api/webhooks/1234567890",
    "https://discord.com/api/webhooks/1234567890/",
    `https://discord.com/api/webhooks/not-a-number/${TOKEN}`,
    `https://discord.com/api/webhooks/1234567890/${TOKEN}/extra`,
    `${URL_OK}?wait=true`,
    `${URL_OK}#fragment`,
    `${URL_OK}?`,
    `${URL_OK}#`,
    `${URL_OK}?#`,    `https://discord.com/api/webhooks/1234567890/${"a".repeat(600)}`,
    "",
    "   ",
    "not a url",
  ])("refuses %s without echoing the submitted value or token", (value) => {
    const result = validateDiscordWebhookUrl(value)

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain("discord.com/api/webhooks")
      if (value.trim()) expect(result.error).not.toContain(value)
      expect(result.error).not.toContain(TOKEN)
    }
    expect(isValidDiscordWebhookUrl(value)).toBe(false)
  })

  test("refuses non-string values without echoing them", () => {
    expect(validateDiscordWebhookUrl(42).ok).toBe(false)
    expect(validateDiscordWebhookUrl(undefined).ok).toBe(false)
    expect(validateDiscordWebhookUrl(null).ok).toBe(false)
  })

  test("the hint is only the last 4 characters of the token", () => {
    expect(discordWebhookHint(URL_OK)).toBe("wxyz")
  })
})

describe("discordPayloadOf", () => {
  test("a question prompt names its description, titles, kind, and session", () => {
    const payload = discordPayloadOf(questionPrompt, "Main work session")
    const embed = payload.embeds[0]

    expect(embed.title).toBe("lane choice")
    expect(embed.description).toContain("Which lane?")
    expect(embed.description).toContain("Which region?")
    expect(embed.fields).toContainEqual({ name: "Title", value: "@everyone pick a lane" })
    expect(embed.fields).toContainEqual({ name: "Kind", value: "Question" })
    expect(embed.fields).toContainEqual({ name: "Session", value: "Main work session", inline: true })
    expect(embed.footer).toEqual({ text: "prompt prompt-abc" })
    expect(embed.timestamp).toBe(new Date(questionPrompt.at).toISOString())
    expect(embed.color).toBe(0x5865f2)
  })

  test("question bodies never appear in the payload", () => {
    const serialized = JSON.stringify(discordPayloadOf(questionPrompt))

    expect(serialized).not.toContain("BODY_SECRET_MARKER")
    expect(serialized).not.toContain("fast")
  })

  test("a procedure prompt names titles with step counts and no step text", () => {
    const payload = discordPayloadOf(procedurePrompt)
    const embed = payload.embeds[0]
    const serialized = JSON.stringify(payload)

    expect(embed.title).toBe("deploy steps")
    expect(embed.description).toContain("Build release (2 steps)")
    expect(embed.description).toContain("Tag version (1 step)")
    expect(embed.fields).toContainEqual({ name: "Kind", value: "Procedure" })
    expect(serialized).not.toContain("STEP_SECRET_MARKER")
  })

  test("an @everyone title still sends with mentions disabled", () => {
    const payload = discordPayloadOf(questionPrompt)

    expect(payload.allowed_mentions).toEqual({ parse: [] })
    expect(JSON.stringify(payload)).toContain("@everyone")
  })

  test("the Session field is omitted when no session title resolves", () => {
    expect(discordPayloadOf(questionPrompt).embeds[0].fields.map((field) => field.name)).not.toContain("Session")
    expect(discordPayloadOf(questionPrompt, "   ").embeds[0].fields.map((field) => field.name)).not.toContain(
      "Session",
    )
  })

  test("embed title, description, and fields stay inside Discord limits", () => {
    const long: Prompt = {
      ...questionPrompt,
      title: "T".repeat(2000),
      description: "D".repeat(500),
      prompts: { questions: [{ title: "Q".repeat(5000), body: "BODY_SECRET_MARKER_long" }] },
    }

    const embed = discordPayloadOf(long, "S".repeat(2000)).embeds[0]

    expect(embed.title.length).toBeLessThanOrEqual(256)
    expect(embed.description?.length).toBeLessThanOrEqual(4096)
    expect(embed.fields.find((field) => field.name === "Title")?.value.length).toBeLessThanOrEqual(1024)
    expect(embed.fields.find((field) => field.name === "Session")?.value.length).toBeLessThanOrEqual(1024)
    expect(JSON.stringify(embed)).not.toContain("BODY_SECRET_MARKER")

    // Discord also caps the whole embed at 6000 characters across title,
    // description, field names/values, and footer text.
    const total =
      Array.from(embed.title).length +
      Array.from(embed.description ?? "").length +
      embed.fields.reduce(
        (sum, field) => sum + Array.from(field.name).length + Array.from(field.value).length,
        0,
      ) +
      Array.from(embed.footer.text).length
    expect(total).toBeLessThanOrEqual(6000)
    expect(embed.description).toContain("QQQ")
  })

  test("truncation counts code points and never splits an emoji", () => {
    const emojiPrompt: Prompt = {
      ...questionPrompt,
      description: `${"a".repeat(254)}🧩${"b".repeat(20)}`,
    }

    const embed = discordPayloadOf(emojiPrompt).embeds[0]

    expect(Array.from(embed.title)).toHaveLength(256)
    expect(Array.from(embed.title).at(-2)).toBe("🧩")
    expect(embed.title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(embed.title).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
  })
  test("the test payload is a single embed with mentions disabled", () => {
    const payload = discordTestPayload()

    expect(payload.embeds).toHaveLength(1)
    expect(payload.embeds[0].title).toContain("test")
    expect(payload.allowed_mentions).toEqual({ parse: [] })
  })
})

describe("sendDiscordWebhook", () => {
  const payload = discordPayloadOf(questionPrompt)

  test("posts JSON to the stored URL and reports success by status", async () => {
    const seen: { url: string; init: any }[] = []
    const fetchStub = (async (url: unknown, init: unknown) => {
      seen.push({ url: String(url), init })
      return { ok: true, status: 204 }
    }) as typeof fetch

    const result = await sendDiscordWebhook(URL_OK, payload, { fetch: fetchStub })

    expect(result).toEqual({ ok: true, status: 204 })
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe(URL_OK)
    expect(seen[0].init.method).toBe("POST")
    expect(JSON.parse(seen[0].init.body)).toEqual(JSON.parse(JSON.stringify(payload)))
    expect(seen[0].init.headers["content-type"]).toBe("application/json")
  })

  test("the response body is cancelled on success and on failure", async () => {
    let cancelled = 0
    const body = {
      cancel: async () => {
        cancelled++
      },
    }
    const okFetch = (async () => ({ ok: true, status: 204, body })) as unknown as typeof fetch
    const failFetch = (async () => ({ ok: false, status: 500, body })) as unknown as typeof fetch

    expect(await sendDiscordWebhook(URL_OK, payload, { fetch: okFetch })).toEqual({ ok: true, status: 204 })
    expect(cancelled).toBe(1)

    const failed = await sendDiscordWebhook(URL_OK, payload, { fetch: failFetch })
    expect(failed.ok).toBe(false)
    expect(cancelled).toBe(2)
  })
  test.each([429, 500])("an HTTP %i failure reports the status only, never the URL", async (status) => {
    const fetchStub = (async () => ({ ok: false, status })) as typeof fetch

    const result = await sendDiscordWebhook(URL_OK, payload, { fetch: fetchStub })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(status)
      expect(result.error).toContain(String(status))
      expect(result.error).not.toContain(TOKEN)
      expect(result.error).not.toContain(URL_OK)
      expect(result.error).not.toContain("discord.com")
    }
  })

  test("a rejected fetch never throws and its error never carries the URL", async () => {
    const fetchStub = (async () => {
      throw new Error(`connect failed for ${URL_OK}`)
    }) as typeof fetch

    const result = await sendDiscordWebhook(URL_OK, payload, { fetch: fetchStub })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).not.toContain(TOKEN)
      expect(result.error).not.toContain(URL_OK)
      expect(result.error).not.toContain("connect failed")
    }
  })

  test("a request past the timeout reports a timeout and drops the send", async () => {
    const fetchStub = ((_url: unknown, init: any) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const error = new Error("aborted")
          error.name = "AbortError"
          reject(error)
        })
      })) as unknown as typeof fetch

    const result = await sendDiscordWebhook(URL_OK, payload, { fetch: fetchStub, timeoutMs: 5 })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain("timed out")
      expect(result.error).not.toContain(TOKEN)
    }
  })
})