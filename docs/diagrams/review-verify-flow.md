# Review and verify flow

On every stack, a PR review is a Board task in channel `review`, one per commit,
assigned (`for`) to the repo's review session on `repo-reviewer`. The review
session wakes on the assignment and never follows channel `review`; if the repo
has no review session, the Board wakes the repo's owning stack chief, who creates
one. Auto-created tasks carry `about=pr=<owner>/<repo>#<n>` and `key=<full head>`;
a hand-made task (GitHub sync off, created by the PR lead only after a wait)
carries `review.repo`, `review.pr`, `review.head` and text
`Review <owner>/<repo>#<n> at <short sha>` plus the PR URL, never `about`/`key`.
The review session gives each PR a fresh `review` subagent and reuses that
session for later rounds of the same PR (a new one only for a new PR, an
unusable recorded one, or work it wrote). The reviewer returns one verdict; the
review session always posts it as ZuBot Jr. An author never spawns a reviewer.
If the repo's review session is down, its PRs wait.

Flow diagram: [review-verify-flow.mmd](review-verify-flow.mmd) ([PNG](review-verify-flow.png))
