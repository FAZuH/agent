// lib/ is copied as a folder into other plugins: it may import only node:
// builtins and its own files, and nothing from OpenCode.
import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

const LIB = resolve(import.meta.dir, "../lib")

// Read as text, not parsed by a transpiler: that would drop type-only imports.
// A comment that looks like an import counts too.
function violations(source: string, file: string): string[] {
  const specifiers = [
    ...source.matchAll(/\bfrom\s*(["'])([^"'\n]+)\1/g),
    ...source.matchAll(/\bimport\s*(["'])([^"'\n]+)\1/g),
    ...source.matchAll(/\b(?:import|require)\s*\(\s*(["'`])([^"'`$\n]+)\1\s*[),]/g),
    ...source.matchAll(/<reference\s+(?:types|path)\s*=\s*(["'])([^"']+)\1/g),
    // By any other road, such as require.resolve or a name kept in a variable.
    ...source.matchAll(/(["'`])(@opencode[^"'`\n]*)\1/g),
  ].map((match) => match[2]!)
  const outside = [...new Set(specifiers)].filter((specifier) => {
    if (specifier.startsWith("node:")) return false
    if (!specifier.startsWith(".")) return true
    return relative(LIB, resolve(dirname(file), specifier)).startsWith("..")
  })
  const computed = [...source.matchAll(/\b(?:import|require)\s*\(\s*(?!(["'`])[^"'`$\n]+\1\s*[),])[^\n]*/g)].map((match) => match[0])
  return [...outside, ...computed]
}

const files = readdirSync(LIB, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.[cm]?[jt]sx?$/.test(name))
  .map((name) => join(LIB, name))

test("the scan sees the lib's source files", () => {
  expect(files.map((file) => relative(LIB, file))).toEqual(expect.arrayContaining(["board.ts", "host.ts", "notices.ts", "state.ts", "tasks.ts", "watcher.ts"]))
})

test.each(files.map((file) => [relative(LIB, file), file]))("lib/%s imports only node builtins and lib files", (_, file) => {
  expect(violations(readFileSync(file, "utf8"), file)).toEqual([])
})

test.each([
  ['import { Plugin } from "@opencode/plugin"'],
  ['import type { Plugin } from "@opencode/plugin"'],
  ['import { type Plugin } from "@opencode/plugin"'],
  ["import * as sdk from '@opencode-ai/sdk'"],
  ['import "@opencode/plugin"'],
  ['export * from "@opencode/plugin"'],
  ['export type { Plugin } from "@opencode/plugin"'],
  ['type Context = import("@opencode/plugin").Plugin.Context'],
  ['const sdk = await import("@opencode/plugin")'],
  ['const sdk = require("@opencode/plugin")'],
  ['const at = require.resolve("@opencode/plugin")'],
  ['/// <reference types="@opencode/plugin" />'],
  ["const sdk = await import(name)"],
  ["const sdk = await import(`@open${rest}`)"],
  ['import { readConfig } from "../plugin/src/config.js"'],
  ['import type { Colour } from "./../index.ts"'],
  ['const tools = await import("..")'],
  ['import { board } from "@vercel/board"'],
])("the scan rejects %s", (line) => {
  expect(violations(line, join(LIB, "watcher.ts"))).not.toEqual([])
})

test.each([
  ['import { randomUUID } from "node:crypto"'],
  ['import type { Claim } from "./state.js"'],
  ['const lazy = await import("./notices.js")'],
  ["const fence = `<${tag} from=\"${notice.from}\">`"],
])("the scan allows %s", (line) => {
  expect(violations(line, join(LIB, "watcher.ts"))).toEqual([])
})
