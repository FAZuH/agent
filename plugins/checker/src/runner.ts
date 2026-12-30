/** Process execution shared by gh, the worktree tool, the CLI fork fallback and review posting. */

export interface RunOptions {
  env?: Record<string, string | undefined>
  cwd?: string
}

export interface RunResult {
  ok: boolean
  code: number
  stdout: string
  stderr: string
}

export type Runner = (argv: string[], opts?: RunOptions) => Promise<RunResult>

function definedEnv(env: Record<string, string | undefined> | undefined): Record<string, string> | undefined {
  if (!env) return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) out[key] = value
  }
  return out
}

export const defaultRunner: Runner = async (argv, opts) => {
  const env = definedEnv(opts?.env)
  const proc = Bun.spawn(argv, {
    stdout: "pipe",
    stderr: "pipe",
    ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    ...(env ? { env: { ...(process.env as Record<string, string>), ...env } } : {}),
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { ok: code === 0, code, stdout, stderr }
}

export function resolveCli(which: (command: string) => string | null | undefined): string {
  if (which("opencode2")) return "opencode2"
  if (which("opencode")) return "opencode"
  throw new Error("neither opencode2 nor opencode is on PATH")
}
