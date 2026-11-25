# Watchdog rollout status

This record states what exists in source and synthetic tests, and what is not
verified here. It is not host evidence and does not open the rollout gate.

Watchdog is the authority that coordinates action review and owns enforcement.
The review chain runs a Decision model (Jev) stage, then a Parent or Supervisor
stage, then Human when the action needs exact approval. Each stage returns a
Verdict. The chain stays off until you turn on the page's `Review chain`
switch and a real-host `chain-gate.json` records a passed gate; `WATCHDOG_CHAIN`
is an environment override of that switch. A missing, malformed, or synthetic
gate file fails closed.

## Code and synthetic test coverage

Each area below has source and synthetic tests. Synthetic means no host, no
network, and no model.

The suite needs the plugin dev dependencies. Run `cd plugins && bun install
--frozen-lockfile` before the tests. Without the install, `gui-bundle.test.ts`
fails with `Cannot find module 'solid-js'`. Run each test file in its own
process: whole-directory runs have known environment collisions and are not a
valid gate. Counts change as tests are added, so run the command for the current
result. None of these checks proves host behavior.

- Authority, routing, and coverage. Admission, node selection, host rules, the
  `execute.before` boundary, and the host ask routed from `evaluate` to the Human
  stage have code and tests in `chain.ts`, `index.ts`, `chain.test.ts`,
  `chain-wiring.test.ts`, and `session-ban-host.test.ts`.
- Transient generation, context, and result protocol. Snapshot building, role
  filtering, generation, reply parsing, repair, and failure categories have
  code and tests in `context.ts`, `chain.ts`, `context.test.ts`, and
  `capability-gate.test.ts`.
- Timing, batching, and budget. The Admission budget, Review item batching,
  partial flush, retry bounds, and the restart ledger have code and tests in
  `chain.ts`, `watchdog-config.ts`, and `chain.test.ts`.
- Unified judge configuration and exact context. `judgeMode`, the three judge
  flags, fill-on-read migration, engine selection, and the staged judges have
  source and tests in `judge-route.ts`, `hold-judge.ts`, `nonblocking-judge.ts`,
  `watchdog-config.ts`, `state.ts` and their test files.
- Abort operations and recovery. Abort scope, Effective ban, Release, queued
  deny containment, and restart reconciliation have code and tests in
  `abort.ts`, `session-ban-state.ts`, `session-ban-host.ts`, and `abort.test.ts`.
- Receipts, notices, and audit. One redacted receipt per Abort operation,
  bounded retries, a queue-only parent notice, and incomplete-containment
  vocabulary have code and tests in `delivery.ts` and `delivery.test.ts`.
- Dedicated page and migration. The page, controller, an RPC (remote procedure
  call) contract, and fill-on-read migration have source and surface guards in
  `gui.tsx`, `watchdog-controller.ts`, `watchdog-settings.ts`, `gui-rpc.ts`,
  `gui-watchdog.test.ts`, and `gui-bundle.test.ts`.
- Rollout gate. Eight required capabilities, a real-host-only run sheet, and
  fail-closed parsing have code and tests in `capability-gate.ts` and
  `capability-gate.test.ts`.

## Not verified in this record

- Nonblocking review runs in the batched judge, not the held chain. The chain's
  staged pipeline only holds a call, so a nonblocking selection never falls back
  to a hold. The batched judge records a call and judges it after it ran. It
  cannot undo the call's effects. Cancellation of started work is not claimed in
  this record.
- The gate is a machine-local artifact at
  `~/.local/state/opencode/jev/chain-gate.json`. This page does not record its
  current state, and an observation on one host does not apply to another.
  Check the file on the host that runs the chain. A missing, corrupt, or
  synthetic artifact fails closed. `WATCHDOG_CHAIN` is an environment override
  of the page switch and wins when set. No gate file, `CAPABILITY-REPORT.md`, or
  `EVIDENCE.md` is tracked in the repo. A historical artifact recorded on
  2026-11-22 was `blocked`: `c3_cancellation` and `c5b_human_only_absolute`
  failed, and `c2_isolation` and `c4_native_coverage` were partial. That note
  describes that file at that time only. Do not fabricate a passing gate.
- Tool-surface coverage is not verified in this record. Only `execute.before`
  gates a call, and the host applies its own rules afterwards: a permission
  `evaluate` hook runs for a call after admission, may run more than once (a
  `read` produced an `external_directory` check then a `read` check), and carries
  the host's effect, `allow` or `ask`, never a deny. Native, plugin, MCP (a
  tool-connector protocol), and code-mode reachability has no measurement here
  (`c4_native_coverage`).
- Parent context and transcript isolation are not verified in this record. The
  host projection of inherited context is unmeasured here, and synthetic
  user-role messages cannot be told from real ones.
- The same 2026-11-22 artifact recorded `c6_no_wake_notices` as verified from a
  live probe in which the queued notice did not wake the parent. It recorded
  `c3_cancellation` as failed after live interrupt probes. These are dated
  observations from one artifact, not current gate verdicts. Webhook delivery
  has no gate capability and was not probed.
- The rendered page is not verified here. The page tests are source guards and
  static bundle evaluation. No desktop, web, or mobile rendering inspection is
  recorded.
- Legacy tool-risk enforcement can coexist with the chain. Host ordering
  decides whether this conflicts with Watchdog owning enforcement. This is not
  asserted as a defect.

## Test seams

Install the plugin dev dependencies first:

```bash
cd plugins && bun install --frozen-lockfile
```

Run each file in its own process:

```bash
bun test plugins/watchdog/src/<file>.test.ts
```

The seams use these files:

- Admission, routing, and enforcement: `bun test plugins/watchdog/src/chain.test.ts`,
  `bun test plugins/watchdog/src/chain-wiring.test.ts`,
  `bun test plugins/watchdog/src/session-ban-host.test.ts`,
  `bun test plugins/watchdog/src/capability-gate.test.ts`.
- Per-item lifecycle and budget: `bun test plugins/watchdog/src/chain.test.ts`,
  `bun test plugins/watchdog/src/abort.test.ts`,
  `bun test plugins/watchdog/src/supervisor-batch.test.ts`,
  `bun test plugins/watchdog/src/delivery.test.ts`.
- Transient generation context and protocol: `bun test plugins/watchdog/src/context.test.ts`,
  `bun test plugins/watchdog/src/chain.test.ts`,
  `bun test plugins/watchdog/src/hold-judge.test.ts`,
  `bun test plugins/watchdog/src/nonblocking-judge.test.ts`,
  `bun test plugins/watchdog/src/capability-gate.test.ts`.
- Public page and remote control abort and recovery: `bun test plugins/watchdog/src/watchdog-controller.test.ts`,
  `bun test plugins/watchdog/src/watchdog-settings.test.ts`,
  `bun test plugins/watchdog/src/gui-rpc.test.ts`,
  `bun test plugins/watchdog/src/abort.test.ts`,
  `bun test plugins/watchdog/src/gui-watchdog.test.ts`,
  `bun test plugins/watchdog/src/gui-bundle.test.ts`.

The wiring suite spawns a child process. Run it with
`bun test plugins/watchdog/src/chain-wiring.test.ts`. It starts
`bun test --timeout 20000 <cases>`.

## Gate rule

A synthetic test or a fabricated artifact cannot pass the gate. Only a
real-host run sheet that verifies all eight required capabilities can set the
gate to passed. A missing, corrupt, or synthetic sheet fails closed. Do not add
a gate file, an evidence file, or a report to pass the gate locally. That does
not open the chain and it hides what still needs a host.
