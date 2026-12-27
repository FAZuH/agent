// Run with: node --test plugins-rune/provider-stats/panel.test.js
// A headless Rune host: loads init.js with fake @opencode/plugin and @opencode/ui modules,
// so the panel renders into a plain tree. Nothing here touches the running Rune app.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const pending = [];
let delays = [];

globalThis.task = {
    spawn: (run) => {
        const promise = Promise.resolve().then(run);
        pending.push(promise);
        return promise;
    },
    delay: (seconds, cb) => {
        delays.push({ seconds, cb });
    },
    defer: (cb) => {
        delays.push({ seconds: 0, cb });
    },
};

async function flush() {
    for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function takeDelays(seconds) {
    const matched = [];
    const rest = [];
    for (const item of delays) {
        if (seconds === undefined || Math.abs(item.seconds - seconds) < 1e-9) matched.push(item);
        else rest.push(item);
    }
    delays = rest;
    return matched;
}

function runDelays(seconds) {
    for (const item of takeDelays(seconds)) item.cb();
}

const ui = new Proxy(
    {},
    {
        get: (built, name) => {
            if (name === "then") return undefined;
            if (!(name in built)) built[name] = (...args) => ({ kind: String(name), args });
            return built[name];
        },
    }
);

const plugin = { defineWindow: (setup) => ({ setup }) };

function loadPlugin() {
    const load = Module._load;
    Module._load = function (request) {
        if (request === "@opencode/plugin") return plugin;
        if (request === "@opencode/ui") return ui;
        return load.apply(this, arguments);
    };
    try {
        return require("./init.js");
    } finally {
        Module._load = load;
    }
}

function walk(value, visit) {
    if (!value) return;
    if (Array.isArray(value)) {
        for (const item of value) walk(item, visit);
        return;
    }
    if (typeof value !== "object") return;
    if (value.kind !== undefined) {
        visit(value);
        for (const arg of value.args) walk(arg, visit);
        return;
    }
    for (const item of Object.values(value)) {
        if (Array.isArray(item) || (item && typeof item === "object" && item.kind !== undefined)) walk(item, visit);
    }
}

function findNode(tree, match) {
    let hit = null;
    walk(tree, (node) => {
        if (!hit && match(node)) hit = node;
    });
    return hit;
}

function props(node) {
    if (!node || !node.args) return {};
    const plain = (value) => value && typeof value === "object" && !Array.isArray(value);
    if (node.kind === "text" || node.kind === "icon") {
        return Object.assign({}, plain(node.args[1]) ? node.args[1] : {}, plain(node.args[2]) ? node.args[2] : {});
    }
    if (node.kind === "button" || node.kind === "metric" || node.kind === "loader") {
        return node.args[0] || {};
    }
    return Object.assign({}, plain(node.args[0]) ? node.args[0] : {}, plain(node.args[1]) ? node.args[1] : {});
}

function findText(tree, needle) {
    return findNode(tree, (node) => {
        if (node.kind === "text" && typeof node.args[0] === "string" && node.args[0].includes(needle)) {
            return true;
        }
        if (node.kind === "metric" && typeof props(node).text === "string" && props(node).text.includes(needle)) {
            return true;
        }
        return false;
    });
}

function findButton(tree, text) {
    return findNode(tree, (node) => node.kind === "button" && props(node).text === text);
}

function sectionStatValue(tree, sectionKey, label) {
    const section = findNode(tree, (node) => node.kind === "col" && props(node).key === sectionKey);
    if (!section) return null;
    const row = findNode(section, (node) => {
        if (node.kind !== "row") return false;
        const p = props(node);
        if (!p.key || !String(p.key).startsWith("stat-")) return false;
        const children = node.args[2] || [];
        return children[0] && children[0].kind === "text" && children[0].args[0] === label;
    });
    if (!row) return null;
    const children = row.args[2] || [];
    return children[1] ? children[1].args[0] : null;
}

function createView() {
    const memo = new Map();
    return {
        Memo(key, version, render) {
            const previous = memo.get(key);
            if (previous && previous.version === version) return previous.tree;
            const tree = render();
            memo.set(key, { version, tree });
            return tree;
        },
        Handler: (run) => run,
    };
}

function user(created, id) {
    return { id: id || "u" + created, type: "user", time: { created } };
}

function assistant(created, opts) {
    const o = opts || {};
    const time = { created };
    if (o.firstToken !== undefined) time.firstToken = o.firstToken;
    if (o.streamed !== undefined) time.streamed = o.streamed;
    if (o.completed !== undefined) time.completed = o.completed;
    return {
        id: o.id || "a" + created,
        type: "assistant",
        model: o.model !== undefined ? o.model : { id: "claude-x", providerID: "anthropic", variant: "high" },
        time,
        tokens: o.tokens || { input: 100, output: 200, reasoning: 50, cache: { read: 1000, write: 100 } },
        cost: o.cost !== undefined ? o.cost : 0.01,
    };
}

function setupHost(options) {
    const opts = options || {};
    delays = [];
    const sessions = new Map();
    const session = { id: "ses_1", directory: "/repo", serverId: "local", busy: false, version: 1 };
    sessions.set(session.id, session);
    const storeValues = new Map();
    const opened = [];
    const events = {};
    const connected = [];
    const sessionsChanged = [];
    const requests = [];
    const state = { routed: session, panelState: "visible" };
    const services = {
        Server: {
            EncodeUri: (value) => encodeURIComponent(value),
            RequestAsync: async (method, path, body, requestOptions) => {
                requests.push({ method, path, body, options: requestOptions });
                if (opts.request) return opts.request(method, path, body, requestOptions);
                return { ok: true, json: { data: [], cursor: { next: null } } };
            },
            OnEvent: (prefix) => ({
                Connect: (cb) => {
                    (events[prefix] = events[prefix] || []).push(cb);
                    return () => {};
                },
            }),
            Connected: {
                Connect: (cb) => {
                    connected.push(cb);
                    return () => {};
                },
            },
        },
        Sessions: {
            Get: (id) => sessions.get(id) || null,
            List: () => Array.from(sessions.values()),
            Routed: () => state.routed,
            Changed: {
                Version: () => 0,
                Connect: (cb) => {
                    sessionsChanged.push(cb);
                    return () => {};
                },
            },
        },
        Store: {
            Value: (name, defaultValue) => {
                if (!storeValues.has(name)) storeValues.set(name, { value: defaultValue, version: 0 });
                const slot = storeValues.get(name);
                return {
                    Get: () => slot.value,
                    Set: (value) => {
                        if (slot.value !== value) {
                            slot.value = value;
                            slot.version += 1;
                        }
                    },
                    Version: () => slot.version,
                    Changed: { Connect: () => () => {} },
                };
            },
        },
        Layout: {
            OpenPanel: (id) => opened.push(id),
            PanelState: () => state.panelState,
        },
        I18n: { Date: () => "14:02" },
    };
    const ctx = {
        GetService: (name) => services[name],
        CreateSignal: () => {
            let version = 0;
            return { Fire: () => { version += 1; }, Version: () => version };
        },
        AddPanel: (spec) => { ctx.panel = spec; },
        AddCommand: (spec) => { (ctx.commands = ctx.commands || []).push(spec); },
    };
    return { ctx, session, sessions, storeValues, opened, events, connected, sessionsChanged, requests, state };
}

function panelProps(sessionId, extra) {
    return Object.assign(
        {
            sessionId: sessionId === undefined ? "ses_1" : sessionId,
            directory: "/repo",
            active: true,
            placement: "side",
            width: 600,
            height: 800,
        },
        extra || {}
    );
}

function fireEvent(host, prefix, data) {
    for (const cb of host.events[prefix] || []) {
        cb({ type: prefix, data: data || {}, serverId: "local" });
    }
}

test("no session shows the empty prompt", () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const view = createView();
    const tree = host.ctx.panel.render(view, panelProps(""));
    assert.ok(findText(tree, "Open a session to see provider stats."));
    assert.equal(findButton(tree, "30"), null);
    assert.equal(host.requests.length, 0);
});

