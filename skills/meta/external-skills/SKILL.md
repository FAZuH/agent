---
name: external-skills
description: >-
  Manage upstream-owned (External and Bonus) skills vendored under
  skills/external and skills/bonus with the pinned skills CLI helper.
  Triggers: third-party skill, refresh external skills, a GitHub skill repo.
---

# External Skills

Upstream-owned skills are vendored in `skills/external/` and `skills/bonus/`.
Each category has a committed `skills-lock.json`. `sync.sh` deploys the vendored
copies, so install fetches nothing. Never hand-edit a vendored copy. Refresh from
the owner, then commit the skill files and lock.

## Rule 0: use the pinned CLI

`scripts/update-external-skills` pins the `skills` CLI in `SKILLS_CLI_VERSION`.
Use that helper and its pinned version. Do not invoke a different CLI version.
Before any manual CLI use, run `npx skills --help` and use what it reports.
Known-good forms (long = short): `--global` = `-g`, `--agent` = `-a`,
`--skill` = `-s`, `--yes` = `-y`.

## Refresh and check

```bash
scripts/update-external-skills refresh [external|bonus|all]
scripts/update-external-skills check
```

`refresh` runs `npx skills add <source> --skill <list> --copy -y` inside the
category dir, moves `.agents/skills/<name>` up one level, keeps the npx-written
`skills-lock.json`, and deletes `.agents/`. `check` verifies every skill dir and
lock entry. Sources and names are explicit in the helper. There are no wildcards.
A refresh takes upstream `HEAD` and records what it vendored in the lock.

## Add or remove a skill

To add one, add its name to the matching source array in
`scripts/update-external-skills`, run `refresh <category>`, and commit the new
skill dir and lock. A bonus skill is gated automatically by the `bonus` tag on
`skills/bonus/*`.

To drop one, remove it from the source array and the README and `docs/skills.md`
lists, run `refresh <category>`, then delete its stale `skills-lock.json` entry
and skill dir. `check` reports `[EXTRA]` until both are gone. The default install
deploys `skills/external/`. `install.sh -b` adds `skills/bonus/`.
`uninstall.sh --external-skills` removes only legacy global copies that an older
installer wrote, not the vendored files.

## Hard rules

- **Never hand-edit a vendored skill.** Refresh it, or propose the change
  upstream.
- **Never `install -g --all` on a multi-agent box.** `--all` copies symlink farms
  into EVERY detected agent dir. Scope manual CLI calls with `--agent opencode`.
- **Config roots shadow global copies.** If @skill-doctor flags a `collision`
  between `~/.config/opencode/skills/<name>` and `~/.agents/skills/<name>`, the
  config copy wins and the npx copy is dead weight. Remove the shadowed copy.
- Deploy does not restart OpenCode. A new instruction link enters the running
  server's glob snapshot only after the config changes next.

## Fallback: CLI rejects the repo (`No valid skills found`)

The CLI strictly parses `SKILL.md` frontmatter. An upstream `description:` with
unquoted colons (`requests: cut, trim, ...`) is invalid YAML, so the install
reports `Skipped .../SKILL.md - YAML parse error` and installs nothing. Exit
code stays 0, so check the output, not the code. Clone the repo and copy the
skill into the category dir by hand:

```bash
git clone --depth 1 https://github.com/<owner>/<repo> /tmp/opencode/<repo>
mkdir -p skills/external/<skill>
cp /tmp/opencode/<repo>/SKILL.md skills/external/<skill>/
cp -r /tmp/opencode/<repo>/scripts /tmp/opencode/<repo>/references skills/external/<skill>/
```

A hand copy is invisible to `npx skills list` and to the helper's `check`, and no
lock entry describes it. Once upstream quotes the description, refresh through
the helper to bring it under management. OpenCode serves the skill's `content`
but drops an unparseable `description`, so it may not auto-trigger on mention
until upstream fixes the frontmatter. Invoke it by name meanwhile.
