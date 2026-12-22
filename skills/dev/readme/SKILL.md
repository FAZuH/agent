---
name: readme
description: >-
  Standardize a README.md to FAZuH's house style: centered title, tagline,
  nav; Installation, Preview, Usage on top; Docs, License at the bottom.
  Trims a README to user-only content, moving dev material to docs/.
  Triggers: README structure, house style, new repo README, README cleanup,
  too-long README.
---

# readme

Keep the README short, scannable, and in `FAZuH/*` shape.

Before writing or rewriting a README, load @report-hygiene and gate the text.

## Top pattern (exact)

Every README starts with this exact header; the tagline is bold and repo-specific.
The logo is optional: keep the `<img>` line only when the repo has a mark, and
drop it (with its blank line) when it has none.

```md
<div align="center">

<img src="assets/logo.svg" alt="<repo> logo" width="128">

# <repo>

**<One-line pitch: what it is, for whom, in plain language.>**

</div>

<hr>

<div align="center">
● <a href="#installation">Installation</a> ﻿ ● <a href="#preview">Preview</a> ﻿ ● <a href="#usage">Usage</a> ﻿ ● <a href="#docs">Docs</a> ﻿ ● <a href="#license">License</a>
</div>
```

Optional sections extend the outline in section order:

- With a long Setup: `Installation → Setup → Preview → Usage → Docs → License`
- Without Preview (empty): omit its link, so `Installation → [Setup] → Usage → Docs → License`
- Minimal (no Setup, no Preview): `Installation → Usage → Docs → License`

Rules for the outline:

- Place the outline inside `<div align="center"> … </div>` right after `<hr>`.
- Separate entries with ` ﻿ ` (`SPACE` + `U+FEFF ZERO WIDTH NO-BREAK SPACE` + `SPACE`). GitHub collapses normal double-spaces; FEFF keeps the gap. Never plain spaces.
- Each entry starts with `● ` (U+25CF BLACK CIRCLE + SPACE) plus `<a href="#slug">Title</a>`.
- Keep the outline on as few lines as needed; `<br>` only past ~4 entries. The reference style (`pwr-bot`) uses: `Features · Discord Setup · Installation & Usage` on line 1, `Configuration · Command Registration · Notes and Tips` on line 2, `Bug Reports and Feature Requests · License` on line 3; adapt breaks to actual sections.
- `href` must match the GitHub heading slug (lowercase, spaces → `-`). List only existing headings: no `Preview` link when omitted, `Setup` only when the section exists.
- Title and tagline live in their own `<div align="center">` with a blank line after the opening `<div>` and before `</div>`. GitHub renders markdown inside HTML only with separating blank lines. Keep `# <repo>` as a markdown heading (not `<h1 align="center">`) so its anchor still generates.
- Optional logo: above `# <repo>` in that same first `<div>`, `width="128"`, `alt="<repo> logo"`, with blank lines around it and the heading. Default asset path `assets/logo.svg`; `assets/icon.svg` is fine when the repo already names its mark icon. Plain `<img …>` or self-closing `<img … />`, whichever the repo uses.

Example adapted from `pwr-bot`:

```md
<div align="center">
● <a href="#features">Features</a> ﻿ ● <a href="#discord-setup">Discord Setup</a> ﻿ ● <a href="#installation--usage">Installation & Usage</a><br>
● <a href="#configuration">Configuration</a> ﻿ ● <a href="#command-registration">Command Registration</a> ﻿ ● <a href="#notes-and-tips">Notes and Tips</a><br>
● <a href="#bug-reports-and-feature-requests">Bug Reports and Feature Requests</a> ﻿ ● <a href="#license">License</a>
</div>
```

## Section ordering

Order:

