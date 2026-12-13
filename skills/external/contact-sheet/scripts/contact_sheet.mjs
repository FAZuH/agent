#!/usr/bin/env node

/**
 * Video contact-sheet harness.
 *
 * Turns a screen recording into analyzable visual-change data using only Node
 * built-ins plus ffmpeg/ffprobe on PATH.
 */

import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import {
  access,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { cpus } from "node:os";
import path from "node:path";
import process from "node:process";

const INK = "#0b0b0b";
const INK2 = "#52514e";
const MUTED = "#898781";
const GRID = "#e1e0d9";
const BASE = "#c3c2b7";
const SURFACE = "#fcfcfb";
const SERIES = "#2a78d6";
const SERIES_WASH = "#cde2fb";
const MARKER = "#eb6834";
const PNG_COMPRESSION_LEVEL = "1";
const DEFAULT_MAX_FRAMES = 48;
const DEFAULT_THUMB_WIDTH = 1280;
const DEFAULT_TRIPTYCH_PANEL_WIDTH = 800;
const DEFAULT_ANALYSIS_WIDTH = 480;
const DEFAULT_DIFF_PIXEL_THRESHOLD = 24;

const logicalCpuCount = Math.max(1, cpus().length);
const defaultJobs = Math.min(4, Math.max(1, Math.floor(logicalCpuCount / 2)));

function usage() {
  return `Usage: contact_sheet.mjs [options] <video>

Video contact-sheet harness.

Arguments:
  video                         input video

Options:
  -o, --out <dir>               output dir (default: <video-stem>-contact-sheet next to video)
  --threshold <number>          YDIF change threshold (default: auto from noise floor)
  --gap <seconds>               calm that ends a burst (default: 0.12)
  --settle <frames>             frames after a burst to sample (default: 3)
  --max-frames <count>          max captured states (default: 48)
  --thumb-width <pixels>        extracted state frame max width (default: 1280, never upscales)
  --analysis-width <pixels>     downscale width for YDIF analysis (default: 480)
  --diff-pixel-threshold <0-255>
                                max-channel RGB delta for highlights (default: 24)
  --no-burst-starts             only capture settled post-burst frames (skip in-burst start frames)
  --keep-pulses                 keep periodic 1-frame codec/GOP pulses as captured states
  --workers <count>             concurrent transition renderers
                                (default: ${defaultJobs}, derived from ${logicalCpuCount} logical CPUs)
  --jobs <count>                backward-compatible alias for --workers
  -h, --help                    show this help

The state cap also caps static triptychs at N-1. Lower-signal dropped bursts
are reported in report.md and meta.json.`;
}

function fail(message, code = 1) {
  console.error(message);
  process.exitCode = code;
  throw new Error("__CONTACT_SHEET_REPORTED__");
}

function parseNumber(name, value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    fail(`${name} requires a number, got: ${value}`);
  }
  return parsed;
}

function parseInteger(name, value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    fail(`${name} requires an integer, got: ${value}`);
  }
  return parsed;
}

function parseArgs(argv) {
  const options = {
    out: null,
    threshold: null,
    gap: 0.12,
    settle: 3,
    maxFrames: DEFAULT_MAX_FRAMES,
    thumbWidth: DEFAULT_THUMB_WIDTH,
    analysisWidth: DEFAULT_ANALYSIS_WIDTH,
    diffPixelThreshold: DEFAULT_DIFF_PIXEL_THRESHOLD,
    includeBurstStarts: true,
    keepPulses: false,
    workers: defaultJobs,
    workersExplicit: false,
    workersFlag: null,
    video: null,
  };
  const valueFlags = new Map([
    ["-o", ["out", String]],
    ["--out", ["out", String]],
    ["--threshold", ["threshold", (value) => parseNumber("--threshold", value)]],
    ["--gap", ["gap", (value) => parseNumber("--gap", value)]],
    ["--settle", ["settle", (value) => parseInteger("--settle", value)]],
    ["--max-frames", ["maxFrames", (value) => parseInteger("--max-frames", value)]],
    ["--thumb-width", ["thumbWidth", (value) => parseInteger("--thumb-width", value)]],
    ["--analysis-width", ["analysisWidth", (value) => parseInteger("--analysis-width", value)]],
    [
      "--diff-pixel-threshold",
      ["diffPixelThreshold", (value) => parseInteger("--diff-pixel-threshold", value)],
    ],
    ["--workers", ["workers", (value) => parseInteger("--workers", value)]],
    ["--jobs", ["workers", (value) => parseInteger("--jobs", value)]],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (raw === "-h" || raw === "--help") {
      console.log(usage());
      process.exit(0);
    }
    if (raw === "--no-burst-starts") {
      options.includeBurstStarts = false;
      continue;
    }
    if (raw === "--burst-starts") {
      options.includeBurstStarts = true;
      continue;
    }
    if (raw === "--keep-pulses") {
      options.keepPulses = true;
      continue;
    }

    const equalsIndex = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const flag = equalsIndex === -1 ? raw : raw.slice(0, equalsIndex);
    const definition = valueFlags.get(flag);
    if (definition) {
      const [key, convert] = definition;
      const value = equalsIndex === -1 ? argv[index + 1] : raw.slice(equalsIndex + 1);
      if (value === undefined) {
        fail(`${flag} requires a value`);
      }
      if (equalsIndex === -1) {
        index += 1;
      }
      options[key] = convert(value);
      if (flag === "--workers" || flag === "--jobs") {
        options.workersExplicit = true;
        options.workersFlag = flag;
      }
    } else if (raw.startsWith("-")) {
      fail(`unknown option: ${raw}\n\n${usage()}`);
    } else if (options.video === null) {
      options.video = raw;
    } else {
      fail(`unexpected argument: ${raw}`);
    }
  }

  if (options.video === null) {
    fail(`video is required\n\n${usage()}`);
  }
  if (options.maxFrames < 1) {
    fail("--max-frames must be at least 1");
  }
  if (options.workers < 1) {
    fail("--workers must be at least 1");
  }
  if (options.diffPixelThreshold < 0 || options.diffPixelThreshold > 255) {
    fail("--diff-pixel-threshold must be between 0 and 255");
  }
  return options;
}

function displayCommand(command, args) {
  return [command, ...args].map((part) => JSON.stringify(String(part))).join(" ");
}

function feedFiles(files, writable) {
  return (async () => {
    for (const file of files) {
      await new Promise((resolve, reject) => {
        const input = createReadStream(file);
        const cleanup = () => {
          input.removeListener("error", onError);
          writable.removeListener("error", onError);
        };
        const onError = (error) => {
          cleanup();
          reject(error);
        };
        input.once("error", onError);
        writable.once("error", onError);
        input.once("end", () => {
          cleanup();
          resolve();
        });
        input.pipe(writable, { end: false });
      });
    }
    writable.end();
  })();
}

function feedBuffer(buffer, writable) {
  return new Promise((resolve, reject) => {
    writable.once("error", (error) => {
      if (error.code === "EPIPE") {
        resolve();
      } else {
        reject(error);
      }
    });
    writable.end(buffer, resolve);
  });
}

async function run(
  command,
  args,
  { binary = false, inputFiles = null, inputBuffer = null } = {},
) {
  const hasStdin = Boolean(inputFiles || inputBuffer);
  const child = spawn(command, args, {
    stdio: [hasStdin ? "pipe" : "ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on("data", (chunk) => stdout.push(chunk));
  child.stderr.on("data", (chunk) => stderr.push(chunk));

  const feed = inputFiles
    ? feedFiles(inputFiles, child.stdin).catch((error) => {
        if (error.code !== "EPIPE") {
          throw error;
        }
      })
    : inputBuffer
      ? feedBuffer(inputBuffer, child.stdin)
      : Promise.resolve();

  const result = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  }).catch((error) => {
    if (error.code === "ENOENT") {
      fail(`${command} is required on PATH`);
    }
    throw error;
  });
  await feed;

  const output = Buffer.concat(stdout);
  const errorOutput = Buffer.concat(stderr).toString("utf8");
  if (result.code !== 0) {
    const suffix = errorOutput.slice(-2000);
    fail(
      `command failed (${result.signal ?? `exit ${result.code}`}): ${displayCommand(command, args)}\n${suffix}`,
    );
  }
  return binary ? output : output.toString("utf8");
}

function lavfiEscape(value) {
  return String(value).replace(/[\\':,;\[\]]/g, "\\$&");
}

async function checkCapabilities() {
  const [helpOut] = await Promise.all([
    run("ffmpeg", ["-hide_banner", "-h", "long"]),
    run("ffprobe", ["-v", "error", "-version"]),
  ]);
  return {
    vfrFlag: helpOut.includes("-fps_mode") ? "-fps_mode" : "-vsync",
  };
}

async function probeMeta(video) {
  const output = await run("ffprobe", [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    video,
  ]);
  const data = JSON.parse(output);
  const videoStream = data.streams?.find((stream) => stream.codec_type === "video");
  if (!videoStream) {
    fail(`no video stream found in: ${video}`);
  }
  return {
    path: video,
    duration_s: Number(data.format.duration),
    width: Number(videoStream.width),
    height: Number(videoStream.height),
    nb_frames: Number(videoStream.nb_frames ?? 0),
    r_frame_rate: videoStream.r_frame_rate ?? "",
  };
}

async function frameDiffs(video, analysisWidth) {
  const graph = `movie=${lavfiEscape(video)},scale=${analysisWidth}:-2,signalstats`;
  const output = await run("ffprobe", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    graph,
    "-show_entries",
    "frame=pts_time,pkt_pts_time,best_effort_timestamp_time:frame_tags=lavfi.signalstats.YDIF",
    "-print_format",
    "json",
  ]);
  const parsed = JSON.parse(output);
  const frames = (parsed.frames ?? []).map((frame, index) => ({
    n: index,
    t: Number(
      frame.pts_time ??
        frame.pkt_pts_time ??
        frame.best_effort_timestamp_time,
    ),
    ydif: Number(frame.tags?.["lavfi.signalstats.YDIF"] ?? 0),
  }));
  if (frames.length > 0) {
    frames[0].ydif = 0;
  }
  return frames;
}

function median(values) {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function formatFixed(value, places) {
  const scale = 10 ** places;
  const scaled = value * scale;
  const lower = Math.floor(scaled);
  const fraction = scaled - lower;
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4;
  const rounded =
    Math.abs(fraction - 0.5) <= tolerance
      ? lower % 2 === 0
        ? lower
        : lower + 1
      : Math.round(scaled);
  return (rounded / scale).toFixed(places);
}

function detectBursts(frames, threshold, gapSeconds) {
  const bursts = [];
  let current = null;
  let lastHotTime = null;
  for (const frame of frames) {
    if (frame.ydif >= threshold) {
      if (current === null) {
        current = {
          start: frame,
          end: frame,
          peak: frame,
          sum: 0,
          hot_frames: 0,
        };
      }
      current.end = frame;
      current.sum += frame.ydif;
      current.hot_frames += 1;
      if (frame.ydif > current.peak.ydif) {
        current.peak = frame;
      }
      lastHotTime = frame.t;
    } else if (
      current !== null &&
      lastHotTime !== null &&
      frame.t - lastHotTime > gapSeconds
    ) {
      bursts.push(current);
      current = null;
    }
  }
  if (current !== null) {
    bursts.push(current);
  }
  for (const burst of bursts) {
    burst.duration_s = burst.end.t - burst.start.t;
  }
  return bursts;
}

/**
 * Detect symmetric 2-frame spikes (1-frame transient flash or codec blur pulse):
 * frame k has high YDIF, frame k+1 has nearly identical YDIF (return to k-1).
 */
function detectOneFramePulses(frames, bursts, threshold) {
  const pulses = [];
  for (const burst of bursts) {
    if (burst.hot_frames === 2 && burst.end.n === burst.start.n + 1) {
      const a = frames[burst.start.n].ydif;
      const b = frames[burst.end.n].ydif;
      const ratio = Math.abs(a - b) / Math.max(a, b, 1e-6);
      if (ratio <= 0.08 && a >= threshold) {
        pulses.push({
          frame: burst.start.n,
          t_s: burst.start.t,
          ydif_in: a,
          ydif_out: b,
          periodic: false,
          period_frames: null,
        });
      }
    }
  }
  // Check for periodic stride (e.g. every 128 frames = codec GOP pulse)
  if (pulses.length >= 2) {
    const diffs = [];
    for (let i = 1; i < pulses.length; i += 1) {
      diffs.push(pulses[i].frame - pulses[i - 1].frame);
    }
    const counts = new Map();
    for (const d of diffs) {
      counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    let bestStride = null;
    let bestCount = 0;
    for (const [d, c] of counts.entries()) {
      if (d >= 16 && c > bestCount) {
        bestStride = d;
        bestCount = c;
      }
    }
    if (bestStride !== null && (bestCount >= 2 || (pulses.length === 2 && bestStride % 16 === 0))) {
      for (const pulse of pulses) {
        const matchesNeighbor = pulses.some(
          (other) => other !== pulse && Math.abs(other.frame - pulse.frame) % bestStride === 0,
        );
        if (matchesNeighbor) {
          pulse.periodic = true;
          pulse.period_frames = bestStride;
        }
      }
    }
  }
  return pulses;
}

/**
 * Compute settled frame index for a burst by following decaying animation tails
 * (ydif >= tailThreshold) without crossing into the next burst.
 */
function settleIndexForBurst(frames, burst, nextBurstStartN, settleFrames, tailThreshold, threshold) {
  const limit = nextBurstStartN !== null ? nextBurstStartN - 1 : frames.length - 1;
  let lastActive = burst.end.n;
  for (let n = burst.end.n + 1; n <= limit; n += 1) {
    if (frames[n].ydif >= threshold) {
      break;
    }
    if (frames[n].ydif >= tailThreshold) {
      lastActive = n;
    } else if (n - lastActive >= settleFrames) {
      break;
    }
  }
  return Math.min(lastActive + settleFrames, limit);
}

/**
 * Detect sub-threshold activity (isolated spikes or sustained low-level motion)
 * outside burst hot spans and settle tails.
 */
function detectSubThresholdActivity(frames, bursts, burstSettleIndices, threshold, noiseFloor, gapSeconds) {
  const covered = new Uint8Array(frames.length);
  for (let i = 0; i < bursts.length; i += 1) {
    const start = Math.max(0, bursts[i].start.n - 1);
    const end = Math.min(frames.length - 1, burstSettleIndices[i]);
    for (let n = start; n <= end; n += 1) {
      covered[n] = 1;
    }
  }
  const minSpike = Math.max(0.015, noiseFloor * 4.5);
  const events = [];
  let run = null;
  for (let n = 1; n < frames.length; n += 1) {
    const frame = frames[n];
    const active = !covered[n] && frame.ydif >= minSpike && frame.ydif < threshold;
    if (active) {
      if (run === null) {
        run = { start: frame, end: frame, peak: frame, count: 0 };
      }
      run.end = frame;
      run.count += 1;
      if (frame.ydif > run.peak.ydif) {
        run.peak = frame;
      }
    } else if (run !== null && frame.t - run.end.t > gapSeconds) {
      events.push(run);
      run = null;
    }
  }
  if (run !== null) {
    events.push(run);
  }
  // Filter out weak 1-frame caret-blink noise (typically ~0.010-0.015) while keeping
  // real isolated UI clicks/font swaps (>= 0.017) or multi-frame motion (>= 3 frames).
  return events
    .filter((ev) => ev.peak.ydif >= 0.017 || ev.count >= 3)
    .map((ev) => ({
      start_frame: ev.start.n,
      end_frame: ev.end.n,
      start_s: ev.start.t,
      end_s: ev.end.t,
      peak_ydif: ev.peak.ydif,
      frames: ev.count,
      kind: ev.count >= 3 ? "low-level motion" : "isolated spike",
    }));
}

function pickStates(frames, bursts, pulses, settleFrames, maxFrames, threshold, includeBurstStarts, keepPulses) {
  const picks = new Map([[0, { frame: frames[0], why: "initial", kind: "initial", onsetFrame: 0 }]]);
  const periodicPulseFrames = new Set(
    pulses.filter((p) => p.periodic).map((p) => p.frame),
  );
  const tailThreshold = Math.max(0.03, threshold * 0.15);
  const burstSettleIndices = bursts.map((burst, i) => {
    const nextStart = i + 1 < bursts.length ? bursts[i + 1].start.n : null;
    return settleIndexForBurst(
      frames,
      burst,
      nextStart,
      settleFrames,
      tailThreshold,
      threshold,
    );
  });

  // Priority 1: settled states for the highest-signal bursts (skipping periodic codec pulses by default)
  const indexedBursts = bursts
    .map((burst, i) => ({
      burst,
      index: i,
      settleIndex: burstSettleIndices[i],
      isPeriodicPulse: periodicPulseFrames.has(burst.start.n),
    }))
    .filter((item) => keepPulses || !item.isPeriodicPulse);
  const ranked = [...indexedBursts].sort((a, b) => b.burst.sum - a.burst.sum);
  const dropped = Math.max(0, ranked.length - (maxFrames - 1));
  const kept = ranked.slice(0, maxFrames - 1);

  for (const item of kept) {
    const idx = item.settleIndex;
    if (!picks.has(idx)) {
      picks.set(idx, {
        frame: frames[idx],
        why: item.isPeriodicPulse
          ? `after codec pulse @${item.burst.start.t.toFixed(2)}s`
          : `settled after burst @${item.burst.start.t.toFixed(2)}s`,
        kind: "settled",
        // Actual frame where burst motion completed (before --settle padding)
        onsetFrame: item.burst.end.n,
      });
    }
  }

  // Priority 2: with remaining budget up to maxFrames, include burst-start frames
  // for multi-step bursts (where something changes between burst.start and settled)
  // so 1-2 frame transient layout shifts & flashes are captured automatically.
  if (includeBurstStarts) {
    const midStepThreshold = Math.max(0.05, threshold * 0.25);
    const startCandidates = [];
    for (const item of kept) {
      if (item.isPeriodicPulse) continue;
      const startN = item.burst.start.n;
      const settleN = item.settleIndex;
      if (picks.has(startN) || startN >= settleN) continue;
      const hasFollowupChange =
        item.burst.end.n > startN ||
        frames
          .slice(startN + 1, settleN + 1)
          .some((f) => f.ydif >= midStepThreshold);
      if (hasFollowupChange) {
        startCandidates.push(item);
      }
    }
    startCandidates.sort((a, b) => b.burst.sum - a.burst.sum);
    for (const item of startCandidates) {
      if (picks.size >= maxFrames) break;
      const startN = item.burst.start.n;
      picks.set(startN, {
        frame: frames[startN],
        why: `burst start @${item.burst.start.t.toFixed(2)}s`,
        kind: "burst-start",
        onsetFrame: startN,
      });
    }
  }

  const states = [...picks.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, state]) => state);
  return { states, dropped, burstSettleIndices };
}

async function removePngs(directory) {
  await mkdir(directory, { recursive: true });
  const names = await readdir(directory);
  await Promise.all(
    names
      .filter((name) => name.toLowerCase().endsWith(".png"))
      .map((name) => rm(path.join(directory, name))),
  );
}

async function extractFrames(video, states, outDir, targetWidth, capabilities) {
  const frameNumbers = states.map((state) => state.frame.n);
  const select = frameNumbers.map((number) => `eq(n\\,${number})`).join("+");
  const framesDir = path.join(outDir, "frames");
  await removePngs(framesDir);
  const vf = targetWidth
    ? `select='${select}',scale=${targetWidth}:-2`
    : `select='${select}'`;
  await run("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-i",
    video,
    "-vf",
    vf,
    capabilities.vfrFlag,
    "vfr",
    "-compression_level",
    PNG_COMPRESSION_LEVEL,
    path.join(framesDir, "tmp_%04d.png"),
  ]);
  const produced = (await readdir(framesDir))
    .filter((name) => /^tmp_\d+\.png$/.test(name))
    .sort();
  if (produced.length !== states.length) {
    fail(
      `ffmpeg extracted ${produced.length} state frames; expected ${states.length}`,
    );
  }
  const named = [];
  for (let index = 0; index < produced.length; index += 1) {
    const state = states[index];
    const filename = `${String(state.frame.n).padStart(5, "0")}_t${state.frame.t
      .toFixed(3)
      .padStart(7, "0")}s.png`;
    const destination = path.join(framesDir, filename);
    await rename(path.join(framesDir, produced[index]), destination);
    named.push(destination);
  }
  return named;
}

async function probeImageSize(image) {
  const output = await run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height",
    "-of",
    "json",
    image,
  ]);
  const stream = JSON.parse(output).streams?.[0];
  if (!stream) {
    fail(`could not probe image dimensions: ${image}`);
  }
  return { width: Number(stream.width), height: Number(stream.height) };
}

