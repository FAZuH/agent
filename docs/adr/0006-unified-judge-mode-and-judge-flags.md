# ADR 0006: Unified judge mode and independent judge flags

- Status: proposed (2026-11-25)
- Scope: Watchdog judge configuration, context, and migration
- Amends: [ADR 0003: Watchdog review chain, bounded speculation, and operation-scoped recovery](0003-watchdog-review-chain-and-recovery.md), [ADR 0005: Nonblocking verdicts and host-ask routing](0005-nonblocking-verdicts-and-ask-routing.md)

Role definitions: [glossary](../../GLOSSARY.md#language).

## Context

ADR 0003 defines the review chain and its node controls. ADR 0005 defines the
four nonblocking verdicts. Two configuration surfaces remained. `watchdog.nodes`
and the chain switch armed the chain. `features.hook_supervisor` armed the
batched supervisor. `config.hook_supervisor` also carried `standalone`,
`nonBlocking`, `root`, `maxRounds` and `maxEvidence`. Both hooks registered on
every setup, so enabling both could judge one call twice. The batched path read
project files, search results and Git history before judging. ADR 0003 decision
3 already forbids that evidence. The staged chain pipeline could hold a call
even when the operator selected nonblocking timing.

## Decision

1. One `judgeMode` replaces `standalone` and `nonBlocking`. Its values are
   `blocking` and `nonblocking`. The value sets the timing for every judge. A
   nonblocking call runs under host permissions and is judged afterwards. The
   staged chain pipeline only ever holds a call, so it is selected only in
   blocking mode. The batched engine is the only nonblocking engine. A
   nonblocking call never falls back to a held call.

2. Three independent flags replace the node list and the supervisor enablement:
   `judgeJev`, `judgeParent` and `judgeSupervisor`. Human is the inherent
   terminal stage and has no flag. A fresh scope has all three off. One engine
   owns each call. `judgeEngine()` reads the route on every call and selects the
   chain, the batched engine, or neither.

3. The nonblocking batch and the staged chain use this order: Jev, then Parent
   for a subagent or Supervisor for a root session, then Human. The blocking
   hold path uses Parent or Supervisor, then Human. Parent and Supervisor are
   alternatives. An unreadable lineage, or a subagent with the Parent flag off,
   advances to Human. It never advances to Supervisor.

4. Jev and Supervisor receive the selected genuine user prompts and the exact
   recorded call: its action, resources and bounded text. The Parent generation
   runs on the parent session and inherits that session's projected context. No
   stage reads project files, Git history, or search results. A clipped or
   redaction-altered task, an unreadable or empty parent context, or arguments
   that cannot be presented fails closed through `judgeFailureVerdict`. Its
   default is `propagate`. The `allow` value is an explicit operator opt-in that
   weakens fail-closed.

5. Automatic evidence collection is removed. The evidence broker and its tests
   are deleted. `root`, `maxRounds` and `maxEvidence` are no longer settings.
   The reviewer reads the selected context and the exact action once. The review
   runs one round. `maxRounds` stays as a library parameter, not a setting.

6. Migration is fill-on-read on the state file. `config.hook_supervisor.nonBlocking`
   becomes `judgeMode: nonblocking`. The old `watchdog.timing` field is a
   fallback. A stated judge flag always wins. An absent flag comes from the node
   list only when the chain ran, and from `features.hook_supervisor` for
   Supervisor. A node listed in a switched-off chain arms no judge. `standalone`,
   `root`, `maxRounds` and `maxEvidence` have no mapping and are ignored.
   Environment overrides keep precedence. `WATCHDOG_CHAIN_JUDGE_MODE` and
   `WATCHDOG_CHAIN_JUDGE_JEV`, `WATCHDOG_CHAIN_JUDGE_PARENT` and
   `WATCHDOG_CHAIN_JUDGE_SUPERVISOR` are the new names. `WATCHDOG_CHAIN_TIMING`
   and `WATCHDOG_CHAIN_NODES` remain as fallbacks.

7. Host-ask routing does not change here. ADR 0005 decision 6 still applies.
   With `judgeAsk` off, the native host prompt owns the ask. A host deny never
   reaches a judge.

8. Safety posture. With `watchdog.on` off, stored bans and deferred holds
   enforce nothing. Their records stay on disk and resume unchanged when the
   switch is on. A failed or unreadable stage never authorizes a call. A
   nonblocking `propagate` places a deferred hold on the next call and judges
   the original call again.

## Consequences

- One settings surface selects timing and stages. Two engines can no longer
  judge one call.
- Nonblocking review is served only by the batched engine. A held call is never
  presented as nonblocking review.
- The reviewer sees the exact action and selected prompts, not an evidence
  bundle.
- Settings with no mapping are ignored. An operator who relied on `standalone`
  or evidence tuning must select the judge flags again.
- This ADR records a design. It does not claim live or end-to-end verification.
