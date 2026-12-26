// Run with: node --test plugins-rune/prompt/decisions.test.js
// The Decisions button and dialog on a headless host: fake @opencode/ui nodes, a fake
// prompt RPC, and typing simulated on the host editor (text plus Version).
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

let running = [];
globalThis.task = {
    spawn: (run) => {
        running.push(Promise.resolve().then(run));
    },
    delay: () => {},
    defer: (run) => run(),
};

async function flush() {
    while (running.length > 0) {
        const batch = running;
        running = [];
        await Promise.all(batch);
    }
}

const ui = new Proxy({}, { get: (_built, name) => (...args) => ({ kind: String(name), args }) });

function load() {
    const original = Module._load;
    Module._load = function (request) {
        if (request === "@opencode/ui") return ui;
        return original.apply(this, arguments);
    };
    try {
        return require("./decisions.js");
    } finally {
        Module._load = original;
    }
}

const decisions = load();

function editor() {
    let text = "";
    let version = 1;
    return {
        Text: () => text,
        SetText: (value) => {
            text = value;
            version += 1;
        },
        Version: () => version,
        Focus() {},
        Changed: { Connect: () => {} },
    };
}

// Minutes old, so nothing here falls behind the default 24-hour fold unless a test says so.
const NOW = Date.now();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const DEFAULT_SETTINGS = {
    openOnNewPrompt: false,
    narrowNoAutoOpen: true,
    discordWebhookEnabled: true,
    autoDismissDays: 7,
    hideOldHours: 24,
};

const PENDING = {
    sessions: [
        { id: "ses_a", title: "Add dark mode", directory: "/work/webapp" },
        { id: "ses_b", title: "Release", directory: "/work/cli" },
    ],
    prompts: [
        { id: "q1", sessionID: "ses_a", at: NOW - 1000, title: "Toggle", prompts: { questions: [{ title: "Where does the toggle go?", body: "Pick one.", recommendation: "Header" }] } },
        { id: "p1", sessionID: "ses_b", at: NOW - 3000, title: "Sign", prompts: { procedures: [{ title: "Sign the release", steps: ["Run sign"] }] } },
        { id: "q2", sessionID: "ses_b", at: NOW - 4000, deferredAt: NOW - 3500, title: "Later", prompts: { questions: [{ title: "Later question" }] } },
    ],
    decks: [{ id: "dk_1", sessionID: "ses_a", title: "Onboarding look", created: NOW - 2000 }],
};

// The same list once p1's outcome is being sent: the server has marked the record.
const SENDING = Object.assign({}, PENDING, {
    prompts: PENDING.prompts.map((item) => (item.id === "p1" ? Object.assign({ reportingAt: 40 }, item) : item)),
});

