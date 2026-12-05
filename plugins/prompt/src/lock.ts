/**
 * Cross-process mutual exclusion for the prompt store.
 *
 * A state directory can serve more than one server: Desktop, the TUI, and a
 * second `opencode2` process. Temp-and-rename keeps a record file whole but
 * not the read-modify-write around it, so two processes could claim the same
 * record and both send the outcome.
 *
 * The mutex is a SQLite `BEGIN IMMEDIATE` transaction on a tiny database file.
 * SQLite takes an OS file lock (POSIX `fcntl`), so:
 *
 *   - acquisition is atomic across processes, no rename/check window;
 *   - the lock dies with the process, so a crash releases it immediately;
 *   - there is no owner record, no expiry, and no stale lock to reap.
 *
 * The session mutex is held for one read-modify-write. The delivery mutex is
 * held across `ctx.session.prompt`, so a resolution cannot release a claim
 * while another process is sending. A live holder that stalls keeps the lock:
 * the design prefers a stuck claim over a duplicate delivery.
 *
 * SQLite's file locking is only reliable on a local filesystem, so the state
 * directory is resolved through symlinks and identified before it is used.
 * Linux reads the mount table. Darwin keeps no mount table and numbers its
 * filesystems by registration order (XNU `bsd/sys/mount.h` calls `f_type` an
 * archaic construct), so the state directory's `statfs` type is compared with
 * the boot volume's instead of trusting a constant. That type names the mounted
 * filesystem implementation, not the volume, so an image hosted elsewhere can
 * match it. A filesystem presented as a network mount is refused, and so is any
 * host where no source can identify the filesystem.
 */