async function decodeRgbFrames(frameFiles) {
  const { width, height } = await probeImageSize(frameFiles[0]);
  const raw = await run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "image2pipe",
      "-framerate",
      "1",
      "-i",
      "pipe:0",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { binary: true, inputFiles: frameFiles },
  );
  const frameSize = width * height * 3;
  const expected = frameSize * frameFiles.length;
  if (raw.length !== expected) {
    fail(
      `decoded state frames occupied ${raw.length} bytes; expected ${expected}`,
    );
  }
  return {
    width,
    height,
    decoded: frameFiles.map((_, index) =>
      raw.subarray(index * frameSize, (index + 1) * frameSize),
    ),
  };
}

async function encodeRgbToPng(buffer, width, height, outputPath) {
  await run(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-s",
      `${width}x${height}`,
      "-i",
      "pipe:0",
      "-frames:v",
      "1",
      "-compression_level",
      PNG_COMPRESSION_LEVEL,
      outputPath,
    ],
    { inputBuffer: buffer },
  );
}

// ---------------------------------------------------------------------------
// Zero-dependency 5x7 bitmap font & RGB24 drawing primitives
// ---------------------------------------------------------------------------

const FONT_5X7 = {
  " ": [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  "!": [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
  '"': [0x0a, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00],
  "#": [0x0a, 0x1f, 0x0a, 0x0a, 0x1f, 0x0a, 0x00],
  "%": [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
  "(": [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ")": [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  "*": [0x00, 0x04, 0x15, 0x0e, 0x15, 0x04, 0x00],
  "+": [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  ",": [0x00, 0x00, 0x00, 0x00, 0x06, 0x04, 0x08],
  "-": [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  ".": [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x06],
  "/": [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  "3": [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  ":": [0x00, 0x06, 0x06, 0x00, 0x06, 0x06, 0x00],
  "<": [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
  "=": [0x00, 0x00, 0x1f, 0x00, 0x1f, 0x00, 0x00],
  ">": [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
  "?": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
  "@": [0x0e, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0e],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  "[": [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
  "]": [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
  _: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  "|": [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  a: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
  b: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x1e],
  c: [0x00, 0x00, 0x0e, 0x10, 0x10, 0x11, 0x0e],
  d: [0x01, 0x01, 0x0f, 0x11, 0x11, 0x11, 0x0f],
  e: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
  f: [0x06, 0x08, 0x1c, 0x08, 0x08, 0x08, 0x08],
  g: [0x00, 0x00, 0x0f, 0x11, 0x0f, 0x01, 0x0e],
  h: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x11],
  i: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
  j: [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
  k: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
  l: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  m: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x11, 0x11],
  n: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x11, 0x11],
  o: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
  p: [0x00, 0x00, 0x1e, 0x11, 0x1e, 0x10, 0x10],
  q: [0x00, 0x00, 0x0f, 0x11, 0x0f, 0x01, 0x01],
  r: [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
  s: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
  t: [0x08, 0x08, 0x1c, 0x08, 0x08, 0x09, 0x06],
  u: [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0d],
  v: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
  w: [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0a],
  x: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
  y: [0x00, 0x00, 0x11, 0x11, 0x0f, 0x01, 0x0e],
  z: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f],
  "→": [0x00, 0x04, 0x02, 0x1f, 0x02, 0x04, 0x00],
  "←": [0x00, 0x04, 0x08, 0x1f, 0x08, 0x04, 0x00],
  "↑": [0x04, 0x0e, 0x15, 0x04, 0x04, 0x04, 0x00],
  "↓": [0x04, 0x04, 0x04, 0x04, 0x15, 0x0e, 0x04],
  "×": [0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x00],
};

function setPixelBlend(buf, width, height, x, y, rgb, alpha = 1) {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const idx = (y * width + x) * 3;
  if (alpha >= 1) {
    buf[idx] = rgb[0];
    buf[idx + 1] = rgb[1];
    buf[idx + 2] = rgb[2];
  } else {
    const inv = 1 - alpha;
    buf[idx] = Math.round(buf[idx] * inv + rgb[0] * alpha);
    buf[idx + 1] = Math.round(buf[idx + 1] * inv + rgb[1] * alpha);
    buf[idx + 2] = Math.round(buf[idx + 2] * inv + rgb[2] * alpha);
  }
}

function fillRect(buf, width, height, x, y, w, h, rgb, alpha = 1) {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(width, Math.round(x + w));
  const y1 = Math.min(height, Math.round(y + h));
  if (alpha >= 1) {
    for (let py = y0; py < y1; py += 1) {
      let idx = (py * width + x0) * 3;
      for (let px = x0; px < x1; px += 1) {
        buf[idx] = rgb[0];
        buf[idx + 1] = rgb[1];
        buf[idx + 2] = rgb[2];
        idx += 3;
      }
    }
  } else {
    const inv = 1 - alpha;
    const ar = rgb[0] * alpha;
    const ag = rgb[1] * alpha;
    const ab = rgb[2] * alpha;
    for (let py = y0; py < y1; py += 1) {
      let idx = (py * width + x0) * 3;
      for (let px = x0; px < x1; px += 1) {
        buf[idx] = Math.round(buf[idx] * inv + ar);
        buf[idx + 1] = Math.round(buf[idx + 1] * inv + ag);
        buf[idx + 2] = Math.round(buf[idx + 2] * inv + ab);
        idx += 3;
      }
    }
  }
}

function strokeRect(buf, width, height, x, y, w, h, rgb, thickness = 2, alpha = 1) {
  fillRect(buf, width, height, x, y, w, thickness, rgb, alpha);
  fillRect(buf, width, height, x, y + h - thickness, w, thickness, rgb, alpha);
  fillRect(buf, width, height, x, y, thickness, h, rgb, alpha);
  fillRect(buf, width, height, x + w - thickness, y, thickness, h, rgb, alpha);
}

function strokeDashedRect(buf, width, height, x, y, w, h, rgb, dash = 4, alpha = 0.85) {
  const x0 = Math.round(x);
  const y0 = Math.round(y);
  const x1 = Math.round(x + w - 1);
  const y1 = Math.round(y + h - 1);
  for (let px = x0; px <= x1; px += 1) {
    if (Math.floor((px - x0) / dash) % 2 === 0) {
      setPixelBlend(buf, width, height, px, y0, rgb, alpha);
      setPixelBlend(buf, width, height, px, y1, rgb, alpha);
    }
  }
  for (let py = y0; py <= y1; py += 1) {
    if (Math.floor((py - y0) / dash) % 2 === 0) {
      setPixelBlend(buf, width, height, x0, py, rgb, alpha);
      setPixelBlend(buf, width, height, x1, py, rgb, alpha);
    }
  }
}

function drawLine(buf, width, height, x0, y0, x1, y1, rgb, thickness = 2) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
  const half = Math.floor(thickness / 2);
  for (let i = 0; i <= steps; i += 1) {
    const px = Math.round(x0 + (dx * i) / steps);
    const py = Math.round(y0 + (dy * i) / steps);
    fillRect(buf, width, height, px - half, py - half, thickness, thickness, rgb, 1);
  }
}

function drawArrow(buf, width, height, x0, y0, x1, y1, rgb, thickness = 2) {
  drawLine(buf, width, height, x0, y0, x1, y1, rgb, thickness);
  const angle = Math.atan2(y1 - y0, x1 - x0);
  const head = 7;
  const ax = x1 - head * Math.cos(angle - 0.55);
  const ay = y1 - head * Math.sin(angle - 0.55);
  const bx = x1 - head * Math.cos(angle + 0.55);
  const by = y1 - head * Math.sin(angle + 0.55);
  drawLine(buf, width, height, x1, y1, ax, ay, rgb, thickness);
  drawLine(buf, width, height, x1, y1, bx, by, rgb, thickness);
}

function drawBitmapText(buf, width, height, text, x, y, rgb, scale = 2, bgRgb = null) {
  const chars = [...String(text)];
  const charW = 6 * scale;
  const textW = chars.length * charW;
  const textH = 7 * scale;
  if (bgRgb) {
    const pad = Math.max(2, scale * 2);
    fillRect(buf, width, height, x - pad, y - pad, textW + pad * 2, textH + pad * 2, bgRgb, 0.85);
  }
  let cursorX = Math.round(x);
  const startY = Math.round(y);
  for (const ch of chars) {
    const glyph = FONT_5X7[ch] ?? FONT_5X7[ch.toUpperCase()] ?? FONT_5X7["?"];
    for (let row = 0; row < 7; row += 1) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col += 1) {
        if ((bits >> (4 - col)) & 1) {
          fillRect(
            buf,
            width,
            height,
            cursorX + col * scale,
            startY + row * scale,
            scale,
            scale,
            rgb,
            1,
          );
        }
      }
    }
    cursorX += charW;
  }
}

function resizeRgbBilinear(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return src;
  const dst = new Uint8Array(dstW * dstH * 3);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y += 1) {
    const sy = Math.min(srcH - 1, (y + 0.5) * scaleY - 0.5);
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = Math.max(0, sy - y0);
    const fy0 = 1 - fy;
    for (let x = 0; x < dstW; x += 1) {
      const sx = Math.min(srcW - 1, (x + 0.5) * scaleX - 0.5);
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = Math.max(0, sx - x0);
      const fx0 = 1 - fx;
      const i00 = (y0 * srcW + x0) * 3;
      const i10 = (y0 * srcW + x1) * 3;
      const i01 = (y1 * srcW + x0) * 3;
      const i11 = (y1 * srcW + x1) * 3;
      const o = (y * dstW + x) * 3;
      const w00 = fx0 * fy0;
      const w10 = fx * fy0;
      const w01 = fx0 * fy;
      const w11 = fx * fy;
      dst[o] = Math.round(src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11);
      dst[o + 1] = Math.round(src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11);
      dst[o + 2] = Math.round(src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11);
    }
  }
  return dst;
}

function blitRgb(dst, dstW, dstH, src, srcW, srcH, offsetX, offsetY) {
  for (let y = 0; y < srcH; y += 1) {
    const dy = offsetY + y;
    if (dy < 0 || dy >= dstH) continue;
    const srcStart = y * srcW * 3;
    const dstStart = (dy * dstW + offsetX) * 3;
    dst.set(src.subarray(srcStart, srcStart + srcW * 3), dstStart);
  }
}

// ---------------------------------------------------------------------------
// Per-region clustering + moving bounding box detection (pure Node, zero deps)
// ---------------------------------------------------------------------------

function dilateBinaryMask(mask, width, height, rx, ry) {
  const n = width * height;
  const horiz = new Uint8Array(n);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let count = 0;
    const initEnd = Math.min(width - 1, rx);
    for (let x = 0; x <= initEnd; x += 1) {
      count += mask[row + x];
    }
    for (let x = 0; x < width; x += 1) {
      if (count > 0) horiz[row + x] = 1;
      const remX = x - rx;
      if (remX >= 0) count -= mask[row + remX];
      const addX = x + rx + 1;
      if (addX < width) count += mask[row + addX];
    }
  }
  const out = new Uint8Array(n);
  for (let x = 0; x < width; x += 1) {
    let count = 0;
    const initEnd = Math.min(height - 1, ry);
    for (let y = 0; y <= initEnd; y += 1) {
      count += horiz[y * width + x];
    }
    for (let y = 0; y < height; y += 1) {
      if (count > 0) out[y * width + x] = 1;
      const remY = y - ry;
      if (remY >= 0) count -= horiz[remY * width + x];
      const addY = y + ry + 1;
      if (addY < height) count += horiz[addY * width + x];
    }
  }
  return out;
}

function findConnectedBoxes(binaryMask, tightMask, width, height, minPixels = 4) {
  const n = width * height;
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const boxes = [];
  for (let start = 0; start < n; start += 1) {
    if (!binaryMask[start] || visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail] = start;
    tail += 1;
    visited[start] = 1;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let pixels = 0;
    while (head < tail) {
      const idx = queue[head];
      head += 1;
      const y = Math.floor(idx / width);
      const x = idx - y * width;
      if (tightMask[idx]) {
        pixels += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      if (x > 0 && binaryMask[idx - 1] && !visited[idx - 1]) {
        visited[idx - 1] = 1;
        queue[tail] = idx - 1;
        tail += 1;
      }
      if (x + 1 < width && binaryMask[idx + 1] && !visited[idx + 1]) {
        visited[idx + 1] = 1;
        queue[tail] = idx + 1;
        tail += 1;
      }
      if (y > 0 && binaryMask[idx - width] && !visited[idx - width]) {
        visited[idx - width] = 1;
        queue[tail] = idx - width;
        tail += 1;
      }
      if (y + 1 < height && binaryMask[idx + width] && !visited[idx + width]) {
        visited[idx + width] = 1;
        queue[tail] = idx + width;
        tail += 1;
      }
    }
    if (pixels >= minPixels && maxX >= minX) {
      boxes.push({
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
        pixels,
      });
    }
  }
  return boxes;
}

function estimateLocalBg(buf, width, height, box) {
  const rs = [];
  const gs = [];
  const bs = [];
  const pad = 2;
  const x0 = Math.max(0, box.x - pad);
  const y0 = Math.max(0, box.y - pad);
  const x1 = Math.min(width - 1, box.x + box.width - 1 + pad);
  const y1 = Math.min(height - 1, box.y + box.height - 1 + pad);
  const stepX = Math.max(1, Math.floor((x1 - x0 + 1) / 24));
  const stepY = Math.max(1, Math.floor((y1 - y0 + 1) / 24));
  const push = (x, y) => {
    const i = (y * width + x) * 3;
    rs.push(buf[i]);
    gs.push(buf[i + 1]);
    bs.push(buf[i + 2]);
  };
  for (let x = x0; x <= x1; x += stepX) {
    push(x, y0);
    push(x, y1);
  }
  for (let y = y0; y <= y1; y += stepY) {
    push(x0, y);
    push(x1, y);
  }
  if (rs.length === 0) return [0, 0, 0];
  return [Math.round(median(rs)), Math.round(median(gs)), Math.round(median(bs))];
}

function estimateGlobalBg(buf, width, height) {
  // Sample a 16x16 grid and take per-channel median (UI screens are mostly background)
  const rs = [];
  const gs = [];
  const bs = [];
  const stepX = Math.max(1, Math.floor(width / 16));
  const stepY = Math.max(1, Math.floor(height / 16));
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const i = (y * width + x) * 3;
      rs.push(buf[i]);
      gs.push(buf[i + 1]);
      bs.push(buf[i + 2]);
    }
  }
  return [Math.round(median(rs)), Math.round(median(gs)), Math.round(median(bs))];
}

function boxesClose(a, b, gapX, gapY) {
  return (
    a.x <= b.x + b.width + gapX &&
    b.x <= a.x + a.width + gapX &&
    a.y <= b.y + b.height + gapY &&
    b.y <= a.y + a.height + gapY
  );
}

function unionBox(a, b) {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width);
  const y1 = Math.max(a.y + a.height, b.y + b.height);
  return {
    x: x0,
    y: y0,
    width: x1 - x0,
    height: y1 - y0,
    pixels: (a.pixels ?? 0) + (b.pixels ?? 0),
  };
}

/**
 * Given a changed foreground patch in `previous`, search `current` for an intact
 * translated copy at (dx, dy) using fast axis-first + coarse-to-fine search.
 */
function findPatchTranslation(previous, current, changeMask, edgeMask, width, height, patch) {
  // Skip 1D thin lines/borders/carets and single tiny glyphs (aperture/letter-ambiguous; icons/cards are >=120px²)
  if (patch.width <= 4 || patch.height <= 4 || patch.width * patch.height < 120) return null;

  // Collect structured foreground pixels inside patch (real local edges/text/borders, not flat bg)
  const allFg = [];
  for (let y = patch.y; y < patch.y + patch.height; y += 1) {
    const row = y * width;
    for (let x = patch.x; x < patch.x + patch.width; x += 1) {
      if (!changeMask[row + x] || !edgeMask[row + x]) continue;
      const i = (row + x) * 3;
      allFg.push([x, y, previous[i], previous[i + 1], previous[i + 2]]);
    }
  }
  if (allFg.length < 16) return null;

  // Pick evenly-distributed sample pixels (up to 100) for fast coarse search
  const stride = Math.max(1, Math.floor(allFg.length / 100));
  const samples = [];
  for (let i = 0; i < allFg.length; i += stride) {
    samples.push(allFg[i]);
  }

  // Also sample a tight 2px context ring around the patch to prevent periodic-pattern false matches
  const ring = [];
  const rx0 = Math.max(0, patch.x - 2);
  const ry0 = Math.max(0, patch.y - 2);
  const rx1 = Math.min(width - 1, patch.x + patch.width + 1);
  const ry1 = Math.min(height - 1, patch.y + patch.height + 1);
  const rStepX = Math.max(1, Math.floor((rx1 - rx0 + 1) / 16));
  const rStepY = Math.max(1, Math.floor((ry1 - ry0 + 1) / 16));
  const pushRing = (x, y) => {
    const i = (y * width + x) * 3;
    ring.push([x, y, previous[i], previous[i + 1], previous[i + 2]]);
  };
  for (let x = rx0; x <= rx1; x += rStepX) {
    pushRing(x, ry0);
    pushRing(x, ry1);
  }
  for (let y = ry0; y <= ry1; y += rStepY) {
    pushRing(rx0, y);
    pushRing(rx1, y);
  }

  const evalOffset = (dx, dy, pts) => {
    if (
      patch.x + dx < 0 ||
      patch.y + dy < 0 ||
      patch.x + patch.width + dx > width ||
      patch.y + patch.height + dy > height
    ) {
      return Infinity;
    }
    let sum = 0;
    for (let k = 0; k < pts.length; k += 1) {
      const p = pts[k];
      const ci = ((p[1] + dy) * width + (p[0] + dx)) * 3;
      sum +=
        Math.abs(p[2] - current[ci]) +
        Math.abs(p[3] - current[ci + 1]) +
        Math.abs(p[4] - current[ci + 2]);
    }
    return sum / (pts.length * 3);
  };

  const originMad = evalOffset(0, 0, allFg);
  if (originMad < 12) return null;

  const maxDy = Math.min(Math.round(height * 0.38), 260);
  const maxDx = Math.min(Math.round(width * 0.38), 360);
  const top = [];
  const consider = (dx, dy, mad) => {
    if (!Number.isFinite(mad) || (Math.abs(dx) < 2 && Math.abs(dy) < 2)) return;
    if (top.length < 4 || mad < top[top.length - 1].mad) {
      top.push({ dx, dy, mad });
      top.sort((a, b) => a.mad - b.mad);
      if (top.length > 4) top.length = 4;
    }
  };

  // 1. Axis-aligned vertical search (dx in [-1..1]) and horizontal search (dy in [-1..1])
  for (let dy = -maxDy; dy <= maxDy; dy += 1) {
    if (Math.abs(dy) < 2) continue;
    consider(0, dy, evalOffset(0, dy, samples));
  }
  for (let dx = -maxDx; dx <= maxDx; dx += 1) {
    if (Math.abs(dx) < 2) continue;
    consider(dx, 0, evalOffset(dx, 0, samples));
  }

  // 2. Coarse 2D search for diagonal moves (e.g. toast/modal slides)
  const diagRangeX = Math.min(180, maxDx);
  const diagRangeY = Math.min(140, maxDy);
  const coarseSamples = samples.length > 40 ? samples.filter((_, i) => i % 2 === 0) : samples;
  for (let dy = -diagRangeY; dy <= diagRangeY; dy += 6) {
    for (let dx = -diagRangeX; dx <= diagRangeX; dx += 6) {
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
      consider(dx, dy, evalOffset(dx, dy, coarseSamples));
    }
  }

  // 3. Refine around top candidates using all foreground pixels
  let best = { dx: 0, dy: 0, mad: Infinity };
  const tested = new Set();
  for (const cand of top) {
    for (let ry = -4; ry <= 4; ry += 1) {
      for (let rx = -4; rx <= 4; rx += 1) {
        const dx = cand.dx + rx;
        const dy = cand.dy + ry;
        if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
        const key = `${dx},${dy}`;
        if (tested.has(key)) continue;
        tested.add(key);
        const mad = evalOffset(dx, dy, allFg);
        if (mad < best.mad) {
          best = { dx, dy, mad };
        }
      }
    }
  }

  if (!Number.isFinite(best.mad) || best.mad > 11 || best.mad > originMad * 0.42) {
    return null;
  }

  // 4. Verify pixel-level match rate, destination-changed rate, and ring/uniqueness
  let matched = 0;
  let destChanged = 0;
  let ringSum = 0;
  let ringCount = 0;
  for (let k = 0; k < allFg.length; k += 1) {
    const p = allFg[k];
    const nx = p[0] + best.dx;
    const ny = p[1] + best.dy;
    const ci = (ny * width + nx) * 3;
    const d = Math.max(
      Math.abs(p[2] - current[ci]),
      Math.abs(p[3] - current[ci + 1]),
      Math.abs(p[4] - current[ci + 2]),
    );
    if (d <= 22) matched += 1;
    if (changeMask[ny * width + nx]) destChanged += 1;
  }
  const matchRatio = matched / allFg.length;
  const destChangedRatio = destChanged / allFg.length;
  if (matchRatio < 0.78 || destChangedRatio < 0.35) {
    return null;
  }

  // Check ring consistency (prevents matching an identical periodic interior like "•••••")
  for (let k = 0; k < ring.length; k += 1) {
    const p = ring[k];
    const nx = p[0] + best.dx;
    const ny = p[1] + best.dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    const ci = (ny * width + nx) * 3;
    ringSum +=
      Math.abs(p[2] - current[ci]) +
      Math.abs(p[3] - current[ci + 1]) +
      Math.abs(p[4] - current[ci + 2]);
    ringCount += 1;
  }
  const ringMad = ringCount > 0 ? ringSum / (ringCount * 3) : 0;
  // If patch is tiny, require crisp ring boundary match so single letters don't spuriously match across a line
  if (allFg.length < 60 && ringMad > 18) {
    return null;
  }
  // Reject flat/periodic horizontal stripes where a nearby shift along the move axis matches equally well
  if (Math.abs(best.dx) >= 4 && Math.abs(best.dy) <= 1 && patch.height <= 16) {
    const shifted = evalOffset(best.dx + (best.dx > 0 ? 6 : -6), best.dy, allFg);
    if (shifted < best.mad * 1.15 + 2 && ringMad > 10) {
      return null;
    }
  }

  return {
    dx: best.dx,
    dy: best.dy,
    mad: best.mad,
    matchRatio,
    fgPixels: allFg.length,
  };
}

/**
 * Expand a confirmed MOVED bounding box outward to snap to the full rigid UI
 * element (e.g., card borders/background that also translated cleanly by dx, dy).
 */
function expandMovedBox(previous, current, changeMask, edgeMask, width, height, box, dx, dy) {
  let x0 = box.x;
  let y0 = box.y;
  let x1 = box.x + box.width - 1;
  let y1 = box.y + box.height - 1;
  const maxGrow = 20;

  const stripMatches = (sx0, sy0, sx1, sy1) => {
    let matchedFg = 0;
    let totalFg = 0;
    for (let y = sy0; y <= sy1; y += 1) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) return false;
      for (let x = sx0; x <= sx1; x += 1) {
        const nx = x + dx;
        if (nx < 0 || nx >= width) return false;
        const idx = y * width + x;
        const nIdx = ny * width + nx;
        if (edgeMask[idx] && (changeMask[idx] || changeMask[nIdx])) {
          totalFg += 1;
          const pi = idx * 3;
          const ci = nIdx * 3;
          const d = Math.max(
            Math.abs(previous[pi] - current[ci]),
            Math.abs(previous[pi + 1] - current[ci + 1]),
            Math.abs(previous[pi + 2] - current[ci + 2]),
          );
          if (d <= 16) matchedFg += 1;
        }
      }
    }
    return totalFg >= 2 && matchedFg / totalFg >= 0.75;
  };

  for (let step = 0; step < maxGrow; step += 1) {
    let grew = false;
    if (y0 > 0 && stripMatches(x0, y0 - 1, x1, y0 - 1)) {
      y0 -= 1;
      grew = true;
    }
    if (y1 + 1 < height && stripMatches(x0, y1 + 1, x1, y1 + 1)) {
      y1 += 1;
      grew = true;
    }
    if (x0 > 0 && stripMatches(x0 - 1, y0, x0 - 1, y1)) {
      x0 -= 1;
      grew = true;
    }
    if (x1 + 1 < width && stripMatches(x1 + 1, y0, x1 + 1, y1)) {
      x1 += 1;
      grew = true;
    }
    if (!grew) break;
  }

  return {
    x: x0,
    y: y0,
    width: x1 - x0 + 1,
    height: y1 - y0 + 1,
  };
}

function classifyStaticRegion(previous, current, changeMask, width, height, box) {
  const prevBg = estimateLocalBg(previous, width, height, box);
  const currBg = estimateLocalBg(current, width, height, box);
  let prevFg = 0;
  let currFg = 0;
  let total = 0;
  for (let y = box.y; y < box.y + box.height; y += 1) {
    const row = y * width;
    for (let x = box.x; x < box.x + box.width; x += 1) {
      if (!changeMask[row + x]) continue;
      total += 1;
      const i = (row + x) * 3;
      const dp = Math.max(
        Math.abs(previous[i] - prevBg[0]),
        Math.abs(previous[i + 1] - prevBg[1]),
        Math.abs(previous[i + 2] - prevBg[2]),
      );
      const dc = Math.max(
        Math.abs(current[i] - currBg[0]),
        Math.abs(current[i + 1] - currBg[1]),
        Math.abs(current[i + 2] - currBg[2]),
      );
      if (dp >= 14) prevFg += 1;
      if (dc >= 14) currFg += 1;
    }
  }
  if (total === 0) return "MUTATED";
  const prevRatio = prevFg / total;
  const currRatio = currFg / total;
  if (prevRatio < 0.15 && currRatio >= 0.35) return "APPEARED";
  if (currRatio < 0.15 && prevRatio >= 0.35) return "DISAPPEARED";
  return "MUTATED";
}

function buildLocalEdgeMask(buf, width, height, threshold = 16) {
  const n = width * height;
  const edge = new Uint8Array(n);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    const yUp = Math.max(0, y - 2) * width;
    const yDn = Math.min(height - 1, y + 2) * width;
    for (let x = 0; x < width; x += 1) {
      const idx = row + x;
      const bi = idx * 3;
      const r = buf[bi];
      const g = buf[bi + 1];
      const b = buf[bi + 2];
      const xl = (row + Math.max(0, x - 2)) * 3;
      const xr = (row + Math.min(width - 1, x + 2)) * 3;
      const yu = (yUp + x) * 3;
      const yd = (yDn + x) * 3;
      const maxD = Math.max(
        Math.abs(r - buf[xl]), Math.abs(g - buf[xl + 1]), Math.abs(b - buf[xl + 2]),
        Math.abs(r - buf[xr]), Math.abs(g - buf[xr + 1]), Math.abs(b - buf[xr + 2]),
        Math.abs(r - buf[yu]), Math.abs(g - buf[yu + 1]), Math.abs(b - buf[yu + 2]),
        Math.abs(r - buf[yd]), Math.abs(g - buf[yd + 1]), Math.abs(b - buf[yd + 2]),
      );
      if (maxD >= threshold) {
        edge[idx] = 1;
      }
    }
  }
  return edge;
}

function analyzeRegionsAndMotion(previous, current, changeMask, width, height, scaleX, scaleY) {
  const n = width * height;
  // Local-contrast edge mask identifies real UI structure (text, icons, borders) regardless
  // of multi-tone surfaces (titlebar vs sidebar vs canvas) and rejects flat background patches.
  const prevEdge = buildLocalEdgeMask(previous, width, height, 15);
  const prevFgChanged = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    if (changeMask[i] && prevEdge[i]) prevFgChanged[i] = 1;
  }

  // Tight dilation keeps nearby elements (e.g. moved icon next to removed text) separate for
  // individual motion testing; co-moving parts are merged back into whole elements below.
  const prevDilated = dilateBinaryMask(prevFgChanged, width, height, 2, 2);
  const prevPatches = findConnectedBoxes(prevDilated, prevFgChanged, width, height, 10);

  // Test each previous-foreground patch for rigid translation in `current`
  const rawMoves = [];
  for (const patch of prevPatches) {
    // Skip full-screen patches (background wipes, not moving UI elements)
    if (patch.width * patch.height > width * height * 0.45) continue;
    const match = findPatchTranslation(
      previous,
      current,
      changeMask,
      prevEdge,
      width,
      height,
      patch,
    );
    if (match) {
      rawMoves.push({
        box: patch,
        dx: match.dx,
        dy: match.dy,
        mad: match.mad,
        matchRatio: match.matchRatio,
        fgPixels: match.fgPixels,
      });
    }
  }

  // Merge co-moving patches with matching (dx, dy) within +-1px that are spatially nearby
  const mergedMoves = [];
  const used = new Uint8Array(rawMoves.length);
  for (let i = 0; i < rawMoves.length; i += 1) {
    if (used[i]) continue;
    used[i] = 1;
    let group = { ...rawMoves[i], box: { ...rawMoves[i].box } };
    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < rawMoves.length; j += 1) {
        if (used[j]) continue;
        const other = rawMoves[j];
        if (
          Math.abs(other.dx - group.dx) <= 1 &&
          Math.abs(other.dy - group.dy) <= 1 &&
          boxesClose(group.box, other.box, 48, 36)
        ) {
          used[j] = 1;
          const totalFg = group.fgPixels + other.fgPixels;
          group = {
            box: unionBox(group.box, other.box),
            dx: Math.round((group.dx * group.fgPixels + other.dx * other.fgPixels) / totalFg),
            dy: Math.round((group.dy * group.fgPixels + other.dy * other.fgPixels) / totalFg),
            mad: (group.mad * group.fgPixels + other.mad * other.fgPixels) / totalFg,
            matchRatio:
              (group.matchRatio * group.fgPixels + other.matchRatio * other.fgPixels) / totalFg,
            fgPixels: totalFg,
          };
          changed = true;
        }
      }
    }
    const snapped = expandMovedBox(
      previous,
      current,
      changeMask,
      prevEdge,
      width,
      height,
      group.box,
      group.dx,
      group.dy,
    );
    mergedMoves.push({
      kind: "MOVED",
      box: snapped,
      to_box: {
        x: snapped.x + group.dx,
        y: snapped.y + group.dy,
        width: snapped.width,
        height: snapped.height,
      },
      dx: group.dx,
      dy: group.dy,
      match_pct: Math.round(group.matchRatio * 100),
      mad: Number(group.mad.toFixed(2)),
      fgPixels: group.fgPixels,
      bounce: null,
    });
  }

  // Mask out pixels already explained by confirmed MOVED elements (source + destination)
  const remainingMask = new Uint8Array(changeMask);
  for (const move of mergedMoves) {
    const rects = [move.box, move.to_box];
    for (const r of rects) {
      const rx0 = Math.max(0, r.x - 2);
      const ry0 = Math.max(0, r.y - 2);
      const rx1 = Math.min(width - 1, r.x + r.width + 1);
      const ry1 = Math.min(height - 1, r.y + r.height + 1);
      for (let y = ry0; y <= ry1; y += 1) {
        const row = y * width;
        for (let x = rx0; x <= rx1; x += 1) {
          // Only erase pixels that actually match across the move (leave mutations/overlaps visible!)
          const sx = x - move.dx;
          const sy = y - move.dy;
          const dx2 = x + move.dx;
          const dy2 = y + move.dy;
          let explained = false;
          if (dx2 >= 0 && dx2 < width && dy2 >= 0 && dy2 < height) {
            const pi = (row + x) * 3;
            const ci = (dy2 * width + dx2) * 3;
            if (
              Math.max(
                Math.abs(previous[pi] - current[ci]),
                Math.abs(previous[pi + 1] - current[ci + 1]),
                Math.abs(previous[pi + 2] - current[ci + 2]),
              ) <= 24
            ) {
              explained = true;
            }
          }
          if (!explained && sx >= 0 && sx < width && sy >= 0 && sy < height) {
            const pi = (sy * width + sx) * 3;
            const ci = (row + x) * 3;
            if (
              Math.max(
                Math.abs(previous[pi] - current[ci]),
                Math.abs(previous[pi + 1] - current[ci + 1]),
                Math.abs(previous[pi + 2] - current[ci + 2]),
              ) <= 24
            ) {
              explained = true;
            }
          }
          if (explained) {
            remainingMask[row + x] = 0;
          }
        }
      }
    }
  }

  // Cluster remaining changed pixels into separate UI regions (APPEARED / DISAPPEARED / MUTATED)
  const remDilated = dilateBinaryMask(remainingMask, width, height, 10, 5);
  const remBoxes = findConnectedBoxes(remDilated, remainingMask, width, height, 6);
  const staticRegions = remBoxes.map((box) => ({
    kind: classifyStaticRegion(previous, current, remainingMask, width, height, box),
    box,
    to_box: null,
    dx: 0,
    dy: 0,
    pixels: box.pixels,
  }));

  // Combine & sort: MOVED first (by area desc), then static regions (by pixel count desc), cap at 12
  mergedMoves.sort((a, b) => b.fgPixels - a.fgPixels);
  staticRegions.sort((a, b) => b.pixels - a.pixels);
  const combined = [...mergedMoves, ...staticRegions].slice(0, 12);

  // Attach native video coordinates alongside extracted-frame coordinates
  const toNativeBox = (b) => ({
    x: Math.round(b.x * scaleX),
    y: Math.round(b.y * scaleY),
    width: Math.round(b.width * scaleX),
    height: Math.round(b.height * scaleY),
  });
  return combined.map((region, idx) => ({
    id: region.kind === "MOVED" ? `M${idx + 1}` : `R${idx + 1}`,
    kind: region.kind,
    bbox: toNativeBox(region.box),
    to_bbox: region.to_box ? toNativeBox(region.to_box) : null,
    dx: Math.round(region.dx * scaleX),
    dy: Math.round(region.dy * scaleY),
    match_pct: region.match_pct ?? null,
    bounce: null,
    // Keep frame-space rects internally for rendering (stripped before JSON output)
    _box: region.box,
    _to_box: region.to_box,
  }));
}