function harness(replies = {}) {
    const host = { calls: [], opened: [], revealed: [], toasts: [], errors: [], gone: [], editors: [], events: {}, open: false };
    const services = {
        Server: {
            RpcAsync: async (id, method, input, options) => {
                host.calls.push({ id, method, input, options });
                if (replies.unavailable && replies.unavailable[method] > 0) {
                    replies.unavailable[method] -= 1;
                    return { ok: false, status: 400, error: "RPC is unavailable: prompt" };
                }
                const reply =
                    method === "pending"
                        ? replies.pending || PENDING
                        : method === "getSettings"
                          ? replies.getSettings || DEFAULT_SETTINGS
                          : replies[method] || { ok: true };
                return { ok: true, json: { output: reply } };
            },
            OnEvent: (name) => ({
                Connect: (handler) => {
                    host.events[name] = handler;
                    return () => {};
                },
            }),
            Connected: { Connect: () => {} },
        },
        Sessions: { Get: (id) => ({ id, serverId: "local" }) },
        Tabs: { Open: (input) => host.opened.push(input) },
        Dialog: {
            IsOpen: () => host.open,
            AnyOpen: () => host.open,
            Open: () => {
                host.open = true;
            },
            Close: () => {
                host.open = false;
            },
        },
        Toast: { Success: (text) => host.toasts.push(text), Error: (_title, text) => host.errors.push(text) },
        Theme: { Current: () => ({ id: "dark" }), IsDark: () => true },
    };
    const ctx = {
        GetService: (name) => services[name],
        CreateSignal: () => {
            let version = 0;
            return { Version: () => version, Fire: () => (version += 1) };
        },
        CreateEditor: () => {
            const made = editor();
            host.editors.push(made);
            return made;
        },
        AddDialog: (spec) => (host.dialog = spec),
        AddCommand: (spec) => (host.command = spec),
        AddSlot: (spec) => (host.slot = spec),
    };
    const registered = decisions.register(ctx, {
        titleOf: (prompt) => prompt.title,
        ago: () => "2m",
        errorText: (error) => error.message,
        outcomeChoices: [{ value: "worked", label: "Worked as expected" }],
        reveal: (row) => host.revealed.push(row.key),
        deckDismissed: (row) => host.gone.push(row.key),
    });
    // A memo that honours its version, so a stale render shows up as one.
    const memo = {};
    const versions = {};
    const view = {
        Handler: (run) => run,
        Memo: (key, version, build) => {
            versions[key] = version;
            if (!memo[key] || memo[key].version !== version) memo[key] = { version, node: build() };
            return memo[key].node;
        },
    };
    host.versions = versions;
    host.refresh = registered.refresh;
    host.dispose = registered.dispose;
    host.render = () => host.dialog.render(view);
    host.header = () => host.slot.render(view);
    return host;
}

function nodes(tree, out = []) {
    if (Array.isArray(tree)) {
        for (const item of tree) nodes(item, out);
    } else if (tree && typeof tree === "object") {
        if (tree.kind !== undefined) {
            out.push(tree);
            nodes(tree.args, out);
        } else {
            for (const value of Object.values(tree)) nodes(value, out);
        }
    }
    return out;
}

const texts = (tree) => nodes(tree).filter((node) => node.kind === "text").map((node) => node.args[0]);
const byKey = (tree, key) => nodes(tree).map((node) => node.args[0]).find((props) => props && props.key === key);

async function opened(replies) {
    const host = harness(replies);
    host.command.run();
    await flush();
    return host;
}

test("the header counts what waits on the user, not what was deferred", async () => {
    const host = harness();
    await flush();
    const trigger = byKey(host.header(), "decisions-trigger");
    assert.equal(trigger.label, "3 decisions waiting");
});

test("the dialog lists every session's decisions, newest first, deferred last", async () => {
    const host = await opened();
    const tree = host.render();
    const keys = nodes(tree)
        .map((node) => node.args[0] && node.args[0].key)
        .filter((key) => typeof key === "string" && key.startsWith("decision-row-"));
    assert.deepEqual(keys, ["decision-row-prompt:q1", "decision-row-deck:dk_1", "decision-row-prompt:p1", "decision-row-prompt:q2"]);
    assert.ok(texts(tree).includes("Waiting on you"));
    assert.ok(texts(tree).includes("Deferred"));
});

test("search narrows the list by title, session or folder", async () => {
    const host = await opened();
    host.editors[0].SetText("webapp");
    const tree = host.render();
    assert.ok(byKey(tree, "decision-row-prompt:q1"));
    assert.equal(byKey(tree, "decision-row-prompt:p1"), undefined);
});

test("a row opens its session on that record", async () => {
    const host = await opened();
    byKey(host.render(), "decision-row-prompt:p1").onPress();
    assert.deepEqual(host.opened, [{ sessionId: "ses_b", server: "local", focus: true }]);
    assert.deepEqual(host.revealed, ["prompt:p1"]);
    assert.equal(host.open, false);
});

