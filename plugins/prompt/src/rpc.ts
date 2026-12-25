/**
 * The RPC contract the Rune Prompts panel reads prompts through. Rpc.define is an identity
 * function, so a plain JSON-Schema object works without the host package.
 */
import { OUTCOME_CHOICES } from "./shared.ts"

/** The boolean settings stored beside the prompt records. */
export type SettingKey = "sidebar" | "showPrompts" | "openOnNewPrompt" | "narrowNoAutoOpen" | "discordWebhookEnabled"
export interface SettingsInfo {
  sidebar: boolean
  showPrompts: boolean
  /** Open the Prompts panel when a new prompt is created. Off by default. */
  openOnNewPrompt: boolean
  /** Do not auto-open the Prompts panel on narrow windows. On by default. */
  narrowNoAutoOpen: boolean
  /** Post new prompts to the stored Discord webhook. On by default. */
  discordWebhookEnabled: boolean
  /** Whether a Discord webhook URL is stored. The URL itself is write-only. */
  discordWebhookConfigured: boolean
  /** The last 4 characters of the webhook token, or "" when unset. */
  discordWebhookHint: string
}

export const SETTING_KEYS: readonly SettingKey[] = ["sidebar", "showPrompts", "openOnNewPrompt", "narrowNoAutoOpen", "discordWebhookEnabled"]
export const DEFAULT_SETTINGS: SettingsInfo = {
  sidebar: true,
  showPrompts: true,
  openOnNewPrompt: false,
  narrowNoAutoOpen: true,
  discordWebhookEnabled: true,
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
          sidebar: { type: "boolean" },
          showPrompts: { type: "boolean" },
          openOnNewPrompt: { type: "boolean" },
          narrowNoAutoOpen: { type: "boolean" },
          discordWebhookEnabled: { type: "boolean" },
          discordWebhookConfigured: { type: "boolean" },
          discordWebhookHint: { type: "string" },
        },
        required: ["sidebar", "showPrompts", "openOnNewPrompt", "narrowNoAutoOpen", "discordWebhookEnabled", "discordWebhookConfigured", "discordWebhookHint"],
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
          key: { type: "string", enum: ["sidebar", "showPrompts", "openOnNewPrompt", "narrowNoAutoOpen", "discordWebhookEnabled"] },
          value: { type: "boolean" },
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
          topic: { type: "string", enum: ["prompt", "settings"] },
          /** True only on the emit for a newly created prompt record. */
          created: { type: "boolean" },
          sessionID: { type: "string" },
          prompt: { type: "object", additionalProperties: true },
        },
        required: ["topic"],
        additionalProperties: false,
      },
    },
  },
} as const
