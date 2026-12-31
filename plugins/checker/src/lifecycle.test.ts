import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

import { readLedger, readProjectLedgers } from "./ledger.ts"
import { VERDICT_APPROVE, defaultPrData, makeHarness, type Harness } from "./__fixtures__/harness.ts"

const harnesses: Harness[] = []
function harness(options?: Parameters<typeof makeHarness>[0]) {
  const h = makeHarness(options)
  harnesses.push(h)
  return h
}
afterEach(() => {
  for (const h of harnesses.splice(0)) h.cleanup()
})

async function reviewed(options?: Parameters<typeof makeHarness>[0]) {
  const h = harness(options)
  h.fake.pushReply(VERDICT_APPROVE)
  const result = await h.checker.checkPr({ pr: "owner/repo#12", reviewer: "docs" })
  expect(result.ok).toBe(true)
  return h
}

describe("checker_list", () => {
  test("lists scopes, reviewer sessions and unmatched paths annotated with matching scopes", async () => {
    const h = await reviewed()
    const listed = await h.checker.list()
    expect(listed.ok).toBe(true)
    if (!listed.ok) return
    expect(listed.reviewers).toEqual(["docs", "general", "src"])
    expect(listed.scopes).toEqual({ docs: ["docs/**", "*.md"], src: ["src/**"] })
    expect(listed.settings).toEqual({ reviewerModel: undefined, dryRun: true })
    expect(listed.reviews).toHaveLength(1)
    expect(listed.reviews[0]).toMatchObject({
      key: "owner/repo#12",
      reviewer: "docs",
      sessionID: "ses_reviewer_0001",
      state: "reviewed",
      locked: false,
    })
    expect(listed.reviews[0]!.size).toBeGreaterThan(0)
    expect(listed.reviews[0]!.lastUsed).toBe(h.now())
    expect(listed.unmatched).toHaveLength(1)
    expect(listed.unmatched[0]).toMatchObject({
      path: "src/app.ts",
      repo: "owner/repo",
      pr: 12,
      matchingScopes: ["src"],
      generalMatches: true,
    })

    h.checker.addScope({ name: "newscope", paths: ["src/**"] })
    const again = await h.checker.list()
    expect(again.ok && again.unmatched[0]!.matchingScopes).toContain("newscope")
  })

  test("does not expose removed base fields", async () => {
    const h = await reviewed()
    const listed = await h.checker.list()
    expect(listed.ok).toBe(true)
    if (!listed.ok) return
    expect("bases" in listed).toBe(false)
    expect("totalBaseBytes" in listed).toBe(false)
    expect("maxBaseBytes" in listed.settings).toBe(false)
  })
})

describe("checker_scope_add", () => {
  test("edits scopes.json and rejects bad names and globs", () => {
    const h = harness()
    const added = h.checker.addScope({ name: "scripts", paths: ["scripts/**"] })
    expect(added.ok).toBe(true)
    const saved = JSON.parse(readFileSync(h.checker.scopesFile(), "utf8"))
    expect(saved.scopes.scripts).toEqual(["scripts/**"])
    expect(saved.settings).toEqual({ dryRun: true })
    const bad = h.checker.addScope({ name: "Bad Name", paths: ["scripts/**"] })
    expect(bad.ok).toBe(false)
    const general = h.checker.addScope({ name: "general", paths: ["**"] })
    expect(general.ok).toBe(false)
    const badPath = h.checker.addScope({ name: "x", paths: ["/abs"] })
    expect(badPath.ok).toBe(false)
  })
})

