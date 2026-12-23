#!/usr/bin/env node
process.exit(1);
"use strict";
// Decide whether a change is release-generated only. A generated-only change
// touches nothing but the files the release workflow writes: CHANGELOG.md,
// manifest.json (version-only), version.json (deletion), and paths listed in
// .github/version-files whose marker-line version token is the only diff.
//
//   node .github/scripts/release-changes.cjs --base <rev> --head <rev>
//   node .github/scripts/release-changes.cjs --base <rev> --head <rev> --github-output "$GITHUB_OUTPUT"
//
// The diff is merge-base(base, head)..head. Any missing ref, merge-base error,
// diff error, or unrecognised path reports generated_only=false (fail closed).

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

// In a synced project both scripts sit in .github/scripts/; in the template
// repository itself version-files.cjs lives in the common module.
function loadVersionFiles() {
  for (const candidate of ["./version-files.cjs", "../../../../common/shared/.github/scripts/version-files.cjs"]) {
    try {
      return require(candidate);
    } catch (err) {
      if (err.code !== "MODULE_NOT_FOUND") throw err;
    }
  }
  throw new Error("version-files.cjs not found");
}

const { parseList, rewriteLine } = loadVersionFiles();

const DEFAULT_LIST = ".github/version-files";
const SENTINEL_VERSION = "0.0.0";

const USAGE = `usage: release-changes.cjs --base <rev> --head <rev> [--root <dir>] [--github-output <file>]

  --base <rev>           base commit (merge-base is taken with head)
  --head <rev>           head commit
  --root <dir>           repository root (default: cwd)
  --github-output <file> append generated_only=true|false to the file
  -h, --help             show this help`;

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { base: null, head: null, root: ".", githubOutput: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--base":
        if (i + 1 >= argv.length) throw new UsageError("--base needs a value");
        opts.base = argv[++i];
        break;
      case "--head":
        if (i + 1 >= argv.length) throw new UsageError("--head needs a value");
        opts.head = argv[++i];
        break;
      case "--root":
        if (i + 1 >= argv.length) throw new UsageError("--root needs a value");
        opts.root = argv[++i];
        break;
      case "--github-output":
        if (i + 1 >= argv.length) throw new UsageError("--github-output needs a value");
        opts.githubOutput = argv[++i];
        break;
      case "-h":
      case "--help":
        opts.help = true;
        break;
      default:
        throw new UsageError(`unknown argument: ${arg}`);
    }
  }
  if (!opts.help && (opts.base === null || opts.head === null)) {
    throw new UsageError("--base and --head are required");
  }
  return opts;
}

function git(root, args) {
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
}

function revExists(root, rev) {
  if (!rev) return false;
  // A rev starting with "-" is not a commit name here.
  if (rev.startsWith("-")) return false;
  return git(root, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]).status === 0;
}

function mergeBase(root, base, head) {
  const result = git(root, ["merge-base", base, head]);
  if (result.status !== 0) return null;
  return result.stdout.trim() || null;
}

function changedEntries(root, from, to) {
  const result = git(root, ["diff", "--name-status", "-z", "--no-renames", from, to]);
  if (result.status !== 0) return null;
  const parts = result.stdout.split("\0");
  if (parts.length && parts[parts.length - 1] === "") parts.pop();
  const entries = [];
  for (let i = 0; i < parts.length; ) {
    const status = parts[i++];
    const file = parts[i++];
    if (status === undefined || file === undefined || status === "") return null;
    entries.push({ status: status.charAt(0), path: file });
  }
  return entries;
}

function showFile(root, rev, rel) {
  const result = git(root, ["show", `${rev}:${rel}`]);
  if (result.status !== 0) return null;
  return result.stdout;
}

function versionFilesAt(root, rev) {
  const content = showFile(root, rev, DEFAULT_LIST);
  if (content === null) return new Set();
  return new Set(parseList(content));
}

function normalizeMarkerLines(content) {
  const lines = [];
  for (const line of content.split("\n")) {
    try {
      lines.push(rewriteLine(line, SENTINEL_VERSION).line);
    } catch (err) {
      return null;
    }
  }
  return lines.join("\n");
}

function manifestOnlyVersion(root, from, to) {
  const before = showFile(root, from, "manifest.json");
  const after = showFile(root, to, "manifest.json");
  if (before === null || after === null) return false;
  let oldObj;
  let newObj;
  try {
    oldObj = JSON.parse(before);
    newObj = JSON.parse(after);
  } catch (err) {
    return false;
  }
  if (!oldObj || typeof oldObj !== "object" || Array.isArray(oldObj)) return false;
  if (!newObj || typeof newObj !== "object" || Array.isArray(newObj)) return false;
  const oldRest = { ...oldObj };
  const newRest = { ...newObj };
  delete oldRest.version;
  delete newRest.version;
  return JSON.stringify(oldRest) === JSON.stringify(newRest);
}

function versionFileTokenOnly(root, from, to, rel) {
  const before = showFile(root, from, rel);
  const after = showFile(root, to, rel);
  if (before === null || after === null) return false;
  const oldNorm = normalizeMarkerLines(before);
  const newNorm = normalizeMarkerLines(after);
  if (oldNorm === null || newNorm === null) return false;
  return oldNorm === newNorm;
}

function classify(root, base, head) {
  try {
    if (!revExists(root, base) || !revExists(root, head)) {
      return { generatedOnly: false, changed: 0, reason: "base or head revision not found" };
    }
    const mb = mergeBase(root, base, head);
    if (!mb) return { generatedOnly: false, changed: 0, reason: "no merge base for base and head" };
    const entries = changedEntries(root, mb, head);
    if (entries === null) return { generatedOnly: false, changed: 0, reason: "diff failed" };
    if (entries.length === 0) {
      return { generatedOnly: true, changed: 0, reason: "no changed files" };
    }
    const versionFiles = new Set([...versionFilesAt(root, mb), ...versionFilesAt(root, head)]);
    const notGenerated = [];
    for (const entry of entries) {
      const rel = entry.path;
      const status = entry.status;
      if (rel === "CHANGELOG.md") {
        if (status === "M" || status === "A") continue;
      } else if (rel === "manifest.json") {
        if (status === "M" && manifestOnlyVersion(root, mb, head)) continue;
      } else if (rel === "version.json") {
        if (status === "D") continue;
      } else if (versionFiles.has(rel)) {
        if (status === "M" && versionFileTokenOnly(root, mb, head, rel)) continue;
      }
      notGenerated.push(`${status} ${rel}`);
    }
    if (notGenerated.length) {
      return { generatedOnly: false, changed: entries.length, reason: notGenerated.join(", ") };
    }
    return { generatedOnly: true, changed: entries.length, reason: "all changed paths are release-generated" };
  } catch (err) {
    return { generatedOnly: false, changed: 0, reason: `error: ${err.message}` };
  }
}

function main() {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      process.stdout.write(USAGE + "\n");
      return 0;
    }
    const root = path.resolve(opts.root);
    const result = classify(root, opts.base, opts.head);
    const value = result.generatedOnly ? "true" : "false";
    if (opts.githubOutput) {
      fs.appendFileSync(opts.githubOutput, `generated_only=${value}\n`);
    }
    process.stdout.write(`release-changes: generated_only=${value} (${result.reason})\n`);
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`release-changes: ${err.message}\n${USAGE}\n`);
      return 2;
    }
    throw err;
  }
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = { classify, parseArgs };
