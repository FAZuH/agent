---
name: contact-sheet
description: Turn a screen recording or any video into analyzable visual-change data — unique frames, per-frame difference timeline, moving bounding boxes, bounce detection, and tiled contact sheets. Use when asked to analyze a video for layout shifts, layout thrashing, flashes, reload behavior, animation timing, or "what visually happens when" in a recording.
---

# Contact sheet — video visual-change harness

One command turns a video into data an agent can actually read:

```bash
node ~/.agents/skills/contact-sheet/scripts/contact_sheet.mjs <video.mp4> [-o outdir]
```

Requires Node.js 18+ and `ffmpeg`/`ffprobe` on PATH (works on FFmpeg 5–9+,
including Homebrew builds without `drawtext`). Zero npm, Python, or
ImageMagick dependencies.

## Default agent workflow

Read static artifacts first; the HTML visualizer is optional:

1. **Read `report.md`.** Start at the top with:
   - **Detected moving elements & bounces** — exact element bounding boxes and
     `(dx, dy)` shifts in **native video pixels**, with automatic `BOUNCE`
     flags when an element shifts and snaps back.
   - **1-frame flashes / codec pulses** — symmetric 2-frame spikes (flagged
     when periodic, e.g. every 128 frames, indicating a GOP/codec blur pulse).
   - **Sub-threshold activity** — small isolated UI changes (font swaps, pill
     toggles) or smooth low-level animations below the burst threshold, mapped
     to the state interval they fall inside. Check this before attributing a
     small diff in a triptych to the later burst.
   - **Captured states & Consecutive-state comparisons** — per-region
     `MOVED` / `BOUNCE` / `APPEARED` / `DISAPPEARED` / `MUTATED` boxes, plus
     `TONE SHIFT`, `TINY CHANGE`, and `NO VISIBLE CHANGE`.
2. **Open `diff-contact-sheet.png`.** Chronological overview of every
   consecutive-state annotated diff, each tile labeled `S###→S###` with
   timestamp and color-coded status.
3. **Open matching `diffs/S###-to-S###_...png` triptychs** for full-size
   **previous | current | annotated diff** panels:
   - **Cyan** dashed → solid box + arrow: `MOVED` element with native-px shift.
   - **Magenta** box + arrow: `BOUNCE` (reverses an earlier shift on the same region).
   - **Green**: changed pixels / `APPEARED` / `MUTATED` region boxes.
   - **Orange**: `DISAPPEARED` region box.
   - **Yellow**: locating box around `TINY CHANGE` (<0.05% changed pixels).
   - **Amber heatmap**: contrast-boosted `TONE SHIFT` (uniform brightness/theme
     shift where max channel delta is below `--diff-pixel-threshold`).
4. **Open `contact-sheet.png` or clean `frames/NNNNN_tXX.XXXs.png`** when you
   need full native-resolution visual verification without overlays. Use
   `timeline.svg` / `diff.csv` for exact per-frame timing.

### Drilling into a specific frame range

By default, multi-step bursts capture **both** the `burst-start` frame and the
post-tail `settled` frame so 1–2 frame flashes and layout shifts show up
automatically. If a burst has >2 distinct intermediate frames (such as a list
reordering mid-typing) or you want to inspect a sub-threshold spike from
`report.md`, dump the exact frame range `[A..B]` at native resolution:

```bash
ffmpeg -v error -y -i <video.mp4> \
  -vf "select='between(n,A,B)',tile=3x2" \
  -fps_mode passthrough -frames:v 1 burst_frames.png
```

To inspect a zoomed crop (`w:h:x:y` in native video pixels from `report.md`):

```bash
ffmpeg -v error -y -i <video.mp4> \
  -vf "select='eq(n,A)+eq(n,B)',crop=W:H:X:Y,tile=2x1" \
  -fps_mode passthrough -frames:v 1 crop_compare.png
```

Note: always use `-fps_mode passthrough` (or `-fps_mode vfr`); FFmpeg 8/9+
removed `-vsync`.

## Status definitions

- **`BOUNCE`**: A `MOVED` region reversed direction on an overlapping bounding
  box within 1.5s (classic layout-thrash signature).
- **`MOVED`**: At least one intact UI region translated rigidly by `(dx, dy)`
  between states.
- **`TONE SHIFT`**: 0 pixels exceeded `--diff-pixel-threshold`, but mean
  absolute RGB changed by `>= 1.5` (e.g. dark-gray → black startup drop or
  subtle overlay fade).
- **`TINY CHANGE`**: Fewer than 0.05% of pixels exceeded the RGB threshold;
  inspect the yellow box for caret movement, 1px flicker, or tiny glyph shifts.
- **`NO VISIBLE CHANGE`**: Captured before/after states match at this threshold
  (often caused by a transient burst that reverted before settling — check
  **1-frame flashes / codec pulses** and `diff.csv`).