test("first load shows a loader then the hero stats and charts", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 }),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    const first = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(first, "Loading stats\u2026"));
    await flush();
    const second = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(second, "TTFT"));
    assert.ok(findText(second, "TPS"));
    assert.ok(findText(second, "200 ms"));
    assert.ok(findText(second, "250 tok/s"));
    assert.ok(findText(second, "last turn \u00b7 median 200 ms"));
    assert.ok(findText(second, "last turn \u00b7 median 250"));
    assert.ok(findText(second, "TTFT per turn"));
    assert.ok(findText(second, "TPS per turn"));
    assert.ok(findText(second, "Last turn"));
    assert.ok(findText(second, "Session"));
    assert.ok(findNode(second, (node) => node.kind === "text" && node.args[0] === "turns"));
    assert.ok(findNode(second, (node) => node.kind === "col" && props(node).gap === 2));
    assert.ok(findNode(second, (node) => node.kind === "row" && props(node).gap === 24));
    assert.equal(host.requests.length, 1);
    assert.ok(host.requests[0].path.includes("/api/session/ses_1/message?limit=100&order=desc"));
});

test("an empty session shows No responses yet and hides the range buttons", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "No responses yet."));
    assert.equal(findButton(tree, "10"), null);
    assert.equal(findButton(tree, "30"), null);
    assert.equal(findButton(tree, "100"), null);
});