test("a question is answered inside the dialog", async () => {
    const host = await opened();
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    assert.equal(byKey(host.render(), "decision-send").disabled, true);
    byKey(host.render(), "decision-recommend-0").onPress();
    const send = byKey(host.render(), "decision-send");
    assert.equal(send.disabled, false);
    send.onPress();
    await flush();
    const call = host.calls.find((item) => item.method === "answer");
    assert.deepEqual(call.input, { sessionID: "ses_a", promptID: "q1", answers: { 0: "Header" } });
    assert.deepEqual(call.options, { directory: "/work/webapp" });
    assert.deepEqual(host.toasts, ["Answer sent"]);
    assert.ok(byKey(host.render(), "decision-row-prompt:p1"), "back on the list");
});

test("a refused answer stays on the card with its text and the reason", async () => {
    const host = await opened({ answer: { ok: false, delivered: false, error: "Already dismissed." } });
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    byKey(host.render(), "decision-recommend-0").onPress();
    byKey(host.render(), "decision-send").onPress();
    await flush();
    const tree = host.render();
    assert.ok(texts(tree).includes("Already dismissed."));
    assert.equal(byKey(tree, "decision-answer-0").editor.Text(), "Header");
});

test("a procedure outcome is reported, and going back keeps the draft", async () => {
    const host = await opened();
    byKey(host.render(), "decision-action-prompt:p1").onPress();
    byKey(host.render(), "decision-outcome-worked").onPress();
    byKey(host.render(), "decision-back").onPress();
    byKey(host.render(), "decision-action-prompt:p1").onPress();
    byKey(host.render(), "decision-send").onPress();
    await flush();
    const call = host.calls.find((item) => item.method === "report");
    assert.deepEqual(call.input, { sessionID: "ses_b", promptID: "p1", comment: "", choice: "worked" });
});

test("dismiss asks for a second press", async () => {
    const host = await opened();
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    byKey(host.render(), "decision-dismiss").onPress();
    await flush();
    assert.equal(host.calls.some((item) => item.method === "dismiss"), false);
    assert.equal(byKey(host.render(), "decision-dismiss").text, "Confirm dismiss");
    byKey(host.render(), "decision-dismiss").onPress();
    await flush();
    assert.equal(host.calls.some((item) => item.method === "dismiss"), true);
});

test("a settle deck opens in its session", async () => {
    const host = await opened();
    const button = byKey(host.render(), "decision-action-deck:dk_1");
    assert.equal(button.text, "Open");
    button.onPress();
    assert.deepEqual(host.revealed, ["deck:dk_1"]);
});

test("an unavailable folder is asked again until it answers, and no further", () => {
    const delayed = [];
    const delay = task.delay;
    task.delay = (_seconds, run) => delayed.push(run);
    try {
        const states = ["loading", "unavailable", "done", "unavailable"];
        let asked = 0;
        decisions.retryUnavailable(() => states.shift(), () => (asked += 1), 8);
        while (delayed.length > 0) delayed.shift()();
        assert.equal(asked, 1);
        assert.deepEqual(states, ["unavailable"]);

        let looks = 0;
        decisions.retryUnavailable(() => ((looks += 1), "unavailable"), () => {}, 3);
        while (delayed.length > 0) delayed.shift()();
        assert.equal(looks, 3);
    } finally {
        task.delay = delay;
    }
});

// Runs delayed work at once, for the waits between retries.
async function withoutWaiting(run) {
    const delay = task.delay;
    task.delay = (_seconds, work) => work();
    try {
        return await run();
    } finally {
        task.delay = delay;
    }
}

async function send(host) {
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    byKey(host.render(), "decision-recommend-0").onPress();
    byKey(host.render(), "decision-send").onPress();
    await flush();
}

test("an answer that did not reach the agent keeps its card, text and reason", async () => {
    const host = await opened({ answer: { ok: true, delivered: false, error: "Session is busy." } });
    await send(host);
    const tree = host.render();
    assert.ok(texts(tree).includes("Session is busy."));
    assert.equal(byKey(tree, "decision-answer-0").editor.Text(), "Header");
    assert.deepEqual(host.toasts, []);
});

