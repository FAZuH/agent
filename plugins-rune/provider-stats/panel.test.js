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
        const init = require("./init.js");
        require("./machine-view.js");
        return init;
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

function section(tree, key) {
    return findNode(tree, (node) => node.kind === "col" && props(node).key === key);
}

function barColumns(scope) {
    const list = [];
    walk(scope, (node) => {
        if (node.kind === "row" && typeof props(node).key === "string" && props(node).key.startsWith("bar-")) {
            list.push(node);
        }
    });
    return list;
}

function barBox(column) {
    const children = column && column.args ? column.args[1] : null;
    return Array.isArray(children) ? children[1] : null;
}

function hoverBar(column, entered) {
    props(column).onHover({ kind: "hover", entered: entered !== false });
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
    const storeChanged = {};
    const opened = [];
    const events = {};
    const connected = [];
    const sessionsChanged = [];
    const requests = [];
    const tabsOpened = [];
    const listOptions = [];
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
            List: (options) => {
                listOptions.push(options);
                if (opts.list) return opts.list(options);
                return Array.from(sessions.values());
            },
            Routed: () => state.routed,
            Changed: {
                Version: () => 0,
                Connect: (cb) => {
                    sessionsChanged.push(cb);
                    return () => {};
                },
            },
        },
        Tabs: {
            Open: (spec) => {
                tabsOpened.push(spec);
                return "tab-1";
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
                    Changed: {
                        Connect: (cb) => {
                            (storeChanged[name] = storeChanged[name] || []).push(cb);
                            return () => {};
                        },
                    },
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
    return {
        ctx,
        session,
        sessions,
        storeValues,
        storeChanged,
        opened,
        events,
        connected,
        sessionsChanged,
        requests,
        tabsOpened,
        listOptions,
        state,
    };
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

test("the panel registration has no description", () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    assert.equal(host.ctx.panel.title, "Provider Stats");
    assert.equal(host.ctx.panel.description, undefined);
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
    const bars = barColumns(tree);
    assert.ok(bars.length > 0);
    for (const bar of bars) {
        assert.equal(props(bar).grow, 1);
        assert.equal(props(bar).minW, 0);
        assert.equal(props(bar).maxW, 50);
        const children = bar.args[1];
        assert.equal(children.length, 3);
        assert.equal(props(children[0]).w, 1);
        assert.equal(props(children[2]).w, 1);
        assert.equal(props(barBox(bar)).maxW, 48);
        assert.ok(props(barBox(bar)).h <= 64);
    }
    assert.ok(findText(tree, "5 turns ago"));
    const chartRows = [];
    walk(tree, (node) => {
        if (node.kind === "row" && props(node).key === "bars") chartRows.push(node);
    });
    assert.equal(chartRows.length, 2);
    for (const row of chartRows) {
        assert.equal(props(row).h, 72);
        assert.equal(props(row).gap, 0);
        assert.equal(props(row).justify, "start");
    }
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
    const bars = barColumns(tree);
    assert.ok(bars.length > 0);
    for (const bar of bars) {
        assert.equal(props(bar).grow, 1);
        assert.equal(props(bar).maxW, undefined);
    }
    const chartRows = [];
    walk(tree, (node) => {
        if (node.kind === "row" && props(node).key === "bars") chartRows.push(node);
    });
    assert.equal(chartRows.length, 2);
    for (const row of chartRows) {
        assert.equal(props(row).h, 72);
        assert.equal(props(row).gap, 0);
        assert.equal(props(row).justify, "end");
    }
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

test("a slow TTFT bar turns status-warning and its hover readout says over 2x median", async () => {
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
    const ttft = section(tree, "ps-ttft-chart");
    const cols = barColumns(ttft);
    assert.equal(cols.length, 6);
    const slow = cols[5];
    assert.equal(props(slow).help, undefined);
    assert.equal(props(barBox(slow)).fill, "status-warning");
    hoverBar(slow, true);
    const hovered = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(hovered, "Turn 6 \u00b7 1.00 s \u00b7 over 2\u00d7 median"));
    assert.ok(findText(hovered, "claude-x"));
    assert.equal(findText(hovered, "max 1.00 s"), null);
    assert.equal(props(barColumns(section(hovered, "ps-ttft-chart"))[5]).fill, "surface-2");
    assert.equal(props(barColumns(section(hovered, "ps-tps-chart"))[5]).fill, "surface-2");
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

test("hover shows the shared turn readout on both charts and fills both columns", async () => {
    const model = { id: "gpt-5", providerID: "openai" };
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400, model }),
        user(3000),
        assistant(3100, { firstToken: 3400, streamed: 4400, completed: 4500, model }),
        user(5000),
        assistant(5100, { firstToken: 5300, streamed: 6300, completed: 6400, model }),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    const ttftCols = barColumns(section(tree, "ps-ttft-chart"));
    assert.equal(props(ttftCols[0]).label, "Turn 1");
    assert.equal(props(ttftCols[1]).label, "Turn 2");
    hoverBar(ttftCols[1], true);
    tree = host.ctx.panel.render(view, panelProps());
    const ttftReadout = findText(tree, "Turn 2 \u00b7 300 ms");
    assert.ok(ttftReadout);
    assert.equal(props(ttftReadout).color, "text-base");
    assert.ok(findText(tree, "Turn 2 \u00b7 250 tok/s"));
    assert.ok(findText(tree, "gpt-5"));
    assert.equal(findText(tree, "max 300 ms"), null);
    assert.equal(findText(tree, "max 250 tok/s"), null);
    const heads = [];
    walk(tree, (node) => {
        if (node.kind === "row" && props(node).key === "head") heads.push(node);
    });
    assert.equal(heads.length, 2);
    for (const head of heads) assert.equal(props(head).h, 16);
    assert.equal(props(barColumns(section(tree, "ps-ttft-chart"))[1]).fill, "surface-2");
    assert.equal(props(barColumns(section(tree, "ps-tps-chart"))[1]).fill, "surface-2");
});

test("hover readout shows missing TTFT, no streamed time, and no TPS", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: undefined, streamed: 2100, completed: 2200 }),
        user(3000),
        assistant(3100, { firstToken: 3400, streamed: undefined, completed: undefined }),
        user(5000),
        assistant(5100, {
            firstToken: 5400,
            streamed: 6400,
            completed: 6500,
            tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
        user(7000),
        assistant(7100, { firstToken: 7400, streamed: 8400, completed: 8500 }),
        user(9000),
        assistant(9100, { firstToken: 9400, streamed: 10400, completed: 10500 }),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    hoverBar(barColumns(section(tree, "ps-ttft-chart"))[0], true);
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 1 \u00b7 no first-token time"));
    hoverBar(barColumns(section(tree, "ps-tps-chart"))[1], true);
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 2 \u00b7 no streamed time"));
    hoverBar(barColumns(section(tree, "ps-tps-chart"))[2], true);
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 3 \u00b7 no TPS"));
});

test("press pins a turn and leave clears only its own turn", async () => {
    const messages = [];
    for (let i = 0; i < 3; i += 1) {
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
    let tree = host.ctx.panel.render(view, panelProps());
    hoverBar(barColumns(section(tree, "ps-ttft-chart"))[0], true);
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 1"));
    hoverBar(barColumns(section(tree, "ps-ttft-chart"))[1], false);
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 1"));
    hoverBar(barColumns(section(tree, "ps-ttft-chart"))[0], false);
    tree = host.ctx.panel.render(view, panelProps());
    assert.equal(findText(tree, "Turn 1"), null);
    props(barColumns(section(tree, "ps-ttft-chart"))[0]).onPress();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 1"));
    hoverBar(barColumns(section(tree, "ps-ttft-chart"))[0], false);
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 1"));
    props(barColumns(section(tree, "ps-ttft-chart"))[0]).onPress();
    tree = host.ctx.panel.render(view, panelProps());
    assert.equal(findText(tree, "Turn 1"), null);
});

test("hover does not refetch and clears on range, session, and page change", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 }),
        user(3000),
        assistant(3100, { firstToken: 3400, streamed: 4400, completed: 4500 }),
    ];
    const host = setupHost({
        request: async (method, path) => {
            if (path.includes("ses_1")) {
                return { ok: true, json: { data: messages, cursor: { next: null } } };
            }
            return { ok: true, json: { data: [], cursor: { next: null } } };
        },
    });
    host.sessions.set("ses_b", { id: "ses_b", directory: "/repo", serverId: "local", busy: false, version: 1 });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const before = host.requests.length;
    let tree = host.ctx.panel.render(view, panelProps());
    hoverBar(barColumns(section(tree, "ps-ttft-chart"))[0], true);
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 1"));
    assert.equal(host.requests.length, before);
    props(findButton(tree, "10")).onPress();
    tree = host.ctx.panel.render(view, panelProps());
    assert.equal(findText(tree, "Turn 1"), null);
    hoverBar(barColumns(section(tree, "ps-ttft-chart"))[0], true);
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 1"));
    host.ctx.panel.render(view, panelProps("ses_b"));
    await flush();
    tree = host.ctx.panel.render(view, panelProps("ses_b"));
    assert.equal(findText(tree, "Turn 1"), null);
    host.ctx.panel.render(view, panelProps("ses_1"));
    await flush();
    tree = host.ctx.panel.render(view, panelProps("ses_1"));
    hoverBar(barColumns(section(tree, "ps-ttft-chart"))[0], true);
    tree = host.ctx.panel.render(view, panelProps("ses_1"));
    assert.ok(findText(tree, "Turn 1"));
    props(findButton(tree, "Machine")).onPress();
    tree = host.ctx.panel.render(view, panelProps("ses_1"));
    assert.equal(findText(tree, "Turn 1"), null);
});

