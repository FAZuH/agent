---
name: terse
description: >-
  Delete any doc or comment sentence lacking a fact, constraint, number, path,
  or safety rule. Triggers: writing, editing, or de-slopping docs, ADRs,
  runbooks, code comments. Not chat (@short-simple).
---

# Terse docs and comments

Default to zero words. Every sentence must earn its place. Chat replies are excluded: @short-simple owns replies.

## The tests

### Comments

Before writing any comment, ask: **if I delete this comment, does the reader lose something the code itself cannot tell them?**

- If no → don't write it.
- If yes → shortest present-tense comment stating only the missing piece, as if the code had always been this way.

"Missing piece" means one of:
- **A non-obvious constraint** ("must run before X initializes network")
- **A deliberate deviation from the obvious approach** ("not memoized: input changes every call, cache would always miss")
- **A gotcha that will bite someone** ("index is 1-based here, unlike the rest of the file")
- **A workaround for something external and undocumented** ("upstream API returns 200 on failure, check body.error instead")

Everything else is banned. No exceptions for "it helps context," "it explains my reasoning," or "it's just one line."

### Docs prose

Before keeping a sentence, ask: **if I delete it, does the reader lose a fact, constraint, decision, number, path, or safety rule?**

- If no → delete it.
- If yes → shortest form carrying exactly that, present tense.

Never cut: frontmatter, headings, commands, code blocks, gates, graphs, tables carrying spec, numbers, paths, MUST/NEVER rules, working links.

Always cut: throat-clearing intros, restated rules, hedged doubles, non-disambiguating examples, "in other words" second passes, obvious procedure narration.

## Banned categories (with the failure caught, verbatim style)

### 1. Narration ("what" comments)
Restates what the next line already says.

```lua
-- ❌
scroll_factor = 0.4, -- sets the scroll factor to 0.4
```
If no one needs the comment to understand the line, don't write it. Includes restating names ("loop through the users" above `for user in users`).

### 2. Decision-log / narration-of-the-edit comments
Comments describing the edit, not the result: "fixed," "pinned," "inverted-feel fix," "was slower," "restored," "removed."

```lua
-- ❌
natural_scroll = true, -- inverted-feel fix (direction only)
scroll_factor = 0.4, -- pinned: Omarchy out-of-box speed (HyDE's 0.2 was slower)
```

Commit-message content, not code content. A value needing forward justification (e.g. "0.4, not the default 0.2: 0.2 causes visible input lag on this trackpad") is a real why-comment. "Pinned" / "HyDE's was slower" / "fix" act on nothing six months out; they need the diff open.

Test: strip words meaning only "compared to before" (pinned, fixed, restored, was X, now Y, no longer). The remainder, if any, might be real.

### 3. Graveyard comments
References to code, tools, or configs that no longer exist.

```
-- ❌ Dropped (tool gone): hyper-clear blur/opacity, hyprlay, record.sh...
-- ❌ hl.unbind("SUPER + SHIFT + B") -- was: browser (still on SUPER+F)
```
"What used to be here" lives in git history, not the file. Never comment on something absent from the file.

### 4. History / provenance headers
Multi-line banners recording when/why a file was ported or touched, written as PR description to a future maintainer.

```
-- ❌ =====================================================
-- FAZuH ports from HyDE ~/.tmux.conf (2026-09-10). Omarchy's
-- prefixless splits removed; old prefix + split/resize binds
-- restored. `omarchy refresh tmux` clobbers this.
-- =====================================================
```
Exception: a one-line silent-overwrite warning IS a real constraint. Keep that sentence, delete the rest:
```
-- ✅ `omarchy refresh tmux` overwrites this file: edits here won't survive a refresh.
```

### 5. Restating scope/inventory
Comments inventorying a section when the code is the only accurate source (drifts on the next edit without the comment).

```
-- ❌ Scope: fazuh.conf delta only; stock HyDE defaults already covered
-- by Omarchy are left alone.
```

### 6. Section-divider banners with no content
Decoration-only `===...===` blocks where a blank line or the structure already separates.

### 7. Docstrings that restate the signature
```python
# ❌
def get_user(user_id: int) -> User:
    """Gets the user with the given user_id and returns a User."""
```
Docstrings only for public API where callers cannot see the implementation, and only for what the signature lacks: units, ownership, errors, side effects, thread-safety. Never a name restatement.

### 8. Prose restating its own heading
A paragraph repeating the heading in longer words: delete it.

## What survives

- A fact, constraint, decision, number, path, or safety rule the surrounding text does not already state
- A constraint invisible in the code (external behavior, silent-overwrite risk, ordering)
- A deliberately non-obvious choice, stated as *why the code is correct*, not *what changed*
- BDD-style `# given / # when / # then` in tests
- Linter/type-checker directives (`# noqa`, `// @ts-ignore`)
- Shebangs and license headers
- TODO only if it names a concrete blocking condition ("TODO: remove once upstream fixes #1234"), never a vague deferral ("TODO: clean this up later")

## Preservation check

A rewrite must preserve failure conditions, quantifiers, and scope from the original. Compare each changed hunk against the original context; a keyword scan of the result misses what was dropped.

Check every changed hunk for:
- **Condition**: if, when, unless, on failure, fallback
- **Quantifier**: every, all, each, any, only, at most, at least
- **Scope**: in `<place>`, for `<case>`, except, other `<things>`

Worked examples (each rewrite passes the fact test but drops detail):
- `If the wait fails, fall back to the cached list and log a warning.` → `Read the cached list and log a warning.`: failure condition dropped.
- `Every later call reuses the token until it expires.` → `Later calls reuse the token until it expires.`: quantifier dropped.
- `In the review worktree, cargo builds need the larger disk.` → `Cargo builds need the larger disk.`: scope dropped.

A dropped condition, quantifier, or scope is a lost fact: restore it before finishing.

## Workflow

**When writing new code/config:**
1. [ ] Test every comment before writing it.
2. [ ] In doubt, leave it out.

**When asked to add comments:**
1. [ ] Still test per line; "Add comments" never means narrate.
2. [ ] Write only what survives.

**When editing a file with comments (even for an unrelated change):**
1. [ ] Add no new violations; leave unrelated comments for a separate pass.
2. [ ] Run the preservation check on every changed hunk against the original context.

**When asked to clean up / de-slop / audit comments or docs prose:** go sentence by sentence in file order:
1. [ ] Apply the matching test above.
2. [ ] Fail: delete outright. Never soften a banned category into a shorter version of itself.
3. [ ] Pass but wordy: cut to the shortest form carrying the fact.
4. [ ] Run the preservation check on every changed hunk against the original context; restore any dropped condition, quantifier, or scope.
5. [ ] Deleting would leave genuinely unclear code or text (the words were compensating for bad naming or structure): flag back as a structure issue. Fix the structure, not the words.
6. [ ] Report kept / cut / flagged counts in one line. No per-decision narration unless asked.

Never touch code in a cleanup pass unless step 5 applies and the user agrees.