1. **Installation**: download and install only (prebuilt binaries to `$PATH`, `cargo install`, package manager, `docker pull`). Copy-pasteable commands, no essays. Further setup (accounts, tokens, `auth.json`, `service.env`, `hyprlay install`, portals): one-line pointer (e.g. `See [Token Exchange](docs/token-exchange.md)`). Long setup (multi-step, external portal) gets a section.
2. **Setup**: optional, only when installation alone cannot run the app and the steps would clutter Installation (e.g. create Discord application → redirect URI → `hyprlay install` → authorize). Single pointer stays a one-liner in Installation; skip this section.
3. **Preview / Screenshots**: what it looks like. Real screenshots/GIFs over text. Hyprlay-style **captioned HTML table**, not stacked `<img>` tags: `### heading + <table><tr><td>one-line caption</td><td><img src="…" width="100%"></td></tr>…</table>`. Empty means omit entirely, outline link included. Never an empty placeholder.
4. **Simple usage with example**: the 30-second happy path. One minimal sequence proving it works (e.g. `hyprlay daemon` → `hyprlay status` → `hyprlay set visible`). Link the full guide in `docs/`.
5. *(Middle, only if essential)*: short Features or Quick-start extras. Total README under ~150 lines; longer belongs in `docs/`.
6. **Docs**: curated user and developer links (see below).
7. **License**: always last, one line (`MIT` with SPDX link or `LICENSE` pointer).

Full order: `Installation → [Setup] → [Preview] → Usage → … → Docs → License`. Do not place Docs or License before Installation/Setup/Usage.

## What belongs where

Keep the README free of:

- Exhaustive CLI tables (`get`/`set` key lists, full flag matrices)
- Full `config.toml` dumps with every knob annotated
- Settings or options tables listing every key and default: move them to `docs/configuration.md` and leave a one-line pointer
- How it works internally: event flow, runtime contracts, module maps. Move them to `docs/dev/architecture.md`
- Service/systemd unit prose and credential plumbing details (details belong in `docs/`)
- Logging architecture or code-layout deep dives
- Long troubleshooting FAQ
- Long setup steps inlined in Installation: use a `Setup` section or a `docs/` link instead
- AGENTS.md or CONTEXT.md material: those are agent docs, not user docs

### `docs/`: user guides

User needs beyond the happy path:

- `docs/installation.md`, `docs/usage.md`, `docs/configuration.md`, `docs/cli.md`, `docs/service.md`
- `docs/token-exchange.md`, `docs/troubleshooting.md`, etc.

Reference from the **Docs** section by human titles, never raw paths as titles.

Bad:

```md
- [docs/token-exchange.md](docs/token-exchange.md): connect hyprlay…
```

Good:

```md
- [Token Exchange](docs/token-exchange.md): connect hyprlay to your own Discord application
- [Configuration](docs/configuration.md): full `config.toml` reference
```

### `docs/dev/`: developer docs

Architecture, internals, and contributor-facing material:

- `docs/dev/code-layout.md`: workspace layout, module seams, layering rules
- `docs/dev/debug-probes.md`: `ipcprobe`/`wsprobe` for raw Discord RPC traffic
- `docs/dev/changelog.md`: changelog guide (Keep a Changelog)
- `docs/dev/logging.md`, `docs/dev/architecture.md`, etc.

Never inline this material into the README. Link it from **Docs** with human titles, like user guides.

## Rewriting an existing README

1. Inventory every section and ask: does a user need this to install or use it?
2. Move each no into `docs/` first (`docs/<topic>.md` for users, `docs/dev/` for contributors), then delete it from the README.
3. Leave a Docs pointer for every moved file.
4. Re-check the outline and every link after the cut.

## Docs section style

- Use human-friendly titles as link text, never raw paths.
- Add a one-line gloss after the link (a colon) when the title alone is not self-evident.
- User guides first, then developer docs. Sub-headings (`### User guides`, `### Developer docs`) optional at 4+ links.

## Checklist before committing

- [ ] Header block matches the top pattern exactly (centered title + bold tagline, `<hr>`, centered outline with ` ﻿ ` + `● `).
- [ ] Optional logo, when present: above the title in the first centered `<div>`, `width="128"`, `alt="<repo> logo"`, blank lines around it; a README without one passes too.
- [ ] Outline links resolve to real headings; slugs are correct, so no stale `Preview` link when empty and `Setup` appears only when the section exists.
- [ ] Sections follow Installation → [Setup] → [Preview] → Usage → … → Docs → License (Setup only if long, Preview omitted when empty).
- [ ] Installation contains only download & install; long setup lives in `Setup` or as a one-line `docs/` pointer.
- [ ] Every section passes the user test: needed to install or use it.
- [ ] README stays under ~150 lines; long-form content moved to `docs/` or `docs/dev/`.
- [ ] Docs links use human titles, not path titles.
- [ ] No dev-docs content (architecture, logging, protocol details) remains in README.

## References

- Reference README shape: `https://github.com/FAZuH/pwr-bot/raw/refs/heads/main/README.md`