test("a fetch failure without cache shows a short error, small Retry and no range buttons", async () => {
    let fail = true;
    const host = setupHost({
        request: async () =>
            fail
                ? { ok: false, status: 0, error: "GET /api/session/ses_1/message?limit=100&order=desc: Simulated fetch failure: http status: 500" }
                : { ok: true, json: { data: [user(1000), assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 })], cursor: { next: null } } },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const failed = host.ctx.panel.render(view, panelProps());
    const error = findText(failed, "Couldn't load stats \u00b7 HTTP 500");
    assert.ok(error);
    assert.equal(props(error).color, "status-danger");
    assert.equal(findText(failed, "ses_1"), null);
    const retry = findButton(failed, "Retry");
    assert.ok(retry);
    assert.equal(props(retry).size, "small");
    const actions = findNode(failed, (node) => node.kind === "row" && props(node).key === "ps-error-actions");
    assert.ok(actions);
    assert.equal(props(actions).align, "center");
    assert.equal(findButton(failed, "10"), null);
    assert.equal(findButton(failed, "30"), null);
    assert.equal(findButton(failed, "100"), null);
    fail = false;
    props(retry).onPress();
    await flush();
    const recovered = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(recovered, "TTFT"));
    assert.equal(host.requests.length, 2);
});

test("a fetch failure without a status shows only Couldn't load stats", async () => {
    const host = setupHost({ request: async () => ({ ok: false, error: "boom" }) });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Couldn't load stats"));
    assert.equal(findText(tree, "HTTP"), null);
});

test("a fetch failure with cache keeps the data and says Could not refresh", async () => {
    let fail = false;
    const messages = [user(1000), assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 })];
    const host = setupHost({
        request: async () =>
            fail ? { ok: false, error: "boom" } : { ok: true, json: { data: messages, cursor: { next: null } } },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    fail = true;
    fireEvent(host, "session.step.ended", { sessionID: "ses_1" });
    runDelays(0.5);
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "TTFT"));
    assert.ok(findText(tree, "Could not refresh"));
    const updated = findText(tree, "Updated 14:02");
    assert.ok(updated);
    assert.equal(props(updated).color, "text-weak");
});

test("range buttons persist the range in the store", async () => {
    const messages = [user(1000), assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 })];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const before = host.ctx.panel.render(view, panelProps());
    assert.equal(props(findButton(before, "30")).pressed, true);
    props(findButton(before, "10")).onPress();
    const after = host.ctx.panel.render(view, panelProps());
    assert.equal(props(findButton(after, "10")).pressed, true);
    assert.equal(props(findButton(after, "30")).pressed, false);
    assert.equal(host.storeValues.get("range").value, 10);
});