test("the list and a card action are asked again while a folder loads", () =>
    withoutWaiting(async () => {
        const host = await opened({ unavailable: { pending: 2, answer: 1 } });
        assert.ok(byKey(host.render(), "decision-row-prompt:q1"));
        await send(host);
        assert.equal(host.calls.filter((item) => item.method === "answer").length, 2);
        assert.deepEqual(host.toasts, ["Answer sent"]);
    }));

test("a folder that never loads ends in an error with Retry", () =>
    withoutWaiting(async () => {
        const host = harness({ unavailable: { pending: 100 } });
        await flush();
        assert.equal(host.calls.filter((item) => item.method === "pending").length, 6);
        assert.ok(texts(host.render()).includes("RPC is unavailable: prompt"));
    }));

test("deferring from a card calls defer", async () => {
    const host = await opened();
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    byKey(host.render(), "decision-defer").onPress();
    await flush();
    assert.deepEqual(host.calls.find((item) => item.method === "defer").input, { sessionID: "ses_a", promptID: "q1" });
});

test("an unconfirmed outcome or too many questions is handled in the session", () => {
    const many = Array.from({ length: 9 }, () => ({ title: "Q" }));
    assert.equal(decisions.actionOf({ kind: "question", status: "pending", prompt: { prompts: { questions: many } } }), "open");
    assert.equal(decisions.actionOf({ kind: "question", status: "pending", prompt: { prompts: { questions: many.slice(1) } } }), "answer");
    assert.equal(decisions.actionOf({ kind: "procedure", status: "unconfirmed", prompt: {} }), "open");
});

test("a card that turns unconfirmed loses its Dismiss", async () => {
    const replies = {};
    const host = await opened(replies);
    byKey(host.render(), "decision-action-prompt:p1").onPress();
    assert.ok(byKey(host.render(), "decision-dismiss"));
    // Another window starts sending this record's outcome.
    replies.pending = SENDING;
    host.refresh();
    await flush();
    const tree = host.render();
    assert.ok(byKey(tree, "decision-open"));
    assert.equal(byKey(tree, "decision-dismiss"), undefined);
});

test("an outcome that may have been sent offers no way to send again", async () => {
    const replies = { report: { ok: false, unconfirmed: true, error: "The outcome may not have reached the agent." } };
    const host = await opened(replies);
    byKey(host.render(), "decision-action-prompt:p1").onPress();
    byKey(host.render(), "decision-outcome-worked").onPress();
    replies.pending = SENDING;
    byKey(host.render(), "decision-send").onPress();
    await flush();
    const tree = host.render();
    assert.ok(byKey(tree, "decision-open"), "the card stays, with the way into the session");
    assert.ok(texts(tree).includes("The outcome may not have reached the agent."));
    assert.equal(byKey(tree, "decision-send"), undefined);
    assert.equal(byKey(tree, "decision-defer"), undefined);
    assert.equal(byKey(tree, "decision-answer-0"), undefined);
});

// q1 and q2 are over a day old; the deck and the procedure are not.
const AGED = Object.assign({}, PENDING, {
    prompts: PENDING.prompts.map((item) => (item.id === "p1" ? item : Object.assign({}, item, { at: NOW - 8 * DAY }))),
});

const rowKeys = (tree) =>
    nodes(tree)
        .map((node) => node.args[0] && node.args[0].key)
        .filter((key) => typeof key === "string" && key.startsWith("decision-row-"))
        .map((key) => key.slice("decision-row-".length));

test("decisions older than the configured hours wait behind an expand button in their group", async () => {
    const host = await opened({ pending: AGED });
    assert.deepEqual(rowKeys(host.render()), ["deck:dk_1", "prompt:p1"]);
    assert.equal(byKey(host.render(), "decision-older-waiting").text, "Show 1 older than 24 hours");
    assert.equal(byKey(host.render(), "decision-older-deferred").text, "Show 1 older than 24 hours");
    byKey(host.render(), "decision-older-waiting").onPress();
    assert.deepEqual(rowKeys(host.render()), ["deck:dk_1", "prompt:p1", "prompt:q1"]);
    byKey(host.render(), "decision-older-waiting").onPress();
    assert.deepEqual(rowKeys(host.render()), ["deck:dk_1", "prompt:p1"]);
});

