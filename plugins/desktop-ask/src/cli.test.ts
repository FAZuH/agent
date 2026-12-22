import { describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const CLI = resolve(import.meta.dir, "../../../scripts/desktop-ask")

/** Run the CLI against a stand-in `opencode` that prints `body` and exits `code`. */
function arm(body: string, code: number) {
  const root = mkdtempSync(join(tmpdir(), "desktop-ask-cli-"))
  const bin = join(root, "opencode")
  writeFileSync(join(root, "body"), body)
  writeFileSync(bin, `#!/bin/sh\ncat "${join(root, "body")}"\nexit ${code}\n`)
  chmodSync(bin, 0o755)
  mkdirSync(join(root, "path"))
  writeFileSync(join(root, "path", "notify-send"), "#!/bin/sh\n")
  chmodSync(join(root, "path", "notify-send"), 0o755)
  try {
    const run = Bun.spawnSync([CLI, "arm", "--session", "ses_a", "look"], {
      env: { PATH: `${join(root, "path")}:${process.env.PATH}`, XDG_STATE_HOME: root, OPENCODE_BIN: bin },
    })
    return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe("desktop-ask CLI", () => {
  test("accepts a reply whose title mentions an HTTP status", () => {
    const run = arm('{"output":{"sessionID":"ses_a","title":"Fix HTTP 500s","triggers":0}}', 0)
    expect(run.err).toBe("")
    expect(run.code).toBe(0)
    expect(run.out).toContain("Fix HTTP 500s")
  })

  test("reports the server's message when the call fails", () => {
    const run = arm('{"_tag":"RpcError","message":"session ses_a does not exist"}\nHTTP 400 Bad Request\n', 1)
    expect(run.code).toBe(1)
    expect(run.err).toContain("arm failed: session ses_a does not exist")
  })
})