function boxOverlapRatio(a, b) {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return 0;
  const inter = (x1 - x0) * (y1 - y0);
  const minArea = Math.min(a.width * a.height, b.width * b.height);
  return minArea > 0 ? inter / minArea : 0;
}

function detectBounces(transitions) {
  for (let i = 1; i < transitions.length; i += 1) {
    const currT = transitions[i];
    const currMoves = currT.regions.filter((r) => r.kind === "MOVED");
    if (currMoves.length === 0) continue;
    for (const cm of currMoves) {
      // Look back up to 3 transitions (within 1.5s) in case an unrelated toast/settle state
      // occurred while the shifted element stayed displaced before snapping back.
      for (let j = i - 1; j >= Math.max(0, i - 3); j -= 1) {
        const prevT = transitions[j];
        const heldS = currT.onset_t_s - prevT.onset_t_s;
        if (heldS > 1.5) break;
        const prevMoves = prevT.regions.filter((r) => r.kind === "MOVED");
        let matched = false;
        for (const pm of prevMoves) {
          const overlap = boxOverlapRatio(pm.to_bbox, cm.bbox);
          const reversesY =
            Math.abs(pm.dy) >= 4 &&
            Math.abs(cm.dy) >= 4 &&
            pm.dy * cm.dy < 0 &&
            Math.abs(pm.dy + cm.dy) <= Math.max(6, Math.abs(pm.dy) * 0.35);
          const reversesX =
            Math.abs(pm.dx) >= 4 &&
            Math.abs(cm.dx) >= 4 &&
            pm.dx * cm.dx < 0 &&
            Math.abs(pm.dx + cm.dx) <= Math.max(6, Math.abs(pm.dx) * 0.35);
          if (overlap >= 0.3 && (reversesY || reversesX)) {
            cm.bounce = {
              reverses_transition: `S${String(prevT.from_state).padStart(3, "0")}→S${String(prevT.to_state).padStart(3, "0")}`,
              prev_dx: pm.dx,
              prev_dy: pm.dy,
              held_ms: Math.round(heldS * 1000),
            };
            currT.has_bounce = true;
            matched = true;
            break;
          }
        }
        if (matched) break;
      }
    }
  }
}

