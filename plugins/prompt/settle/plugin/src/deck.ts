export type Block =
  | { type: "text"; text: string }
  | { type: "code"; code: string; language?: string }
  | { type: "image"; src: string; alt: string; width?: number; height?: number }
  | { type: "html"; html: string; height?: number }

export type Option = { id: string; title: string; tag?: string; blocks: Block[] }

export type Decision = {
  id: string
  axis: string
  question: string
  context?: string
  options: Option[]
}

export type Axis = { id: string; title: string }

export type Deck = {
  id: string
  title: string
  context?: string
  axes: Axis[]
  decisions: Decision[]
}

export type Pick = { left: string; right: string; chosen: string }

export type Outcome = {
  decision: string
  axis: string
  question: string
  chosen: { id: string; title: string; tag?: string }
  rejected: { id: string; title: string }[]
  picks: Pick[]
  skips: number
  note?: string
}

export type Result = {
  deck: string
  title: string
  decidedAt: string
  outcomes: Outcome[]
}

export class DeckError extends Error {}

function fail(path: string, message: string): never {
  throw new DeckError(`${path}: ${message}`)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(path, "must be an object")
  return value as Record<string, unknown>
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(path, "must be a non-empty string")
  return value
}

function optionalString(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : string(value, path)
}

function optionalNumber(value: unknown, path: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !(value > 0)) fail(path, "must be a positive number")
  return value
}

function normalizeID(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function idPair(value: unknown, path: string): { id: string; raw: string } {
  const raw = string(value, path)
  const normalized = normalizeID(raw)
  if (!normalized) fail(path, "must contain at least one letter or digit")
  return { id: normalized, raw }
}

function id(value: unknown, path: string): string {
  return idPair(value, path).id
}

function list(value: unknown, path: string, min: number): unknown[] {
  if (!Array.isArray(value)) fail(path, "must be a list")
  if (value.length < min) fail(path, `needs at least ${min}`)
  return value
}

function unique<T extends { id: string }>(items: T[], path: string, raws?: readonly string[]): T[] {
  const seen = new Map<string, number>()
  for (const [index, item] of items.entries()) {
    const first = seen.get(item.id)
    if (first !== undefined) {
      fail(
        `${path}[${index}].id`,
        raws
          ? `“${raws[first]}” and “${raws[index]}” both normalize to “${item.id}”`
          : `“${item.id}” is used twice`,
      )
    }
    seen.set(item.id, index)
  }
  return items
}

function parseBlock(value: unknown, path: string): Block {
  const block = record(value, path)
  switch (block.type) {
    case "text":
      return { type: "text", text: string(block.text, `${path}.text`) }
    case "code":
      return {
        type: "code",
        code: string(block.code, `${path}.code`),
        language: optionalString(block.language, `${path}.language`),
      }
    case "image": {
      const src = string(block.src, `${path}.src`)
      if (!/^(?:https:\/\/|data:image\/)/i.test(src)) {
        fail(
          `${path}.src`,
          "must be an https:// URL or a data:image/ URL (local, loopback and http URLs are not shown in the panel)",
        )
      }
      return {
        type: "image",
        src,
        alt: string(block.alt, `${path}.alt`),
        width: optionalNumber(block.width, `${path}.width`),
        height: optionalNumber(block.height, `${path}.height`),
      }
    }
    case "html":
      return {
        type: "html",
        html: string(block.html, `${path}.html`),
        height: optionalNumber(block.height, `${path}.height`),
      }
    default:
      fail(`${path}.type`, "must be text, code, image or html")
  }
}

function tag(value: unknown, path: string): string | undefined {
  const text = optionalString(value, path)?.trim()
  if (text === undefined) return undefined
  if (/\s/.test(text) || text.length > 16) fail(path, "must be one word of at most 16 characters")
  return text
}

function parseOption(value: unknown, path: string): { option: Option; raw: string } {
  const option = record(value, path)
  const parsed = idPair(option.id, `${path}.id`)
  return {
    raw: parsed.raw,
    option: {
      id: parsed.id,
      title: string(option.title, `${path}.title`),
      tag: tag(option.tag, `${path}.tag`),
      blocks: list(option.blocks ?? [], `${path}.blocks`, 0).map((block, index) =>
        parseBlock(block, `${path}.blocks[${index}]`),
      ),
    },
  }
}

export function parseDeck(value: unknown): Deck {
  const deck = record(value, "deck")
  const parsedAxes = list(deck.axes, "axes", 1).map((value, index) => {
    const axis = record(value, `axes[${index}]`)
    const parsed = idPair(axis.id, `axes[${index}].id`)
    return {
      raw: parsed.raw,
      axis: { id: parsed.id, title: string(axis.title, `axes[${index}].title`) },
    }
  })
  const axes = unique(
    parsedAxes.map((item) => item.axis),
    "axes",
    parsedAxes.map((item) => item.raw),
  )
  const parsedDecisions = list(deck.decisions, "decisions", 1).map((value, index) => {
    const path = `decisions[${index}]`
    const decision = record(value, path)
    const axis = id(decision.axis, `${path}.axis`)
    if (!axes.some((item) => item.id === axis)) fail(`${path}.axis`, `“${axis}” isn't in axes`)
    const parsedID = idPair(decision.id, `${path}.id`)
    const parsedOptions = list(decision.options, `${path}.options`, 2).map((option, optionIndex) =>
      parseOption(option, `${path}.options[${optionIndex}]`),
    )
    return {
      raw: parsedID.raw,
      decision: {
        id: parsedID.id,
        axis,
        question: string(decision.question, `${path}.question`),
        context: optionalString(decision.context, `${path}.context`),
        options: unique(
          parsedOptions.map((item) => item.option),
          `${path}.options`,
          parsedOptions.map((item) => item.raw),
        ),
      },
    }
  })
  const decisions = unique(
    parsedDecisions.map((item) => item.decision),
    "decisions",
    parsedDecisions.map((item) => item.raw),
  )
  return {
    id: id(deck.id, "id"),
    title: string(deck.title, "title"),
    context: optionalString(deck.context, "context"),
    axes,
    decisions,
  }
}
