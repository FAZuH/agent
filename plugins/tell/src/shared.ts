/**
 * The rules of the tell plugin, with no host and no network in sight.
 *
 * The command is `/tell <session id> <message>`: the message goes to a
 * subagent of the session that asked, never to an unrelated session. The
 * server half (./index.ts) parses what was typed and sends it.
 *
 * The delivery mode comes from the text: a `--queue` or `--steer` flag says
 * it outright, and the same flag can be typed by hand on any host. The mode
 * the host hands over is only the fallback for a line with no flag.
 */

/** The slash name. One owner: the server plugin registers it. */
export const COMMAND = "tell"

export type Delivery = "steer" | "queue"

export interface Parsed {
  /** The session the message goes to. */
  target: string
  /** The message text. */
  message: string
  /** The delivery the text asked for, when it said. */
  delivery?: Delivery
  /** Set when the text is not a usable command. */
  error?: string
}

const FLAG = /^--(queue|steer)\b\s*/

/** Split the text after the slash name into a target, a message, and a mode. */
export function parseTarget(text: string): Parsed {
  let rest = String(text ?? "").trim()
  let delivery: Delivery | undefined
  const flag = FLAG.exec(rest)
  if (flag) {
    delivery = flag[1] as Delivery
    rest = rest.slice(flag[0].length)
  }
  const cut = rest.search(/\s/)
  const target = cut === -1 ? rest : rest.slice(0, cut)
  const message = cut === -1 ? "" : rest.slice(cut + 1).trim()
  if (!target || !message) {
    return { target, message, delivery, error: `Usage: /${COMMAND} <session id> <message>` }
  }
  return { target, message, delivery }
}

/** The parent of a session id, or nothing when the session is gone. */
export type ParentOf = (id: string) => string | undefined | Promise<string | undefined>

/** The walk up the tree stops here, so a cycle cannot loop forever. */
const MAX_HOPS = 32

/**
 * True when the target sits under the ancestor: a child, a grandchild, or
 * deeper. The lookup gives the parent of a session id, and a missing parent
 * ends the walk.
 */
export async function isDescendant(parentOf: ParentOf, ancestorID: string, targetID: string): Promise<boolean> {
  let id: string | undefined = targetID
  for (let hops = 0; hops < MAX_HOPS && id; hops++) {
    if (id === ancestorID) return true
    id = await parentOf(id)
  }
  return false
}