test("the header still counts old decisions, and reopening folds them again", async () => {
    const host = await opened({ pending: AGED });
    byKey(host.render(), "decision-older-waiting").onPress();
    host.command.run();
    assert.equal(byKey(host.header(), "decisions-trigger").label, "3 decisions waiting");
    host.command.run();
    await flush();
    assert.deepEqual(rowKeys(host.render()), ["deck:dk_1", "prompt:p1"]);
});

test("search finds an old decision without expanding", async () => {
    const host = await opened({ pending: AGED });
    host.editors[0].SetText("toggle");
    assert.deepEqual(rowKeys(host.render()), ["prompt:q1"]);
    assert.equal(byKey(host.render(), "decision-older-waiting"), undefined);
});

const THREE_HOURS_AGED = Object.assign({}, PENDING, {
    prompts: PENDING.prompts.map((item) => (item.id === "q1" ? Object.assign({}, item, { at: NOW - 3 * HOUR }) : item)),
});

const ALL_OLD = Object.assign({}, PENDING, {
    prompts: PENDING.prompts.map((item) => Object.assign({}, item, { at: NOW - 2 * DAY })),
    decks: PENDING.decks.map((item) => Object.assign({}, item, { created: NOW - 2 * DAY })),
});

test("hideOldHours sets the fold threshold and its label, including singular hours", async () => {
    const two = await opened({ pending: THREE_HOURS_AGED, getSettings: Object.assign({}, DEFAULT_SETTINGS, { hideOldHours: 2 }) });
    assert.equal(byKey(two.render(), "decision-older-waiting").text, "Show 1 older than 2 hours");
    const one = await opened({ pending: THREE_HOURS_AGED, getSettings: Object.assign({}, DEFAULT_SETTINGS, { hideOldHours: 1 }) });
    assert.equal(byKey(one.render(), "decision-older-waiting").text, "Show 1 older than 1 hour");
});

test("hideOldHours 0 disables the fold", async () => {
    const host = await opened({ pending: AGED, getSettings: Object.assign({}, DEFAULT_SETTINGS, { hideOldHours: 0 }) });
    assert.ok(byKey(host.render(), "decision-row-prompt:q1"));
    assert.ok(byKey(host.render(), "decision-row-prompt:q2"));
    assert.equal(byKey(host.render(), "decision-older-waiting"), undefined);
    assert.equal(byKey(host.render(), "decision-older-deferred"), undefined);
});

test("settings load on open and refresh, and refresh the fold live on a settings event", async () => {
    const replies = { pending: THREE_HOURS_AGED };
    const host = await opened(replies);
    assert.equal(byKey(host.render(), "decision-older-waiting"), undefined);

    replies.getSettings = Object.assign({}, DEFAULT_SETTINGS, { hideOldHours: 2 });
    host.refresh();
    await flush();
    assert.equal(byKey(host.render(), "decision-older-waiting").text, "Show 1 older than 2 hours");

    replies.getSettings = Object.assign({}, DEFAULT_SETTINGS, { hideOldHours: 1 });
    host.events["rpc.prompt.changed"]({ data: { topic: "settings" } });
    await flush();
    assert.equal(byKey(host.render(), "decision-older-waiting").text, "Show 1 older than 1 hour");
});