## What it produces (in `<video-stem>-contact-sheet/`)

| File | What it is | Read it when |
|---|---|---|
| `report.md` | Moves/bounces, pulses, sub-threshold events, bursts, states, per-region diffs | **Always start here** |
| `diff-contact-sheet.png` | Every consecutive-state annotated diff tiled chronologically | **Scan second** |
| `diffs/S###-to-S###_...png` | Labeled previous / current / annotated-diff triptych | Verifying any shift, overlap, or subtle transition |
| `transitions.csv` | Metrics, move/bounce counts, native-px bbox, artifact path | Sorting/scripting transition metrics |
| `contact-sheet.png` | Every captured state tiled with `S### f### t=...` headers | Getting the visual story |
| `frames/NNNNN_tXX.XXXs.png` | Individual state frames (clean, native resolution up to 1280px) | Full-res confirmation or custom crops |
| `timeline.svg` | Diff-over-time chart: line + burst spans + state ticks | Judging rhythm/cadence |
| `diff.csv` | `frame, pts_time_s, ydif` per video frame | Auditing exact frames |
| `meta.json` | Machine-readable summary including per-region boxes & `(dx, dy)` vectors | Scripting |
| `visualizer.html` | Optional self-contained scrub/diff UI | Interactive human inspection |

## The visualizer

`visualizer.html` embeds state frames as data URIs up to 25MB total (above that
it references `frames/` and needs an HTTP server such as `npx serve .` for diff
mode). Use `←`/`→` to step states, `D` for pixel diff, `F` for flash, `P` to
pin a reference state, or drag the timeline strip.

## How it works

1. **Per-frame YDIF** (mean absolute luma delta vs previous frame, 0–255) via
   `signalstats` on a downscaled stream.
2. **Burst & pulse detection**: An auto threshold (`max(0.2, 5 × median nonzero YDIF)`)
   groups above-threshold frames into bursts separated by `--gap` (default
   0.12s). Symmetric 2-frame spikes are flagged as 1-frame pulses (and checked
   for periodic GOP intervals).
3. **Tail-following settle + burst-start capture**: Each burst's settled state
   follows decaying animation tails without crossing into the next burst, so
   CSS fades/slides settle before capture. Multi-step bursts also capture their
   `burst-start` frame (prioritized after settled states within `--max-frames`,
   disable with `--no-burst-starts`) so 1–2 frame layout shifts aren't hidden.
4. **Per-region clustering & motion tracking**: Consecutive states are decoded
   to RGB24 in Node. Local-edge foreground patches in `previous` are matched
   against `current` via axis-first + coarse-to-fine translation search;
   co-moving parts merge into whole UI elements (`MOVED`), overlapping
   reversals flag `BOUNCE`, and remaining changed pixels cluster into
   `APPEARED`, `DISAPPEARED`, or `MUTATED` boxes — all reported in **native
   video pixel coordinates**.
5. **Zero-dependency rendering**: Dark-mode-aware diff overlays, bounding
   boxes, motion arrows, and 5×7 bitmap headers are drawn directly in Node and
   encoded through a bounded worker pool (`--workers N`).

## Reading it for layout thrashing / reloads

- **Bounce / thrash**: Check **Detected moving elements & bounces** first. A
  `BOUNCE` row or a `burst-start` state held for only 40–300ms before a `MOVED`
  transition directly pinpoints layout shifts and pop-in jumps.
- **Reload signature**: A burst cluster (navigation/blank → partial chrome →
  content pop-in → calm). Count the distinct states between navigation and calm.
- **Cross-interval attribution**: If a triptych shows a small unrelated change
  (e.g. a toggled badge or font swap) alongside a major burst, check
  **Sub-threshold activity** for that state interval before blaming the burst.
- **Codec vs UI artifacts**: Periodic 1-frame pulses (e.g. every 128 frames)
  are almost always recording/GOP compression artifacts, not UI repaints.

## Tuning

- Diffs look noisy / bursts merge → raise `--threshold` or `--gap`.
- Subtle shifts missed → lower `--threshold`, or crop first with `ffmpeg`.
- Only want settled post-burst frames (fewer states) → pass `--no-burst-starts`.
- Periodic 1-frame codec/GOP pulses are reported in `report.md` and omitted from state capture by default; pass `--keep-pulses` to capture them as states.
- Note on timing: `settled` state timestamps include `--settle` frames (default 3) after motion ends; **Detected moving elements & bounces** reports true onset frames (`fA→fB`), and `diff.csv` has exact per-frame timestamps.
- Static pixel highlights too noisy or missing subtle edges → tune
  `--diff-pixel-threshold` (default 24).
- Long recordings → raise `--max-frames` (default 48).
- Adjust render concurrency with `--workers N` (`--jobs N` alias).