describe("checker_close and sweep", () => {
  test("closing a merged PR drops the reviewer session and worktree", async () => {
    const h = await reviewed()
    h.state.prState = "MERGED"
    h.state.mergedAt = "2026-01-04T00:00:00Z"
    const closed = await h.checker.close({ pr: "owner/repo#12" })
    expect(closed).toMatchObject({ ok: true, pr: "owner/repo#12", closed: true, merged: true })
    expect("summary" in closed).toBe(false)
    expect(h.fake.removals).toContain("ses_reviewer_0001")
    expect(h.worktreeCalls().some((call) => call.argv.includes("remove"))).toBe(true)
    const ledger = readLedger(h.temp.projectDir, "owner/repo", h.temp.env, h.now())
    expect(ledger.reviews["owner/repo#12"]).toBeUndefined()
  })

  test("closing a closed-unmerged PR drops the reviewer session and worktree", async () => {
    const h = await reviewed()
    h.state.prState = "CLOSED"
    const closed = await h.checker.close({ pr: "owner/repo#12" })
    expect(closed).toMatchObject({ ok: true, closed: true, merged: false })
    expect(h.fake.removals).toContain("ses_reviewer_0001")
    expect(readLedger(h.temp.projectDir, "owner/repo", h.temp.env, h.now()).reviews["owner/repo#12"]).toBeUndefined()
  })

  test("refuses to close an open PR or a PR with no reviewer session", async () => {
    const h = await reviewed()
    const open = await h.checker.close({ pr: "owner/repo#12" })
    expect(open.ok).toBe(false)
    expect(open.error).toContain("still open")
    expect(readLedger(h.temp.projectDir, "owner/repo", h.temp.env, h.now()).reviews["owner/repo#12"]).toBeDefined()
    const missing = await h.checker.close({ pr: "owner/repo#99" })
    expect(missing).toMatchObject({ ok: true, closed: false })
  })

  test("close rejects an unknown PR state instead of treating it as closed unmerged", async () => {
    const h = await reviewed()
    h.state.prState = "MYSTERY"
    const closed = await h.checker.close({ pr: "owner/repo#12" })
    expect(closed.ok).toBe(false)
    expect(closed.error).toContain("unknown PR state 'MYSTERY'")
    expect(readLedger(h.temp.projectDir, "owner/repo", h.temp.env, h.now()).reviews["owner/repo#12"]).toBeDefined()
    expect(h.fake.removals).not.toContain("ses_reviewer_0001")
  })

  test("close accepts a numeric PR using the default repo", async () => {
    const h = await reviewed()
    h.state.prState = "CLOSED"
    const closed = await h.checker.close({ pr: 12 })
    expect(closed).toMatchObject({ ok: true, pr: "owner/repo#12", closed: true, merged: false })
  })

  test("a failed worktree removal keeps the review pending cleanup and sweep retries it", async () => {
    const h = await reviewed()
    h.state.prState = "MERGED"
    h.state.worktreeRemoveFails = true
    const closed = await h.checker.close({ pr: "owner/repo#12" })
    expect(closed.ok).toBe(true)
    expect(closed.closed).toBe(false)
    expect(closed.warnings?.join(" ")).toContain("could not remove worktree")
    let ledger = readLedger(h.temp.projectDir, "owner/repo", h.temp.env, h.now())
    expect(ledger.reviews["owner/repo#12"]).toMatchObject({ state: "cleanup-pending" })
    expect(ledger.reviews["owner/repo#12"]!.pendingCleanup?.at).toBe(h.now())
    expect(h.fake.removals).not.toContain("ses_reviewer_0001")

    h.state.worktreeRemoveFails = false
    const listed = await h.checker.list()
    expect(listed.ok).toBe(true)
    expect(listed.ok && listed.reviews).toHaveLength(0)
    ledger = readLedger(h.temp.projectDir, "owner/repo", h.temp.env, h.now())
    expect(ledger.reviews["owner/repo#12"]).toBeUndefined()
    expect(h.fake.removals).toContain("ses_reviewer_0001")
  })

  test("a failed reviewer-session removal keeps the review pending cleanup and sweep retries it", async () => {
    const h = await reviewed()
    h.state.prState = "MERGED"
    h.state.mergedAt = "2026-01-04T00:00:00Z"
    h.fake.failRemove = (id) => (id === "ses_reviewer_0001" ? new Error("session store offline") : undefined)
    const closed = await h.checker.close({ pr: "owner/repo#12" })
    expect(closed.ok).toBe(true)
    expect(closed.closed).toBe(false)
    expect(closed.warnings?.join(" ")).toContain("could not remove reviewer session ses_reviewer_0001")
    let ledger = readLedger(h.temp.projectDir, "owner/repo", h.temp.env, h.now())
    expect(ledger.reviews["owner/repo#12"]).toMatchObject({ state: "cleanup-pending" })
    expect(ledger.reviews["owner/repo#12"]!.pendingCleanup?.warning).toContain("session store offline")
    expect(h.fake.removals).not.toContain("ses_reviewer_0001")

    h.fake.failRemove = undefined
    h.tick(1000)
    const listed = await h.checker.list()
    expect(listed.ok).toBe(true)
    expect(listed.ok && listed.reviews).toHaveLength(0)
    ledger = readLedger(h.temp.projectDir, "owner/repo", h.temp.env, h.now())
    expect(ledger.reviews["owner/repo#12"]).toBeUndefined()
    expect(h.fake.removals.filter((id) => id === "ses_reviewer_0001")).toHaveLength(1)
  })

  test("list sweeps merged and closed PRs without appending any summary", async () => {
    const h = await reviewed()
    h.state.prState = "MERGED"
    await h.checker.list()
    expect(h.fake.removals).toContain("ses_reviewer_0001")

    h.state.prState = "OPEN"
    h.state.prData = defaultPrData({ number: 13, url: "https://github.com/owner/repo/pull/13", title: "Second" })
    h.fake.pushReply(VERDICT_APPROVE)
    const second = await h.checker.checkPr({ pr: "owner/repo#13", reviewer: "docs" })
    expect(second.ok).toBe(true)
    h.state.prState = "CLOSED"
    const listed = await h.checker.list()
    expect(listed.ok && listed.reviews).toHaveLength(0)
    expect(h.fake.removals.filter((id) => id.startsWith("ses_reviewer_")).length).toBe(2)
    expect(readProjectLedgers(h.temp.projectDir, h.temp.env, h.now())[0]!.reviews).toEqual({})
  })
})