function sampleMeanRgb(buf, pixelCount) {
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let i = 0; i < pixelCount; i += 17) {
    const bi = i * 3;
    r += buf[bi];
    g += buf[bi + 1];
    b += buf[bi + 2];
    count += 1;
  }
  return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

function rgbToHex(rgb) {
  return `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function findActualOnsetFrame(frames, fromState, toState, threshold, periodicPulseFrames) {
  // A burst-start state IS the exact onset frame of its burst.
  if (toState.kind === "burst-start") {
    return toState.frame;
  }
  // For a settled state, find the first non-pulse active frame after fromState
  // (avoids inflating 1-2 frame durations by --settle padding or matching skipped GOP pulses).
  const minActive = Math.max(0.05, threshold * 0.25);
  let best = null;
  for (let n = fromState.frame.n + 1; n <= toState.frame.n; n += 1) {
    if (periodicPulseFrames.has(n) || periodicPulseFrames.has(n - 1)) continue;
    if (frames[n].ydif >= threshold) {
      return frames[n];
    }
    if (frames[n].ydif >= minActive && best === null) {
      best = frames[n];
    }
  }
  return best ?? toState.frame;
}

async function measureTransitions(states, frameFiles, pixelThreshold, meta, frames, threshold, pulses) {
  const periodicPulseFrames = new Set(
    pulses.filter((p) => p.periodic).map((p) => p.frame),
  );
  const { width, height, decoded } = await decodeRgbFrames(frameFiles);
  const scaleX = meta.width / width;
  const scaleY = meta.height / height;
  const pixelCount = width * height;
  const transitions = [];
  const masks = [];

  for (let stateIndex = 1; stateIndex < states.length; stateIndex += 1) {
    const previous = decoded[stateIndex - 1];
    const current = decoded[stateIndex];
    const changeMask = new Uint8Array(pixelCount);
    let changed = 0;
    let deltaSum = 0;
    let maxDelta = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let pixelIndex = 0, byteIndex = 0; pixelIndex < pixelCount; pixelIndex += 1, byteIndex += 3) {
      const red = Math.abs(previous[byteIndex] - current[byteIndex]);
      const green = Math.abs(previous[byteIndex + 1] - current[byteIndex + 1]);
      const blue = Math.abs(previous[byteIndex + 2] - current[byteIndex + 2]);
      deltaSum += red + green + blue;
      const pixelDelta = Math.max(red, green, blue);
      if (pixelDelta > maxDelta) {
        maxDelta = pixelDelta;
      }
      if (pixelDelta > pixelThreshold) {
        changeMask[pixelIndex] = 1;
        changed += 1;
        const y = Math.floor(pixelIndex / width);
        const x = pixelIndex - y * width;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    const changedPct = (changed / pixelCount) * 100;
    const meanAbsRgb = deltaSum / (pixelCount * 3);
    const frameBbox =
      changed === 0
        ? null
        : {
            x: minX,
            y: minY,
            width: maxX - minX + 1,
            height: maxY - minY + 1,
          };
    const nativeBbox =
      frameBbox === null
        ? null
        : {
            x: Math.round(frameBbox.x * scaleX),
            y: Math.round(frameBbox.y * scaleY),
            width: Math.round(frameBbox.width * scaleX),
            height: Math.round(frameBbox.height * scaleY),
          };
    const regions =
      changed > 0
        ? analyzeRegionsAndMotion(
            previous,
            current,
            changeMask,
            width,
            height,
            scaleX,
            scaleY,
          )
        : [];
    const movedCount = regions.filter((r) => r.kind === "MOVED").length;
    let status = "CHANGED";
    let toneShift = null;
    if (changed === 0) {
      if (meanAbsRgb >= 1.5) {
        status = "TONE SHIFT";
        const prevRgb = sampleMeanRgb(previous, pixelCount);
        const currRgb = sampleMeanRgb(current, pixelCount);
        const prevLuma = Math.round(prevRgb[0] * 0.299 + prevRgb[1] * 0.587 + prevRgb[2] * 0.114);
        const currLuma = Math.round(currRgb[0] * 0.299 + currRgb[1] * 0.587 + currRgb[2] * 0.114);
        toneShift = {
          from_hex: rgbToHex(prevRgb),
          to_hex: rgbToHex(currRgb),
          from_luma: prevLuma,
          to_luma: currLuma,
          direction: currLuma < prevLuma ? "darker" : currLuma > prevLuma ? "lighter" : "hue shift",
        };
      } else {
        status = "NO VISIBLE CHANGE";
      }
    } else if (changedPct < 0.05) {
      status = "TINY CHANGE";
    } else if (movedCount > 0) {
      status = "MOVED";
    }

    const fromState = states[stateIndex - 1];
    const toState = states[stateIndex];
    const onset = findActualOnsetFrame(frames, fromState, toState, threshold, periodicPulseFrames);
    const onsetElapsedS = Math.max(0, onset.t - fromState.frame.t);

    transitions.push({
      from_state: stateIndex - 1,
      to_state: stateIndex,
      from_frame: fromState.frame.n,
      to_frame: toState.frame.n,
      onset_frame: onset.n,
      from_t_s: fromState.frame.t,
      to_t_s: toState.frame.t,
      onset_t_s: onset.t,
      elapsed_s: toState.frame.t - fromState.frame.t,
      onset_elapsed_s: onsetElapsedS,
      changed_pixels: changed,
      total_pixels: pixelCount,
      changed_pct: changedPct,
      mean_abs_rgb: meanAbsRgb,
      max_channel_delta: maxDelta,
      tone_shift: toneShift,
      bbox: nativeBbox,
      _frameBbox: frameBbox,
      regions,
      has_bounce: false,
      status,
    });
    masks.push(changeMask);
  }

  detectBounces(transitions);
  for (const t of transitions) {
    if (t.has_bounce) {
      t.status = "BOUNCE";
    }
  }
  return { width, height, decoded, transitions, masks };
}

function transitionFilename(transition) {
  return `S${String(transition.from_state).padStart(3, "0")}-to-S${String(
    transition.to_state,
  ).padStart(3, "0")}_t${transition.from_t_s
    .toFixed(3)
    .padStart(7, "0")}s-to-t${transition.to_t_s
    .toFixed(3)
    .padStart(7, "0")}s.png`;
}

function formatMoveDelta(dx, dy) {
  const parts = [];
  if (dx !== 0) parts.push(`${dx > 0 ? "→" : "←"}${Math.abs(dx)}`);
  if (dy !== 0) parts.push(`${dy > 0 ? "↓" : "↑"}${Math.abs(dy)}`);
  return parts.join(" ") || "0";
}

function renderDiffOverlayRgb(previous, current, changeMask, transition, width, height) {
  const n = width * height;
  // Estimate average brightness of current frame so dark-mode UI stays legible
  let lumaSum = 0;
  for (let i = 0; i < n; i += 17) {
    const bi = i * 3;
    lumaSum += (current[bi] + current[bi + 1] + current[bi + 2]) / 3;
  }
  const meanLuma = lumaSum / Math.ceil(n / 17);
  const isDarkUi = meanLuma < 85;

  const out = new Uint8Array(n * 3);
  if (transition.status === "TONE SHIFT") {
    // Contrast-boosted heatmap for sub-threshold global tone shifts
    for (let i = 0; i < n; i += 1) {
      const bi = i * 3;
      const dr = Math.abs(previous[bi] - current[bi]);
      const dg = Math.abs(previous[bi + 1] - current[bi + 1]);
      const db = Math.abs(previous[bi + 2] - current[bi + 2]);
      const amp = Math.min(255, Math.max(dr, dg, db) * 8);
      out[bi] = Math.min(255, Math.round(current[bi] * 0.4 + amp * 0.85));
      out[bi + 1] = Math.min(255, Math.round(current[bi + 1] * 0.4 + amp * 0.55));
      out[bi + 2] = Math.min(255, Math.round(current[bi + 2] * 0.4 + amp * 0.15));
    }
    return out;
  }

  // Dilate change mask by 1px for crisp visibility
  const displayMask = dilateBinaryMask(changeMask, width, height, 1, 1);

  for (let i = 0; i < n; i += 1) {
    const bi = i * 3;
    if (displayMask[i]) {
      out[bi] = 0;
      out[bi + 1] = 240;
      out[bi + 2] = 132;
    } else if (isDarkUi) {
      // Preserve dark UI chrome & text contrast instead of crushing to black
      const gray = Math.round(
        current[bi] * 0.299 + current[bi + 1] * 0.587 + current[bi + 2] * 0.114,
      );
      const lift = Math.min(255, Math.round(14 + gray * 0.65));
      out[bi] = lift;
      out[bi + 1] = lift;
      out[bi + 2] = lift;
    } else {
      const gray = Math.round(
        current[bi] * 0.299 + current[bi + 1] * 0.587 + current[bi + 2] * 0.114,
      );
      const dim = Math.round(gray * 0.42);
      out[bi] = dim;
      out[bi + 1] = dim;
      out[bi + 2] = dim;
    }
  }

  // Draw per-region bounding boxes + motion vectors
  const COLOR_MOVED = [0, 229, 255];
  const COLOR_BOUNCE = [255, 79, 216];
  const COLOR_APPEARED = [0, 255, 136];
  const COLOR_DISAPPEARED = [255, 112, 67];
  const COLOR_MUTATED = [170, 225, 90];
  const COLOR_TINY = [255, 224, 71];
  const TAG_BG = [14, 14, 16];

  for (const r of transition.regions) {
    const box = r._box;
    if (r.kind === "MOVED") {
      const color = r.bounce ? COLOR_BOUNCE : COLOR_MOVED;
      const toBox = r._to_box;
      // Dashed box at source position, solid box at destination position
      strokeDashedRect(out, width, height, box.x - 1, box.y - 1, box.width + 2, box.height + 2, color, 5, 0.75);
      strokeRect(out, width, height, toBox.x - 2, toBox.y - 2, toBox.width + 4, toBox.height + 4, color, 2, 1);
      // Motion arrow from old center to new center
      const cx0 = box.x + box.width / 2;
      const cy0 = box.y + box.height / 2;
      const cx1 = toBox.x + toBox.width / 2;
      const cy1 = toBox.y + toBox.height / 2;
      drawArrow(out, width, height, cx0, cy0, cx1, cy1, color, 2);
      const tag = `${r.bounce ? "BOUNCE " : ""}${formatMoveDelta(r.dx, r.dy)}px`;
      const tagY = Math.max(4, toBox.y - 20);
      const tagX = Math.max(4, Math.min(width - tag.length * 12 - 12, toBox.x));
      drawBitmapText(out, width, height, tag, tagX, tagY, color, 2, TAG_BG);
    } else if (transition.status !== "TINY CHANGE") {
      const color =
        r.kind === "APPEARED"
          ? COLOR_APPEARED
          : r.kind === "DISAPPEARED"
            ? COLOR_DISAPPEARED
            : COLOR_MUTATED;
      strokeRect(out, width, height, box.x - 2, box.y - 2, box.width + 4, box.height + 4, color, 1, 0.85);
    }
  }

  if (transition.status === "TINY CHANGE" && transition._frameBbox) {
    const b = transition._frameBbox;
    const margin = 10;
    const bx = Math.max(0, b.x - margin);
    const by = Math.max(0, b.y - margin);
    const bw = Math.min(width - bx, b.width + margin * 2);
    const bh = Math.min(height - by, b.height + margin * 2);
    strokeRect(out, width, height, bx, by, bw, bh, COLOR_TINY, 2, 1);
  }

  return out;
}

async function renderTriptychAndDiffThumb({
  previous,
  current,
  changeMask,
  transition,
  output,
  width,
  height,
  pixelThreshold,
}) {
  const overlayFull = renderDiffOverlayRgb(
    previous,
    current,
    changeMask,
    transition,
    width,
    height,
  );

  // Scale panels for readable triptych (max 800px per panel so 3-across stays sharp)
  const panelW = Math.min(width, DEFAULT_TRIPTYCH_PANEL_WIDTH);
  const panelH = Math.round((height * panelW) / width);
  const prevPanel = resizeRgbBilinear(previous, width, height, panelW, panelH);
  const currPanel = resizeRgbBilinear(current, width, height, panelW, panelH);
  const diffPanel = resizeRgbBilinear(overlayFull, width, height, panelW, panelH);

  const headerH = 38;
  const footerH = 34;
  const totalH = panelH + headerH + footerH;
  const gap = 4;
  const totalW = panelW * 3 + gap * 2;
  const canvas = new Uint8Array(totalW * totalH * 3);
  fillRect(canvas, totalW, totalH, 0, 0, totalW, totalH, [17, 17, 19], 1);

  const x0 = 0;
  const x1 = panelW + gap;
  const x2 = (panelW + gap) * 2;
  blitRgb(canvas, totalW, totalH, prevPanel, panelW, panelH, x0, headerH);
  blitRgb(canvas, totalW, totalH, currPanel, panelW, panelH, x1, headerH);
  blitRgb(canvas, totalW, totalH, diffPanel, panelW, panelH, x2, headerH);

  const sFrom = `S${String(transition.from_state).padStart(3, "0")}`;
  const sTo = `S${String(transition.to_state).padStart(3, "0")}`;
  const WHITE = [245, 245, 245];
  const SUB = [180, 180, 185];
  const STATUS_COLOR =
    transition.status === "BOUNCE"
      ? [255, 79, 216]
      : transition.status === "MOVED"
        ? [0, 229, 255]
        : transition.status === "TONE SHIFT"
          ? [255, 184, 77]
          : transition.status === "TINY CHANGE"
            ? [255, 224, 71]
            : WHITE;

  drawBitmapText(
    canvas,
    totalW,
    totalH,
    `PREVIOUS  ${sFrom}  f${transition.from_frame}  t=${transition.from_t_s.toFixed(3)}s`,
    x0 + 10,
    12,
    WHITE,
    2,
  );
  drawBitmapText(
    canvas,
    totalW,
    totalH,
    `CURRENT   ${sTo}  f${transition.to_frame}  t=${transition.to_t_s.toFixed(3)}s`,
    x1 + 10,
    12,
    WHITE,
    2,
  );
  drawBitmapText(
    canvas,
    totalW,
    totalH,
    `DIFF ${sFrom}→${sTo}  ${transition.status}  (>${pixelThreshold} RGB)`,
    x2 + 10,
    12,
    STATUS_COLOR,
    2,
  );

  const moveSummary = transition.regions
    .filter((r) => r.kind === "MOVED")
    .slice(0, 2)
    .map((r) => `${r.bbox.x},${r.bbox.y} ${formatMoveDelta(r.dx, r.dy)}px`)
    .join(" | ");
  const diffFooter = moveSummary
    ? `moved: ${moveSummary}`
    : `${formatFixed(transition.changed_pct, 3)}% | meanRGB ${transition.mean_abs_rgb.toFixed(2)} | ${transition.regions.length} regions`;

  drawBitmapText(canvas, totalW, totalH, "reference state", x0 + 10, headerH + panelH + 10, SUB, 2);
  drawBitmapText(
    canvas,
    totalW,
    totalH,
    `elapsed ${(transition.elapsed_s * 1000).toFixed(0)} ms`,
    x1 + 10,
    headerH + panelH + 10,
    SUB,
    2,
  );
  drawBitmapText(canvas, totalW, totalH, diffFooter.slice(0, 62), x2 + 10, headerH + panelH + 10, WHITE, 2);

  await encodeRgbToPng(canvas, totalW, totalH, output);

  // Return a labeled tile for diff-contact-sheet.png (560px wide)
  const tileW = 560;
  const tileImgH = Math.round((height * tileW) / width);
  const tileHeaderH = 28;
  const tileH = tileImgH + tileHeaderH;
  const tile = new Uint8Array(tileW * tileH * 3);
  fillRect(tile, tileW, tileH, 0, 0, tileW, tileH, [20, 20, 24], 1);
  const diffSmall = resizeRgbBilinear(overlayFull, width, height, tileW, tileImgH);
  blitRgb(tile, tileW, tileH, diffSmall, tileW, tileImgH, 0, tileHeaderH);
  const tileLabel = `${sFrom}→${sTo} ${transition.to_t_s.toFixed(2)}s ${transition.status}`;
  drawBitmapText(tile, tileW, tileH, tileLabel.slice(0, 44), 8, 7, STATUS_COLOR, 2);
  return { tile, tileW, tileH };
}

async function buildLabeledContactSheet(states, decoded, width, height, outDir) {
  const tileW = Math.min(width, 640);
  const tileImgH = Math.round((height * tileW) / width);
  const headerH = 26;
  const tileH = tileImgH + headerH;
  const pad = 6;
  const margin = 8;
  const columns = Math.max(1, Math.ceil(Math.sqrt((states.length * 16) / 9)));
  const rows = Math.ceil(states.length / columns);
  const sheetW = margin * 2 + columns * tileW + (columns - 1) * pad;
  const sheetH = margin * 2 + rows * tileH + (rows - 1) * pad;
  const sheet = new Uint8Array(sheetW * sheetH * 3);
  fillRect(sheet, sheetW, sheetH, 0, 0, sheetW, sheetH, [26, 26, 30], 1);

  for (let i = 0; i < states.length; i += 1) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const ox = margin + col * (tileW + pad);
    const oy = margin + row * (tileH + pad);
    fillRect(sheet, sheetW, sheetH, ox, oy, tileW, headerH, [14, 14, 18], 1);
    const small = resizeRgbBilinear(decoded[i], width, height, tileW, tileImgH);
    blitRgb(sheet, sheetW, sheetH, small, tileW, tileImgH, ox, oy + headerH);
    const tag = `S${String(i).padStart(3, "0")} f${states[i].frame.n} t=${states[i].frame.t.toFixed(2)}s${states[i].kind === "burst-start" ? " [START]" : ""}`;
    const color = states[i].kind === "burst-start" ? [255, 196, 86] : [240, 240, 244];
    drawBitmapText(sheet, sheetW, sheetH, tag, ox + 8, oy + 6, color, 2);
  }
  const sheetPath = path.join(outDir, "contact-sheet.png");
  await encodeRgbToPng(sheet, sheetW, sheetH, sheetPath);
  return { sheetPath, columns, rows };
}

async function runPool(tasks, workers) {
  let nextIndex = 0;
  const workerTasks = Array.from(
    { length: Math.min(workers, Math.max(1, tasks.length)) },
    async () => {
      while (nextIndex < tasks.length) {
        const index = nextIndex;
        nextIndex += 1;
        await tasks[index]();
      }
    },
  );
  await Promise.all(workerTasks);
}

async function buildStaticDiffs({
  decoded,
  masks,
  transitions,
  outDir,
  pixelThreshold,
  width,
  height,
  workers,
}) {
  const diffDir = path.join(outDir, "diffs");
  await removePngs(diffDir);
  const diffFiles = transitions.map((transition) => {
    const filename = transitionFilename(transition);
    transition.file = `diffs/${filename}`;
    return path.join(diffDir, filename);
  });
  const tiles = new Array(transitions.length);
  await runPool(
    transitions.map((transition, index) => async () => {
      tiles[index] = await renderTriptychAndDiffThumb({
        previous: decoded[transition.from_state],
        current: decoded[transition.to_state],
        changeMask: masks[index],
        transition,
        output: diffFiles[index],
        width,
        height,
        pixelThreshold,
      });
    }),
    workers,
  );

  const sheetPath = path.join(outDir, "diff-contact-sheet.png");
  if (diffFiles.length === 0) {
    await rm(sheetPath, { force: true });
    return { diffFiles, diffSheet: null, diffColumns: 0, diffRows: 0 };
  }
  const { tileW, tileH } = tiles[0];
  const pad = 6;
  const margin = 8;
  const columns = Math.max(1, Math.ceil(Math.sqrt((tiles.length * 16) / 9)));
  const rows = Math.ceil(tiles.length / columns);
  const sheetW = margin * 2 + columns * tileW + (columns - 1) * pad;
  const sheetH = margin * 2 + rows * tileH + (rows - 1) * pad;
  const sheet = new Uint8Array(sheetW * sheetH * 3);
  fillRect(sheet, sheetW, sheetH, 0, 0, sheetW, sheetH, [12, 12, 14], 1);
  for (let i = 0; i < tiles.length; i += 1) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const ox = margin + col * (tileW + pad);
    const oy = margin + row * (tileH + pad);
    blitRgb(sheet, sheetW, sheetH, tiles[i].tile, tileW, tileH, ox, oy);
  }
  await encodeRgbToPng(sheet, sheetW, sheetH, sheetPath);
  return { diffFiles, diffSheet: sheetPath, diffColumns: columns, diffRows: rows };
}

function formatGeneral(value) {
  return Number(value).toString();
}

async function writeTimelineSvg(frames, bursts, states, threshold, output, title) {
  const width = 1280;
  const height = 400;
  const marginLeft = 64;
  const marginRight = 24;
  const marginTop = 64;
  const marginBottom = 74;
  const plotWidth = width - marginLeft - marginRight;
  const plotHeight = height - marginTop - marginBottom;
  const timeMax = frames.at(-1).t || 1;
  const yMax =
    Math.max(Math.max(...frames.map((frame) => frame.ydif)), threshold) * 1.08 || 1;
  const scaleX = (time) => marginLeft + (time / timeMax) * plotWidth;
  const scaleY = (value) => marginTop + plotHeight - (value / yMax) * plotHeight;
  const elements = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, -apple-system, sans-serif">`,
    `<rect width="${width}" height="${height}" fill="${SURFACE}"/>`,
    `<text x="${marginLeft}" y="26" font-size="16" font-weight="600" fill="${INK}">${title}</text>`,
    `<text x="${marginLeft}" y="44" font-size="12" fill="${INK2}">Mean per-frame luma change (YDIF, 0–255) · shaded = change burst · ticks = captured visual state</text>`,
  ];
  for (const burst of bursts) {
    const x0 = scaleX(burst.start.t);
    const x1 = scaleX(burst.end.t);
    elements.push(
      `<rect x="${x0.toFixed(1)}" y="${marginTop}" width="${Math.max(
        x1 - x0,
        1.5,
      ).toFixed(1)}" height="${plotHeight}" fill="${SERIES_WASH}" opacity="0.55"/>`,
    );
  }
  for (let index = 0; index < 5; index += 1) {
    const value = (yMax * index) / 4;
    const y = scaleY(value);
    elements.push(
      `<line x1="${marginLeft}" y1="${y.toFixed(1)}" x2="${
        marginLeft + plotWidth
      }" y2="${y.toFixed(1)}" stroke="${GRID}" stroke-width="1"/>`,
      `<text x="${marginLeft - 8}" y="${(y + 4).toFixed(
        1,
      )}" font-size="11" fill="${MUTED}" text-anchor="end" style="font-variant-numeric: tabular-nums">${value.toFixed(
        1,
      )}</text>`,
    );
  }
  const step = Math.max(1, Math.round(timeMax / 8));
  for (let time = 0; time <= timeMax; time += step) {
    const x = scaleX(time);
    elements.push(
      `<text x="${x.toFixed(1)}" y="${
        marginTop + plotHeight + 18
      }" font-size="11" fill="${MUTED}" text-anchor="middle" style="font-variant-numeric: tabular-nums">${formatGeneral(
        time,
      )}s</text>`,
    );
  }
  elements.push(
    `<line x1="${marginLeft}" y1="${marginTop + plotHeight}" x2="${
      marginLeft + plotWidth
    }" y2="${marginTop + plotHeight}" stroke="${BASE}" stroke-width="1"/>`,
  );
  const thresholdY = scaleY(threshold);
  elements.push(
    `<line x1="${marginLeft}" y1="${thresholdY.toFixed(1)}" x2="${
      marginLeft + plotWidth
    }" y2="${thresholdY.toFixed(1)}" stroke="${MUTED}" stroke-width="1" stroke-dasharray="4 4"/>`,
    `<text x="${marginLeft + plotWidth}" y="${(thresholdY - 5).toFixed(
      1,
    )}" font-size="11" fill="${MUTED}" text-anchor="end">threshold ${formatGeneral(
      threshold,
    )}</text>`,
  );
  const points = frames
    .map(
      (frame) =>
        `${scaleX(frame.t).toFixed(1)},${scaleY(Math.min(frame.ydif, yMax)).toFixed(1)}`,
    )
    .join(" ");
  elements.push(
    `<polyline points="${points}" fill="none" stroke="${SERIES}" stroke-width="2" stroke-linejoin="round"/>`,
  );
  for (const state of states) {
    const x = scaleX(state.frame.t);
    elements.push(
      `<line x1="${x.toFixed(1)}" y1="${marginTop + plotHeight}" x2="${x.toFixed(
        1,
      )}" y2="${marginTop + plotHeight + 8}" stroke="${MARKER}" stroke-width="2"/>`,
    );
  }
  const legendY = height - 26;
  elements.push(
    `<line x1="${marginLeft}" y1="${legendY}" x2="${
      marginLeft + 22
    }" y2="${legendY}" stroke="${SERIES}" stroke-width="2"/>`,
    `<text x="${marginLeft + 28}" y="${legendY + 4}" font-size="12" fill="${INK2}">frame difference</text>`,
    `<rect x="${marginLeft + 140}" y="${legendY - 7}" width="22" height="14" fill="${SERIES_WASH}" opacity="0.55"/>`,
    `<text x="${marginLeft + 168}" y="${legendY + 4}" font-size="12" fill="${INK2}">change burst</text>`,
    `<line x1="${marginLeft + 268}" y1="${legendY - 5}" x2="${
      marginLeft + 268
    }" y2="${legendY + 5}" stroke="${MARKER}" stroke-width="2"/>`,
    `<text x="${marginLeft + 276}" y="${legendY + 4}" font-size="12" fill="${INK2}">captured state</text>`,
    "</svg>",
  );
  await writeFile(output, elements.join("\n"));
}

