# Skills, agents, commands

Markdown items under `skills/`, `agents/`, and `commands/` that OpenCode loads.

## Sub-features

- `item-load`: each skill, agent, and command in the checkout is listed.
- `command-run`: a slash command expands into its prompt.

## How to get to it (user POV)

- Pick an agent, type a slash command, or let the model load a skill.

## Driving it with control-agent

```sh
$C launch && $C doctor                       # "loaded" covers agents and skills
D=$(mktemp -d)
$C get /api/command --dir $D | jq -r '.[].name'
$C get /api/skill --dir $D | jq '.[] | select(.id=="<skill>") | {path, description}'
S=$($C new --no-model)
$C messages $S                              # before the command: no command message
$C command $S fin
$C wait $S
$C messages $S                              # the user message holds the expanded text
$C stop
```

Pass: the item is listed; `/api/skill` shows a `path` from this checkout
(`/api/command` entries carry only `name` and `description`), and the
command's user message holds the text of `commands/<name>.md`.

To prove a model follows a skill or agent, use `new` without `--no-model`,
`prompt`, `wait`, `messages`.

## Gotchas

- `doctor` does not check commands; list them as above.
- A skill folder without `SKILL.md` is not linked.
- A description OpenCode cannot parse shows as a missing item.
- A real model run can edit files. Use `new --dir` with a throwaway directory.
