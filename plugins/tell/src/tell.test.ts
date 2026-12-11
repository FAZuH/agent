/**
 * Self-check for the tell rules. No host and no network: the point is that
 * the parsing and the tree walk hold up on their own, because those two
 * decide where a message goes and what it says.
 *
 *   bun test src/tell.test.ts
 */

import { describe, expect, test } from "bun:test"

import { isDescendant, parseTarget } from "./shared.ts"

describe("parseTarget", () => {
  test("splits the target from the message", () => {
    const parsed = parseTarget("ses_child do the thing")
    expect(parsed.target).toBe("ses_child")
    expect(parsed.message).toBe("do the thing")
    expect(parsed.error).toBeUndefined()
  })

  test("keeps a flag out of the target", () => {
    const parsed = parseTarget("--queue ses_child do the thing")
    expect(parsed.target).toBe("ses_child")
    expect(parsed.message).toBe("do the thing")
    expect(parsed.delivery).toBe("queue")
  })

  test("reads the steer flag", () => {
    expect(parseTarget("--steer ses_child hello").delivery).toBe("steer")
  })

  test("a flag that is not the first token is part of the message", () => {
    const parsed = parseTarget("ses_child --queue hello")
    expect(parsed.target).toBe("ses_child")
    expect(parsed.message).toBe("--queue hello")
    expect(parsed.delivery).toBeUndefined()
  })

  test("a message with no target is a usage error", () => {
    expect(parseTarget("").error).toBeTruthy()
    expect(parseTarget("ses_child").error).toBeTruthy()
  })

  test("a target with no message is a usage error", () => {
    expect(parseTarget("ses_child   ").error).toBeTruthy()
  })

  test("a flag with no message is still a usage error", () => {
    expect(parseTarget("--queue ses_child").error).toBeTruthy()
  })
})



describe("isDescendant", () => {
  const tree: Record<string, string> = {
    ses_root: "",
    ses_child: "ses_root",
    ses_grand: "ses_child",
    ses_other: "ses_elsewhere",
  }
  const parentOf = (id: string) => tree[id] || undefined

  test("a child sits under its parent", async () => {
    expect(await isDescendant(parentOf, "ses_root", "ses_child")).toBe(true)
  })

  test("a grandchild sits under its grandparent", async () => {
    expect(await isDescendant(parentOf, "ses_root", "ses_grand")).toBe(true)
  })

  test("a sibling does not sit under the other one", async () => {
    expect(await isDescendant(parentOf, "ses_child", "ses_other")).toBe(false)
  })

  test("an ancestor does not sit under its descendant", async () => {
    expect(await isDescendant(parentOf, "ses_child", "ses_root")).toBe(false)
  })

  test("an unrelated session sits under nothing", async () => {
    expect(await isDescendant(parentOf, "ses_root", "ses_stranger")).toBe(false)
  })

  test("a cycle ends the walk", async () => {
    const cyclic = (id: string) => (id === "ses_a" ? "ses_b" : "ses_a")
    expect(await isDescendant(cyclic, "ses_c", "ses_a")).toBe(false)
  })
})