function literalTemplate(strings) {
  return strings.raw[0].replaceAll("\\`", "`").replaceAll("\\${", "${");
}

const VISUALIZER_TEMPLATE = literalTemplate`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
  :root {
    color-scheme: dark;
    --page: #0d0d0d; --surface: #1a1a19; --ink: #ffffff; --ink2: #c3c2b7;
    --muted: #898781; --grid: #2c2c2a; --blue: #3987e5; --orange: #d95926;
    --green: #00ff88; --cyan: #00e5ff; --magenta: #ff4fd8;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page); color: var(--ink);
         font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
  header { padding: 14px 20px 10px; }
  header h1 { font-size: 16px; margin: 0; font-weight: 600; }
  header p { margin: 2px 0 0; color: var(--ink2); font-size: 12px; }
  #stage { display: flex; justify-content: center; background: #000;
           border-block: 1px solid var(--grid); }
  #frameWrap { position: relative; font-size: 0; }
  #frame { max-width: 100vw; max-height: 66vh; }
  #diff { position: absolute; inset: 0; width: 100%; height: 100%;
          pointer-events: none; display: none; }
  .flashing #diff { animation: flashPulse 0.8s ease-in-out infinite; }
  @keyframes flashPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.2; } }
  #controls { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center;
              padding: 10px 20px; }
  button, select { background: var(--surface); color: var(--ink);
    border: 1px solid var(--grid); border-radius: 6px; padding: 5px 12px;
    font: inherit; cursor: pointer; }
  button:hover, select:hover { border-color: var(--muted); }
  button.on { border-color: var(--green); color: var(--green); }
  label { color: var(--ink2); display: inline-flex; gap: 6px; align-items: center; }
  input[type=range] { accent-color: var(--blue); width: 120px; }
  #info { color: var(--ink2); font-variant-numeric: tabular-nums; }
  #diffpct { color: var(--green); font-variant-numeric: tabular-nums; }
  #tlwrap { margin: 4px 20px 8px; cursor: ew-resize; touch-action: none;
            background: var(--surface); border: 1px solid var(--grid);
            border-radius: 8px; padding: 4px 6px; }
  #tl { display: block; width: 100%; height: 76px; }
  #tlmeta { display: flex; justify-content: space-between; padding: 0 22px 12px;
            color: var(--muted); font-size: 12px;
            font-variant-numeric: tabular-nums; }
  footer { padding: 0 20px 16px; color: var(--muted); font-size: 12px; }
  kbd { background: var(--surface); border: 1px solid var(--grid);
        border-radius: 4px; padding: 0 5px; font-family: inherit; }
</style>
</head>
<body>
<header>
  <h1>__TITLE__</h1>
  <p id="meta"></p>
</header>
<div id="stage"><div id="frameWrap">
  <img id="frame" alt="captured state frame"><canvas id="diff"></canvas>
</div></div>
<div id="controls">
  <button id="btnPrev" title="previous state (←)">←</button>
  <button id="btnNext" title="next state (→)">→</button>
  <button id="btnDiff" title="toggle diff mode (D)">Diff</button>
  <button id="btnFlash" title="toggle flashing (F)">Flash</button>
  <label>vs <select id="refsel">
    <option value="prev" selected>previous state</option>
    <option value="first">first state</option>
    <option value="pinned">pinned state</option>
  </select></label>
  <button id="btnPin" title="pin current state as diff reference (P)">Pin</button>
  <label>sensitivity <input type="range" id="thr" min="4" max="80" value="24"></label>
  <span id="diffpct"></span>
</div>
<div id="tlwrap"><svg id="tl" viewBox="0 0 1000 76" preserveAspectRatio="none"
  xmlns="http://www.w3.org/2000/svg"></svg></div>
<div id="tlmeta"><span id="info"></span><span id="scrubt"></span></div>
<footer>Scrub or click the timeline (orange ticks = captured states, shaded =
change bursts, blue = frame difference). <kbd>←</kbd><kbd>→</kbd> step ·
<kbd>D</kbd> diff · <kbd>F</kbd> flash · <kbd>P</kbd> pin reference.
Diff mode paints every changed pixel bright green over the dimmed frame.</footer>
<script>
'use strict';
const DATA = __DATA__;
const $ = id => document.getElementById(id);
const S = DATA.states, N = S.length, DUR = DATA.video.duration_s;
const img = $('frame'), cv = $('diff'), ctx = cv.getContext('2d');
let cur = 0, diffOn = false, flashOn = true, refMode = 'prev', pinned = 0;
let thr = 24, ready = false;

$('meta').textContent = \`\${DATA.video.width}×\${DATA.video.height} · \` +
  \`\${DUR.toFixed(2)}s · \${N} captured states · \` +
  \`\${DATA.bursts.length} change bursts · diff threshold \${DATA.threshold}\`;

const imgs = S.map(s => { const m = new Image(); m.src = s.src; return m; });
Promise.all(imgs.map(m => m.decode().catch(() => {}))).then(() => {
  ready = true; render();
});

const fmtT = t => t.toFixed(3) + 's';

function refIdx() {
  if (refMode === 'first') return cur > 0 ? 0 : -1;
  if (refMode === 'pinned') return pinned !== cur ? pinned : -1;
  return cur - 1;
}

function grab(m, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(m, 0, 0, w, h);
  return x.getImageData(0, 0, w, h).data;
}

function drawDiff() {
  const b = imgs[cur], ri = refIdx();
  const w = b.naturalWidth, h = b.naturalHeight;
  cv.width = w; cv.height = h;
  ctx.clearRect(0, 0, w, h);
  if (ri < 0) { $('diffpct').textContent = 'no reference state'; return; }
  const da = grab(imgs[ri], w, h), db = grab(b, w, h);
  const n = w * h, mask = new Uint8Array(n);
  let count = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const d = Math.max(Math.abs(da[p] - db[p]), Math.abs(da[p + 1] - db[p + 1]),
                       Math.abs(da[p + 2] - db[p + 2]));
    if (d > thr) { mask[i] = 1; count++; }
  }
  const mx = new Uint8Array(n), my = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const i = r + x;
      if (mask[i] || (x > 0 && mask[i - 1]) || (x < w - 1 && mask[i + 1])) mx[i] = 1;
    }
  }
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const i = r + x;
      if (mx[i] || (y > 0 && mx[i - w]) || (y < h - 1 && mx[i + w])) my[i] = 1;
    }
  }
  const out = ctx.createImageData(w, h), od = out.data;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (my[i]) { od[p] = 0; od[p + 1] = 255; od[p + 2] = 136; od[p + 3] = 225; }
  }
  ctx.putImageData(out, 0, 0);
  $('diffpct').textContent =
    (100 * count / n).toFixed(2) + '% of pixels changed vs t=' + fmtT(S[ri].t);
}

function buildTimeline() {
  const W = 1000, H = 76, parts = [];
  const ymax = Math.max(1e-6, ...DATA.curve.map(c => c[1]));
  DATA.bursts.forEach(b => {
    const x0 = b.s / DUR * W, x1 = Math.max(b.e / DUR * W, x0 + 1.4);
    parts.push(\`<rect x="\${x0.toFixed(1)}" y="0" width="\${(x1 - x0).toFixed(1)}" \` +
      \`height="\${H}" fill="#3987e5" opacity="0.16"/>\`);
  });
  const pts = DATA.curve.map(c =>
    \`\${(c[0] / DUR * W).toFixed(1)},\${(H - 8 - c[1] / ymax * (H - 24)).toFixed(1)}\`
  ).join(' ');
  parts.push(\`<polyline points="\${pts}" fill="none" stroke="#3987e5" \` +
    \`stroke-width="1.2" opacity="0.9" vector-effect="non-scaling-stroke"/>\`);
  S.forEach((s, i) => {
    const x = (s.t / DUR * W).toFixed(1);
    parts.push(\`<line class="tick" data-i="\${i}" x1="\${x}" y1="\${H - 16}" \` +
      \`x2="\${x}" y2="\${H}" stroke="#d95926" stroke-width="3.5" \` +
      \`vector-effect="non-scaling-stroke"><title>state \${i} · \` +
      \`t=\${fmtT(s.t)}</title></line>\`);
  });
  parts.push(\`<line id="playhead" x1="0" y1="0" x2="0" y2="\${H}" \` +
    \`stroke="#ffffff" stroke-width="1.5" vector-effect="non-scaling-stroke"/>\`);
  $('tl').innerHTML = parts.join('');
}

function render() {
  if (!ready) return;
  const s = S[cur];
  img.src = s.src;
  $('info').textContent = \`S\${String(cur).padStart(3, '0')}/\${N - 1} · t=\${fmtT(s.t)} · \` +
    \`held \${Math.round((s.held_until - s.t) * 1000)}ms · \${s.why}\`;
  document.querySelectorAll('.tick').forEach(el =>
    el.setAttribute('stroke', +el.dataset.i === cur ? '#ffffff' : '#d95926'));
  const x = (s.t / DUR * 1000).toFixed(1);
  const ph = $('playhead');
  ph.setAttribute('x1', x); ph.setAttribute('x2', x);
  cv.style.display = diffOn ? 'block' : 'none';
  img.style.opacity = diffOn ? 0.55 : 1;
  $('btnDiff').classList.toggle('on', diffOn);
  $('btnFlash').classList.toggle('on', flashOn);
  $('frameWrap').classList.toggle('flashing', diffOn && flashOn);
  if (diffOn) drawDiff(); else $('diffpct').textContent = '';
}

function step(d) { cur = Math.min(N - 1, Math.max(0, cur + d)); render(); }
function toggleDiff() { diffOn = !diffOn; render(); }

$('btnPrev').onclick = () => step(-1);
$('btnNext').onclick = () => step(1);
$('btnDiff').onclick = toggleDiff;
$('btnFlash').onclick = () => { flashOn = !flashOn; render(); };
$('btnPin').onclick = () => {
  pinned = cur; refMode = 'pinned'; $('refsel').value = 'pinned'; render();
};
$('refsel').onchange = e => { refMode = e.target.value; render(); };
$('thr').oninput = e => { thr = +e.target.value; if (diffOn) drawDiff(); };

const tlwrap = $('tlwrap');
let scrubbing = false;
function scrubTo(ev) {
  const r = tlwrap.getBoundingClientRect();
  const t = Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1) * DUR;
  $('scrubt').textContent = 'scrub ' + fmtT(t);
  let i = 0;
  S.forEach((s, k) => { if (s.t <= t) i = k; });
  if (i !== cur) { cur = i; render(); }
}
tlwrap.addEventListener('pointerdown', e => {
  scrubbing = true; tlwrap.setPointerCapture(e.pointerId); scrubTo(e);
});
tlwrap.addEventListener('pointermove', e => { if (scrubbing) scrubTo(e); });
tlwrap.addEventListener('pointerup', () => { scrubbing = false; });

addEventListener('keydown', e => {
  if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
  else if (e.key === 'd' || e.key === 'D') toggleDiff();
  else if (e.key === 'f' || e.key === 'F') { flashOn = !flashOn; render(); }
  else if (e.key === 'p' || e.key === 'P') $('btnPin').onclick();
});

buildTimeline();
render();
</script>
</body>
</html>
`;