test("the fold and header follow rows crossing hideOldHours without an RPC event", async () => {
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const originalNow = Date.now;
    let now = NOW;
    let nextId = 1;
    const timers = new Map();
    globalThis.setTimeout = (callback, ms) => {
        const id = nextId++;
        timers.set(id, { callback, ms });
        return { id, unref() {} };
    };
    globalThis.clearTimeout = (handle) => {
        if (handle && typeof handle === "object" && handle.id) timers.delete(handle.id);
    };
    Date.now = () => now;
    try {
        const soon = NOW - (HOUR - 60 * 1000);
        const pending = {
            sessions: PENDING.sessions,
            prompts: [{ id: "q1", sessionID: "ses_a", at: soon, title: "Soon", prompts: { questions: [{ title: "Soon?" }] } }],
            decks: [],
        };
        const host = await headerHost({ pending, getSettings: Object.assign({}, DEFAULT_SETTINGS, { hideOldHours: 1 }) });
        assert.equal(triggerIcon(host).args[1].opacity, undefined, "the header starts bright");
        assert.equal(timers.size, 1, "one timer waits for the fold boundary");
        const timer = [...timers.values()][0];
        assert.ok(timer.ms > 0 && timer.ms <= 61000, "the timer waits until the row crosses");

        now += 61000;
        timers.clear();
        timer.callback();
        const icon = triggerIcon(host);
        assert.ok(icon.args[1].opacity >= 0.4 && icon.args[1].opacity <= 0.5, "the header dims when every decision becomes old");

        const asked = host.calls.filter((call) => call.method === "pending").length;
        host.command.run();
        await flush();
        assert.equal(host.calls.filter((call) => call.method === "pending").length, asked + 1, "no RPC event was needed");
        assert.equal(byKey(host.render(), "decision-older-waiting").text, "Show 1 older than 1 hour");
        host.dispose();
    } finally {
        globalThis.setTimeout = originalSetTimeout;
        globalThis.clearTimeout = originalClearTimeout;
        Date.now = originalNow;
    }
});

test("the fold boundary timer is cleared on dispose", async () => {
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    let nextId = 1;
    const timers = new Map();
    globalThis.setTimeout = (callback, ms) => {
        const id = nextId++;
        timers.set(id, { callback, ms });
        return { id, unref() {} };
    };
    globalThis.clearTimeout = (handle) => {
        if (handle && typeof handle === "object" && handle.id) timers.delete(handle.id);
    };
    try {
        const soon = NOW - (HOUR - 60 * 1000);
        const pending = {
            sessions: PENDING.sessions,
            prompts: [{ id: "q1", sessionID: "ses_a", at: soon, title: "Soon", prompts: { questions: [{ title: "Soon?" }] } }],
            decks: [],
        };
        const host = await headerHost({ pending, getSettings: Object.assign({}, DEFAULT_SETTINGS, { hideOldHours: 1 }) });
        assert.equal(timers.size, 1, "a boundary timer is pending");
        host.dispose();
        assert.equal(timers.size, 0, "dispose clears the pending timer");
    } finally {
        globalThis.setTimeout = originalSetTimeout;
        globalThis.clearTimeout = originalClearTimeout;
    }
});

test("the dialog falls back to the default fold when settings are unavailable", () =>
    withoutWaiting(async () => {
        const host = await opened({ pending: AGED, unavailable: { getSettings: 100 } });
        assert.equal(byKey(host.render(), "decision-older-waiting").text, "Show 1 older than 24 hours");
    }));

const triggerIcon = (host) => nodes(host.header()).find((node) => node.kind === "icon");
const triggerMetric = (host) => nodes(host.header()).find((node) => node.kind === "metric");

async function headerHost(replies) {
    const host = harness(replies);
    await flush();
    return host;
}

test("the header is gray with no metric when nothing waits", async () => {
    const host = await headerHost({ pending: { sessions: [], prompts: [], decks: [] } });
    const icon = triggerIcon(host);
    assert.equal(icon.args[1].color, "icon-weak");
    assert.equal(icon.args[1].opacity, undefined);
    assert.equal(triggerMetric(host), undefined);
});

test("the header is bright blue when counted decisions are visible", async () => {
    const host = await headerHost();
    const icon = triggerIcon(host);
    assert.equal(icon.args[1].color, "accent");
    assert.equal(icon.args[1].opacity, undefined);
    assert.equal(triggerMetric(host).args[0].value, 3);
});