import { createRequire } from "node:module"
import { mkdirSync, readFileSync, realpathSync, statfsSync, statSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"

import { promptsDir } from "./store.ts"

const require = createRequire(import.meta.url)

/** Beside `prompts/` in the current state home, never read as a record. */
export function locksDir(): string {
  return join(dirname(promptsDir()), "locks")
}

/** How long a record mutation waits for a busy session mutex. */
const SESSION_LOCK_WAIT_MS = 250

/** The lock could not be taken or is unsupported; the message is user-facing. */
export class PromptLockError extends Error {}

/** Mount-table names whose locking cannot be trusted across processes. */
const NETWORK_FILESYSTEMS = new Set([
  "9p",
  "afpfs",
  "afs",
  "ceph",
  "cifs",
  "coda",
  "davfs",
  "ftp",
  "fuse.ceph",
  "fuse.glusterfs",
  "fuse.grpcfuse",
  "fuse.rclone",
  "fuse.s3fs",
  "fuse.smbnetfs",
  "fuse.sshfs",
  "fuse.virtiofs",
  "glusterfs",
  "gpfs",
  "lustre",
  "ncpfs",
  "nfs",
  "nfs4",
  "smb3",
  "smbfs",
  "virtiofs",
  "vmhgfs",
  "webdav",
])

/**
 * Mount-table names known to be backed by a local device. Anything not here
 * and not a network filesystem is unknown, and unknown is refused: a name this
 * module cannot vouch for is not a licence to share a lock.
 */
const LOCAL_FILESYSTEMS = new Set([
  "apfs",
  "bcachefs",
  "btrfs",
  "cd9660",
  "devtmpfs",
  "ecryptfs",
  "erofs",
  "exfat",
  "ext2",
  "ext3",
  "ext4",
  "f2fs",
  "fuseblk",
  "fuse.encfs",
  "fuse.gocryptfs",
  "hfs",
  "hfsplus",
  "jfs",
  "msdos",
  "nilfs2",
  "ntfs",
  "ntfs3",
  "ramfs",
  "reiserfs",
  "squashfs",
  "tmpfs",
  "udf",
  "ufs",
  "vfat",
  "xfs",
  "zfs",
])

/**
 * `statfs` type numbers whose locking cannot be trusted. The Linux values are
 * from `include/uapi/linux/magic.h`; FUSE is included because its number
 * cannot tell sshfs from a local encryption layer.
 */
const NETWORK_MAGICS = new Map<number, string>([
  [0x00006969, "nfs"], // NFS_SUPER_MAGIC
  [0x0000517b, "smb"], // SMB_SUPER_MAGIC
  [0xff534d42, "cifs"], // CIFS_SUPER_MAGIC
  [0xfe534d42, "smb2"], // SMB2_SUPER_MAGIC
  [0x01021997, "9p"], // V9FS_MAGIC
  [0x65735546, "fuse"], // FUSE_SUPER_MAGIC
  [0x73757245, "coda"], // CODA_SUPER_MAGIC
  [0x5346414f, "afs"], // AFS_SUPER_MAGIC
  [0x7461636f, "ocfs2"], // OCFS2_SUPER_MAGIC, a shared-disk cluster fs
  [0x00c36400, "ceph"], // CEPH_SUPER_MAGIC
  [0x0000564c, "ncp"], // NCP_SUPER_MAGIC
])

/**
 * `statfs` type numbers of local filesystems, each checked against the kernel
 * header that defines it. Only a number listed here is allowed when no name is
 * available; anything else is refused.
 */
const LOCAL_MAGICS = new Set([
  0x0000ef53, // EXT2_SUPER_MAGIC, include/uapi/linux/magic.h
  0x00004d44, // MSDOS_SUPER_MAGIC, same
  0x01021994, // TMPFS_MAGIC, same
  0x2fc12fc1, // ZFS_SUPER_MAGIC, openzfs include/sys/fs/zfs.h
  0x5346544e, // NTFS_SB_MAGIC, fs/ntfs/ntfs.h
  0x58465342, // XFS_SUPER_MAGIC, magic.h
  0x73717368, // SQUASHFS_MAGIC, magic.h
  0x858458f6, // RAMFS_MAGIC, magic.h
  0x9123683e, // BTRFS_SUPER_MAGIC, magic.h
  0xf15f, // ECRYPTFS_SUPER_MAGIC, magic.h
  0xf2f52010, // F2FS_SUPER_MAGIC, magic.h
])

/** A held delivery mutex. `release` is idempotent. */
export interface DeliveryLease {
  release(): void
}

function nameOf(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_") || "lock"
}

function unescapeMount(value: string): string {
  return value.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)))
}

/**
 * The path to inspect, with every existing component resolved through
 * symlinks. A directory that does not exist yet inherits the mount of its
 * nearest existing ancestor, so that ancestor is returned separately.
 */
export interface Inspection {
  /** The fully resolved path, including components that do not exist. */
  path: string
  /** The nearest existing ancestor, with symlinks resolved. */
  existing: string
}

/** Resolve `path` through symlinks, tolerating components that do not exist. */
export function resolveForCheck(path: string): Inspection {
  let head = resolve(path)
  const rest: string[] = []
  for (;;) {
    try {
      const real = realpathSync(head)
      return { path: rest.length ? join(real, ...rest.slice().reverse()) : real, existing: real }
    } catch {
      const parent = dirname(head)
      if (parent === head) return { path: resolve(path), existing: head }
      rest.push(basename(head))
      head = parent
    }
  }
}

/** One mount-table entry for the mount that covers a path. */
interface MountEntry {
  mount: string
  fs: string
  /** The superblock options after `- `; `overlay` keeps its upper directory here. */
  options: string
}

/** The mount that covers `path`, longest mount point first. Pure. */
function mountCovering(mountinfo: string, path: string): MountEntry | undefined {
  const target = path
  let best: MountEntry | undefined
  for (const line of mountinfo.split("\n")) {
    if (!line) continue
    const fields = line.split(" ")
    const dash = fields.indexOf("-")
    if (dash < 1 || dash + 1 >= fields.length) continue
    const mount = unescapeMount(fields[4] ?? "")
    const fs = fields[dash + 1] ?? ""
    if (!mount || !fs) continue
    const prefix = mount.endsWith("/") ? mount : `${mount}/`
    if (target !== mount && !target.startsWith(prefix)) continue
    if (!best || mount.length > best.mount.length) {
      best = { mount, fs, options: fields.slice(dash + 3).join(" ") }
    }
  }
  return best
}