function rounded(value, places) {
  return Number(value.toFixed(places));
}

async function writeVisualizer(outDir, meta, frames, bursts, states, threshold, frameFiles) {
  const sizes = await Promise.all(frameFiles.map((file) => stat(file)));
  const total = sizes.reduce((sum, item) => sum + item.size, 0);
  const embed = total <= 25 * 1024 * 1024;
  const contents = embed
    ? await Promise.all(frameFiles.map((file) => readFile(file)))
    : [];
  const visualizerStates = states.map((state, index) => {
    const heldUntil =
      index + 1 < states.length ? states[index + 1].frame.t : meta.duration_s;
    const filename = path.basename(frameFiles[index]);
    return {
      t: rounded(state.frame.t, 4),
      held_until: rounded(heldUntil, 4),
      why: state.why,
      file: filename,
      src: embed
        ? `data:image/png;base64,${contents[index].toString("base64")}`
        : `frames/${filename}`,
    };
  });
  const duration = frames.at(-1).t || 1;
  const buckets = new Map();
  for (const frame of frames) {
    const bucket = Math.min(Math.floor((frame.t / duration) * 1500), 1499);
    if (!buckets.has(bucket) || frame.ydif > buckets.get(bucket)[1]) {
      buckets.set(bucket, [frame.t, frame.ydif]);
    }
  }
  const curve = [...buckets.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, [time, difference]]) => [rounded(time, 3), rounded(difference, 4)]);
  const data = {
    video: {
      width: meta.width,
      height: meta.height,
      duration_s: meta.duration_s,
    },
    threshold: rounded(threshold, 3),
    states: visualizerStates,
    bursts: bursts.map((burst) => ({
      s: rounded(burst.start.t, 3),
      e: rounded(burst.end.t, 3),
      peak: rounded(burst.peak.ydif, 2),
    })),
    curve,
  };
  const title = `Contact sheet — ${path.basename(meta.path)}`;
  const html = VISUALIZER_TEMPLATE.replaceAll("__TITLE__", title).replace(
    "__DATA__",
    JSON.stringify(data),
  );
  await writeFile(path.join(outDir, "visualizer.html"), html);
  if (!embed) {
    console.log(
      `frames total ${Math.floor(total / 1048576)}MB > 25MB: visualizer references frames/ by path — serve the folder (for example, npx serve .) for diff mode`,
    );
  }
  return embed;
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csv(rows) {
  return `${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

function findStateInterval(states, frameN) {
  for (let i = 1; i < states.length; i += 1) {
    if (frameN > states[i - 1].frame.n && frameN <= states[i].frame.n) {
      return `S${String(i - 1).padStart(3, "0")}→S${String(i).padStart(3, "0")}`;
    }
  }
  return `after S${String(states.length - 1).padStart(3, "0")}`;
}

function stripInternalRegionFields(region) {
  const { _box, _to_box, ...clean } = region;
  return clean;
}

async function writeOutputs({
  outDir,
  meta,
  frames,
  bursts,
  pulses,
  subThreshold,
  states,
  dropped,
  threshold,
  frameFiles,
  sheet,
  transitions,
  pixelThreshold,
  diffSheet,
  maxFrames,
  frameWidth,
  frameHeight,
}) {
  await writeFile(
    path.join(outDir, "diff.csv"),
    csv([
      ["frame", "pts_time_s", "ydif"],
      ...frames.map((frame) => [
        frame.n,
        frame.t.toFixed(4),
        frame.ydif.toFixed(4),
      ]),
    ]),
  );
  await writeFile(
    path.join(outDir, "transitions.csv"),
    csv([
      [
        "from_state",
        "to_state",
        "from_frame",
        "to_frame",
        "from_time_s",
        "to_time_s",
        "elapsed_s",
        "changed_pixels",
        "total_pixels",
        "changed_pct",
        "mean_abs_rgb",
        "max_channel_delta",
        "status",
        "moved_count",
        "has_bounce",
        "region_count",
        "bbox_x",
        "bbox_y",
        "bbox_width",
        "bbox_height",
        "file",
      ],
      ...transitions.map((t) => [
        t.from_state,
        t.to_state,
        t.from_frame,
        t.to_frame,
        t.from_t_s.toFixed(4),
        t.to_t_s.toFixed(4),
        t.elapsed_s.toFixed(4),
        t.changed_pixels,
        t.total_pixels,
        t.changed_pct.toFixed(6),
        t.mean_abs_rgb.toFixed(6),
        t.max_channel_delta,
        t.status,
        t.regions.filter((r) => r.kind === "MOVED").length,
        t.has_bounce ? "true" : "false",
        t.regions.length,
        t.bbox?.x ?? "",
        t.bbox?.y ?? "",
        t.bbox?.width ?? "",
        t.bbox?.height ?? "",
        t.file ?? "",
      ]),
    ]),
  );

  const bounceCount = transitions.filter((t) => t.has_bounce).length;
  const movedTransCount = transitions.filter((t) =>
    t.regions.some((r) => r.kind === "MOVED"),
  ).length;
  const toneShiftCount = transitions.filter((t) => t.status === "TONE SHIFT").length;
  const noChangeCount = transitions.filter((t) => t.status === "NO VISIBLE CHANGE").length;
  const tinyChangeCount = transitions.filter((t) => t.status === "TINY CHANGE").length;

  const lines = [
    `# Contact sheet — ${path.basename(meta.path)}`,
    "",
    `${meta.width}×${meta.height}, ${meta.duration_s.toFixed(2)}s, ${
      frames.length
    } frames (${meta.r_frame_rate} nominal). Diff threshold ${formatGeneral(
      threshold,
    )} (YDIF, 0–255 scale). All bounding boxes and movement deltas are in **native ${meta.width}×${meta.height} video pixels**.`,
    "",
    `**${bursts.length} change bursts** → **${states.length} captured visual states** (${
      states.filter((s) => s.kind === "burst-start").length
    } in-burst start frames + ${
      states.filter((s) => s.kind !== "burst-start").length
    } initial/settled)${
      dropped ? ` (${dropped} smaller bursts dropped by --max-frames; see diff.csv)` : ""
    }.`,
    "",
    "## Read these first",
    "",
    "1. `report.md` — check **Detected moving elements / bounces** first, then scan the consecutive-state table, 1-frame pulses, and sub-threshold activity.",
  ];
  if (transitions.length > 0) {
    lines.push(
      "2. `diff-contact-sheet.png` — scan every consecutive-state diff chronologically (each tile is labeled `S###→S###`).",
      "3. Open matching `diffs/S...png` triptychs for previous | current | annotated diff. Overlay colors: **cyan** = `MOVED` (dashed source → solid destination + arrow), **magenta** = `BOUNCE` (reverses prior shift), **green** = `APPEARED`/changed, **orange** = `DISAPPEARED`, **yellow** = `TINY CHANGE`, **amber heatmap** = `TONE SHIFT`.",
      "",
      `Static comparisons use max-channel RGB delta > ${pixelThreshold} (computed at ${frameWidth}×${frameHeight}, coordinates reported in native ${meta.width}×${meta.height} pixels). Summary: **${bounceCount} bounce**, **${movedTransCount} with moving elements**, **${toneShiftCount} tone-shift**, **${tinyChangeCount} tiny-change**, **${noChangeCount} no-visible-change**.`,
    );
  } else {
    lines.push(
      "No consecutive captured states exist, so no static transition images or `diff-contact-sheet.png` were generated.",
    );
  }
  lines.push(
    "",
    `Output is bounded by \`--max-frames ${maxFrames}\`: at most ${Math.max(
      0,
      maxFrames - 1,
    )} consecutive-state diff triptychs. ${
      dropped
        ? `${dropped} lower-signal bursts were omitted before comparison.`
        : "No detected bursts were omitted."
    }`,
  );

  // Highlighted moving elements & bounce summary
  const allMoves = [];
  for (const t of transitions) {
    for (const r of t.regions) {
      if (r.kind === "MOVED") {
        allMoves.push({ transition: t, region: r });
      }
    }
  }
  if (allMoves.length > 0) {
    lines.push(
      "",
      "## Detected moving elements & bounces",
      "",
      "| transition | times | from bbox (native px) | to bbox | shift (dx, dy) | match | note |",
      "|------------|-------|-----------------------|---------|----------------|-------|------|",
    );
    for (const { transition: t, region: r } of allMoves) {
      const sFrom = `S${String(t.from_state).padStart(3, "0")}`;
      const sTo = `S${String(t.to_state).padStart(3, "0")}`;
      const fromStr = `${r.bbox.x},${r.bbox.y} ${r.bbox.width}×${r.bbox.height}`;
      const toStr = `${r.to_bbox.x},${r.to_bbox.y}`;
      const deltaStr = `${formatMoveDelta(r.dx, r.dy)}px (${r.dx >= 0 ? "+" : ""}${r.dx},${r.dy >= 0 ? "+" : ""}${r.dy})`;
      const onsetNote =
        t.onset_frame !== t.to_frame
          ? `onset f${t.from_frame}→f${t.onset_frame} (${(t.onset_elapsed_s * 1000).toFixed(0)}ms; settled f${t.to_frame})`
          : `f${t.from_frame}→f${t.to_frame} (${(t.onset_elapsed_s * 1000).toFixed(0)}ms)`;
      const note = r.bounce
        ? `**BOUNCE**: reverses ${r.bounce.reverses_transition} after ${r.bounce.held_ms}ms (${onsetNote})`
        : onsetNote;
      lines.push(
        `| ${sFrom} → ${sTo} | ${t.from_t_s.toFixed(3)}s → ${t.onset_t_s.toFixed(3)}s | ${fromStr} | ${toStr} | ${deltaStr} | ${r.match_pct}% | ${note} |`,
      );
    }
  }

  if (pulses.length > 0) {
    lines.push(
      "",
      "## 1-frame flashes / codec pulses",
      "",
      "| frame | time | YDIF in / out | assessment |",
      "|-------|------|---------------|------------|",
    );
    for (const p of pulses) {
      const note = p.periodic
        ? `periodic every ${p.period_frames} frames — likely codec/GOP blur pulse`
        : "symmetric 2-frame spike — verify whether 1-frame UI flash or compression artifact";
      lines.push(
        `| f${p.frame} | ${p.t_s.toFixed(3)}s | ${p.ydif_in.toFixed(2)} / ${p.ydif_out.toFixed(2)} | ${note} |`,
      );
    }
  }

  if (subThreshold.length > 0) {
    lines.push(
      "",
      "## Sub-threshold activity (below burst threshold)",
      "",
      "Small UI changes or smooth animations below the burst threshold that occur *between* captured states (check these before attributing a small triptych diff to the later burst):",
      "",
      "| interval | frames | times | peak YDIF | kind |",
      "|----------|--------|-------|-----------|------|",
    );
    for (const ev of subThreshold) {
      const interval = findStateInterval(states, ev.start_frame);
      const frameSpan =
        ev.start_frame === ev.end_frame
          ? `f${ev.start_frame}`
          : `f${ev.start_frame}–f${ev.end_frame} (${ev.frames}f)`;
      const timeSpan =
        ev.start_frame === ev.end_frame
          ? `${ev.start_s.toFixed(3)}s`
          : `${ev.start_s.toFixed(3)}s–${ev.end_s.toFixed(3)}s`;
      lines.push(
        `| ${interval} | ${frameSpan} | ${timeSpan} | ${ev.peak_ydif.toFixed(4)} | ${ev.kind} |`,
      );
    }
  }

  lines.push(
    "",
    "## Change bursts",
    "",
    "| # | start | end | frames | duration | peak YDIF | changed frames |",
    "|---|-------|-----|--------|----------|-----------|----------------|",
  );
  bursts.forEach((burst, index) => {
    const hotNote =
      burst.hot_frames >= 3
        ? `${burst.hot_frames} (multi-frame — inspect f${burst.start.n}–f${burst.end.n})`
        : `${burst.hot_frames}`;
    lines.push(
      `| ${index + 1} | ${burst.start.t.toFixed(3)}s | ${burst.end.t.toFixed(
        3,
      )}s | f${burst.start.n}–f${burst.end.n} | ${(burst.duration_s * 1000).toFixed(
        0,
      )}ms | ${burst.peak.ydif.toFixed(2)} | ${hotNote} |`,
    );
  });

  lines.push(
    "",
    "## Captured states",
    "",
    "| state | frame | time | held until | held for | kind | file |",
    "|-------|-------|------|------------|----------|------|------|",
  );
  states.forEach((state, index) => {
    const time = state.frame.t;
    const nextTime =
      index + 1 < states.length ? states[index + 1].frame.t : meta.duration_s;
    const filename = frameFiles[index] ? path.basename(frameFiles[index]) : "?";
    lines.push(
      `| S${String(index).padStart(3, "0")} | f${state.frame.n} | ${time.toFixed(
        3,
      )}s | ${nextTime.toFixed(3)}s | ${((nextTime - time) * 1000).toFixed(0)}ms | ${
        state.kind
      } | frames/${filename} |`,
    );
  });

  lines.push(
    "",
    "## Consecutive-state comparisons",
    "",
    "| comparison | times | changed | mean RGB | status | regions (native px) | artifact |",
    "|------------|-------|---------|----------|--------|---------------------|----------|",
  );
  for (const t of transitions) {
    const regionSummary =
      t.tone_shift
        ? `${t.tone_shift.from_hex}→${t.tone_shift.to_hex} (luma ${t.tone_shift.from_luma}→${t.tone_shift.to_luma}, ${t.tone_shift.direction})`
        : t.regions.length === 0
          ? "—"
          : t.regions
            .slice(0, 4)
            .map((r) => {
              if (r.kind === "MOVED") {
                return `${r.bounce ? "BOUNCE" : "MOVED"}(${r.bbox.x},${r.bbox.y} ${r.bbox.width}×${r.bbox.height} ${formatMoveDelta(r.dx, r.dy)}px)`;
              }
              return `${r.kind}(${r.bbox.x},${r.bbox.y} ${r.bbox.width}×${r.bbox.height})`;
            })
            .join("; ") + (t.regions.length > 4 ? ` (+${t.regions.length - 4})` : "");
    lines.push(
      `| S${String(t.from_state).padStart(3, "0")} → S${String(
        t.to_state,
      ).padStart(3, "0")} | ${t.from_t_s.toFixed(3)}s → ${t.to_t_s.toFixed(
        3,
      )}s | ${formatFixed(t.changed_pct, 4)}% | ${t.mean_abs_rgb.toFixed(3)} | ${
        t.status
      } | ${regionSummary} | \`${t.file ?? "—"}\` |`,
    );
  }

  lines.push("", "## Files", "");
  if (transitions.length > 0) {
    lines.push(
      "- `diff-contact-sheet.png` — chronological overview of labeled annotated differences",
      "- `diffs/` — one labeled previous/current/annotated-diff triptych per state transition",
    );
  }
  lines.push(
    "- `transitions.csv` — thresholded RGB metrics, move/bounce flags, and native-px bounding boxes",
    "- `contact-sheet.png` — all states tiled with state/frame/timestamp headers",
    "- `frames/` — individual state frames (clean, no label — diffable)",
    "- `timeline.svg` — difference over time with bursts and state markers",
    "- `diff.csv` — raw per-video-frame YDIF data",
    "- `meta.json` — machine-readable summary (including full per-region bounding boxes & motion vectors)",
    "- `visualizer.html` — optional interactive scrub/diff UI",
    "",
  );
  await writeFile(path.join(outDir, "report.md"), lines.join("\n"));

  const cleanTransitions = transitions.map(({ _frameBbox, regions, ...rest }) => ({
    ...rest,
    regions: regions.map(stripInternalRegionFields),
  }));

  await writeFile(
    path.join(outDir, "meta.json"),
    JSON.stringify(
      {
        video: meta,
        threshold,
        bursts: bursts.map((burst) => ({
          start_frame: burst.start.n,
          end_frame: burst.end.n,
          start_s: burst.start.t,
          end_s: burst.end.t,
          duration_s: burst.duration_s,
          peak_ydif: burst.peak.ydif,
          sum_ydif: burst.sum,
          hot_frames: burst.hot_frames,
        })),
        one_frame_pulses: pulses,
        sub_threshold_activity: subThreshold,
        states: states.map((state) => ({
          frame: state.frame.n,
          t_s: state.frame.t,
          kind: state.kind,
          why: state.why,
        })),
        pixel_diff: {
          threshold: pixelThreshold,
          comparison: "max absolute RGB channel delta > threshold",
          analysis_resolution: {
            width: frameWidth,
            height: frameHeight,
          },
          coordinate_space: {
            width: meta.width,
            height: meta.height,
          },
          tiny_change_below_pct: 0.05,
        },
        transitions: cleanTransitions,
        dropped_bursts: dropped,
        limits: {
          max_states: maxFrames,
          max_transition_diffs: Math.max(0, maxFrames - 1),
          dropped_bursts: dropped,
        },
        contact_sheet: sheet,
        diff_contact_sheet: diffSheet,
      },
      null,
      2,
    ),
  );
}