test("the header is bright when only some counted decisions are folded", async () => {
    const host = await headerHost({ pending: AGED });
    const icon = triggerIcon(host);
    assert.equal(icon.args[1].color, "accent");
    assert.equal(icon.args[1].opacity, undefined);
});

test("the header is dim blue with the metric kept when every counted decision is folded", async () => {
    const host = await headerHost({ pending: ALL_OLD });
    const icon = triggerIcon(host);
    assert.equal(icon.args[1].color, "accent");
    assert.ok(icon.args[1].opacity >= 0.4 && icon.args[1].opacity <= 0.5);
    assert.equal(triggerMetric(host).args[0].value, 3);
});

test("the header stays bright when the fold is disabled even if every decision is old", async () => {
    const host = await headerHost({ pending: ALL_OLD, getSettings: Object.assign({}, DEFAULT_SETTINGS, { hideOldHours: 0 }) });
    const icon = triggerIcon(host);
    assert.equal(icon.args[1].color, "accent");
    assert.equal(icon.args[1].opacity, undefined);
    assert.equal(triggerMetric(host).args[0].value, 3);
});

const dismisses = (host) => host.calls.filter((item) => item.method === "dismiss");

test("a row is dismissed on the second press", async () => {
    const replies = {};
    const host = await opened(replies);
    byKey(host.render(), "decision-dismiss-prompt:q1").onPress();
    await flush();
    assert.equal(dismisses(host).length, 0);
    assert.equal(byKey(host.render(), "decision-dismiss-prompt:q1").text, "Confirm");
    replies.pending = Object.assign({}, PENDING, { prompts: PENDING.prompts.filter((item) => item.id !== "q1") });
    byKey(host.render(), "decision-dismiss-prompt:q1").onPress();
    await flush();
    assert.deepEqual(dismisses(host), [{ id: "prompt", method: "dismiss", input: { sessionID: "ses_a", promptID: "q1" }, options: { directory: "/work/webapp" } }]);
    assert.equal(byKey(host.render(), "decision-row-prompt:q1"), undefined);
    assert.deepEqual(host.toasts, ["Prompt dismissed"]);
});

test("pressing another row moves the confirmation", async () => {
    const host = await opened();
    byKey(host.render(), "decision-dismiss-prompt:q1").onPress();
    byKey(host.render(), "decision-dismiss-prompt:p1").onPress();
    await flush();
    assert.equal(byKey(host.render(), "decision-dismiss-prompt:q1").text, "Dismiss");
    assert.equal(byKey(host.render(), "decision-dismiss-prompt:p1").text, "Confirm");
    assert.equal(dismisses(host).length, 0);
});

test("a search drops the pending confirmation", async () => {
    const host = await opened();
    byKey(host.render(), "decision-dismiss-prompt:q1").onPress();
    host.editors[0].SetText("nothing matches this");
    host.render();
    host.editors[0].SetText("");
    assert.equal(byKey(host.render(), "decision-dismiss-prompt:q1").text, "Dismiss");
    byKey(host.render(), "decision-dismiss-prompt:q1").onPress();
    await flush();
    assert.equal(dismisses(host).length, 0);
});

test("a settle deck is dismissed through the settle RPC", async () => {
    const host = await opened();
    byKey(host.render(), "decision-dismiss-deck:dk_1").onPress();
    byKey(host.render(), "decision-dismiss-deck:dk_1").onPress();
    await flush();
    assert.deepEqual(dismisses(host), [{ id: "settle", method: "dismiss", input: { deckID: "dk_1" }, options: { directory: "/work/webapp" } }]);
    assert.deepEqual(host.gone, ["deck:dk_1"]);
    assert.deepEqual(host.toasts, ["Deck dismissed"]);
});

test("a refused dismissal keeps the row and says why", async () => {
    const host = await opened({ dismiss: { ok: false, error: "Prompt not found in that session." } });
    byKey(host.render(), "decision-dismiss-prompt:q1").onPress();
    byKey(host.render(), "decision-dismiss-prompt:q1").onPress();
    await flush();
    assert.deepEqual(host.errors, ["Prompt not found in that session."]);
    assert.deepEqual(host.toasts, []);
    assert.equal(byKey(host.render(), "decision-dismiss-prompt:q1").disabled, false);
});

