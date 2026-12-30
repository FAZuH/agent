/**
 * Step 1 sandbox proof: create a review base under a lead session, fork it
 * through the plugin helper over HTTP, verify with ctx.session.get, then prove
 * the CLI fallback path. Also records how the host treats parentID on forks.
 *
 * Run inside a live verify-agent sandbox with VERIFY_AGENT_RUN set:
 *   VERIFY_AGENT_RUN=/tmp/.../run bun plugins/checker/test/fork-proof.ts
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { discoverService, forkSession, type ServiceInfo } from "../src/fork.ts"
import { defaultRunner } from "../src/runner.ts"

const run = process.env.VERIFY_AGENT_RUN
if (!run) throw new Error("VERIFY_AGENT_RUN is required")
const env = { ...process.env, VERIFY_AGENT_RUN: run }
const service = discoverService(env)
if (!service) throw new Error("no sandbox service discovered")

async function api(method: string, path: string, body?: unknown, svc: ServiceInfo = service!): Promise<any> {
  const auth = `Basic ${Buffer.from(`opencode:${svc.password}`).toString("base64")}`
  const response = await fetch(`${svc.url}${path}`, {
    method,
    headers: { authorization: auth, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : undefined
}

const data = (value: any) => value?.data ?? value
const doctorDir = join(run!, "doctor")
mkdirSync(doctorDir, { recursive: true })
const model = { providerID: "fixture", id: "fake-model" }

async function listSessionIds(query: string): Promise<string[]> {
  const raw = await api("GET", `/api/session?${query}`)
  const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : Array.isArray(raw?.data?.data) ? raw.data.data : []
  return rows.map((row: any) => String(row?.id ?? ""))
}

// The control-agent sandbox has already loaded run/doctor as a location.
const lead = data(await api("POST", "/api/session", { location: { directory: doctorDir }, model }))
const leadID = String(lead.id)
const base = data(
  await api("POST", "/api/session", {
    parentID: leadID,
    agent: "review",
    title: "fork-proof base",
    location: { directory: doctorDir },
    model,
  }),
)
const baseID = String(base.id)
const baseInfo = data(await api("GET", `/api/session/${baseID}`))
await api("POST", `/api/session/${baseID}/prompt`, { text: "Reply with one word: pong." })
await api("POST", `/api/experimental/session/${baseID}/wait`)

const baseProof = {
  hasLeadParentID: baseInfo?.parentID === leadID,
  agent: baseInfo?.agent,
  listedAsTopLevel: (await listSessionIds("parentID=null")).includes(baseID),
  listedUnderLead: (await listSessionIds(`parentID=${encodeURIComponent(leadID)}`)).includes(baseID),
}
if (!baseProof.hasLeadParentID || baseProof.listedAsTopLevel) {
  throw new Error("base session was not created as a child of the lead session")
}

async function verifyChild(childID: string, label: string) {
  const info = data(await api("GET", `/api/session/${childID}`))
  // Mirror the plugin's ctx.session.get boundary with the sandbox's GET route.
  const ctx = {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ data: data(await api("GET", `/api/session/${sessionID}`)) }),
    },
  }
  const viaCtx: any = await ctx.session.get({ sessionID: childID })
  const child = viaCtx?.data
  if (!childIdMatches(child?.id, childID)) throw new Error(`${label}: ctx.session.get returned the wrong session`)
  if (child?.location?.directory !== doctorDir) throw new Error(`${label}: fork moved directory`)
  let promptWaitWorks = false
  try {
    await api("POST", `/api/session/${childID}/prompt`, { text: "Reply with one word: pong." })
    await api("POST", `/api/experimental/session/${childID}/wait`)
    promptWaitWorks = true
  } catch {}
  return {
    checked: true,
    exists: Boolean(info?.id),
    agent: child?.agent,
    model: child?.model?.providerID && child?.model?.id ? `${child.model.providerID}/${child.model.id}` : undefined,
    sameDirectory: child?.location?.directory === doctorDir,
    hasForkBoundary: Boolean(child?.fork?.boundary),
    samePermissionsAsBase: JSON.stringify(child?.permissions ?? null) === JSON.stringify(baseInfo?.permissions ?? null),
    promptWaitWorks,
    hasParentID: Boolean(child?.parentID),
    listedAsTopLevel: (await listSessionIds("parentID=null")).includes(childID),
  }
}

function childIdMatches(actual: unknown, expected: string): boolean {
  return actual === expected
}

const httpFork = await forkSession(baseID, { env, fetchImpl: globalThis.fetch, runner: defaultRunner })
const httpVerified = await verifyChild(httpFork.id, "http")

const forcedFailure = (async () => {
  throw new Error("forced HTTP failure to prove CLI fallback")
}) as any
const cliFork = await forkSession(baseID, { env, fetchImpl: forcedFailure, runner: defaultRunner })
const cliVerified = await verifyChild(cliFork.id, "cli")

const authHeader = `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`
const deleteResponse = await fetch(`${service.url}/api/session/${encodeURIComponent(baseID)}`, {
  method: "DELETE",
  headers: { authorization: authHeader },
})
async function sessionExists(id: string): Promise<boolean> {
  const response = await fetch(`${service.url}/api/session/${encodeURIComponent(id)}`, {
    headers: { authorization: authHeader },
  })
  return response.ok
}
const cascade = {
  deleteStatus: deleteResponse.status,
  httpForkExistsAfterBaseRemove: await sessionExists(httpFork.id),
  cliForkExistsAfterBaseRemove: await sessionExists(cliFork.id),
}

const summary = {
  note: "session ids and passwords omitted",
  model: "fixture/fake-model",
  leadAndBase: baseProof,
  http: { via: httpFork.via, ...httpVerified },
  cliFallback: { via: cliFork.via, hadHttpFailure: Boolean(cliFork.httpError), ...cliVerified },
  baseRemoveCascade: cascade,
}
const outDir = process.env.CHECKER_SANDBOX_OUT ?? "/tmp/opencode/checker-sandbox"
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, "fork-proof.json"), `${JSON.stringify(summary, null, 2)}\n`)
console.log(JSON.stringify(summary, null, 2))
