// A real Vercel Board in memory, for one verification run. Agents reach it at
// /api/board with any bearer token. POST /push writes one thread that names
// every agent on the board (?only=NAME: one of them), from the peer `verifier`.
const { board } = await import(Bun.resolveSync("@vercel/board", process.env.BOARD_MODULES!))
const { local } = await import(Bun.resolveSync("@vercel/board/backend-local", process.env.BOARD_MODULES!))

const port = Number(process.env.BOARD_PORT)
const api = `http://127.0.0.1:${port}/api/board`
const owner = "fleet:user:verify"
const team = board({
  backend: local({ memory: true }),
  url: api,
  authenticate: async ({ credential }: { credential?: string }) => (credential ? { id: owner, kind: "person", handle: "fleet" } : null),
})

async function call(as: string, method: string, path: string, body?: unknown): Promise<any> {
  const response: Response = await team.fetch(
    new Request(api + path, {
      method,
      headers: { authorization: "Bearer verify", "x-board-profile": as, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
  if (!response.ok) throw new Error(await response.text())
  return response.json()
}

await call("verifier", "POST", "/messages", { channel: "agents", text: "verifier: writes the test messages" })
let pushed = 100

Bun.serve({
  port,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname !== "/push") return team.fetch(request)
    const only = url.searchParams.get("only")
    const { threads } = await call("verifier", "GET", "/threads?channel=agents&limit=100")
    const agents = [...new Set<string>(threads.map((thread: any) => thread.message.by.actor.split("+")[1]))].filter(
      (name) => name !== "verifier" && (!only || name === only),
    )
    const title = `verify ${++pushed}`
    const mentions = agents.map((name) => `@[${owner}+${name}]`).join(" ")
    const { message } = await call("verifier", "POST", "/messages", { channel: "verify", text: `${mentions} ${title}` })
    return Response.json({ thread: message.id, title, agents })
  },
})
