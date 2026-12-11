---
name: update-pins
description: Move the pinned versions in install.sh, uninstall.sh, and scripts/update-external-skills forward. Use when the user asks to update, bump, refresh, or check the pinned versions, wants to know what is outdated, says the pins are stale, or asks to run the installer's updates. Checks each remote first and reports the diff before any pin moves.
---

# Update pins

Pins live with the tool that fetches each item. `scripts/update-external-skills`
pins the `skills` CLI. `install.sh` pins REA by npm version, bgrun and papercuts by release
version plus sha256 fingerprint, and ffmpeg-skill by commit. This skill moves a pin to a new upstream version. It
never moves one silently.

## The pins

| Pin | File | Upstream | How to check the remote |
|-----|------|----------|-------------------------|
| `SKILLS_CLI_VERSION` | `scripts/update-external-skills`, `uninstall.sh` | npm `skills` | `npm view skills version` |
| `REA_AGENTS_VERSION` | `install.sh`, `uninstall.sh` | npm `rea-agents` | `npm view rea-agents version` |
| `BGRUN_VERSION` + `BGRUN_SHA256` | `install.sh` | `github.com/FAZuH/bgrun` | `gh api repos/FAZuH/bgrun/releases/latest` |
| `PAPERCUTS_VERSION` + `PAPERCUTS_SHA256` | `install.sh` | `github.com/FAZuH/papercuts` | `gh api repos/FAZuH/papercuts/releases/latest` |
| `FFMPEG_SKILL_REV` | `install.sh` | `github.com/kajisho5/ffmpeg-skill` | `git ls-remote https://github.com/kajisho5/ffmpeg-skill HEAD` |

`SKILLS_CLI_VERSION` sits in the helper and is mirrored in `uninstall.sh`.
`REA_AGENTS_VERSION` is set in **two** files. Move both copies of a mirrored pin
in one edit, or `uninstall.sh` keeps removing with a version that never wrote the
files.

## Not pinned

The vendored skills under `skills/external/` and `skills/bonus/` are refreshed by
`scripts/update-external-skills`, which runs the pinned CLI without a ref flag.
A refresh takes upstream `HEAD`. The committed `skills-lock.json` records what
was vendored. They move only when you refresh and commit, not on install.

The helper names skills explicitly instead of passing `--skill '*'`, so a skill
upstream adds does not enter the vendored set on its own. Adopting a new one is a
four-file edit: the source array in `scripts/update-external-skills`, the README
list, `docs/skills.md`, and the committed lock after a refresh. `uninstall.sh`
`EXTERNAL_SKILLS` is legacy cleanup only. Do not add a new vendored skill there.

## Procedure

1. **Read the current pins** out of `install.sh` and `uninstall.sh`. Do not
   assume they match the table above.

2. **Ask each remote what it has now.** Run the check command from the table
   for every pin, in one batch. Never guess a version, and never take a
   version from a cached `npx` run or an old lockfile.

3. **Report before moving anything.** One row per pin: name, pinned value,
   remote value, and a verdict (`current` or `behind`). Then, for each pin
   that is behind, what actually changed between the two versions — not the
   commit count, the substance:

   ```bash
   git log --oneline <pinned-sha>..<remote-sha>   # git pin
   # release pin: read the new tag's release notes instead
   ```

   For a git pin, also read the upstream changelog or release notes when the
   repo has them. For a release pin, read the new tag's release notes. For
   the npm pin, `npm view skills@<new> dist-tags time` shows
   the publish date and what else rode along.

4. **GATE pin-approval (normal → the user confirms each pin before it moves).**
   Wait for a yes per pin. A bump that only moves CI or docs commits is
   still a bump, and the user may want to skip it — that is their call, not a
   reason to move it silently.

5. **Move the pin** with the edit tool, one value per edit. Keep each pin where
   the table says it lives, and keep the comment above it intact.

6. **Verify the new pin resolves** before reporting success. A pin that does
   not exist upstream fails at install time, not now:

   ```bash
   # git pin (ffmpeg-skill):
   git ls-remote https://github.com/<owner>/<repo> | grep <new-sha>   # or:
   git fetch --depth 1 https://github.com/<owner>/<repo> <new-sha>   # bare SHA fetch
   # release pin (bgrun, papercuts):
   curl -fsSL -o /tmp/<name> https://github.com/FAZuH/<name>/releases/download/v<new-version>/<name>-linux-x64
   sha256sum /tmp/<name>   # fingerprint to pin, once the bump is approved
   chmod +x /tmp/<name> && /tmp/<name> --version
   ```

   A bare SHA that no ref advertises can still be fetched, so a `git ls-remote`
   miss is not proof the pin is bad. Confirm with a fetch into a temp
   directory.

7. **Run the repository checks**: `bash -n install.sh uninstall.sh
   scripts/update-external-skills` and `shellcheck -S warning install.sh
   uninstall.sh scripts/update-external-skills`.

8. **Tell the user when a pin takes effect.** A moved `SKILLS_CLI_VERSION`
   applies on the next `scripts/update-external-skills refresh`. A moved
   `REA_AGENTS_VERSION`, `BGRUN_VERSION`, `PAPERCUTS_VERSION`, or `FFMPEG_SKILL_REV` applies on the next
   `./install.sh` run (`./install.sh -b` for the bonus pins). Never run the
   installer to "apply" an update unless asked. It also promotes the whole
   config.

## Rules

- Report first, move second. A pin that moves without a diff is a bug.
- One upstream, one pin. Never bundle two repos into one commit.
- Never move a pin to satisfy a failing test. Fix the code or report the
  breakage.
- A release pin is a version tag plus a sha256 fingerprint; the
  fingerprint is the part that does not move. Never drop it to make a
  bump easier.
- Keep the `SKILLS_CLI_VERSION` values in `scripts/update-external-skills` and
  `uninstall.sh` identical.
- If a remote is unreachable, say so and leave that pin alone. A stale pin is
  recoverable; a pin that points nowhere is not.
