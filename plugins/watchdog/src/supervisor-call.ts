/** The call under supervision, structurally satisfied by `index.ts`'s CallInfo. */
export interface SupervisorCall {
  sessionID: string
  action: string
  resources: string[]
  subject: Record<string, unknown>
  text: string
  /** Question-card hold token when the call is gated by a card, not a native prompt. */
  cardToken?: string
  /**
   * The tool's own arguments were larger than the recorded bound, so the exact
   * call cannot be shown to a judge. Stages fail closed instead of guessing.
   */
  inputOversized?: boolean
}