test("model markers show dividers and short names on both charts", async () => {
    const messages = [];
    const models = [
        { id: "claude-sonnet-4-20250514", providerID: "anthropic" },
        { id: "claude-sonnet-4-20250514", providerID: "anthropic" },
        { id: "claude-sonnet-4-20250514", providerID: "anthropic" },
        null,
        { id: "gpt-5", providerID: "openai" },
        { id: "gpt-5", providerID: "openai" },
    ];
    for (let i = 0; i < models.length; i += 1) {
        const base = 1000 + i * 10000;
        messages.push(user(base));
        messages.push(
            assistant(base + 100, {
                firstToken: base + 200,
                streamed: base + 1200,
                completed: base + 1300,
                model: models[i],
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
    for (const key of ["ps-ttft-chart", "ps-tps-chart"]) {
        const sec = section(tree, key);
        const cols = barColumns(sec);
        assert.equal(cols.length, 6);
        const left4 = cols[4].args[1][0];
        assert.equal(props(left4).fill, "text-weak");
        assert.equal(props(left4).h, 72);
        assert.equal(props(left4).w, 1);
        assert.equal(props(cols[0].args[1][0]).fill, undefined);
        const names = findNode(sec, (node) => node.kind === "row" && props(node).key === "names");
        assert.ok(names);
        assert.equal(props(names).h, 14);
        const cells = names.args[2];
        assert.equal(cells.length, 2);
        assert.equal(props(cells[0]).w, 4 * 50);
        assert.equal(props(cells[1]).w, 2 * 50);
        assert.ok(findText(cells[0], "sonnet-4"));
        assert.ok(findText(cells[1], "gpt-5"));
    }
});

test("model markers hide for one model and hide names in runs under 40 px", async () => {
    const singleMessages = [];
    for (let i = 0; i < 3; i += 1) {
        const base = 1000 + i * 10000;
        singleMessages.push(user(base));
        singleMessages.push(assistant(base + 100, { firstToken: base + 200, streamed: base + 1200, completed: base + 1300 }));
    }
    const singleHost = setupHost({
        request: async () => ({ ok: true, json: { data: singleMessages, cursor: { next: null } } }),
    });
    loadPlugin().setup(singleHost.ctx);
    const singleView = createView();
    singleHost.ctx.panel.render(singleView, panelProps());
    await flush();
    const single = singleHost.ctx.panel.render(singleView, panelProps());
    assert.equal(findNode(single, (node) => node.kind === "row" && props(node).key === "names"), null);
    for (const col of barColumns(section(single, "ps-ttft-chart"))) {
        assert.equal(props(col.args[1][0]).fill, undefined);
    }

    const narrowMessages = [];
    for (let i = 0; i < 12; i += 1) {
        const base = 1000 + i * 10000;
        narrowMessages.push(user(base));
        narrowMessages.push(
            assistant(base + 100, {
                firstToken: base + 200,
                streamed: base + 1200,
                completed: base + 1300,
                model: i === 11 ? { id: "gpt-5", providerID: "openai" } : { id: "claude-sonnet-4", providerID: "anthropic" },
            })
        );
    }
    const narrowHost = setupHost({
        request: async () => ({ ok: true, json: { data: narrowMessages, cursor: { next: null } } }),
    });
    loadPlugin().setup(narrowHost.ctx);
    const narrowView = createView();
    narrowHost.ctx.panel.render(narrowView, panelProps(undefined, { width: 300 }));
    await flush();
    const narrow = narrowHost.ctx.panel.render(narrowView, panelProps(undefined, { width: 300 }));
    const names = findNode(section(narrow, "ps-ttft-chart"), (node) => node.kind === "row" && props(node).key === "names");
    assert.ok(names);
    const cells = names.args[2];
    assert.ok(findText(cells[0], "sonnet-4"));
    assert.equal(findText(cells[1], "gpt-5"), null);
});

function machineSession(id, updated, extra) {
    return Object.assign(
        { id, directory: "/repo", serverId: "local", busy: false, messagesVersion: 1, title: id, updated },
        extra || {}
    );
}

function machineMessages(base, opts) {
    const o = opts || {};
    return [
        user(base, "u" + base),
        assistant(base + 100, {
            id: "a" + base,
            firstToken: base + 300,
            streamed: base + 1300,
            completed: base + 1400,
            model: o.model || { id: "gpt-5", providerID: "openai" },
            tokens: o.tokens || { input: 100, output: 1000, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: o.cost !== undefined ? o.cost : 0.5,
        }),
    ];
}

test("machine page shows totals, buckets, by model, top sessions, and opens a session", async () => {
    const now = Date.now();
    const host = setupHost({
        request: async (method, path) => {
            if (path.includes("ses_a")) {
                return { ok: true, json: { data: machineMessages(now - 3600 * 1000, { cost: 1.5 }), cursor: { next: null } } };
            }
            if (path.includes("ses_b")) {
                return {
                    ok: true,
                    json: {
                        data: machineMessages(now - 2 * 3600 * 1000, {
                            model: { id: "claude-x", providerID: "anthropic" },
                            cost: 0.5,
                        }),
                        cursor: { next: null },
                    },
                };
            }
            return { ok: true, json: { data: [], cursor: { next: null } } };
        },
    });
    host.sessions.clear();
    host.sessions.set("ses_a", machineSession("ses_a", now - 1000, { title: "Alpha" }));
    host.sessions.set("ses_b", machineSession("ses_b", now - 2000, { title: "Beta" }));
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "2 sessions"));
    assert.equal(props(findButton(tree, "7d")).pressed, true);
    assert.equal(props(findButton(tree, "24h")).pressed, false);
    assert.ok(findText(tree, "Cost"));
    assert.ok(findText(tree, "Output"));
    assert.ok(findText(tree, "Median TTFT"));
    assert.ok(findText(tree, "Median TPS"));
    assert.ok(findText(tree, "$2.00"));
    assert.ok(findText(tree, "Output per day"));
    const machineCols = barColumns(section(tree, "ps-m-chart"));
    assert.ok(machineCols.length > 0);
    assert.ok(props(machineCols[machineCols.length - 1]).label.includes("tokens"));
    assert.ok(findText(tree, "By model"));
    assert.ok(findText(tree, "Top sessions"));
    assert.ok(findText(tree, "Alpha"));
    assert.ok(findText(tree, "Beta"));
    const row = findNode(
        tree,
        (node) =>
            node.kind === "row" &&
            typeof props(node).key === "string" &&
            props(node).key.startsWith("m-session-") &&
            props(node).key !== "m-session-head"
    );
    assert.ok(row);
    props(row).onPress();
    assert.equal(host.tabsOpened.length, 1);
    assert.deepEqual(host.tabsOpened[0], { server: "local", sessionId: "ses_a", focus: true });
});

test("machine 7d chart bars fill the width and the now label sits at the right", async () => {
    const now = Date.now();
    const host = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    for (const [window, count] of [
        ["7d", 7],
        ["24h", 24],
        ["30d", 30],
    ]) {
        if (window !== "7d") {
            props(findButton(tree, window)).onPress();
            await flush();
            tree = host.ctx.panel.render(view, panelProps());
        }
        const chart = section(tree, "ps-m-chart");
        const cols = barColumns(chart);
        assert.equal(cols.length, count);
        for (const col of cols) {
            assert.equal(props(col).grow, 1);
            assert.equal(props(col).maxW, undefined);
        }
        const barsRow = findNode(chart, (node) => node.kind === "row" && props(node).key === "bars");
        assert.equal(props(barsRow).justify, "end");
        const axis = findNode(chart, (node) => node.kind === "row" && props(node).key === "axis");
        const labels = axis.args[2].map((node) => node.args[0]);
        assert.equal(labels[labels.length - 1], "now");
        if (window === "7d") {
            const lastLabel = props(cols[cols.length - 1]).label;
            hoverBar(cols[cols.length - 1], true);
            tree = host.ctx.panel.render(view, panelProps());
            assert.ok(findText(tree, lastLabel));
            assert.equal(findText(tree, "Output per day"), null);
        }
    }
});

test("machine page renders loading progress as sessions finish", async () => {
    const now = Date.now();
    const deferred = {};
    const host = setupHost({
        request: (method, path) => {
            const id = path.includes("ses_a") ? "ses_a" : "ses_b";
            return new Promise((resolve) => {
                deferred[id] = resolve;
            });
        },
    });
    host.sessions.clear();
    host.sessions.set("ses_a", machineSession("ses_a", now - 1000));
    host.sessions.set("ses_b", machineSession("ses_b", now - 2000));
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Loading 0 of 2 sessions\u2026"));
    deferred.ses_a({ ok: true, json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } } });
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Loading 1 of 2 sessions\u2026"));
    deferred.ses_b({ ok: true, json: { data: machineMessages(now - 7200 * 1000), cursor: { next: null } } });
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.equal(findText(tree, "Loading 1 of 2 sessions\u2026"), null);
    assert.ok(findText(tree, "2 sessions"));
});

test("machine page shows No activity in the last 7 days when empty", async () => {
    const host = setupHost({ list: () => [] });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "No activity in the last 7 days."));
});

