/**
 * One judge route for one process.
 *
 * The two engines had separate activation: `watchdog.chain` plus its gate file
 * armed the staged chain, and `features.hook_supervisor` armed the batched
 * supervisor. Both hooks register unconditionally, so turning both on could
 * judge one call twice. This module is the single decision both hooks consult.
 *
 * Nonblocking is honoured only by the batched engine, the one implementation
 * that actually lets a call run and judges it afterwards. The chain's staged
 * pipeline is gated to holding, so selecting nonblocking must never fall back
 * to it: a held call is not real nonblocking.
 *
 * The batched engine runs the same stages the chain does — Jev, then Parent or
 * Supervisor, then Human. Nonblocking arms it on any selected stage; blocking
 * arms it on the Parent stage (subagent) or a configured Supervisor stage
 * (root), because those are the hold path's two reviews. In nonblocking a
 * selected stage with no configured model still arms it, so the stage fails
 * closed instead of being silently skipped.
 */

export type JudgeEngine = "chain" | "batch" | "none"

export interface JudgeRouteInput {
  /** The one judge timing from `judgeMode`. */
  mode: "blocking" | "nonblocking"
  judgeJev: boolean
  judgeParent: boolean
  judgeSupervisor: boolean
  /** The chain switch is on and its capability gate passed. */
  chainPassed: boolean
  /** A supervisor model is configured for the batched engine. */
  supervisorConfigured: boolean
}

/**
 * The engine that owns judging right now, if any.
 *
 * The chain is selected on its switch and gate alone: Human is its inherent
 * terminal stage, so a chain with no review stage selected still terminates a
 * host ask at the human card. The three flags narrow which review stages run
 * inside it, not whether it runs at all.
 */
export function judgeEngine(input: JudgeRouteInput): JudgeEngine {
  if (input.mode === "nonblocking") {
    // The batch engine is the only one that runs a call before judging it, and
    // it now stages every selected judge itself. Any selection arms it.
    return input.judgeJev || input.judgeParent || input.judgeSupervisor ? "batch" : "none"
  }
  if (input.chainPassed) return "chain"
  // The blocking hold path runs the Parent stage for a subagent and the
  // Supervisor stage for a root session, so either selection arms it. Jev alone
  // needs no host: it scores on the Jev-first path without one.
  return input.judgeParent || (input.judgeSupervisor && input.supervisorConfigured) ? "batch" : "none"
}
