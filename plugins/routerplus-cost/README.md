# routerplus-cost (`fazuh.routerplus-cost`)

Router Plus returns `usage.cost: 0` in JSON and SSE chat completion responses, and OpenCode trusts a provider-reported cost over configured prices. This plugin strips only that numeric zero so OpenCode prices tokens from the configured provider model cost. Prices stay in machine-private config, not here.

Tests: `bun test plugins/routerplus-cost`.