test("an unconfirmed outcome has no Dismiss, which the server would refuse", async () => {
    const pending = Object.assign({}, PENDING, {
        prompts: PENDING.prompts.map((item) => (item.id === "p1" ? Object.assign({ reportingAt: NOW }, item) : item)),
    });
    const host = await opened({ pending });
    assert.ok(byKey(host.render(), "decision-action-prompt:p1"));
    assert.equal(byKey(host.render(), "decision-dismiss-prompt:p1"), undefined);
});

test("a question card ends with an extra note field, while procedure cards keep their comment", async () => {
    const host = await opened();
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    const tree = host.render();
    const field = byKey(tree, "decision-note");
    assert.ok(field, "the note field is rendered");
    assert.equal(field.multiline, true);
    assert.equal(field.label, "Extra note");
    assert.equal(field.placeholder, "Extra note (optional)…");
    assert.equal(field.disabled, false);
    const keys = nodes(tree)
        .map((node) => node.args[0] && node.args[0].key)
        .filter((key) => typeof key === "string" && (key.startsWith("decision-answer-") || key === "decision-note"));
    assert.deepEqual(keys, ["decision-answer-0", "decision-note"]);

    byKey(host.render(), "decision-back").onPress();
    byKey(host.render(), "decision-action-prompt:p1").onPress();
    const procedure = host.render();
    assert.ok(byKey(procedure, "decision-comment"));
    assert.equal(byKey(procedure, "decision-note"), undefined);
});

test("a note alone cannot make a question card ready to send", async () => {
    const host = await opened();
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    byKey(host.render(), "decision-note").editor.SetText("only a note");
    assert.equal(byKey(host.render(), "decision-send").disabled, true);
    byKey(host.render(), "decision-send").onPress();
    await flush();
    assert.equal(host.calls.some((item) => item.method === "answer"), false);
});

test("typing in the note redraws the card", async () => {
    const host = await opened();
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    host.render();
    const before = host.versions.decisions;
    byKey(host.render(), "decision-note").editor.SetText("typed note");
    host.render();
    assert.notEqual(host.versions.decisions, before);
});

test("a question answer sends the trimmed note with the answers", async () => {
    const host = await opened();
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    byKey(host.render(), "decision-recommend-0").onPress();
    byKey(host.render(), "decision-note").editor.SetText("  extra context  ");
    byKey(host.render(), "decision-send").onPress();
    await flush();
    const call = host.calls.find((item) => item.method === "answer");
    assert.deepEqual(call.input, {
        sessionID: "ses_a",
        promptID: "q1",
        answers: { 0: "Header", note: "extra context" },
    });
});

test("a question card draft keeps its note, and a sent answer clears it", async () => {
    const host = await opened();
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    byKey(host.render(), "decision-note").editor.SetText("draft note");
    byKey(host.render(), "decision-back").onPress();
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    assert.equal(byKey(host.render(), "decision-note").editor.Text(), "draft note");

    byKey(host.render(), "decision-recommend-0").onPress();
    byKey(host.render(), "decision-send").onPress();
    await flush();
    assert.deepEqual(host.toasts, ["Answer sent"]);
    byKey(host.render(), "decision-action-prompt:q1").onPress();
    assert.equal(byKey(host.render(), "decision-note").editor.Text(), "");
});

test("a question row with no questions renders no extra note field", async () => {
    const pending = Object.assign({}, PENDING, {
        prompts: [{ id: "q0", sessionID: "ses_a", at: NOW - 500, title: "Empty", prompts: { questions: [] } }],
    });
    const host = await opened({ pending });
    byKey(host.render(), "decision-action-prompt:q0").onPress();
    const tree = host.render();
    assert.equal(byKey(tree, "decision-note"), undefined);
    assert.equal(byKey(tree, "decision-send").disabled, true);
});