test("session switch shows the new session's cache and discards a stale response", async () => {
    const sessionB = { id: "ses_b", directory: "/repo", serverId: "local", busy: false, version: 1 };
    let resolveA;
    const deferredA = new Promise((resolve) => {
        resolveA = resolve;
    });
    const messagesA = [user(1000), assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400, tokens: { input: 1, output: 111, reasoning: 0, cache: { read: 0, write: 0 } } })];
    const messagesB = [user(1000), assistant(1100, { firstToken: 1200, streamed: 2200, completed: 2300, tokens: { input: 1, output: 222, reasoning: 0, cache: { read: 0, write: 0 } } })];
    const host = setupHost({
        request: async (method, path) => {
            if (path.includes("ses_a")) return deferredA;
            return { ok: true, json: { data: messagesB, cursor: { next: null } } };
        },
    });
    host.sessions.set("ses_a", { id: "ses_a", directory: "/repo", serverId: "local", busy: false, version: 1 });
    host.sessions.set("ses_b", sessionB);
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps("ses_a"));
    host.ctx.panel.render(view, panelProps("ses_b"));
    await flush();
    const bTree = host.ctx.panel.render(view, panelProps("ses_b"));
    assert.ok(findText(bTree, "222"));
    resolveA({ ok: true, json: { data: messagesA, cursor: { next: null } } });
    await flush();
    const bAgain = host.ctx.panel.render(view, panelProps("ses_b"));
    assert.ok(findText(bAgain, "222"));
    assert.equal(findText(bAgain, "111"), null);
    const aTree = host.ctx.panel.render(view, panelProps("ses_a"));
    assert.ok(findText(aTree, "111"));
});

test("history truncation labels sums Loaded and the footer Latest N messages", async () => {
    let page = 0;
    const host = setupHost({
        request: async () => {
            page += 1;
            const base = page * 10000;
            return {
                ok: true,
                json: {
                    data: [
                        user(base, "u" + page),
                        assistant(base + 100, {
                            id: "a" + page,
                            firstToken: base + 200,
                            streamed: base + 1200,
                            completed: base + 1300,
                        }),
                    ],
                    cursor: { next: "cursor-" + page },
                },
            };
        },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    assert.equal(host.requests.length, 5);
    assert.ok(findText(tree, "Loaded"));
    assert.ok(findText(tree, "Latest 10 messages"));
});

test("the command opens the stats panel", () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const command = host.ctx.commands.find((item) => item.title === "Provider Stats");
    assert.ok(command);
    command.run();
    assert.deepEqual(host.opened, ["stats"]);
});

test("session events are debounced into one refresh", async () => {
    const messages = [user(1000), assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 })];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    assert.equal(host.requests.length, 1);
    fireEvent(host, "session.step.ended", { sessionID: "ses_1" });
    fireEvent(host, "session.execution.succeeded", { sessionID: "ses_1" });
    assert.equal(delays.filter((item) => Math.abs(item.seconds - 0.5) < 1e-9).length, 1);
    runDelays(0.5);
    await flush();
    assert.equal(host.requests.length, 2);
});

test("a running turn shows the running caption and a TPS dash", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: undefined, completed: undefined }),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    host.session.busy = true;
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "running"));
    assert.ok(findText(tree, "running \u00b7 median 200 ms"));
    assert.ok(findText(tree, "200 ms"));
    assert.ok(findText(tree, "no streamed time") === null);
    assert.ok(takeDelays(3).length >= 1);
});

test("a latest turn without firstToken shows the no first-token time caption", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: undefined, streamed: 2300, completed: 2400 }),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "last turn \u00b7 no first-token time"));
});

