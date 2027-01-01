# Skills, agents, commands

Markdown items under `skills/`, `.agents/skills/`, `agents/`, and `commands/`
that OpenCode loads.

## Sub-features

- `item-load`: each skill, agent, and command in the checkout is listed.
- `command-run`: a slash command expands into its prompt.

## How to get to it (user POV)

- Pick an agent, type a slash command, or let the model load a skill.

## Driving it with control-agent

```sh
$C launch && $C doctor                       # "loaded" covers agents and skills
D=$(mktemp -d)
$C get /api/agent --dir $D | jq -r '.[].id'
$C get /api/command --dir $D | jq -r '.[].name'
$C get /api/skill --dir $D | jq '.[] | select(.id=="<skill>") | {path, description}'
S=$($C new --no-model --dir "$D")
$C messages $S                              # before the command: no command message
$C command $S fin
$C wait $S
$C messages $S                              # the user message holds the expanded text
$C stop
```

Pass: the items are listed; `/api/skill` shows a `path` under the sandbox
config that resolves into this checkout (`readlink -f <path>`), and the
command's user message holds the expanded command body (frontmatter omitted),
not the raw `commands/<name>.md` file. `/api/command` entries carry only `name`
and `description`.

To prove a model follows a skill or agent, use `new` without `--no-model`,
`prompt`, `wait`, `messages`.

## Gotchas

- `doctor` does not check commands; list them as above.
- A skill folder without `SKILL.md` is not linked.
- A description OpenCode cannot parse shows as a missing item.
- A real model run can edit files. Use `new --dir` with a throwaway directory.
- Project skills load in a worktree from `<repo>/.agents/skills/<name>/SKILL.md`, including uncommitted files; they override global/ancestor `.agents/skills`, while `~/.config/opencode/skills` and project `.opencode/skills` load later and win on duplicate ids (project `.opencode/skills` wins over `.agents/skills`).
- Path guards and worktree checks must reject suffix matches and a worktree
  inside a clone or HOME; test adversarial values.
- Merging agent definitions can leave an absolute rule (never push/label)
  contradicting a lane that allows it; qualify the rule to the PR under review.
- When a PR deletes a subagent, item-load shows it absent and the remaining
  agents and skills load with no error lines.
- Skill-removal PRs: item-load shows removed skills absent, skill graph reports
  0 broken/drift, `docs/skills.md` and `docs/skill-guide.md` match, and the
  tree has no stale references.
- Review-flow doc PRs: grep all agent, skill, instruction, and docs files for
  stale wording; run the skill graph (0 broken), route tests, item-load, doctor
  plugin list, and the instructions test; re-check every file on re-review and
  state any runtime flow you did not verify.
- Skill docs with `@` tokens: the skill graph parses `@word` outside code spans
  as a reference; a bare `@name` fails Skill Graph CI. Reproduce with the CI
  graph command, then re-run locally after rewording and separate unrelated CI
  flakes from PR defects.
- A routing exception needs the same carve-out in every agent definition,
  playbook, and absolute rule; a colon session label is not a Board name.
- When a directory is removed, check subagents whose output location was that
  directory; redirect the write path instead of only deleting the line.
- The throwaway `--dir` links only `skills/*/*`, `agents/*/*.md`, and
  `commands/*.md`, so `.agents/skills/` project skills do not appear in
  `/api/skill` there; item-load covers only the linked set.
- A direct-to-main rule change needs the closeout wording updated together in
  the ship skill, the pr-watchmerge skill, the global instruction, the agent
  defs, the issue-lifecycle skill, and the playbooks; a missing spot leaves
  the flow ending at the push.
- `gh-agent` wording in agents, skills, instructions, and docs must match the
  command surface and transition table in `scripts/gh-agent`; a stale `gh
  issue`/`gh pr`/`gh label` write example is a docs bug.
