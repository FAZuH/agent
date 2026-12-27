import { stripZeroCostFromJson, stripZeroCostFromSseLine } from "./cost.ts"

const PROVIDER_ID = "routerplus"

function rewriteLine(line: string): string {
  try {
    return stripZeroCostFromSseLine(line) ?? line
  } catch {
    return line
  }
}

function transformSse(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let pending = ""
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true })
        const out: string[] = []
        let start = 0
        for (let i = 0; i < pending.length; i++) {
          const char = pending[i]
          if (char === "\n") {
            out.push(rewriteLine(pending.slice(start, i + 1)))
            start = i + 1
          } else if (char === "\r") {
            if (i + 1 >= pending.length) break
            if (pending[i + 1] === "\n") {
              out.push(rewriteLine(pending.slice(start, i + 2)))
              start = i + 2
              i++
            } else {
              out.push(rewriteLine(pending.slice(start, i + 1)))
              start = i + 1
            }
          }
        }
        pending = pending.slice(start)
        if (out.length) controller.enqueue(encoder.encode(out.join("")))
      },
      flush(controller) {
        pending += decoder.decode()
        if (!pending) return
        controller.enqueue(encoder.encode(rewriteLine(pending)))
        pending = ""
      },
    }),
  )
}

function rebuiltHeaders(response: Response): Headers {
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return headers
}

async function rewriteJsonResponse(response: Response): Promise<Response | null> {
  const text = await response.clone().text()
  const rewritten = stripZeroCostFromJson(text)
  if (rewritten === null) return null
  return new Response(rewritten, {
    status: response.status,
    statusText: response.statusText,
    headers: rebuiltHeaders(response),
  })
}

async function handleResponse(event: any): Promise<void> {
  if (event?.model?.providerID !== PROVIDER_ID) return
  const response = event.response
  if (!(response instanceof Response) || !response.body) return
  if (response.status === 204 || response.status === 205 || response.status === 304) return

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? ""
  if (contentType.includes("text/event-stream")) {
    event.response = new Response(transformSse(response.body), {
      status: response.status,
      statusText: response.statusText,
      headers: rebuiltHeaders(response),
    })
    return
  }

  const replaced = await rewriteJsonResponse(response)
  if (replaced) event.response = replaced
}

export default {
  id: "fazuh.routerplus-cost",
  setup: async (ctx: any) => {
    const registration = await ctx.session.hook(
      "http.response",
      async (event: any) => {
        try {
          await handleResponse(event)
        } catch {
          // Leave the provider response untouched on any transform failure.
        }
      },
      { providerID: PROVIDER_ID },
    )
    return async () => {
      await registration.dispose()
    }
  },
}
