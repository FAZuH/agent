import { expect } from "bun:test"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/bun"
import { hasNotified, markNotified, MAX_NOTIFIED_IDS } from "../plugin/src/state.ts"

propTest(
  "the ring keeps the newest MAX_NOTIFIED_IDS keys and forgets older ones",
  property(
    gen.uniqueArray(gen.int({ min: 0, max: 1000 }).map(String), {
      minLength: MAX_NOTIFIED_IDS - 5,
      maxLength: MAX_NOTIFIED_IDS + 40,
    }),
    (keys, cx) => {
      const entry = { notified: [] as string[] }
      for (const key of keys) markNotified(entry, key)
      cx.collect(keys.length > MAX_NOTIFIED_IDS ? "overflow" : "fits")
      expect(entry.notified).toEqual(keys.slice(-MAX_NOTIFIED_IDS))
      for (const [index, key] of keys.entries()) expect(hasNotified(entry, key)).toBe(index >= keys.length - MAX_NOTIFIED_IDS)
    },
  ),
)

propTest(
  "marking a key again changes nothing",
  property(gen.array(gen.int({ min: 0, max: 50 }).map(String), { maxLength: 180 }), (keys) => {
    const entry = { notified: [] as string[] }
    for (const key of [...keys, ...keys]) markNotified(entry, key)
    expect(entry.notified).toEqual([...new Set(keys)])
  }),
)
