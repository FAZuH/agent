---
name: issue-create
description: >-
  Create a GitHub issue: duplicate search, the repo's own template, a plain
  title with no Conventional Commit prefix, a short body, and labels from the
  shared status list. Triggers: create, file, or open an issue, make a github
  issue, file this bug.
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
   `gh repo view --json nameWithOwner,url`. Done when you can name the repo the
   issue goes to and why. In a fork, or any doubt, ask.

2. **Duplicates.** `gh issue list --state all --search "<symptom or feature>"`.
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

6. **Create** with `scripts/issue-create` from a `FAZuH/agent` checkout, with
   the body from a file so Markdown never passes through the shell:

   ```sh
   body=$(mktemp -t issue-body-XXXXXX.md)
   # write the draft to "$body"
   test -s "$body" && scripts/issue-create --repo <owner/repo> \
     --title "<title>" --body-file "$body" \
     --label "<type>" --label "<scope>"
   rm "$body"
   ```

   Labels come from the shared status list (`scripts/status-labels list`) and
   from labels the repo has (`gh label list -R <repo>`). The script refuses a
   label the repo lacks, refuses `planned` with `ready-for-agent`, and applies
   `needs-triage` when no status label is given. Triage only when asked. Pass
   `ready-for-agent` only after the maintainer approves in writing, and never
   from a template. When the issue clearly belongs to one scope (a subsystem,
   tool or feature name such as `zubot`), prefer the matching scope label. If
   no matching scope label exists, ask the user with the prompt tool whether to
   create one (propose name, description, color); create it only on approval.
   Link parents and blockers with `--parent` and `--blocked-by` as that tracker
   doc says. `--dry-run` prints the command and creates nothing; the script
   prints the new issue URL.

7. **Report** the number and URL.