test("machine page shows an error with Retry when listing fails", async () => {
    let fail = true;
    const now = Date.now();
    const host = setupHost({
        list: () => {
            if (fail) throw new Error("boom");
            return [machineSession("ses_a", now - 1000)];
        },
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Couldn't load sessions"));
    const retry = findButton(tree, "Retry");
    assert.ok(retry);
    fail = false;
    props(retry).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "1 session"));
    assert.ok(findText(tree, "Top sessions"));
});

test("machine page reports sessions that could not be loaded", async () => {
    const now = Date.now();
    const host = setupHost({
        request: async (method, path) => {
            if (path.includes("ses_a")) {
                return { ok: true, json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } } };
            }
            return { ok: false, status: 500 };
        },
    });
    host.sessions.clear();
    host.sessions.set("ses_a", machineSession("ses_a", now - 1000));
    host.sessions.set("ses_b", machineSession("ses_b", now - 2000));
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "1 session could not be loaded"));
    assert.ok(findText(tree, "Top sessions"));
});

test("machine page caps at the 50 newest sessions and says so", async () => {
    const now = Date.now();
    const list = [];
    for (let i = 0; i < 60; i += 1) list.push(machineSession("ses_" + i, now - i * 1000));
    const host = setupHost({
        list: () => list,
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const before = host.requests.length;
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "50 most recent of 60 sessions"));
    assert.equal(host.requests.length - before, 50);
});

