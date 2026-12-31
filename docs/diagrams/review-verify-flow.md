# Review and verify flow

On every stack, a PR review is a Board task in channel `projects/<repo>/prs`, one per commit,
assigned (`for`) to the repo's review session on `repo-reviewer`. The review
session wakes on the assignment and never follows `projects/<repo>/prs` or the
`projects/<repo>/` prefix; if the repo
has no review session, the Board wakes the repo's owning stack chief, who creates
the repo's reviewer worktree with `reviewer-home` and creates one there.
Auto-created tasks carry `about=pr=<owner>/<repo>#<n>` and `key=<full head>`;
a hand-made task (GitHub sync off, created by the PR lead only after a wait)
carries `review.repo`, `review.pr`, `review.head` and text
`Review <owner>/<repo>#<n> at <short sha>` plus the PR URL, never `about`/`key`.
The review session runs in the repo's reviewer worktree (`<repo>-wt/reviewer-home`),
prepares it before each round (fetch, `git switch --detach` to the latest
default branch, update submodules), and reads `.scratch/review/notes.md`,
`review.md`, and `verify.md`, which root `opencode.jsonc` loads as instructions
in the worktree, after compaction, and in its `review` subagent. It gives each
PR a fresh `review` subagent and reuses that session for later rounds of the
same PR (a new one only for a new PR, an unusable recorded one, or work it
wrote). The reviewer returns one verdict; the review session always posts it as
ZuBot Jr. An author never spawns a reviewer. If the repo's review session is
down, its PRs wait.

Flow diagram: [review-verify-flow.mmd](review-verify-flow.mmd) ([PNG](review-verify-flow.png))
