# ADR 0005: Nonblocking verdicts and host-ask routing

- Status: accepted (2026-11-24)
- Amended by [ADR 0006](0006-unified-judge-mode-and-judge-flags.md)
- Scope: Watchdog nonblocking judging and host-ask routing
- Amends: [ADR 0003: Watchdog review chain, bounded speculation, and operation-scoped recovery](0003-watchdog-review-chain-and-recovery.md), [ADR 0004: Chain activation as persisted state, and ask routing as a setting](0004-ask-routing-and-activation.md)

## Context

The amended clauses are ADR 0003 decisions 1 (verdict set and terminal
outcomes), 4 (fail-closed malformed answers), 5 (timing), 6 (deny containment),
7 (abort ban) and 9 (redacted notice and informational parent notice), and ADR
0004 decision 3 (ask routing). ADR 0003 decision 5 defines blocking and bounded
nonblocking timing. Its nonblocking model maps every answer except `allow` to
`abort`. That collapse caused a stale tool-ban incident: a verdict that only
needed escalation placed a durable ban. ADR 0004 decision 3 makes `askMode` the
only ask router and states that a host ask always ends at the Human card and
that the card is the only authorization path for it.

Nonblocking review has a constraint that blocking review does not. The call
already ran under host permissions when the judge answers, so a verdict cannot
undo its effects. The available responses are to let the call stand, escalate
it, stop the session without containment, or contain the session with a durable
ban. Blocking review keeps the call held, so its `deny` is a pre-execution
refusal, not a session stop.

## Decision

Role definitions: [glossary](../../GLOSSARY.md#language).

1. Nonblocking review has four verdicts: `allow`, `propagate`, `interrupt`,
   `abort`. Only `allow` lets the batch stand with no intervention. The mapping
   of every non-`allow` answer to `abort` is removed. `interrupt` is a new
   terminal effect; only `propagate` advances a verdict to the next stage.

2. `propagate` escalates one level up the chain: Jev, then Parent for subagents
   or Supervisor for root sessions, then Human. It does not mean "ask a human"
   directly. In blocking review the call stays held and the next judge sees the
   same call. In nonblocking review the call already ran: the hold lands on the
   next tool call, and the next judge still judges the original call.

3. `interrupt` stops the session only. It places no ban records, does not abort
   the subtree, and sends no resume. `abort` keeps the durable nonexpiring
   subtree ban and tool ban from ADR 0003 decision 7, with the release fix: a
   release clears the tool ban that the release placed.

4. Blocking review keeps `allow | propagate | deny | abort`. Blocking `deny`
   holds the call and sends a notice; the call does not run. `deny` and
   `interrupt` are distinct operations and both survive.

5. A malformed, failed, or uncertain judge answer defaults to `propagate`. The
   `judgeFailureVerdict` config selects the default from
   `propagate | allow | abort`; its default is `propagate`. This makes ADR 0003
   decision 4's fail-closed handling configurable. The `allow` value is an
   explicit operator opt-in that weakens fail-closed.

6. Host `ask` routing has a `judgeAsk` boolean config, default `true`. On,
   watchdog owns the ask through the chain and `askMode` still applies. Off,
   the native host prompt owns the ask, no card is used, and `askMode` is
   ignored; `judgeAsk: false` takes precedence. This changes ADR 0004 decision 3:
   the Human card is no longer the only authorization path for a host ask. A
   host `deny` never reaches a judge; a host `allow` enters the timing branch.

7. A host ask raised after admission wins over a later judge verdict.
   "Admission" means watchdog accepted the call into nonblocking review: the
   call is queued for later judging and proceeds under host permissions. The
   permission `evaluate` hook marks the recorded call when it receives
   `effect === "ask"`; at judge settle the marker converts the verdict to
   `propagate` up to Human instead of `interrupt` or `abort`. OpenCode 2.4.0
   exposes no permission rule query (`index.ts:1959-1965`), so a re-read cannot
   detect an ask. `reconcileHostAsk` cannot be reused because it matches only
   calls the chain released.

8. The nonblocking deferred hold is per session, durable across restart, and
   gated by `watchdog.on`. A decision is the next judge's settled verdict on the
   original call. `allow` clears the hold; `propagate` keeps it and escalates;
   `interrupt` and `abort` clear it by stopping the session. A failed or
   malformed answer follows `judgeFailureVerdict` and resolves by the same
   terminal rules: any terminal value clears the hold, `propagate` keeps it.
   No decision keeps the session held rather than allowing the call. While
   `watchdog.on` is off, no stored ban or deferred hold may refuse a call. The
   off switch never deletes stored state; switching on resumes from identical
   state.

9. For nonblocking `interrupt` and `abort`, both the affected session and its
   parent receive a notice carrying the judge's redacted reason. This amends ADR
   0003 decision 9: the informational parent notice carries the judge's reason,
   not only operation facts. Reason text stays redacted: no prompts, arguments,
   secrets, or call text.

## Consequences

- Escalation no longer places a durable ban, so a mislabeled verdict cannot
  strand a tool.
- `interrupt` and `abort` are separate effects: only `abort` contains the
  session tree.
- A deferred hold survives restart and blocks the next tool call until the
  original call is decided; a session with no decision stays held.
- Default `judgeAsk: true` preserves current routing. Turning it off returns
  ask authority to the host.
- A late host ask outranks a judge verdict, so a judge `interrupt` or `abort`
  can be reduced to `propagate` up to Human.
- Nonblocking `interrupt` and `abort` notices carry the judge's redacted reason
  to the session and its parent.
- This ADR records a design decision. It does not certify that any code
  implements it.
- ADR 0003 and ADR 0004 stay as history. Their superseded contracts do not
  govern the new behavior.
