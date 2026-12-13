<!--
Body format after Luke Parker's PRs in anomalyco/rune and
anomalyco/opencode-rune, e.g. https://github.com/anomalyco/opencode-rune/pull/4006
Omit every part that does not apply; never write "N/A".
-->

<!-- Issue genuinely resolved by this PR, first line. Omit if none. -->
Closes #

## Summary

<!-- One paragraph, or numbered bold-lead claims with exact numbers. -->

## What changed

<!--
Bullets, bold lead per bullet: the user-visible effect first, then exact
numbers (pt, px, bytes, ms, counts) and paths in parentheses.
Fix PRs may add a "### Root cause" section: old code in backticks, why it
broke, new code in backticks.
-->

- **Claim:** effect, numbers, (`path/to/file`)

## Verification

<!--
Evidence, not claims: one bullet per check as
- `command`: **PASS** (counts)
Name new tests/scenes. If real-app capture is pending, say plainly where it
will run.
-->

- `...`: **PASS** (...)

### Before / After

<!--
Pick one form; omit this section when none applies.

Static UI: stacked captioned screenshots from the real app.

Animation, timing, or layout-jump changes: annotated keyframes. Use a
contact sheet of frames from the same scene and crop, each frame labelled
with its timestamp and state, e.g. "BEFORE +130ms (BUG - yanked back to
0px!)" and "AFTER +80ms (no 0px dip)". Keep the framing identical
before/after so only the motion differs. Produce the sheet with
@contact-sheet (run scripts/contact_sheet.mjs on the before/after
recordings, read report.md first, attach diff-contact-sheet.png or the
difference triptychs).
Example: https://github.com/anomalyco/opencode-rune/pull/3998

Static UI alternative: numbered annotation boxes or pins drawn on the
before/after screenshots, with a legend under the images mapping each
number to what changed.
Example (video): https://x.com/mrboldpineapple/status/2129145316649677030

No visual change: a text table instead.
Benchmarks: baseline from the base branch, candidate from this PR branch.

| Area | Before | After |
|---|---|---|
|  |  |  |
-->

**Before** — caption:
![Before](image-link)

**After** — caption:
![After](image-link)

<!--
Optional, when structure or behaviour is hard to show in bullets: a mermaid
diagram or a short code sample. Diagrams and snippets beat prose.

Hard, risky, or wide-scoped change only: you may expand this body into a
short technical post instead of the skeleton above.
-->
