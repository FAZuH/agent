import { execFileSync } from "node:child_process"
import { randomInt } from "node:crypto"
import { basename, dirname, isAbsolute, resolve } from "node:path"

const ADJECTIVES =
  "amber bold brave brisk bronze calm clear clever cobalt cool coral crisp dapper eager early fair fleet fond gentle glad golden grand green happy hardy honest humble icy ivory jade jolly keen kind late light lively loyal lucid lunar mellow merry mild misty neat nimble noble olive opal patient plain polite prime proud quick quiet rapid ready royal ruby rustic sage sharp silent silver sleek snowy solar solid spry steady sunny swift tidy topaz trusty vivid warm wise witty young".split(" ")
const NOUNS =
  "alder ash aspen badger bay beacon bear beaver birch bison brook canyon cedar cliff comet coral crane creek delta dove eagle elk elm ember falcon fern finch fjord forest fox glacier grove harbor hare hawk hazel heron hill ibis island jay lagoon lake lark lemur linden lion lynx maple marten meadow mesa moon moose moth oak orca osprey otter owl panda pebble pike pine plover puffin quail rain raven reef ridge river robin seal shore spruce star stone swan thrush tiger valley walnut willow wolf wren".split(" ")

/** `quiet-seal`. Random, never a role: `about` in the intro post says who is who. */
export const randomName = (): string => `${ADJECTIVES[randomInt(ADJECTIVES.length)]}-${NOUNS[randomInt(NOUNS.length)]}`

// The main checkout's name, so every worktree of a repo shares one channel.
function repository(dir: string): string {
  try {
    const common = execFileSync("git", ["-C", dir, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    if (!common) return dir
    const gitDir = isAbsolute(common) ? common : resolve(dir, common)
    return basename(gitDir) === ".git" ? dirname(gitDir) : gitDir
  } catch {
    return dir
  }
}

/** Board takes lowercase letters, digits, `-` and `_`, starting with a letter or digit. */
export const channelFor = (dir: string): string =>
  basename(repository(dir))
    .toLowerCase()
    .replace(/\.git$/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "") || "misc"
