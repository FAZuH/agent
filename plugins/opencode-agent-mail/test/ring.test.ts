import { expect } from "bun:test"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/bun"
import { eventDedupeKey, eventMessageID } from "../plugin/src/format.ts"
import { hasNotified, markNotified, MAX_NOTIFIED_IDS } from "../plugin/src/server.ts"

type Entry = Parameters<typeof markNotified>[0]

function entry(): Entry {
  return { name: "Agent1", projectKey: "/repo", cursor: null, wakes: 0 }
}

function insertionOrder(ids: string[]): string[] {
  const order: string[] = []
  for (const id of ids) if (!order.includes(id)) order.push(id)
  return order
}

propTest(
  "markNotified keeps the newest MAX_NOTIFIED_IDS ids and forgets older ones",
  property(
    gen.uniqueArray(gen.int({ min: 0, max: 1000 }).map(String), {
      minLength: MAX_NOTIFIED_IDS - 5,
      maxLength: MAX_NOTIFIED_IDS + 40,
    }),
    (ids, cx) => {
      const target = entry()
      for (const id of ids) markNotified(target, id)
      cx.collect(ids.length > MAX_NOTIFIED_IDS ? "overflow" : "fits")
      const kept = ids.slice(-MAX_NOTIFIED_IDS)
      expect(target.notified ?? []).toEqual(kept)
      for (const id of kept) expect(hasNotified(target, id)).toBe(true)
      for (const id of ids.slice(0, Math.max(0, ids.length - MAX_NOTIFIED_IDS))) expect(hasNotified(target, id)).toBe(false)
    },
  ),
)

propTest(
  "markNotified dedupes repeats in insertion order and is idempotent",
  property(gen.array(gen.int({ min: 0, max: 50 }).map(String), { maxLength: 180 }), (ids) => {
    const target = entry()
    for (const id of ids) markNotified(target, id)
    expect(target.notified ?? []).toEqual(insertionOrder(ids))
    const before = [...(target.notified ?? [])]
    for (const id of ids) markNotified(target, id)
    expect(target.notified ?? []).toEqual(before)
  }),
)

const idValue = gen.oneOf(gen.int({ min: 0, max: 9_999_999 }), gen.string({ maxLength: 6 }))

function normalize(value: number | string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === "number") return String(value)
  return value.length > 0 ? value : undefined
}

propTest(
  "eventDedupeKey prefers the message id, then the event id, then the mailbox-scoped cursor",
  property(
    gen.option(idValue),
    gen.option(idValue),
    gen.option(gen.int({ min: 0, max: 100_000 })),
    gen.string({ maxLength: 6 }),
    (messageID, id, cursor, mailbox) => {
      const expected =
        normalize(messageID) ??
        normalize(id) ??
        (typeof cursor === "number" ? `${mailbox}:c${cursor}` : "")
      expect(eventDedupeKey({ message_id: messageID, id, cursor }, mailbox)).toBe(expected)
    },
  ),
)

propTest(
  "eventMessageID normalizes number|string ids to one key and prefers message_id over id",
  property(gen.option(idValue), gen.option(idValue), (messageID, id) => {
    const expected = normalize(messageID) ?? normalize(id) ?? ""
    expect(eventMessageID({ message_id: messageID, id })).toBe(expected)
    if (typeof messageID === "number") {
      expect(eventMessageID({ message_id: String(messageID), id })).toBe(
        eventMessageID({ message_id: messageID, id }),
      )
    }
  }),
)
