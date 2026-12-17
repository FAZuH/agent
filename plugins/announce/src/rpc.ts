/** The RPC contract the Rune Announce settings page reads and writes settings through. */

export const RPC_ID = "announce"

const SETTINGS_SCHEMA = {
  type: "object",
  properties: {
    recentActivityMinutes: { type: "number" },
  },
  required: ["recentActivityMinutes"],
  additionalProperties: false,
} as const

export const Contract = {
  id: RPC_ID,
  methods: {
    getSettings: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: SETTINGS_SCHEMA,
    },
    setSetting: {
      input: {
        type: "object",
        properties: {
          key: { type: "string", enum: ["recentActivityMinutes"] },
          value: { type: "number" },
        },
        required: ["key", "value"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          error: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
  },
  events: {
    settingsChanged: {
      schema: {
        type: "object",
        properties: {
          settings: SETTINGS_SCHEMA,
        },
        required: ["settings"],
        additionalProperties: false,
      },
    },
  },
} as const