test("machine page loads sessions with concurrency 4", async () => {
    const now = Date.now();
    const list = [];
    for (let i = 0; i < 10; i += 1) list.push(machineSession("ses_" + i, now - i * 1000));
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers = [];
    const host = setupHost({
        list: () => list,
        request: () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            return new Promise((resolve) => {
                resolvers.push(() => {
                    inFlight -= 1;
                    resolve({
                        ok: true,
                        json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
                    });
                });
            });
        },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    inFlight = 0;
    maxInFlight = 0;
    props(findButton(tree, "Machine")).onPress();
    await flush();
    assert.equal(maxInFlight, 4);
    while (resolvers.length > 0) {
        const batch = resolvers.splice(0, resolvers.length);
        for (const resolve of batch) resolve();
        await flush();
    }
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "10 sessions"));
    assert.equal(maxInFlight, 4);
});

test("machine page reads at most 300 messages in small pages and stops past the window start", async () => {
    const now = Date.now();
    const host = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async (method, path) => {
            if (path.includes("cursor=")) {
                return {
                    ok: true,
                    json: { data: machineMessages(now - 3600 * 1000), cursor: { next: "c2" } },
                };
            }
            return { ok: true, json: { data: machineMessages(now - 3600 * 1000), cursor: { next: "c1" } } };
        },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    const machineRequests = host.requests.filter((item) => item.path.includes("ses_a"));
    assert.equal(machineRequests.length, 75);
    assert.ok(machineRequests[0].path.includes("limit=4&order=desc"));
    assert.deepEqual(machineRequests[0].options, { server: "local" });
    assert.ok(machineRequests[1].path.includes("limit=4&cursor=c1"));
    assert.ok(machineRequests[2].path.includes("limit=4&cursor=c2"));

    const old = now - 8 * 24 * 3600 * 1000;
    const oldHost = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async () => ({ ok: true, json: { data: machineMessages(old), cursor: { next: "c1" } } }),
    });
    loadPlugin().setup(oldHost.ctx);
    const oldView = createView();
    oldHost.ctx.panel.render(oldView, panelProps());
    await flush();
    tree = oldHost.ctx.panel.render(oldView, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    assert.equal(oldHost.requests.filter((item) => item.path.includes("ses_a")).length, 1);
});

