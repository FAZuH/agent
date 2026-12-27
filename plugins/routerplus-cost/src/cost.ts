const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function stripZeroCostFromJson(text: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const usage = parsed.usage
  if (!isRecord(usage)) return null
  if (typeof usage.cost !== "number" || usage.cost !== 0) return null
  delete usage.cost
  return JSON.stringify(parsed)
}

export function stripZeroCostFromSseLine(line: string): string | null {
  const ending = line.match(/(\r\n|\n|\r)$/)?.[0] ?? ""
  const body = ending ? line.slice(0, -ending.length) : line
  if (!body.startsWith("data:")) return null
  let payload = body.slice(5)
  let space = ""
  if (payload.startsWith(" ")) {
    space = " "
    payload = payload.slice(1)
  }
  const rewritten = stripZeroCostFromJson(payload)
  if (rewritten === null) return null
  return `data:${space}${rewritten}${ending}`
}
