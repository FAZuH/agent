---
name: issue-create
description: >-
  Create a GitHub issue: duplicate search, the repo's own template, a plain
  title with no Conventional Commit prefix, a short body, explicit `--state`,
  and non-status labels. Triggers: create, file, or open an issue, make a
  github issue, file this bug.
license: MIT
metadata:
  author: FAZuH
  version: "1.0.0"
  category: git-workflow
---

# Issue create

## Steps

1. **Target.** Read the repo's issue-tracker doc when it has one
   (`docs/agents/issue-tracker.md`), and confirm the target with
   `gh-agent repo view --json`. Done when you can name the repo the issue goes
   to and why. In a fork, or any doubt, ask.

2. **Duplicates.** `gh-agent issue list --state all --search "<symptom or feature>"`.
   A match gets a comment with your new facts instead of a new issue. Done when
   every plausible hit is ruled out or chosen.

3. **Template.** Use the repo's `.github/ISSUE_TEMPLATE/` when it has one: keep
   its headings. Otherwise use [reference/issue-template.md](reference/issue-template.md).

4. **Draft** with @short-simple.

   - **Title**: a plain sentence naming the problem or the wanted result, such as
     `Reply mail can arrive without waking the session`. No `type(scope):`
     prefix: that format is for commits and PR titles, and this rule wins over
     older issue titles in the repo.
   - **One issue, one problem.** Independent problems get their own issues.
   - **Facts first**: what was observed, then what is only suspected, marked as
     such. Include the exact error text and the command that shows it.
   - **Done when**: checkable bullets a later PR can be held to.

5. **Gate.** Load @report-hygiene and pass its check on title and body.

6. **Create** with `gh-agent issue create`, with the body from a file so
   Markdown never passes through the shell:

   ```sh
   body=$(mktemp -t issue-body-XXXXXX.md)
   # write the draft to "$body"
   test -s "$body" && gh-agent --repo <owner/repo> issue create \
     --title "<title>" --body-file "$body" \
     --state "needs-triage" --label "<type>" --label "<scope>"
   rm "$body"
   ```

   Pass exactly one status with `--state`; there is no default, and a call
   without a status fails. `--state in-progress` is refused: it comes only from
   `gh-agent issue claim`. Use `--state needs-triage` when nobody has judged the
   issue yet, and triage only when asked. Pass `--state ready-for-agent` only
   after the maintainer approves in writing, and never from a template.
   `--label` carries non-status labels such as type and scope, from labels the
   repo has (`gh-agent api get "repos/<repo>/labels" --paginate --jq '.[].name'`).
   The wrapper refuses a status label in `--label`, refuses a label the repo
   lacks, and refuses `--state in-progress` or an empty title or body. When the
   issue clearly belongs to one scope (a subsystem, tool or feature name such
   as `zubot`), prefer the matching scope label. If no matching scope label
   exists, ask the user with the prompt tool whether to create one (propose
   name, description, color); create it only on approval. Link parents and
   blockers with `--parent`, `--blocked-by`, and `--blocking` as that tracker
   doc says. `--dry-run` reads and plans, creates nothing, and prints the
   planned action; the command prints the new issue number and URL. The
   `scripts/issue-create` compatibility alias remains during migration; prefer
   `gh-agent`.

7. **Report** the number and URL.