test("the by-model table is hidden for one model and shown for two", async () => {
    const one = [user(1000), assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 })];
    const two = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 }),
        user(3000),
        assistant(3100, {
            firstToken: 3200,
            streamed: 4200,
            completed: 4300,
            model: { id: "gpt-y", providerID: "openai" },
        }),
    ];
    let data = one;
    const host = setupHost({
        request: async () => ({ ok: true, json: { data, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const single = host.ctx.panel.render(view, panelProps());
    assert.equal(findText(single, "By model"), null);

    data = two;
    fireEvent(host, "session.execution.succeeded", { sessionID: "ses_1" });
    runDelays(0.5);
    await flush();
    const multi = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(multi, "By model \u00b7 median, last 30"));
    assert.ok(findText(multi, "gpt-y"));
});

test("chart bars grow to fill the width and cap at 48 px for fewer than 10 turns", async () => {
    const messages = [];
    for (let i = 0; i < 5; i += 1) {
        const base = 1000 + i * 10000;
        messages.push(user(base));
        messages.push(assistant(base + 100, { firstToken: base + 200, streamed: base + 1200, completed: base + 1300 }));
    }
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    const bars = [];
    walk(tree, (node) => {
        if (node.kind === "col" && typeof props(node).key === "string" && props(node).key.startsWith("bar-")) {
            bars.push(node);
        }
    });
    assert.ok(bars.length > 0);
    for (const bar of bars) {
        assert.equal(props(bar).grow, 1);
        assert.equal(props(bar).minW, 0);
        assert.equal(props(bar).maxW, 48);
    }
    assert.ok(findText(tree, "5 turns ago"));
    const chartRows = [];
    walk(tree, (node) => {
        if (node.kind === "row" && props(node).h === 64 && props(node).gap === 2) chartRows.push(node);
    });
    assert.ok(chartRows.length >= 2);
    for (const row of chartRows) assert.equal(props(row).justify, "start");
});

test("chart bars have no 48 px cap at 10 or more turns", async () => {
    const messages = [];
    for (let i = 0; i < 12; i += 1) {
        const base = 1000 + i * 10000;
        messages.push(user(base));
        messages.push(assistant(base + 100, { firstToken: base + 200, streamed: base + 1200, completed: base + 1300 }));
    }
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    const bars = [];
    walk(tree, (node) => {
        if (node.kind === "col" && typeof props(node).key === "string" && props(node).key.startsWith("bar-")) {
            bars.push(node);
        }
    });
    assert.ok(bars.length > 0);
    for (const bar of bars) {
        assert.equal(props(bar).grow, 1);
        assert.equal(props(bar).maxW, undefined);
    }
    const chartRows = [];
    walk(tree, (node) => {
        if (node.kind === "row" && props(node).h === 64 && props(node).gap === 2) chartRows.push(node);
    });
    assert.ok(chartRows.length >= 2);
    for (const row of chartRows) assert.equal(props(row).justify, "end");
});

test("mobile placement uses two columns at 420 px or wider and one column below", async () => {
    const messages = [user(1000), assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 })];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const wide = host.ctx.panel.render(view, panelProps(undefined, { placement: "mobile", width: 420 }));
    assert.ok(findNode(wide, (node) => node.kind === "row" && props(node).gap === 24));
    const narrow = host.ctx.panel.render(view, panelProps(undefined, { placement: "mobile", width: 419 }));
    assert.equal(findNode(narrow, (node) => node.kind === "row" && props(node).gap === 24), null);
    assert.ok(findNode(narrow, (node) => node.kind === "col" && props(node).cols === 1));
});

test("a slow TTFT bar turns status-warning and its tooltip says over 2x median", async () => {
    const messages = [];
    const ttfts = [100, 100, 100, 100, 100, 1000];
    for (let i = 0; i < ttfts.length; i += 1) {
        const base = 1000 + i * 10000;
        messages.push(user(base));
        messages.push(
            assistant(base + 100, {
                firstToken: base + 100 + ttfts[i],
                streamed: base + 100 + ttfts[i] + 1000,
                completed: base + 100 + ttfts[i] + 1100,
            })
        );
    }
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    const slow = findNode(
        tree,
        (node) =>
            node.kind === "col" &&
            typeof props(node).key === "string" &&
            props(node).key.startsWith("bar-") &&
            typeof props(node).help === "string" &&
            props(node).help.includes("over 2\u00d7 median")
    );
    assert.ok(slow);
    assert.ok(props(slow).help.includes("Turn 6"));
    assert.equal(props(slow.args[2][0]).fill, "status-warning");
});