async function main() {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < 18) {
    fail(`Node 18+ is required (found ${process.versions.node})`);
  }
  const options = parseArgs(process.argv.slice(2));
  const video = path.resolve(options.video);
  await access(video).catch(() => fail(`no such file: ${options.video}`));
  const parsedVideo = path.parse(video);
  const outDir = path.resolve(
    options.out ??
      path.join(parsedVideo.dir, `${parsedVideo.name}-contact-sheet`),
  );
  await mkdir(outDir, { recursive: true });

  const capabilities = await checkCapabilities();
  console.log(
    `render workers ${options.workers} (${
      options.workersExplicit
        ? `from ${options.workersFlag}`
        : `default from ${logicalCpuCount} logical CPUs`
    })`,
  );
  const meta = await probeMeta(video);
  console.log(`probing diffs (${meta.nb_frames} frames)…`);
  const frames = await frameDiffs(video, options.analysisWidth);
  if (frames.length < 2) {
    fail("video has fewer than 2 frames");
  }

  const nonzero = frames
    .slice(1)
    .filter((frame) => frame.ydif > 0)
    .map((frame) => frame.ydif);
  const noiseFloor = median(nonzero);
  const threshold = options.threshold ?? Math.max(0.2, noiseFloor * 5);
  console.log(
    `threshold ${threshold.toFixed(3)} (median nonzero YDIF ${noiseFloor.toFixed(4)})`,
  );
  const bursts = detectBursts(frames, threshold, options.gap);
  const pulses = detectOneFramePulses(frames, bursts, threshold);
  const { states, dropped, burstSettleIndices } = pickStates(
    frames,
    bursts,
    pulses,
    options.settle,
    options.maxFrames,
    threshold,
    options.includeBurstStarts,
    options.keepPulses,
  );
  const subThreshold = detectSubThresholdActivity(
    frames,
    bursts,
    burstSettleIndices,
    threshold,
    noiseFloor,
    options.gap,
  );
  console.log(
    `${bursts.length} bursts → ${states.length} states${
      dropped ? ` (${dropped} bursts dropped)` : ""
    }${pulses.length ? ` · ${pulses.length} 1-frame pulse(s)` : ""}`,
  );

  // Never upscale extracted frames beyond source width
  const extractWidth =
    options.thumbWidth < meta.width ? options.thumbWidth : null;
  const frameFiles = await extractFrames(
    video,
    states,
    outDir,
    extractWidth,
    capabilities,
  );
  console.log(`measuring ${Math.max(0, states.length - 1)} state transitions…`);
  const { width, height, decoded, transitions, masks } =
    await measureTransitions(
      states,
      frameFiles,
      options.diffPixelThreshold,
      meta,
      frames,
      threshold,
      pulses,
    );

  const [{ sheetPath: sheet }, , , staticDiffs] = await Promise.all([
    buildLabeledContactSheet(states, decoded, width, height, outDir),
    writeTimelineSvg(
      frames,
      bursts,
      states,
      threshold,
      path.join(outDir, "timeline.svg"),
      `Visual change over time — ${path.basename(video)}`,
    ),
    writeVisualizer(outDir, meta, frames, bursts, states, threshold, frameFiles),
    buildStaticDiffs({
      decoded,
      masks,
      transitions,
      outDir,
      pixelThreshold: options.diffPixelThreshold,
      width,
      height,
      workers: options.workers,
    }),
  ]);
  const moveTotal = transitions.reduce(
    (sum, t) => sum + t.regions.filter((r) => r.kind === "MOVED").length,
    0,
  );
  const bounceTotal = transitions.filter((t) => t.has_bounce).length;
  console.log(
    `rendered ${staticDiffs.diffFiles.length} static diff triptychs${
      staticDiffs.diffSheet ? ` + ${path.basename(staticDiffs.diffSheet)}` : ""
    } (${moveTotal} moved region(s), ${bounceTotal} bounce(s))`,
  );

  await writeOutputs({
    outDir,
    meta,
    frames,
    bursts,
    pulses,
    subThreshold,
    states,
    dropped,
    threshold,
    frameFiles,
    sheet,
    transitions,
    pixelThreshold: options.diffPixelThreshold,
    diffSheet: staticDiffs.diffSheet,
    maxFrames: options.maxFrames,
    frameWidth: width,
    frameHeight: height,
  });
  console.log(
    `done → read ${path.join(outDir, "report.md")}${
      staticDiffs.diffSheet
        ? `, then ${staticDiffs.diffSheet}`
        : `, then ${sheet}`
    }`,
  );
}

main().catch((error) => {
  if (error?.message !== "__CONTACT_SHEET_REPORTED__") {
    console.error(error?.stack ?? String(error));
    process.exitCode = 1;
  }
});