// Fake Agent Mail MCP server. POST /push sends one new mail to every identity.
let identities = 0
let cursor = 100
const events = new Map<string, Array<Record<string, unknown>>>()

Bun.serve({
  port: Number(process.env.FAKE_MAIL_PORT),
  hostname: "127.0.0.1",
  async fetch(req) {
    if (new URL(req.url).pathname === "/push") {
      // ?only=Name delivers to one identity, so a watched inbox's mail can be
      // told apart from the session's own.
      const only = new URL(req.url).searchParams.get("only")
      cursor += 1
      // An identity can hold mail with no live session (an orphaned name).
      if (only && !events.has(only)) events.set(only, [])
      const targets = only ? [events.get(only)] : [...events.values()]
      for (const list of targets as Array<Array<Record<string, unknown>>>)
        list.push({ cursor, message_id: `m${cursor}`, kind: "message", subject: `verify ${cursor}`, from: "Fake" })
      return Response.json({ cursor, subject: `verify ${cursor}`, identities: [...events.keys()] })
    }
    const body = (await req.json()) as { id?: number; method: string; params?: any }
    const reply = (result: unknown) =>
      Response.json({ jsonrpc: "2.0", id: body.id, result }, { headers: { "mcp-session-id": "verify" } })
    if (body.method !== "tools/call") return reply({})
    const { name, arguments: args } = body.params
    const text = (value: unknown) => reply({ content: [{ type: "text", text: JSON.stringify(value) }] })
    if (name === "create_agent_identity") {
      const agent = `Fake${++identities}`
      events.set(agent, [])
      return text({ name: agent })
    }
    if (name === "fetch_inbox_events") {
      const list = events.get(args.agent_name) ?? []
      const fresh = args.position_now ? [] : list.filter((event) => (event.cursor as number) > (args.after ?? 0))
      const next = fresh.at(-1)?.cursor ?? (args.position_now ? cursor : args.after)
      return text({ events: fresh, next_cursor: next, tail_cursor: cursor })
    }
    return text({})
  },
})