test("a refresh drops reverted turns when page 1 has no cursor", async () => {
    const first = [
        user(1000, "u1"),
        assistant(1100, { id: "a1", firstToken: 1300, streamed: 2300, completed: 2400 }),
        user(3000, "u2"),
        assistant(3100, { id: "a2", firstToken: 3300, streamed: 4300, completed: 4400 }),
    ];
    let data = first;
    const host = setupHost({
        request: async () => ({ ok: true, json: { data, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const before = host.ctx.panel.render(view, panelProps());
    assert.equal(sectionStatValue(before, "ps-session", "Turns"), "2");
    assert.equal(sectionStatValue(before, "ps-session", "Output"), "400");

    data = first.slice(0, 2);
    fireEvent(host, "session.execution.succeeded", { sessionID: "ses_1" });
    runDelays(0.5);
    await flush();
    const after = host.ctx.panel.render(view, panelProps());
    assert.equal(sectionStatValue(after, "ps-session", "Turns"), "1");
    assert.equal(sectionStatValue(after, "ps-session", "Output"), "200");
});

test("a refresh clears the cache when the session is cleared", async () => {
    const first = [
        user(1000, "u1"),
        assistant(1100, { id: "a1", firstToken: 1300, streamed: 2300, completed: 2400 }),
    ];
    let data = first;
    const host = setupHost({
        request: async () => ({ ok: true, json: { data, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const before = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(before, "TTFT"));

    data = [];
    fireEvent(host, "session.execution.succeeded", { sessionID: "ses_1" });
    runDelays(0.5);
    await flush();
    const after = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(after, "No responses yet."));
    assert.equal(findText(after, "TTFT"), null);
});

test("a refresh with a cursor drops deleted messages newer than the page-1 boundary", async () => {
    const m01 = user(1000, "m01");
    const m02 = assistant(1100, { id: "m02", firstToken: 1300, streamed: 2300, completed: 2400 });
    const m03 = user(3000, "m03");
    const m04 = assistant(3100, { id: "m04", firstToken: 3300, streamed: 4300, completed: 4400 });
    const m05 = user(5000, "m05");
    const m06 = assistant(5100, { id: "m06", firstToken: 5300, streamed: 6300, completed: 6400 });
    const m07 = user(7000, "m07");
    const m08 = assistant(7100, { id: "m08", firstToken: 7300, streamed: 8300, completed: 8400 });
    let phase = 0;
    const host = setupHost({
        request: async (method, path) => {
            if (path.includes("cursor=")) {
                return { ok: true, json: { data: [m04, m03, m02, m01], cursor: { next: null } } };
            }
            if (phase === 0) {
                phase = 1;
                return { ok: true, json: { data: [m08, m07, m06, m05], cursor: { next: "c1" } } };
            }
            return { ok: true, json: { data: [m06, m05, m04, m03], cursor: { next: "c1" } } };
        },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const before = host.ctx.panel.render(view, panelProps());
    assert.equal(sectionStatValue(before, "ps-session", "Turns"), "4");

    fireEvent(host, "session.execution.succeeded", { sessionID: "ses_1" });
    runDelays(0.5);
    await flush();
    const after = host.ctx.panel.render(view, panelProps());
    assert.equal(sectionStatValue(after, "ps-session", "Turns"), "3");
});

test("switching back to a cached session renders the cache then refreshes in the background", async () => {
    const sessionB = { id: "ses_b", directory: "/repo", serverId: "local", busy: false, version: 1 };
    const messagesA = (output) => [
        user(1000, "ua"),
        assistant(1100, {
            id: "aa",
            firstToken: 1300,
            streamed: 2300,
            completed: 2400,
            tokens: { input: 1, output, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
    ];
    const messagesB = [
        user(1000, "ub"),
        assistant(1100, {
            id: "ab",
            firstToken: 1200,
            streamed: 2200,
            completed: 2300,
            tokens: { input: 1, output: 222, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
    ];
    let aCalls = 0;
    let resolveSecondA;
    const secondA = new Promise((resolve) => {
        resolveSecondA = resolve;
    });
    const host = setupHost({
        request: async (method, path) => {
            if (path.includes("ses_a")) {
                aCalls += 1;
                if (aCalls === 1) return { ok: true, json: { data: messagesA(111), cursor: { next: null } } };
                return secondA;
            }
            return { ok: true, json: { data: messagesB, cursor: { next: null } } };
        },
    });
    host.sessions.set("ses_a", { id: "ses_a", directory: "/repo", serverId: "local", busy: false, version: 1 });
    host.sessions.set("ses_b", sessionB);
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps("ses_a"));
    await flush();
    const aFirst = host.ctx.panel.render(view, panelProps("ses_a"));
    assert.ok(findText(aFirst, "111"));

    host.ctx.panel.render(view, panelProps("ses_b"));
    await flush();
    const bTree = host.ctx.panel.render(view, panelProps("ses_b"));
    assert.ok(findText(bTree, "222"));

    const aCached = host.ctx.panel.render(view, panelProps("ses_a"));
    assert.ok(findText(aCached, "111"));
    await flush();
    assert.equal(aCalls, 2);
    const aLoading = host.ctx.panel.render(view, panelProps("ses_a"));
    assert.ok(findText(aLoading, "111"));
    resolveSecondA({ ok: true, json: { data: messagesA(555), cursor: { next: null } } });
    await flush();
    const aRefreshed = host.ctx.panel.render(view, panelProps("ses_a"));
    assert.ok(findText(aRefreshed, "555"));
    assert.equal(findText(aRefreshed, "111"), null);
});

test("Server.Connected triggers a refresh for the current session", async () => {
    const messages = [user(1000), assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 })];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    assert.equal(host.requests.length, 1);
    host.connected[0](false);
    await flush();
    assert.equal(host.requests.length, 1);
    host.connected[0](true);
    await flush();
    assert.equal(host.requests.length, 2);
});

test("Sessions.Changed re-renders the panel", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400, model: null }),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const before = host.ctx.panel.render(view, panelProps());
    assert.equal(findText(before, "openai"), null);
    host.session.providerId = "openai";
    host.session.modelId = "gpt-z";
    for (const cb of host.sessionsChanged) cb(host.session);
    const after = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(after, "openai \u00b7 gpt-z"));
});

test("running poll stops when the panel is not visible", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: undefined, completed: undefined }),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    host.session.busy = true;
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    assert.equal(host.requests.length, 1);
    assert.ok(takeDelays(3).length >= 1);
    host.state.panelState = "listed";
    runDelays(3);
    await flush();
    assert.equal(host.requests.length, 1);
    assert.equal(takeDelays(3).length, 0);
});

test("running poll stops when the routed session changes", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: undefined, completed: undefined }),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    host.session.busy = true;
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    assert.ok(takeDelays(3).length >= 1);
    host.state.routed = { id: "ses_other", directory: "/repo", serverId: "local", busy: false, version: 1 };
    runDelays(3);
    await flush();
    assert.equal(host.requests.length, 1);
    assert.equal(takeDelays(3).length, 0);
});

test("a busy session with a new user message keeps the last turn caption", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 }),
        user(3000),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    host.session.busy = true;
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "last turn \u00b7 median 200 ms"));
    assert.equal(findText(tree, "running \u00b7 median"), null);
});

test("a scheduled retry does not load an evicted entry", async () => {
    const host = setupHost({
        request: async () => ({
            ok: true,
            json: {
                data: [user(1000), assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 })],
                cursor: { next: null },
            },
        }),
    });
    for (let i = 0; i < 9; i += 1) {
        host.sessions.set("ses_" + i, { id: "ses_" + i, directory: "/repo", serverId: "local", busy: false, version: 1 });
    }
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps("ses_0"));
    await flush();
    assert.equal(host.requests.length, 1);
    host.ctx.panel.onFocus({ sessionId: "ses_0" });
    const retryDelays = takeDelays();
    assert.ok(retryDelays.length >= 1);
    for (let i = 1; i < 9; i += 1) {
        host.ctx.panel.render(view, panelProps("ses_" + i));
        await flush();
    }
    assert.equal(host.requests.length, 9);
    for (const item of retryDelays) item.cb();
    await flush();
    assert.equal(host.requests.length, 9);
});
