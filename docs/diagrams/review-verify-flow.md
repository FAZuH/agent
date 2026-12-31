# Review and verify flow

On every stack, `zubot-jr` claims the Board review task in channel `review`,
gives each PR a fresh `review` subagent, and reuses that session for later
rounds of the same PR (a new one only for a new PR, an unusable recorded one, or
work it wrote). The reviewer returns one verdict; `zubot-jr` always posts it as
ZuBot Jr. Look for the Board's auto-created review task and wait briefly; only
if none appears, the author creates one unowned in channel `review` (do not set
`for`) with the repo, PR URL, and full head commit, then waits; `zubot-jr`
follows and claims channel `review`; an author never spawns a reviewer.

Flow diagram: [review-verify-flow.mmd](review-verify-flow.mmd) ([PNG](review-verify-flow.png))