/** One `key=value` from a mount's superblock options, unescaped. */
function mountOption(options: string, key: string): string | undefined {
  for (const part of options.split(",")) {
    if (part.startsWith(`${key}=`)) return unescapeMount(part.slice(key.length + 1))
  }
  return undefined
}

/**
 * The mount-table filesystem type of `path`, when that filesystem is one whose
 * locking this module refuses. The path is resolved through symlinks first, so
 * a link into a network mount is seen for what it is. Pure, for the tests.
 */
export function networkFilesystemOf(mountinfo: string, path: string): string | undefined {
  const mount = mountCovering(mountinfo, resolveForCheck(path).path)
  return mount && NETWORK_FILESYSTEMS.has(mount.fs) ? mount.fs : undefined
}

/** Where the filesystem facts come from; all of it is injectable for the tests. */
export interface TopologySources {
  /** The mount table, or null when it cannot be read (not Linux). */
  mountinfo: string | null
  /** The `statfs` type number of an existing path, or null when unreadable. */
  magic: (path: string) => number | null
  /** The platform whose rules apply. */
  platform: string
}

function mountinfoSource(): string | null {
  try {
    return readFileSync("/proc/self/mountinfo", "utf8")
  } catch {
    return null
  }
}

function magicSource(path: string): number | null {
  try {
    const value = (statfsSync as any)(path)?.type
    return typeof value === "number" && Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

function deviceSource(path: string): number | null {
  try {
    return statSync(path).dev
  } catch {
    return null
  }
}

function realSources(): TopologySources {
  return { mountinfo: mountinfoSource(), magic: magicSource, platform: process.platform }
}

function refusalFor(fs: string, why?: string): PromptLockError {
  return new PromptLockError(
    `The prompt state directory is on ${fs}${why ? ` (${why})` : ""}, where cross-process locking is not supported. Use a local state directory (OPENCODE_PROMPT_STATE_HOME).`,
  )
}

function unknownRefusal(reason?: string): PromptLockError {
  return new PromptLockError(
    `Could not confirm that the prompt state directory is on a local filesystem${reason ? ` (${reason})` : ""}. Use OPENCODE_PROMPT_STATE_HOME to point at a local directory.`,
  )
}

/** The deepest overlay chain this module will follow before giving up. */
const MAX_OVERLAY_DEPTH = 4

function magicRefusal(path: string, sources: TopologySources): PromptLockError | undefined {
  const magic = sources.magic(path)
  // Zero is what some platforms report when they do not know, so it is not a
  // licence to lock: only a known local number is.
  if (!magic) return unknownRefusal()
  const name = NETWORK_MAGICS.get(magic)
  if (name) return refusalFor(name)
  if (LOCAL_MAGICS.has(magic)) return undefined
  return unknownRefusal(`filesystem type 0x${magic.toString(16)}`)
}

/**
 * Darwin assigns `f_type` numbers in filesystem-registration order rather than
 * a stable ABI, so no constant is trusted here. The state directory is accepted
 * when its type matches the boot volume's. That compares the mounted
 * implementation, not the volume: an APFS image hosted on a share reports the
 * boot type too, so the match is a heuristic and its backing is not inspected.
 */
function darwinRefusal(existing: string, sources: TopologySources): PromptLockError | undefined {
  const stateType = sources.magic(existing)
  const bootType = sources.magic("/")
  if (stateType && bootType && stateType === bootType) return undefined
  return new PromptLockError(
    "The prompt state directory is not on the boot volume's filesystem type. On macOS this plugin can compare types only, not volumes, so use a directory on the boot volume or set OPENCODE_PROMPT_STATE_HOME to one.",
  )
}

/**
 * The refusal for a state directory whose filesystem is not known to be local,
 * or undefined when it is. Symlinks are followed (including for a directory
 * that does not exist yet). A known local filesystem is accepted; a network
 * one is refused; an `overlay` is accepted only when the filesystem holding
 * its upper directory is itself accepted; anything else falls back to
 * `statfs`, and an unidentified filesystem is refused rather than guessed.
 */
export function topologyRefusal(
  path: string,
  sources: TopologySources = realSources(),
  depth = 0,
): PromptLockError | undefined {
  const { path: resolved, existing } = resolveForCheck(path)
  const mount = sources.mountinfo ? mountCovering(sources.mountinfo, resolved) : undefined
  if (mount) {
    if (NETWORK_FILESYSTEMS.has(mount.fs)) return refusalFor(mount.fs)
    if (mount.fs === "overlay") return overlayRefusal(mount, sources, depth)
    if (LOCAL_FILESYSTEMS.has(mount.fs)) return undefined
  }
  if (sources.platform === "darwin") return darwinRefusal(existing, sources)
  if (sources.platform === "win32") {
    return new PromptLockError(
      "Prompt changes need cross-process file locking, which this plugin cannot establish on Windows. Prompt changes are refused; saved prompts remain readable.",
    )
  }
  return magicRefusal(existing, sources)
}

/** An overlay inherits the trust of the filesystem holding its upper directory. */
function overlayRefusal(mount: MountEntry, sources: TopologySources, depth: number): PromptLockError | undefined {
  const upper = mountOption(mount.options, "upperdir")
  if (!upper) return refusalFor("overlay", "its upper directory is not in the mount options")
  if (depth >= MAX_OVERLAY_DEPTH) return refusalFor("overlay", "its upper directory is not visible from this mount")
  return topologyRefusal(upper, sources, depth + 1)
}

/**
 * The filesystem verdict, cached until the state directory's device changes.
 * A remount or replacement of the directory is re-inspected; a check on every
 * mutation would cost a realpath and a stat path that is already on the hot
 * path.
 */
export class TopologyGuard {
  private verdict: { device: number | null; refusal: PromptLockError | undefined } | undefined

  constructor(
    private readonly sources: () => TopologySources,
    private readonly deviceOf: (path: string) => number | null,
  ) {}

  check(path: string): PromptLockError | undefined {
    const { existing } = resolveForCheck(path)
    const device = this.deviceOf(existing)
    if (!this.verdict || this.verdict.device !== device) {
      this.verdict = { device, refusal: topologyRefusal(path, this.sources()) }
    }
    return this.verdict.refusal
  }
}

const guard = new TopologyGuard(realSources, deviceSource)

function assertLocal(): void {
  const refusal = guard.check(locksDir())
  if (refusal) throw refusal
}

/** The SQLite constructor, or a `PromptLockError` when the module is unusable. */
export function databaseConstructor(moduleValue: unknown): any {
  const Constructor = (moduleValue as { Database?: unknown } | undefined)?.Database
  if (typeof Constructor !== "function") {
    throw new PromptLockError(
      "Cross-process locking needs Bun's SQLite module, but it did not provide a database constructor. Refusing to change prompts.",
    )
  }
  return Constructor
}

let DatabaseConstructor: any
function constructorFromModule(): any {
  if (!DatabaseConstructor) {
    let moduleValue: unknown
    try {
      moduleValue = require("bun:sqlite")
    } catch {
      throw new PromptLockError(
        "Cross-process locking needs Bun's SQLite module, which is unavailable. Refusing to change prompts.",
      )
    }
    DatabaseConstructor = databaseConstructor(moduleValue)
  }
  return DatabaseConstructor
}

/** Roll back and close, never letting the cleanup replace the original error. */
export function releaseTransaction(db: any): void {
  try {
    db?.exec?.("ROLLBACK")
  } catch {}
  try {
    db?.close?.()
  } catch {}
}

/**
 * Open one lock database and set its busy timeout. Any failure, including a
 * PRAGMA error or a handle without `exec`, is a `PromptLockError`.
 */
export function openLockDatabase(path: string, busyMs: number, Constructor: any = constructorFromModule()): any {
  let db: any
  try {
    db = new Constructor(path, { create: true, readwrite: true })
    if (!db || typeof db.exec !== "function") throw new Error("the database handle is unusable")
    db.exec(`PRAGMA busy_timeout = ${busyMs}`)
  } catch (error: any) {
    releaseTransaction(db)
    if (error instanceof PromptLockError) throw error
    throw new PromptLockError(
      `Could not open the prompt lock database (${error?.message ?? error}). Refusing to change prompts.`,
    )
  }
  return db
}

function begin(db: any): boolean {
  try {
    db.exec("BEGIN IMMEDIATE")
    return true
  } catch (error: any) {
    const code = String(error?.code ?? "")
    if (code.startsWith("SQLITE_BUSY") || code === "SQLITE_LOCKED" || /locked|busy/i.test(String(error?.message ?? ""))) {
      return false
    }
    throw error
  }
}

/**
 * Take one mutex database. Undefined means another live process holds it.
 * `busyMs` is how long SQLite waits before reporting busy.
 */
function take(path: string, busyMs: number): any {
  try {
    mkdirSync(locksDir(), { recursive: true })
  } catch (error: any) {
    throw new PromptLockError(
      `Could not create the prompt lock directory (${error?.message ?? error}). Refusing to change prompts.`,
    )
  }
  const db = openLockDatabase(path, busyMs)
  try {
    if (begin(db)) return db
  } catch (error: any) {
    releaseTransaction(db)
    throw new PromptLockError(
      `Could not lock the prompt store (${error?.message ?? error}). Refusing to change prompts.`,
    )
  }
  releaseTransaction(db)
  return undefined
}

function sessionDB(sessionID: string): string {
  return join(locksDir(), `${nameOf(sessionID)}.session.db`)
}

function deliveryDB(sessionID: string, promptID: string): string {
  return join(locksDir(), `${nameOf(sessionID)}.${nameOf(promptID)}.delivery.db`)
}

/**
 * Run `fn` with the session's mutation mutex held. The section is synchronous,
 * so it is a read-modify-write with no interleaving in this process or another.
 */
export function withSessionMutex<T>(sessionID: string, fn: () => T): T {
  assertLocal()
  const db = take(sessionDB(sessionID), SESSION_LOCK_WAIT_MS)
  if (!db) throw new PromptLockError("The prompt store is busy. Try again.")
  try {
    return fn()
  } finally {
    releaseTransaction(db)
  }
}

/** Async spelling of `withSessionMutex` for the RPC paths. */
export async function withSessionLock<T>(sessionID: string, fn: () => T): Promise<T> {
  return withSessionMutex(sessionID, fn)
}

/** Synchronous spelling, used where the record must be written before an await. */
export function withSessionLockSync<T>(sessionID: string, fn: () => T): T {
  return withSessionMutex(sessionID, fn)
}

/**
 * Take the one-delivery mutex for a prompt. Undefined means a live send holds
 * it; the caller then reads the record and reports it as unconfirmed. The
 * transaction stays open until `release`, and the OS releases it if the
 * process dies.
 */
export function acquireSendLease(sessionID: string, promptID: string): DeliveryLease | undefined {
  assertLocal()
  const db = take(deliveryDB(sessionID, promptID), 0)
  if (!db) return undefined
  let released = false
  return {
    release() {
      if (released) return
      released = true
      releaseTransaction(db)
    },
  }
}

/** True while a live process holds the delivery mutex for this prompt. */
export async function sendInFlight(sessionID: string, promptID: string): Promise<boolean> {
  const lease = acquireSendLease(sessionID, promptID)
  if (!lease) return true
  lease.release()
  return false
}
