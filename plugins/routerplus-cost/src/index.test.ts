import { describe, expect, test } from "bun:test"

import { stripZeroCostFromJson, stripZeroCostFromSseLine } from "./cost.ts"
import plugin from "./index.ts"

async function setupPlugin() {
  const calls: Array<{ name: string; options: any }> = []
  let callback: ((event: any) => Promise<void>) | undefined
  let disposed = false
  const cleanup = await plugin.setup({
    session: {
      hook: async (name: string, cb: any, options?: any) => {
        calls.push({ name, options })
        callback = cb
        return {
          dispose: async () => {
            disposed = true
          },
        }
      },
    },
  })
  if (typeof cleanup !== "function") throw new Error("setup returned no cleanup")
  return {
    calls,
    cleanup,
    disposed: () => disposed,
    invoke: async (event: any) => {
      if (!callback) throw new Error("hook not registered")
      await callback(event)
    },
  }
}

function eventFor(response?: Response, providerID = "routerplus") {
  return {
    sessionID: "session-test",
    agent: "general",
    model: { providerID, id: "model-test" },
    kind: "primary",
    request: new Request("https://example.invalid/v1/chat/completions"),
    response,
  }
}

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

function chunksAt(text: string, points: number[]): string[] {
  const chunks: string[] = []
  let previous = 0
  for (const point of points) {
    chunks.push(text.slice(previous, point))
    previous = point
  }
  chunks.push(text.slice(previous))
  return chunks.filter((chunk) => chunk.length > 0)
}

