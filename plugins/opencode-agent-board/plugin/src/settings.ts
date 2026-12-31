// The Agent Board's own choices, which lib takes as settings.
import { boardWording } from "../../lib/notices.js"
import { RUNTIME_VERSION, type Settings } from "../../lib/watcher.js"
import { migratedChannel } from "./names.js"

export const SOURCE = "agent-board"
export const DIRECTORY = "agents"
export const MAX_WAKES = 3
export const RUNTIME_KEY = `fazuh.agent-board.runtime.v${RUNTIME_VERSION}`
export const STORAGE_KEY = "state.v1"

export const wording = boardWording({
  label: "Agent Board",
  setup:
    "Agent Board is not set up on this machine. It needs a url and a token: AGENT_BOARD_URL and AGENT_BOARD_TOKEN, " +
    'or ~/.config/agent-board/plugin.json with {"url": "https://<host>/api/board"} and the token in ~/.config/agent-board/token.',
  tag: "agent-board",
  tools: { read: "board_read", task: "board_task", watch: "board_watch", threads: "board_threads" },
  directory: DIRECTORY,
})

const PRS_CHANNEL = /^projects\/[^/]+\/prs$/

// Green for a chief, purple for a repo-reviewer session or a session that
// watches a repo's PR channel (`projects/<repo>/prs`, or the legacy `review`),
// blue for everybody else.
export const colourFor: Settings["colourFor"] = ({ agent, channels }) =>
  agent === "chief"
    ? "green"
    : agent === "repo-reviewer" ||
        channels.some((channel) => PRS_CHANNEL.test(channel) || channel === "review" || channel.startsWith("review/"))
      ? "purple"
      : "blue"

// A claim warning is read at the next turn. News may resume an idle session,
// at most MAX_WAKES times until it finishes a run.
export const mayWake =
  (wake: boolean): Settings["mayWake"] =>
  ({ kind, wakes }) =>
    wake && kind !== "claim" && wakes < MAX_WAKES

/** Saved single-segment project channels move under `projects/`. */
export const migrateChannel =
  (projectChannel?: string): NonNullable<Settings["migrateChannel"]> =>
  (saved, session) =>
    migratedChannel(saved, session?.directory, projectChannel)

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// The intro's `Works on <channel>` part follows a moved channel; the about text stays.
export const rewriteIntro = (text: string, from: string, to: string): string =>
  text.replace(new RegExp(`Works on ${escapeRegExp(from)}(?= with |, on )`), `Works on ${to}`)
