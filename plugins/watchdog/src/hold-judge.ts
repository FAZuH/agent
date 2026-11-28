/**
 * The blocking stage selector for a held call.
 *
 * A blocking call is held by the native permission prompt. This module decides
 * which judge reviews it before the human does: the direct Parent for a
 * subagent — generated on the parent session so it inherits that session's
 * projected context — or the Supervisor for a root session. They are
 * alternatives, never substitutes: a subagent whose Parent stage is off, and a
 * root session whose Supervisor stage is off, keep the call at the human
 * prompt. Nothing here runs a call or writes an effect; the host applies the
 * verdict through its hold machinery.
 *
 * This module does no host I/O: every read and every model call arrives through
 * `HoldStageDeps`.
 */

import { redact } from "../../../lib/jev/jev.ts"
import { historyUsable, parentPrompt, parseSupervisorReplyRows, userHistory, type ChainHistory, type ReviewItem } from "./chain.ts"
import { userPrompts } from "./context.ts"
import type { SupervisorCall } from "./supervisor-call.ts"
import type { BatchFailureVerdict } from "./supervisor-batch.ts"
import type { SupervisorVerdict } from "./supervisor.ts"
import { reviewItemOf } from "./review-item.ts"
import { withTimeout } from "./deadline.ts"

/** The verdict a held call's review produced, or the stage that keeps it human. */
export type HoldStage =
  | {
      stage: "parent"
      verdict: SupervisorVerdict
      /** The raw label the Parent answered with; empty when the stage failed. */
      raw: string
      /** Redacted, clipped decision note. */
      note: string
      /** Fixed-category failure text; never model text. */
      failure?: string
    }
  | { stage: "supervisor" }
  | { stage: "human"; reason: string }

export interface HoldStageDeps {
  /** The selected judges, read per call so a page toggle takes effect at once. */
  stages: () => { parent: boolean; supervisor: boolean }
  /** The producing session's host-recorded direct parent, or null for a root session. */
  parentOf: (sessionID: string) => Promise<string | null>
  /** The parent's projected context, read only to prove the inherited history is real. */
  parentContext: (parentID: string) => Promise<unknown>
  /** One generation on the parent session; the host supplies its projected context. */
  parentGenerate: (input: { parentID: string; prompt: string; items: ReviewItem[] }) => Promise<string>
  /** Verdict for a failed or malformed Parent answer. `allow` is an operator opt-in. */
  failureVerdict: () => BatchFailureVerdict
  /**
   * One stage ceiling, spent once per stage: the lineage read, the inherited
   * context and the generation share it, and each gets only what is left. A
   * read that never answers fails closed the same way an exception does.
   */
  timeoutMs: () => number
}

/** One redacted line, whitespace collapsed, bounded to `max` characters. */
function oneLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim()
  return one.length > max ? `${one.slice(0, Math.max(0, max - 1))}…` : one
}

/** The failure default as a hold verdict. `interrupt` is a nonblocking-only outcome. */
function failureOf(defaultVerdict: BatchFailureVerdict): SupervisorVerdict {
  if (defaultVerdict === "allow") return "allow"
  if (defaultVerdict === "abort") return "abort"
  return "propagate"
}

export async function resolveHoldStage(
  deps: HoldStageDeps,
  call: SupervisorCall,
  rawContext: unknown,
): Promise<HoldStage> {
  const stages = deps.stages()
  // One deadline for the whole Parent stage: the lineage read, the inherited
  // context and the generation spend the configured budget once between them.
  const deadlineAt = Date.now() + Math.max(1, deps.timeoutMs())
  const within = <T>(work: Promise<T>): Promise<T> => withTimeout(work, Math.max(1, deadlineAt - Date.now()))

  let parentID: string | null = null
  let linked = true
  try {
    // A host read is bounded like the model call: a lineage read that never
    // answers is an unreadable lineage, and that fails closed to the human
    // prompt rather than parking the held call.
    parentID = await within(deps.parentOf(call.sessionID))
  } catch {
    linked = false
  }
  // An unreadable lineage never becomes a root session: that would hand a
  // subagent's call to the Supervisor, which the Parent stage must not receive.
  if (!linked) return { stage: "human", reason: "the host lineage could not be read" }
  if (!parentID) {
    return stages.supervisor
      ? { stage: "supervisor" }
      : { stage: "human", reason: "no review stage is selected for a root session" }
  }
  if (!stages.parent) return { stage: "human", reason: "the parent stage is not selected" }

  const failed = (failure: string): HoldStage => ({
    stage: "parent",
    verdict: failureOf(deps.failureVerdict()),
    raw: "",
    note: "",
    failure,
  })

  // The Parent reads the producing session's exact task and the call; its
  // history is the parent's own inherited context, never a filtered list.
  const prompts = userPrompts(rawContext)
  if (!prompts.complete || !prompts.current) {
    return failed(prompts.complete ? "task history unavailable" : "task history could not be read")
  }
  // ADR 0003 decision 3: a clipped or redaction-altered task is not the task
  // under review, so it never backs a verdict.
  if (prompts.current.truncated) return failed("the current task is clipped")
  if (prompts.current.altered) return failed("the current task was altered by redaction")
  const history: ChainHistory = {
    complete: prompts.complete,
    bounded: prompts.bounded,
    entries: prompts.entries,
    current: prompts.current,
  }

  // The inherited context must be real: an unreadable one is a failure, never
  // an empty history that looks complete.
  let parentHistory: ChainHistory = { complete: false, bounded: false, entries: [], current: null }
  try {
    parentHistory = userHistory(await within(deps.parentContext(parentID)))
  } catch {}
  if (!parentHistory.complete) return failed("the parent context could not be read")
  // A readable but empty context inherits nothing: the Parent would judge
  // against no history at all, so the stage fails closed like the chain.
  if (!historyUsable(parentHistory)) return failed("the parent context is empty")

  const items = [reviewItemOf(call, 0)]
  // The exact arguments could not be recorded inside the bound, so no stage can
  // see the call it is asked to authorize.
  if (items.some((item) => !item.presentable)) {
    return failed("the recorded arguments exceed the bound, so the exact call cannot be reviewed")
  }
  const prompt = parentPrompt(items, history)
  if (!prompt.fits) return failed("the task and the exact action do not fit the parent prompt")

  let reply = ""
  try {
    reply = await within(deps.parentGenerate({ parentID, prompt: prompt.text, items }))
  } catch {}
  if (!reply.trim()) return failed("the parent stage failed or timed out")

  const parsed = parseSupervisorReplyRows(reply, items.map((item) => item.id))
  if (!parsed) return failed("the parent answer was not a complete verdict set")

  const row = parsed.get(items[0].id)
  const raw = String(row?.verdict ?? "")
  // A deny keeps its own meaning: the call stays held and the session is told
  // the reviewer refused it, which a propagate notice does not say.
  const verdict: SupervisorVerdict = raw === "allow" ? "allow" : raw === "abort" ? "abort" : raw === "deny" ? "deny" : "propagate"
  return { stage: "parent", verdict, raw, note: oneLine(String(redact(row?.reason ?? "") ?? ""), 400) }
}