describe("routerplus-cost plugin", () => {
  test("registers the http.response hook scoped to routerplus and disposes", async () => {
    expect(plugin.id).toBe("fazuh.routerplus-cost")
    const harness = await setupPlugin()
    expect(harness.calls).toEqual([{ name: "http.response", options: { providerID: "routerplus" } }])
    expect(harness.disposed()).toBe(false)
    await harness.cleanup()
    expect(harness.disposed()).toBe(true)
  })

  test("removes a zero usage.cost from a JSON response and preserves the rest", async () => {
    const harness = await setupPlugin()
    const body = JSON.stringify({
      id: "cmpl-1",
      choices: [{ index: 0, message: { role: "assistant", content: "hi" } }],
      usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3, cost: 0 },
    })
    const original = new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-encoding": "gzip",
        "content-length": String(body.length),
      },
    })
    const event = eventFor(original)

    await harness.invoke(event)

    expect(event.response).not.toBe(original)
    expect(event.response.status).toBe(200)
    expect(event.response.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect(event.response.headers.get("content-length")).toBeNull()
    expect(event.response.headers.get("content-encoding")).toBeNull()
    const parsed = await event.response.json()
    expect(parsed.id).toBe("cmpl-1")
    expect(parsed.choices).toEqual([{ index: 0, message: { role: "assistant", content: "hi" } }])
    expect(parsed.usage).toEqual({ prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 })
  })

  test("leaves a nonzero provider usage.cost untouched", async () => {
    const harness = await setupPlugin()
    const body = '{"usage":{"prompt_tokens":1,"cost":0.42}}'
    const original = new Response(body, { headers: { "content-type": "application/json" } })
    const event = eventFor(original)

    await harness.invoke(event)

    expect(event.response).toBe(original)
    expect(await event.response.text()).toBe(body)
  })

  test("leaves responses without a numeric zero usage.cost untouched", async () => {
    const harness = await setupPlugin()
    for (const body of [
      '{"choices":[]}',
      '{"usage":{"prompt_tokens":1}}',
      '{"usage":{"cost":"0"}}',
      '{"usage":{"cost":1}}',
      "[]",
      "null",
      "not json",
    ]) {
      const original = new Response(body, { headers: { "content-type": "application/json" } })
      const event = eventFor(original)

      await harness.invoke(event)

      expect(event.response).toBe(original)
      expect(await event.response.text()).toBe(body)
    }
  })

  test("streams SSE and removes usage.cost across split chunks and CRLF lines", async () => {
    const harness = await setupPlugin()
    const first =
      'data: {"id":"cmpl","choices":[{"delta":{"content":"hi"}}],"usage":{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3,"cost":0}}\r\n\r\n'
    const tail = "data: [DONE]\r\n\r\n"
    const full = first + tail
    const costAt = full.indexOf('"cost"')
    const crAt = full.indexOf("\r\n")
    const doneAt = full.indexOf("[DONE]") + 3
    const chunks = chunksAt(full, [10, costAt, crAt + 1, doneAt, full.length - 3])
    const original = new Response(streamOf(chunks), {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "content-encoding": "gzip",
        "content-length": "999",
      },
    })
    const event = eventFor(original)

    await harness.invoke(event)

    expect(event.response).not.toBe(original)
    expect(event.response.status).toBe(200)
    expect(event.response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8")
    expect(event.response.headers.get("content-length")).toBeNull()
    expect(event.response.headers.get("content-encoding")).toBeNull()
    const expected = full.replace(',"cost":0', "")
    expect(await event.response.text()).toBe(expected)
  })

  test("preserves SSE framing and content when there is no zero cost", async () => {
    const harness = await setupPlugin()
    const full = 'data: {"id":"cmpl","choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'
    const original = new Response(streamOf([full.slice(0, 20), full.slice(20)]), {
      headers: { "content-type": "text/event-stream" },
    })
    const event = eventFor(original)

    await harness.invoke(event)

    expect(await event.response.text()).toBe(full)
  })

  test("passes through a malformed SSE data line and still rewrites a valid one", async () => {
    const harness = await setupPlugin()
    const full = 'data: {not-json}\r\n\r\ndata: {"usage":{"cost":0}}\r\n\r\n'
    const original = new Response(streamOf([full]), {
      headers: { "content-type": "text/event-stream" },
    })
    const event = eventFor(original)

    await harness.invoke(event)

    expect(await event.response.text()).toBe('data: {not-json}\r\n\r\ndata: {"usage":{}}\r\n\r\n')
  })

  test("ignores other providers and missing responses", async () => {
    const harness = await setupPlugin()
    const body = '{"usage":{"cost":0}}'
    const original = new Response(body, { headers: { "content-type": "application/json" } })
    const event = eventFor(original, "openai")

    await harness.invoke(event)

    expect(event.response).toBe(original)
    expect(await event.response.text()).toBe(body)

    const noResponse = eventFor(undefined)
    await harness.invoke(noResponse)
    expect(noResponse.response).toBeUndefined()

    await harness.invoke({ model: { providerID: "routerplus" } })
  })

  test("skips no-body statuses and null bodies", async () => {
    const harness = await setupPlugin()
    for (const status of [204, 205, 304]) {
      const original = new Response(null, { status })
      const event = eventFor(original)
      await harness.invoke(event)
      expect(event.response).toBe(original)
    }
    const nullBody = new Response(null, { status: 200 })
    const event = eventFor(nullBody)
    await harness.invoke(event)
    expect(event.response).toBe(nullBody)
  })

  test("passes through a response whose body errors without throwing", async () => {
    const harness = await setupPlugin()
    const original = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error("boom"))
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
    const event = eventFor(original)

    await harness.invoke(event)

    expect(event.response).toBe(original)
  })

  test("passes through a non-Response event.response untouched", async () => {
    const harness = await setupPlugin()
    const passthrough = {}
    const event = { ...eventFor(undefined), response: passthrough }

    await harness.invoke(event)

    expect(event.response).toBe(passthrough)
  })

  test("preserves statusText on rewritten JSON and SSE responses", async () => {
    const harness = await setupPlugin()
    const jsonBody = '{"usage":{"cost":0,"total_tokens":1}}'
    const jsonOriginal = new Response(jsonBody, {
      status: 201,
      statusText: "Created",
      headers: { "content-type": "application/json" },
    })
    const jsonEvent = eventFor(jsonOriginal)

    await harness.invoke(jsonEvent)

    expect(jsonEvent.response).not.toBe(jsonOriginal)
    expect(jsonEvent.response.status).toBe(201)
    expect(jsonEvent.response.statusText).toBe("Created")
    expect(await jsonEvent.response.text()).toBe('{"usage":{"total_tokens":1}}')

    const sseBody = 'data: {"usage":{"cost":0}}\n\n'
    const sseOriginal = new Response(sseBody, {
      status: 202,
      statusText: "Accepted",
      headers: { "content-type": "text/event-stream" },
    })
    const sseEvent = eventFor(sseOriginal)

    await harness.invoke(sseEvent)

    expect(sseEvent.response).not.toBe(sseOriginal)
    expect(sseEvent.response.status).toBe(202)
    expect(sseEvent.response.statusText).toBe("Accepted")
    expect(await sseEvent.response.text()).toBe('data: {"usage":{}}\n\n')
  })

  test("rewrites SSE when multibyte characters and the zero cost split across chunks", async () => {
    const harness = await setupPlugin()
    const full =
      'data: {"id":"cmpl","choices":[{"delta":{"content":"héllo 😀"}}],"usage":{"prompt_tokens":1,"cost":0}}\n\n'
    const expected = full.replace(',"cost":0', "")
    const encoder = new TextEncoder()
    const bytes = encoder.encode(full)
    const splitPoints = [
      encoder.encode(full.slice(0, full.indexOf("é"))).length + 1,
      encoder.encode(full.slice(0, full.indexOf("😀"))).length + 2,
      encoder.encode(full.slice(0, full.indexOf("cost") + 3)).length,
      encoder.encode(full.slice(0, full.indexOf(":0"))).length,
    ]
    const chunks: Uint8Array[] = []
    let previous = 0
    for (const point of [...splitPoints, bytes.length]) {
      chunks.push(bytes.slice(previous, point))
      previous = point
    }
    const original = new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk)
          controller.close()
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    )
    const event = eventFor(original)

    await harness.invoke(event)

    expect(event.response).not.toBe(original)
    expect(await event.response.text()).toBe(expected)
  })
})