function vmValueBytes(value) {
    if (typeof value === "string") return 16 + 2 * value.length;
    if (Array.isArray(value)) {
        let total = 64 + 16 * value.length;
        for (const item of value) total += vmValueBytes(item);
        return total;
    }
    if (value && typeof value === "object") {
        let total = 64 + 32 * Object.keys(value).length;
        for (const [key, item] of Object.entries(value)) total += vmValueBytes(key) + vmValueBytes(item);
        return total;
    }
    return 8;
}

test("machine page keeps each message page under the Rune VM memory limit", async () => {
    const now = Date.now();
    const base = now - 3600 * 1000;
    const messages = [];
    for (let i = 0; i < 25; i += 1) {
        const created = base + i * 10000;
        messages.push(user(created, "u" + i));
        const step = assistant(created + 100, {
            id: "a" + i,
            firstToken: created + 200,
            streamed: created + 1200,
            completed: created + 1300,
            tokens: { input: 100, output: 1000, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0.5,
        });
        step.content = [{ type: "tool", state: { content: [{ type: "text", text: "x".repeat(1000000) }] } }];
        messages.push(step);
    }
    const newestFirst = messages.slice().reverse();
    const VM_LIMIT = 67108864;
    let peakBytes = 0;
    const host = setupHost({
        list: () => [machineSession("ses_huge", now - 1000, { title: "Huge session" })],
        request: async (method, path) => {
            if (!path.includes("ses_huge")) {
                return { ok: true, json: { data: [], cursor: { next: null } } };
            }
            const limitMatch = path.match(/limit=(\d+)/);
            const limit = limitMatch ? Number(limitMatch[1]) : 100;
            const cursorMatch = path.match(/cursor=([^&]+)/);
            const start = cursorMatch ? Number(decodeURIComponent(cursorMatch[1])) : 0;
            const data = newestFirst.slice(start, start + limit);
            const next = start + data.length < newestFirst.length ? String(start + data.length) : null;
            const payload = { data, cursor: { next } };
            const text = JSON.stringify(payload);
            const bytes = vmValueBytes(payload) + vmValueBytes(text);
            peakBytes = Math.max(peakBytes, bytes);
            if (bytes > VM_LIMIT) {
                return { ok: false, error: "Execution exceeded its memory limit of 67108864 bytes." };
            }
            return { ok: true, json: payload, text };
        },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(peakBytes > 0);
    assert.ok(peakBytes < VM_LIMIT);
    assert.ok(findText(tree, "$12.50"));
    assert.ok(findText(tree, "Huge session"));
    assert.equal(findText(tree, "could not be loaded"), null);
    const machineRequests = host.requests.filter((item) => item.path.includes("ses_huge"));
    assert.equal(machineRequests.length, 13);
    assert.ok(machineRequests.every((item) => item.path.includes("limit=4")));
});

test("machine page caches turn metrics by session messagesVersion and refreshes on Refresh", async () => {
    const now = Date.now();
    const session = machineSession("ses_a", now - 1000, { messagesVersion: 1 });
    const host = setupHost({
        list: () => [session],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    const count = () => host.requests.filter((item) => item.path.includes("ses_a")).length;
    assert.equal(count(), 1);
    tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Refresh")).onPress();
    await flush();
    assert.equal(count(), 1);
    session.messagesVersion = 2;
    tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Refresh")).onPress();
    await flush();
    assert.equal(count(), 2);
});

test("machine page prefers messagesVersion over version for cache invalidation", async () => {
    const now = Date.now();
    const session = machineSession("ses_a", now - 1000, { version: 1, messagesVersion: 1 });
    const host = setupHost({
        list: () => [session],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    const count = () => host.requests.filter((item) => item.path.includes("ses_a")).length;
    assert.equal(count(), 1);
    session.version = 2;
    tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Refresh")).onPress();
    await flush();
    assert.equal(count(), 1);
    session.messagesVersion = 2;
    tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Refresh")).onPress();
    await flush();
    assert.equal(count(), 2);
});

test("machine page window switch reloads and ignores stale results", async () => {
    const now = Date.now();
    const old = now - 10 * 24 * 3600 * 1000;
    const recent = now - 3600 * 1000;
    const sessionOld = machineSession("ses_old", old);
    const sessionNew = machineSession("ses_new", recent);
    const deferred = [];
    const host = setupHost({
        list: () => [sessionOld, sessionNew],
        request: (method, path) => {
            if (path.includes("ses_1")) {
                return Promise.resolve({ ok: true, json: { data: [], cursor: { next: null } } });
            }
            return new Promise((resolve) => {
                deferred.push({ path, resolve });
            });
        },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    assert.ok(host.requests.some((item) => item.path.includes("ses_new")));
    assert.equal(host.requests.some((item) => item.path.includes("ses_old")), false);
    tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "30d")).onPress();
    await flush();
    assert.equal(host.storeValues.get("window").value, "30d");
    assert.ok(host.requests.some((item) => item.path.includes("ses_old")));
    assert.equal(deferred.length, 3);
    deferred[0].resolve({
        ok: true,
        json: { data: machineMessages(recent, { cost: 1 }), cursor: { next: null } },
    });
    await flush();
    deferred[1].resolve({
        ok: true,
        json: { data: machineMessages(recent, { cost: 2 }), cursor: { next: null } },
    });
    deferred[2].resolve({
        ok: true,
        json: { data: machineMessages(old, { cost: 3 }), cursor: { next: null } },
    });
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.equal(props(findButton(tree, "30d")).pressed, true);
    assert.ok(findText(tree, "$5.00"));
    assert.equal(findText(tree, "$6.00"), null);
});

test("machine page drops turns columns when narrow", async () => {
    const now = Date.now();
    const host = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    const wide = host.ctx.panel.render(view, panelProps(undefined, { width: 600 }));
    assert.ok(findNode(wide, (node) => node.kind === "text" && node.args[0] === "Turns"));
    const narrow = host.ctx.panel.render(view, panelProps(undefined, { width: 400 }));
    assert.equal(findNode(narrow, (node) => node.kind === "text" && node.args[0] === "Turns"), null);
});

test("the machine command opens the panel on the Machine page", async () => {
    const host = setupHost({ list: () => [] });
    loadPlugin().setup(host.ctx);
    const command = host.ctx.commands.find((item) => item.id === "machine");
    assert.ok(command);
    command.run();
    assert.deepEqual(host.opened, ["stats"]);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    const tree = host.ctx.panel.render(view, panelProps());
    assert.equal(props(findButton(tree, "Machine")).pressed, true);
    assert.ok(findText(tree, "No activity in the last 7 days."));
});

test("machine page does not poll or refetch on Sessions.Changed", async () => {
    const now = Date.now();
    const host = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    const count = host.requests.length;
    assert.equal(takeDelays(3).length, 0);
    for (const cb of host.sessionsChanged) cb({ id: "ses_a", version: 2 });
    await flush();
    assert.equal(host.requests.length, count);
});

test("machine page does not refetch on focus or re-render within a minute", async () => {
    const now = Date.now();
    const host = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    const count = host.requests.length;
    host.ctx.panel.onFocus({ sessionId: "ses_1" });
    await flush();
    host.ctx.panel.render(view, panelProps());
    await flush();
    assert.equal(host.requests.length, count);
});

test("machine page reloads when reopened on a different window within a minute", async () => {
    const now = Date.now();
    const old = now - 10 * 24 * 3600 * 1000;
    const recent = now - 3600 * 1000;
    const host = setupHost({
        list: () => [machineSession("ses_old", old), machineSession("ses_new", recent)],
        request: async (method, path) => {
            if (path.includes("ses_old")) {
                return { ok: true, json: { data: machineMessages(old, { cost: 3 }), cursor: { next: null } } };
            }
            return { ok: true, json: { data: machineMessages(recent, { cost: 1 }), cursor: { next: null } } };
        },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "$1.00"));
    assert.ok(findText(tree, "last 7 days"));
    assert.equal(host.requests.some((item) => item.path.includes("ses_old")), false);
    props(findButton(tree, "Session")).onPress();
    tree = host.ctx.panel.render(view, panelProps());
    const slot = host.storeValues.get("window");
    slot.value = "30d";
    slot.version += 1;
    for (const cb of host.storeChanged.window || []) cb();
    tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    tree = host.ctx.panel.render(view, panelProps());
    assert.equal(findText(tree, "$1.00"), null);
    assert.ok(findText(tree, "Loading"));
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "last 30 days"));
    assert.ok(findText(tree, "$4.00"));
    assert.ok(host.requests.some((item) => item.path.includes("ses_old")));
});

test("machine page reloads when the window store changes externally", async () => {
    const now = Date.now();
    const old = now - 10 * 24 * 3600 * 1000;
    const recent = now - 3600 * 1000;
    const host = setupHost({
        list: () => [machineSession("ses_old", old), machineSession("ses_new", recent)],
        request: async (method, path) => {
            if (path.includes("ses_old")) {
                return { ok: true, json: { data: machineMessages(old, { cost: 3 }), cursor: { next: null } } };
            }
            return { ok: true, json: { data: machineMessages(recent, { cost: 1 }), cursor: { next: null } } };
        },
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "$1.00"));
    const slot = host.storeValues.get("window");
    slot.value = "30d";
    slot.version += 1;
    for (const cb of host.storeChanged.window || []) cb();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "last 30 days"));
    assert.ok(findText(tree, "$4.00"));
    assert.equal(props(findButton(tree, "30d")).pressed, true);
});

test("machine page cache keeps at most 50 sessions", async () => {
    const now = Date.now();
    let list = [];
    for (let i = 0; i < 50; i += 1) list.push(machineSession("ses_a" + i, now - i * 1000));
    const host = setupHost({
        list: () => list,
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    const count = () => host.requests.filter((item) => /ses_[ab]/.test(item.path)).length;
    assert.equal(count(), 50);
    list = [];
    for (let i = 0; i < 50; i += 1) list.push(machineSession("ses_b" + i, now - i * 1000));
    tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Refresh")).onPress();
    await flush();
    assert.equal(count(), 100);
    list = [];
    for (let i = 0; i < 50; i += 1) list.push(machineSession("ses_a" + i, now - i * 1000));
    tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Refresh")).onPress();
    await flush();
    assert.equal(count(), 150);
});

test("machine page skips sessions with no updated time", async () => {
    const now = Date.now();
    const host = setupHost({
        list: () => [
            machineSession("ses_a", now - 1000),
            { id: "ses_b", directory: "/repo", serverId: "local", busy: false, messagesVersion: 1 },
        ],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "1 session"));
    assert.equal(host.requests.some((item) => item.path.includes("ses_b")), false);
});

test("machine page keeps the HTTP status when every session fails", async () => {
    const now = Date.now();
    const host = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async () => ({ ok: false, status: 500 }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Couldn't load sessions \u00b7 HTTP 500"));
    assert.ok(findButton(tree, "Retry"));
});

test("machine page shows Loading sessions before the session count is known", async () => {
    const now = Date.now();
    const host = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Loading sessions\u2026"));
    assert.equal(findText(tree, "Loading 0 of 0 sessions\u2026"), null);
    await flush();
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "1 session"));
});

test("machine page stops paging when the oldest message is at the window start", async () => {
    const now = Date.now();
    const windowStart = require("./stats").machineWindow("7d", now).start;
    const host = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(windowStart), cursor: { next: "c1" } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    assert.equal(host.requests.filter((item) => item.path.includes("ses_a")).length, 1);
});

test("machine page memo refreshes on the minute bucket", async () => {
    const now = Date.now();
    const host = setupHost({
        list: () => [machineSession("ses_a", now - 1000)],
        request: async () => ({
            ok: true,
            json: { data: machineMessages(now - 3600 * 1000), cursor: { next: null } },
        }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    props(findButton(tree, "Machine")).onPress();
    await flush();
    const realNow = Date.now;
    try {
        let fake = now;
        Date.now = () => fake;
        const first = host.ctx.panel.render(view, panelProps());
        fake += 60000;
        const second = host.ctx.panel.render(view, panelProps());
        assert.notEqual(first, second);
    } finally {
        Date.now = realNow;
    }
});

test("external range store change clears hover", async () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1300, streamed: 2300, completed: 2400 }),
        user(3000),
        assistant(3100, { firstToken: 3400, streamed: 4400, completed: 4500 }),
    ];
    const host = setupHost({
        request: async () => ({ ok: true, json: { data: messages, cursor: { next: null } } }),
    });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, panelProps());
    await flush();
    let tree = host.ctx.panel.render(view, panelProps());
    hoverBar(barColumns(section(tree, "ps-ttft-chart"))[0], true);
    tree = host.ctx.panel.render(view, panelProps());
    assert.ok(findText(tree, "Turn 1"));
    const slot = host.storeValues.get("range");
    slot.value = 10;
    slot.version += 1;
    for (const cb of host.storeChanged.range || []) cb();
    tree = host.ctx.panel.render(view, panelProps());
    assert.equal(findText(tree, "Turn 1"), null);
});
