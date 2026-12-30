/** RPC contract for local checker status (no GitHub access): read the ledger and scopes. */

export const Contract = {
  id: "checker",
  methods: {
    list: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          error: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: true,
      },
    },
  },
  events: {},
} as const
