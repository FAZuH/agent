# Agents

Agent definitions live in `agents/<category>/<name>.md` and install flat as
`agents/<name>.md`. IDs are path-derived, so the flat install keeps the names
the orchestrator and the subagent tool reference. ⭐ marks the agents the
orchestrator routes work to.

## Primary

- ⭐ **[router](../agents/primary/router.md)**: routes a prompt with no named project to the project and session that should own it, then dispatches an orchestrator.
- ⭐ **[orchestrator](../agents/primary/orchestrator.md)**: routes work to the subagents below.
- ⭐ **[repo-reviewer](../agents/primary/repo-reviewer.md)**: per-repo PR reviewer session on Agent Board, one session per repo in its reviewer worktree (`reviewer-home`), created by the repo's owning stack chief. Wakes on review tasks the Board assigns to it and never follows `projects/<repo>/prs` or the `projects/<repo>/` prefix; prepares the worktree before each review (fetch, detach to the latest default branch, update submodules), reads the verify feature map from the default branch as review memory, gives each PR a fresh `review` subagent and reuses it for later rounds of that PR (session id kept by hand in `.scratch/review/notes.md`; a new one only for a new PR, an unusable recorded one, or work it wrote), posts the single combined verdict as ZuBot Jr, and records lessons in the feature map. Maintains the map through small batched PRs in temporary `/tmp/opencode` worktrees, opened with `gh` as FAZuH, each reviewed by a fresh `review` subagent, posted as ZuBot Jr, and merged with `pr-land`; no direct pushes, no lock tool. PR leads never spawn reviewers or post verdicts; an auto-created review task carries `about=pr=<owner>/<repo>#<n>` and `key=<full head>`, and a hand-made one (GitHub sync off) carries `review.repo`, `review.pr`, `review.head` labels and `Review <owner>/<repo>#<n> at <short sha>` plus the PR URL; the Board assigns it to the repo's review session. Never writes non-map repo code.
- ⭐ **[chief](../agents/primary/chief.md)**: coordinates several projects from its own workspace: hands tasks to the sessions that own them, or to a subagent for a one-off, and keeps backlog, roster and memory.

## Build

- ⭐ **[implement](../agents/build/implement.md)**: implementation, tests for its own changes, and dev servers. Never finishes or commits. Verification-only checks go to `review`.

## Review

- ⭐ **[review](../agents/review/review.md)**: combined reviewer and verifier. Standards/Spec review with the method inline, done on both axes by the reviewer itself, plus PR-head verification and verification-only checks. Reads the diff/code first, returns one verdict: stops with `REQUEST_CHANGES` on a must-fix with verification not run; otherwise reads `.scratch/review/verify.md` and runs the repo's `.opencode/skills/verify-<app>` tool from the default branch on the PR head, touched features only, returning PASS/FAIL/BLOCKED with evidence or `NOT VERIFIED` when no tool exists. Reads the verify feature map from the default branch as review memory (no optmem), returns lessons and feature-map mismatches that the repo's review session records, and fixes verify-tool gaps on its own verify-* branch/PR. Returns findings and the single combined verdict to the repo's review session, which posts it as ZuBot Jr; never posts a verdict, never edits the PR under review, pushes its branch, or merges.
- **[malware-check](../agents/review/malware-check.md)**: scans repositories for malware and malicious code patterns.
- **[pii-check](../agents/review/pii-check.md)**: scans repositories for PII, leaked secrets, and provenance leaks.
- **[advisor](../agents/review/advisor.md)**: strong-model design advisor for direction, ideas, and UI prototypes. Direction, not a plan; never edits repo files. Its model comes from the `advisor` entry in live `opencode.json`, not from frontmatter.
- **[critique](../agents/review/critique.md)**: fresh-context critic that applies a brief's checklist to an artifact. Findings only, no fixes; no model override, so it inherits the session model.

## Review memory

A repo's review memory is its verify skill's feature map:
`.opencode/skills/verify-<app>/features/`, one file per user-facing feature (see
the feature-map README in each verify skill). `review` reads the feature map
from the default branch (`main`, else `origin/main`), never the PR head, so a PR
cannot change what judges it; there is no optmem review memory.

Lessons from a review go to the affected feature's `Gotchas` section: append,
no cap. The rest of the map is corrected when features change. The reviewer
returns lessons and feature-map mismatches that the repo's review session
records. The repo's review session maintains the map through small batched PRs,
opened with `gh` as FAZuH, each
reviewed by a fresh `review` subagent that did not write the map, with the
single verdict posted as ZuBot Jr and merged with `pr-land`; no direct pushes,
no lock tool. Notes are written in the author's own words, never copied from a
PR, issue, or review comment; no secrets, machine paths, or private names. Skip
when nothing is reusable.

## Research

- ⭐ **[research-discovery](../agents/research/research-discovery.md)**: maps repository code to file:line pointers, or writes one cited findings file.
- **[research-synthesis](../agents/research/research-synthesis.md)**: searches several web sources and returns a cited brief in chat.

## Document

- ⭐ **[document](../agents/document/document.md)**: writes ADRs, glossaries, runbooks, README sections, and changelogs. Never touches source code.

See [skills](skills.md) for the skills these agents load.
