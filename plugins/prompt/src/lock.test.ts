/**
 * The SQLite mutex that serializes records and deliveries across processes.
 * The real cross-process cases live in `cross-process.test.ts`; these cover
 * the same-process contract, the filesystem gate, and the runtime shape guard.
 *
 *   bun test src/lock.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

let dir: string
let lock: typeof import("./lock.ts")

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "prompt-lock-"))
  process.env.OPENCODE_PROMPT_STATE_HOME = dir
  lock = await import("./lock.ts")
})

afterAll(() => {
  delete process.env.OPENCODE_PROMPT_STATE_HOME
  rmSync(dir, { recursive: true, force: true })
})

describe("session mutex", () => {
  test("runs a section, releases it, and runs the next", async () => {
    expect(lock.withSessionMutex("ses_lock", () => "first")).toBe("first")
    expect(await lock.withSessionLock("ses_lock", () => "second")).toBe("second")
    expect(lock.withSessionLockSync("ses_lock", () => "third")).toBe("third")
  })

  test("a nested acquisition is refused while the section holds it", () => {
    expect(() =>
      lock.withSessionMutex("ses_nested", () =>
        lock.withSessionLockSync("ses_nested", () => "inner"),
      ),
    ).toThrow(lock.PromptLockError)
  })

  test("different sessions do not block each other", () => {
    expect(
      lock.withSessionMutex("ses_a", () => lock.withSessionMutex("ses_b", () => "both")),
    ).toBe("both")
  })
})

describe("delivery mutex", () => {
  test("is exclusive, releases idempotently, and can be taken again", () => {
    const first = lock.acquireSendLease("ses_send", "proc")
    expect(first).toBeDefined()
    expect(lock.acquireSendLease("ses_send", "proc")).toBeUndefined()
    first!.release()
    first!.release()
    const second = lock.acquireSendLease("ses_send", "proc")
    expect(second).toBeDefined()
    second!.release()
  })

  test("sendInFlight reports the holder and clears after release", async () => {
    expect(await lock.sendInFlight("ses_busy", "proc")).toBe(false)
    const lease = lock.acquireSendLease("ses_busy", "proc")
    expect(await lock.sendInFlight("ses_busy", "proc")).toBe(true)
    lease!.release()
    expect(await lock.sendInFlight("ses_busy", "proc")).toBe(false)
  })
})

describe("mount table parsing", () => {
  const mountinfo = [
    "22 1 0:20 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw",
    "40 22 0:40 / /mnt/state rw,relatime shared:40 - nfs4 server:/state rw",
    "41 22 0:41 / /mnt/state/my\\040dir rw,relatime shared:41 - cifs //server/share rw",
    "42 22 0:42 / /home rw,relatime shared:42 - ext4 /dev/nvme0n1p3 rw",
    "43 22 0:43 / /mnt/ssh rw,relatime shared:43 - fuse.sshfs host:/home rw",
  ].join("\n")

  test("finds the longest covering mount", () => {
    expect(lock.networkFilesystemOf(mountinfo, "/mnt/state/prompts")).toBe("nfs4")
    expect(lock.networkFilesystemOf(mountinfo, "/mnt/state/my dir/prompts")).toBe("cifs")
    expect(lock.networkFilesystemOf(mountinfo, "/mnt/ssh/state")).toBe("fuse.sshfs")
  })

  test("a local mount is allowed and unparsable input claims nothing", () => {
    expect(lock.networkFilesystemOf(mountinfo, "/home/fazuh/.local/state")).toBeUndefined()
    expect(lock.networkFilesystemOf("22 1 0:20 / / rw - ext4 /dev/sda rw", "/home/x")).toBeUndefined()
    expect(lock.networkFilesystemOf("", "/home/x")).toBeUndefined()
  })

  test("a network mount is refused, naming the filesystem", () => {
    const refusal = lock.topologyRefusal("/mnt/state/opencode/prompt/locks", {
      mountinfo,
      magic: () => null,
    })
    expect(refusal).toBeInstanceOf(lock.PromptLockError)
    expect(refusal!.message).toContain("nfs4")
    expect(refusal!.message).toContain("OPENCODE_PROMPT_STATE_HOME")
    expect(
      lock.topologyRefusal("/home/fazuh/.local/state/opencode/prompt/locks", {
        mountinfo,
        magic: () => null,
      }),
    ).toBeUndefined()
  })
})

describe("symlinks and paths that do not exist yet", () => {
  let share: string
  let link: string
  let mountinfo: string

  beforeAll(() => {
    share = join(dir, "net", "state")
    mkdirSync(share, { recursive: true })
    link = join(dir, "linked-state")
    symlinkSync(share, link)
    mountinfo = [
      "22 1 0:20 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw",
      `40 22 0:40 / ${share} rw,relatime shared:40 - nfs4 server:/state rw`,
    ].join("\n")
  })

  test("a real symlink into a network mount is followed and refused", () => {
    expect(lock.resolveForCheck(join(link, "opencode")).path).toBe(join(share, "opencode"))
    const refusal = lock.topologyRefusal(join(link, "opencode", "prompt", "locks"), {
      mountinfo,
      magic: () => null,
    })
    expect(refusal?.message).toContain("nfs4")
  })

  test("a not-yet-created directory under a symlink into a network mount is refused", () => {
    const refusal = lock.topologyRefusal(join(link, "a", "b", "c"), { mountinfo, magic: () => null })
    expect(refusal?.message).toContain("nfs4")
  })

  test("a not-yet-created directory on a local mount is allowed", () => {
    const local = join(dir, "plain", "a", "b")
    expect(lock.resolveForCheck(local).existing).toBe(dir)
    expect(lock.topologyRefusal(local, { mountinfo, magic: () => null })).toBeUndefined()
  })
})

describe("fail-closed filesystem gate", () => {
  test("no mount table and no statfs refuses instead of guessing", () => {
    const refusal = lock.topologyRefusal(join(dir, "state"), { mountinfo: null, magic: () => null })
    expect(refusal).toBeInstanceOf(lock.PromptLockError)
    expect(refusal!.message).toContain("Could not confirm")
  })

  test("statfs names the network filesystem when there is no mount table", () => {
    expect(lock.topologyRefusal(join(dir, "state"), { mountinfo: null, magic: () => 0x6969 })?.message).toContain("nfs")
    expect(lock.topologyRefusal(join(dir, "state"), { mountinfo: null, magic: () => 0xff534d42 })?.message).toContain("cifs")
    expect(lock.topologyRefusal(join(dir, "state"), { mountinfo: null, magic: () => 0x01021997 })?.message).toContain("9p")
  })

  test("statfs treats an indistinguishable FUSE mount as remote", () => {
    expect(lock.topologyRefusal(join(dir, "state"), { mountinfo: null, magic: () => 0x65735546 })?.message).toContain("fuse")
  })

  test("a known local statfs type is allowed", () => {
    for (const magic of [0x9123683e, 0x1021994, 0xef53, 0x58465342, 0xf2f52010, 0x5346544e, 0x2fc12fc1, 0x4d44]) {
      expect(
        lock.topologyRefusal(join(dir, "state"), { mountinfo: null, magic: () => magic, platform: "linux" }),
      ).toBeUndefined()
    }
  })

  test("an empty mount table falls through to statfs", () => {
    expect(lock.topologyRefusal(join(dir, "state"), { mountinfo: "", magic: () => 0x6969 })?.message).toContain("nfs")
    expect(lock.topologyRefusal(join(dir, "state"), { mountinfo: "", magic: () => 0x1021994 })).toBeUndefined()
  })

  test("the mount table wins when both sources answer", () => {
    const local = ["22 1 0:20 / / rw - ext4 /dev/sda rw"].join("\n")
    expect(lock.topologyRefusal(join(dir, "state"), { mountinfo: local, magic: () => 0x6969 })).toBeUndefined()
  })

  test("a path covered by no mount line and no statfs is refused", () => {
    expect(
      lock.topologyRefusal(join(dir, "state"), { mountinfo: "garbage line", magic: () => null })?.message,
    ).toContain("Could not confirm")
  })

  test("this host's real state directory is accepted", () => {
    expect(lock.topologyRefusal(lock.locksDir())).toBeUndefined()
  })
})

describe("unrecognised and union filesystems", () => {
  const root = "22 1 0:20 / / rw - ext4 /dev/sda rw"
  const withMount = (fs: string, at: string, options = "rw") =>
    [root, `31 1 0:31 / ${at} rw - ${fs} src ${options}`].join("\n")

  test("an unrecognised mount name is judged by statfs", () => {
    const info = withMount("somefs", "/weird")
    expect(lock.topologyRefusal("/weird/state", { mountinfo: info, magic: () => 0x6969 })?.message).toContain("nfs")
    expect(lock.topologyRefusal("/weird/state", { mountinfo: info, magic: () => 0xef53 })).toBeUndefined()
  })

  test("an unrecognised name with an unrecognised magic is refused", () => {
    const info = withMount("somefs", "/weird")
    for (const magic of [0, 0x61756673, 0x91234567]) {
      expect(lock.topologyRefusal("/weird/state", { mountinfo: info, magic: () => magic })?.message).toContain(
        "Could not confirm",
      )
    }
  })

  test("a zero statfs magic is unknown, never local", () => {
    expect(lock.topologyRefusal(join(dir, "state"), { mountinfo: null, magic: () => 0 })?.message).toContain(
      "Could not confirm",
    )
    expect(lock.topologyRefusal(join(dir, "state"), { mountinfo: "", magic: () => 0 })).toBeDefined()
  })

  test("remote and unknown FUSE names are refused even with the mount table", () => {
    for (const fs of ["virtiofs", "fuse.virtiofs", "fuse.grpcfuse", "fuse.s3fs", "fuse.glusterfs"]) {
      const refusal = lock.topologyRefusal(`/mnt/x/state`, {
        mountinfo: withMount(fs, "/mnt/x"),
        magic: () => 0xef53,
      })
      expect(refusal?.message).toBeDefined()
    }
  })

  test("aufs is refused because it cannot be shown to be local", () => {
    const refusal = lock.topologyRefusal("/mnt/u/state", {
      mountinfo: withMount("aufs", "/mnt/u"),
      magic: () => 0x61756673,
    })
    expect(refusal?.message).toContain("Could not confirm")
  })

  test("a known local FUSE layer stays allowed by name", () => {
    expect(
      lock.topologyRefusal("/mnt/enc/state", {
        mountinfo: withMount("fuse.gocryptfs", "/mnt/enc"),
        magic: () => 0x65735546,
      }),
    ).toBeUndefined()
    expect(
      lock.topologyRefusal("/mnt/ntfs/state", {
        mountinfo: withMount("fuseblk", "/mnt/ntfs"),
        magic: () => 0x65735546,
      }),
    ).toBeUndefined()
  })

  test("an overlay is allowed when its upper directory is local", () => {
    const info = [
      root,
      "30 1 0:30 / /srv/ov rw - overlay overlay rw,lowerdir=/srv/lower,upperdir=/srv/upper,workdir=/srv/work",
    ].join("\n")
    expect(lock.topologyRefusal("/srv/ov/state", { mountinfo: info, magic: () => null })).toBeUndefined()
  })

  test("an overlay whose upper directory is remote is refused", () => {
    const info = [
      root,
      "30 1 0:30 / /srv/ov rw - overlay overlay rw,lowerdir=/srv/lower,upperdir=/srv/upper,workdir=/srv/work",
      "31 1 0:31 / /srv/upper rw - nfs4 srv:/u rw",
    ].join("\n")
    expect(lock.topologyRefusal("/srv/ov/state", { mountinfo: info, magic: () => null })?.message).toContain("nfs4")
  })

  test("an overlay with an escaped upper path is resolved before judging", () => {
    const info = [
      root,
      "30 1 0:30 / /srv/ov rw - overlay overlay rw,upperdir=/srv/my\\040upper,workdir=/srv/work",
      "31 1 0:31 / /srv/my\\040upper rw - cifs //s/u rw",
    ].join("\n")
    expect(lock.topologyRefusal("/srv/ov/state", { mountinfo: info, magic: () => null })?.message).toContain("cifs")
  })

  test("an overlay with no readable upper directory is refused", () => {
    const info = [root, "30 1 0:30 / /srv/ov rw - overlay overlay rw,lowerdir=/srv/lower"].join("\n")
    const refusal = lock.topologyRefusal("/srv/ov/state", { mountinfo: info, magic: () => 0xef53 })
    expect(refusal?.message).toContain("overlay")
    expect(refusal?.message).toContain("upper directory")
  })

  test("an overlay whose upper directory is another overlay is followed, then bounded", () => {
    const info = [
      root,
      "30 1 0:30 / /a rw - overlay overlay rw,upperdir=/a/up",
      "31 1 0:31 / /a/up rw - overlay overlay rw,upperdir=/a/up/up",
    ].join("\n")
    const refusal = lock.topologyRefusal("/a/state", { mountinfo: info, magic: () => null })
    expect(refusal).toBeDefined()
  })
})

describe("platform rules", () => {
  test("darwin accepts the boot volume and refuses another filesystem", () => {
    const boot = 23
    expect(
      lock.topologyRefusal(join(dir, "state"), { mountinfo: null, platform: "darwin", magic: () => boot }),
    ).toBeUndefined()
    const other = lock.topologyRefusal(join(dir, "state"), {
      mountinfo: null,
      platform: "darwin",
      magic: (path) => (path === "/" ? boot : boot + 1),
    })
    expect(other?.message).toContain("boot volume")
    expect(other?.message).toMatch(/compare types only, not volumes/)
    expect(other?.message, "the refusal must not claim the volume is local").not.toMatch(/local/i)
  })

  test("darwin refuses when either type is unknown", () => {
    expect(
      lock.topologyRefusal(join(dir, "state"), { mountinfo: null, platform: "darwin", magic: () => 0 }),
    ).toBeDefined()
    expect(
      lock.topologyRefusal(join(dir, "state"), {
        mountinfo: null,
        platform: "darwin",
        magic: (path) => (path === "/" ? 0 : 23),
      }),
    ).toBeDefined()
    const unknown = lock.topologyRefusal(join(dir, "state"), {
      mountinfo: null,
      platform: "darwin",
      magic: (path) => (path === "/" ? 23 : 0),
    })
    expect(unknown).toBeDefined()
    expect(unknown?.message).toMatch(/compare types only, not volumes/)
  })

  test("windows is refused by name", () => {
    const refusal = lock.topologyRefusal(join(dir, "state"), {
      mountinfo: null,
      platform: "win32",
      magic: () => 0,
    })
    expect(refusal?.message).toContain("Windows")
  })

  test("apfs is allowed by mount name, not by a number", () => {
    const info = ["22 1 0:20 / / rw - ext4 /dev/sda rw", "31 1 0:31 / /mnt/a rw - apfs src rw"].join("\n")
    expect(
      lock.topologyRefusal("/mnt/a/state", { mountinfo: info, magic: () => 1, platform: "darwin" }),
    ).toBeUndefined()
  })
})

describe("topology cache", () => {
  test("a verdict is reused until the state directory's device changes", () => {
    let sources: import("./lock.ts").TopologySources = {
      mountinfo: "22 1 0:20 / / rw - ext4 /dev/sda rw",
      magic: () => null,
      platform: "linux",
    }
    let device = 1
    const guard = new lock.TopologyGuard(() => sources, () => device)
    expect(guard.check("/srv/state")).toBeUndefined()

    sources = {
      mountinfo: "22 1 0:20 / / rw - ext4 /dev/sda rw\n31 1 0:31 / /srv rw - nfs4 srv:/s rw",
      magic: () => null,
      platform: "linux",
    }
    expect(guard.check("/srv/state")).toBeUndefined()

    device = 2
    expect(guard.check("/srv/state")?.message).toContain("nfs4")
  })
})

describe("lock database errors", () => {
  test("cleanup never replaces the original failure", () => {
    const broken = {
      exec() {
        throw new Error("rollback failed")
      },
      close() {
        throw new Error("close failed")
      },
    }
    expect(() => lock.releaseTransaction(broken)).not.toThrow()
    expect(() => lock.releaseTransaction(undefined)).not.toThrow()
  })

  test("a constructor failure, a pragma failure, and an unusable handle are typed", () => {
    const throwing = function () {
      throw new Error("unable to open database file")
    }
    expect(() => lock.openLockDatabase("/x.db", 0, throwing)).toThrow(lock.PromptLockError)
    expect(() => lock.openLockDatabase("/x.db", 0, throwing)).toThrow(/Could not open the prompt lock database/)

    const pragmaFails = function () {
      return {
        exec() {
          throw new Error("disk I/O error")
        },
        close() {},
      }
    }
    expect(() => lock.openLockDatabase("/x.db", 0, pragmaFails)).toThrow(/Could not open the prompt lock database/)

    const handleless = function () {
      return {}
    }
    expect(() => lock.openLockDatabase("/x.db", 0, handleless)).toThrow(lock.PromptLockError)
  })

  test("a usable handle is returned with its busy timeout set", () => {
    const seen: string[] = []
    const Constructor = function () {
      return {
        exec(sql: string) {
          seen.push(sql)
        },
        close() {},
      }
    }
    lock.openLockDatabase("/x.db", 25, Constructor)
    expect(seen).toEqual(["PRAGMA busy_timeout = 25"])
  })
})

describe("runtime shape guard", () => {
  test("a module without a database constructor is a PromptLockError", () => {
    for (const value of [{}, undefined, null, { Database: "nope" }]) {
      expect(() => lock.databaseConstructor(value)).toThrow(lock.PromptLockError)
    }
    expect(() => lock.databaseConstructor({})).toThrow(/database constructor/)
  })

  test("a module with a constructor is accepted", () => {
    class Fake {}
    expect(lock.databaseConstructor({ Database: Fake })).toBe(Fake)
  })
})

describe("state home resolution", () => {
  test("the lock directory follows the state home at call time, not at import", () => {
    const second = mkdtempSync(join(tmpdir(), "prompt-lock-second-"))
    const prior = process.env.OPENCODE_PROMPT_STATE_HOME
    try {
      expect(lock.locksDir()).toBe(join(dir, "locks"))
      process.env.OPENCODE_PROMPT_STATE_HOME = second
      expect(lock.locksDir()).toBe(join(second, "locks"))
    } finally {
      if (prior === undefined) delete process.env.OPENCODE_PROMPT_STATE_HOME
      else process.env.OPENCODE_PROMPT_STATE_HOME = prior
      rmSync(second, { recursive: true, force: true })
    }
  })
})

describe("failure paths stay PromptLockError", () => {
  const lockPath = join(import.meta.dir, "lock.ts")
  const run = (stateHome: string) => {
    const script = `
      const lock = await import(${JSON.stringify(lockPath)})
      try {
        lock.withSessionMutex("ses_bad", () => 1)
        console.log("NO_ERROR")
      } catch (error) {
        console.log(error.constructor.name + ": " + error.message)
      }
    `
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value
    env.OPENCODE_PROMPT_STATE_HOME = stateHome
    const result = Bun.spawnSync(["bun", "-e", script], { env, stdout: "pipe", stderr: "pipe" })
    return result.stdout.toString().trim()
  }

  test("a state path that cannot be created is refused, not a raw fs error", () => {
    const blocker = join(dir, "blocked")
    writeFileSync(blocker, "not a directory")
    const output = run(join(blocker, "state"))
    expect(output).toStartWith("PromptLockError:")
    expect(output).not.toContain("NO_ERROR")
  })

  test("a dangling symlink state path is refused", () => {
    const dangling = join(dir, "dangling")
    symlinkSync(join(dir, "nowhere"), dangling)
    const output = run(dangling)
    expect(output).toStartWith("PromptLockError:")
    expect(output).not.toContain("NO_ERROR")
  })
})
