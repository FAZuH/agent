/**
 * The RPC contract the Rune Prompts panel reads prompts through. Rpc.define is an identity
 * function, so a plain JSON-Schema object works without the host package.
 */
import { OUTCOME_CHOICES } from "./shared.ts"

/** The boolean settings stored beside the prompt records. */
export type BooleanSettingKey = "openOnNewPrompt" | "narrowNoAutoOpen" | "discordWebhookEnabled"
/** The numeric settings stored beside the prompt records: finite numbers >= 0, 0 disables. */
export type NumericSettingKey = "autoDismissDays" | "hideOldHours"
export type SettingKey = BooleanSettingKey | NumericSettingKey
export interface SettingsInfo {
  /** Open the Prompts panel when a new prompt is created. Off by default. */
  openOnNewPrompt: boolean
  /** Do not auto-open the Prompts panel on narrow windows. On by default. */
  narrowNoAutoOpen: boolean
  /** Post new prompts to the stored Discord webhook. On by default. */
  discordWebhookEnabled: boolean
  /** Silently dismiss unresolved prompts and waiting decks older than this many days. Default 7; 0 disables. */
  autoDismissDays: number
  /** Fold decisions older than this many hours in the Decisions dialog. Default 24; 0 disables. */
  hideOldHours: number
  /** Whether a Discord webhook URL is stored. The URL itself is write-only. */
  discordWebhookConfigured: boolean
  /** The last 4 characters of the webhook token, or "" when unset. */
  discordWebhookHint: string
}

export const SETTING_KEYS: readonly SettingKey[] = ["autoDismissDays", "hideOldHours", "openOnNewPrompt", "narrowNoAutoOpen", "discordWebhookEnabled"]
export const NUMERIC_SETTING_KEYS: readonly NumericSettingKey[] = ["autoDismissDays", "hideOldHours"]
export const DEFAULT_SETTINGS: SettingsInfo = {
  openOnNewPrompt: false,
  narrowNoAutoOpen: true,
  discordWebhookEnabled: true,
  autoDismissDays: 7,
  hideOldHours: 24,
  discordWebhookConfigured: false,
  discordWebhookHint: "",
}

export const Contract = {
  id: "prompt",
  methods: {
    list: {
      input: {
        type: "object",
        properties: {
          sessionIDs: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            maxItems: 200,
          },
        },
        required: ["sessionIDs"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          prompts: {
            type: "array",
            items: { type: "object", additionalProperties: true },
          },
        },
        required: ["prompts"],
        additionalProperties: false,
      },
    },
    pending: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          prompts: { type: "array", items: { type: "object", additionalProperties: true } },
          decks: { type: "array", items: { type: "object", additionalProperties: true } },
          sessions: { type: "array", items: { type: "object", additionalProperties: true } },
        },
        required: ["prompts", "decks", "sessions"],
        additionalProperties: false,
      },
    },
    answer: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          promptID: { type: "string" },
          answers: {
            type: "object",
            additionalProperties: { type: "string" },
          },
          mode: { type: "string", enum: ["steer", "queue"] },
        },
        required: ["sessionID", "promptID", "answers"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          delivered: { type: "boolean" },
          duplicate: { type: "boolean" },
          error: { type: "string" },
        },
        required: ["ok", "delivered"],
        additionalProperties: false,
      },
    },
    report: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          promptID: { type: "string" },
          comment: { type: "string" },
          choice: { type: "string", enum: OUTCOME_CHOICES.map((item) => item.value) },
        },
        required: ["sessionID", "promptID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          reported: { type: "boolean" },
          delivered: { type: "boolean" },
          duplicate: { type: "boolean" },
          unconfirmed: { type: "boolean" },
          error: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    resolveReport: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          promptID: { type: "string" },
          delivered: { type: "boolean" },
          reportToken: { type: "string" },
        },
        required: ["sessionID", "promptID", "delivered"],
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
    dismiss: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          promptID: { type: "string" },
        },
        required: ["sessionID", "promptID"],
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
    defer: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          promptID: { type: "string" },
        },
        required: ["sessionID", "promptID"],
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
    reopen: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          promptID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          reason: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    dismissAll: {
      input: {
        type: "object",
        properties: {
          sessionIDs: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            maxItems: 200,
          },
        },
        required: ["sessionIDs"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          count: { type: "number" },
        },
        required: ["ok", "count"],
        additionalProperties: false,
      },
    },
    getSettings: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          openOnNewPrompt: { type: "boolean" },
          narrowNoAutoOpen: { type: "boolean" },
          discordWebhookEnabled: { type: "boolean" },
          autoDismissDays: { type: "number", minimum: 0 },
          hideOldHours: { type: "number", minimum: 0 },
          discordWebhookConfigured: { type: "boolean" },
          discordWebhookHint: { type: "string" },
        },
        required: ["openOnNewPrompt", "narrowNoAutoOpen", "discordWebhookEnabled", "autoDismissDays", "hideOldHours", "discordWebhookConfigured", "discordWebhookHint"],
        additionalProperties: false,
      },
    },
    setDiscordWebhook: {
      input: {
        type: "object",
        properties: {
          value: { type: "string" },
        },
        required: ["value"],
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
    testDiscordWebhook: {
      input: { type: "object", properties: {}, additionalProperties: false },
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
    setSetting: {
      input: {
        type: "object",
        properties: {
          key: { type: "string", enum: ["autoDismissDays", "hideOldHours", "openOnNewPrompt", "narrowNoAutoOpen", "discordWebhookEnabled"] },
          value: { type: ["boolean", "number"], minimum: 0 },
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
    changed: {
      schema: {
        type: "object",
        properties: {
          topic: { type: "string", enum: ["prompt", "settings", "settle"] },
          /** True only on the emit for a newly created prompt record. */
          created: { type: "boolean" },
          sessionID: { type: "string" },
          prompt: { type: "object", additionalProperties: true },
          deckID: { type: "string" },
        },
        required: ["topic"],
        additionalProperties: false,
      },
    },
  },
} as const