describe("cost helpers", () => {
  test("stripZeroCostFromJson handles zero, nonzero, and invalid input", () => {
    expect(stripZeroCostFromJson('{"usage":{"cost":0,"total_tokens":3}}')).toBe(
      '{"usage":{"total_tokens":3}}',
    )
    expect(stripZeroCostFromJson('{"usage":{"cost":-0}}')).toBe('{"usage":{}}')
    expect(stripZeroCostFromJson('{"usage":{"cost":0.1}}')).toBeNull()
    expect(stripZeroCostFromJson('{"usage":{"cost":"0"}}')).toBeNull()
    expect(stripZeroCostFromJson('{"usage":null}')).toBeNull()
    expect(stripZeroCostFromJson("[]")).toBeNull()
    expect(stripZeroCostFromJson("bad")).toBeNull()
  })

  test("stripZeroCostFromSseLine preserves non-data lines, endings, and [DONE]", () => {
    expect(stripZeroCostFromSseLine("\n")).toBeNull()
    expect(stripZeroCostFromSseLine("event: message\n")).toBeNull()
    expect(stripZeroCostFromSseLine(": keepalive\r\n")).toBeNull()
    expect(stripZeroCostFromSseLine("data: [DONE]\n")).toBeNull()
    expect(stripZeroCostFromSseLine('data: {"usage":{"cost":1}}\n')).toBeNull()
    expect(stripZeroCostFromSseLine('data: {"usage":{"cost":0}}\n')).toBe('data: {"usage":{}}\n')
    expect(stripZeroCostFromSseLine('data:{"usage":{"cost":0}}\r\n')).toBe(
      'data:{"usage":{}}\r\n',
    )
    expect(stripZeroCostFromSseLine('data: {"usage":{"cost":0}}\r')).toBe('data: {"usage":{}}\r')
    expect(stripZeroCostFromSseLine('data: {"usage":{"cost":0}}')).toBe('data: {"usage":{}}')
  })
})
