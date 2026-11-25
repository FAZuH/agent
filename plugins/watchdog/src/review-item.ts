/**
 * One recorded call as a review item, shared by both judge modes.
 *
 * The action is the exact permission action, and the tool's own arguments ride
 * in the subject the recorder already bounded.
 */

import type { ReviewItem } from "./chain.ts"
import type { SupervisorCall } from "./supervisor-call.ts"

export function reviewItemOf(call: SupervisorCall, index: number): ReviewItem {
  const input = (call.subject as Record<string, unknown> | undefined)?.input
  return {
    id: `n${index + 1}`,
    sessionID: call.sessionID,
    tool: call.action,
    action: call.action,
    resources: call.resources,
    input,
    presentable: call.inputOversized !== true,
    display: { sessionID: call.sessionID, tool: call.action, action: call.action },
    summary: call.text,
  }
}
