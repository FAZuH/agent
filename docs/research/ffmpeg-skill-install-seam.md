# ffmpeg-skill install seam

## Scope

Whether the pinned manual install of `kajisho5/ffmpeg-skill` in `install.sh` can move into `skills/bonus/` through a helper under `scripts/`, and what `npx skills add` does with that repository. Source repository: <https://github.com/kajisho5/ffmpeg-skill>. CLI: `skills@1.7.0`. Manual pin: `df5d2736b171473742b86789e5179bdfb0976373` (`install.sh:26`).

## Finding 1: the CLI does not reject this repository

In this investigation the CLI found the skill. A shallow clone at the pinned commit has root `SKILL.md` with valid `name` and `description` frontmatter (`SKILL.md:1-3` in a checkout of `df5d2736`). The current default branch has the same valid frontmatter at the root path plus a generated copy in `skills/ffmpeg-skill/SKILL.md` (<https://github.com/kajisho5/ffmpeg-skill/tree/main/skills/ffmpeg-skill>). The CLI parses a root `SKILL.md` first, so either shape is discoverable (`skills@1.7.0` bundled `dist/cli.mjs:1300-1350`, functions `discoverSkills` and `parseSkillMd`).

Evidence:

```
$ npx --yes skills@1.7.0 add kajisho5/ffmpeg-skill --list --copy -y
◇  Found 1 skill
◇  Available Skills
│    ffmpeg-skill
exit 0
```

The same command succeeds with `--full-depth` (it finds 18 skills, including internal development skills under `.claude/skills`) and with a subpath source `.../tree/main/skills/ffmpeg-skill` (1 skill). `skills@1.9.0` also finds 1 skill. None of these runs returns `No valid skills found`. Repository layout does not explain such a result. A transient clone or discovery failure does.

Two source-syntax traps, both verified:

- `owner/repo@SHA` is a **skill selector**, not a ref (`dist/cli.mjs:294-302`, `atSkillMatch`). The install silently copied the default branch: installed `package.json` was `4.7.1` and contained HEAD-only files such as `scripts/_review.html`, although the source label printed the SHA.
- `owner/repo#SHA` is a **ref** (`dist/cli.mjs:163-181`, function `parseFragmentRef`). The install copied the pinned tree: installed `package.json` was `2.3.1` and no `skills/` directory was present. The lock records `"ref": "df5d2736b171473742b86789e5179bdfb0976373"`.

## Finding 2: manual install versus CLI copy

`install_ffmpeg_skill()` (`install.sh:208-228`) clones the pinned commit with `clone_pinned()` (`install.sh:159-164`), then copies exactly five paths into `~/.agents/skills/ffmpeg-skill`: `SKILL.md`, `package.json`, `scripts/`, `references/`, `docs/`. It then runs `python3 <target>/scripts/_contract.py doctor` (`install.sh:226`).

The CLI `--copy` path instead clones the repository and copies the **whole tree** into `.agents/skills/<name>`; a measured install produced 498 files / 64 MB at the default branch, versus 132 files / 13 MB for the manual copy set. The pinned tree is 74 MB in total. The CLI writes `skills-lock.json` in the invoking directory but never runs `doctor`.

`doctor` is local capability detection, not a test suite. It reads the installed copy's own `package.json` version and checks `ffmpeg` and `ffprobe` presence plus required and optional encoders, filters and bitstream filters from `ffmpeg -encoders/-filters/-bsfs/-version`; it also reports fonts, GPU encoders, and per-tool usability (`scripts/_contract.py:749-777` in the pinned tree). Detection is bounded and runs no media encode. At the pinned revision it exits 0 when nothing required is missing, 1 for missing required capabilities, and 2 for an unknown required capability (`scripts/_contract.py:1380-1418`), so `set -e` in `install.sh` makes a failed check abort the install. `python3 scripts/_contract.py doctor` with the pinned script returned `ok: 66 capabilities available, 0 required missing, 1 optional missing`, exit 0.

One gap in the manual copy set: the pinned `SKILL.md:8` directs users to delivery templates in `templates/`, and `scripts/render.py:160-162` enumerates `templates/*.json`, but `install.sh:220-224` does not copy `templates/`. A repo-vendored CLI copy includes it.

## Finding 3: seam at `scripts/`

The proposed helper `scripts/update-external-skills` already has the required shape: per-category source lists, `refresh` that runs `npx skills add ... --copy -y` inside `skills/<category>/` and moves `.agents/skills/<name>` up one level (`scripts/update-external-skills:25-37,49-84`), and `check` that verifies each skill dir and the lock (`check_category()`, `scripts/update-external-skills:86-141`). `sync.sh` flattens `skills/<cat>/<name>` into `~/.config/opencode/skills/<name>`, so ffmpeg needs no new deployment mechanism.

Concrete move:

- Add one line to `BONUS_SOURCES` in `scripts/update-external-skills`: `ffmpeg|kajisho5/ffmpeg-skill#df5d2736b171473742b86789e5179bdfb0976373|0|ffmpeg-skill`. The `#` form pins the clone and writes the ref into `skills/bonus/skills-lock.json`.
- `refresh bonus` writes `skills/bonus/.agents/skills/ffmpeg-skill/` and the lock; the helper moves it to `skills/bonus/ffmpeg-skill/` and removes `.agents/`.
- Exact copy set for that path: the full tree at `df5d2736` (including `templates/`, `scripts/`, `references/`, `docs/`, `mcp/`, `bin/`, and the upstream development directories), about 74 MB before compression. If the narrower set is required, a manual seam must keep the five paths from `install.sh:220-224` and add `templates/`.
- Add a doctor check to `check`: `python3 "$ROOT/skills/bonus/ffmpeg-skill/scripts/_contract.py" doctor`, plus a lock assertion that `skills["ffmpeg-skill"].ref` equals the pin. The helper's lock check compares entries with the source lists and on-disk dirs, but it does not assert `ref` (`scripts/update-external-skills:104-139`).
- Then remove `install_ffmpeg_skill()` and its `-b` call from `install.sh`, and keep the `bonus` tag on `skills/bonus/*` so the existing gate still controls deployment.

## Finding 4: `skills-lock.json`

npx can produce the lock entry, but only for its own full-tree copy. With the correct `#<sha>` syntax the entry records `source`, `ref`, `sourceType`, `skillPath`, and `computedHash`. A manual five-path copy cannot get an npx-generated lock that describes it, because npx always clones and copies the whole repository. Without the ref, a plain `kajisho5/ffmpeg-skill` entry tracks the default branch and silently drops the pin.

If the manual install stays, keep recording the pin as `FFMPEG_SKILL_REV` in `install.sh:26` and do not add a fake lock entry. If the skill moves, keep the pin both in the helper source string and in the lock's `ref`, and have `check` assert they agree.

## Recommendation

Keep the current `install.sh` path unchanged for this pass. The helper's bonus source list contains only `cloudflare-security-audit`, so ffmpeg is not in the vendored set for this migration (`scripts/update-external-skills:35-37`). The CLI's whole-tree copy would add about 74 MB of upstream content to the repository for a skill that currently installs 13 MB. Keeping the path also preserves the manual pin and its `doctor` gate.

The move is technically feasible as a follow-up through the helper seam in Finding 3. The tradeoff: repo-controlled vendoring gives one deployment mechanism, an npx lock with an explicit `ref`, and inclusion of `templates/`; it costs a large vendored tree and a refresh step that rewrites many files, and it replaces the install-time `doctor` gate with a helper `check` that must be kept in that path. The claim that the CLI cannot install ffmpeg does not hold.

## Unverified

No real `sync.sh deploy` was run for a vendored ffmpeg skill, and no removal of the existing `~/.agents/skills/ffmpeg-skill` copy was exercised. The version drift between the pinned tree (`2.3.1`) and the default branch (`4.7.1`) is reported from the two installed trees, not from a release feed.
