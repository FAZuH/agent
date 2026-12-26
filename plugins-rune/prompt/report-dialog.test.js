// Run with: node --test plugins-rune/prompt/report-dialog.test.js
// A headless Rune host: it loads init.js with fake @opencode/plugin and @opencode/ui
// modules, so a panel and its dialog render into a plain tree. Typing is simulated on
// the host editor (text plus Version), and the memo in the dialog decides whether the
// tree is rebuilt. Nothing here touches the running Rune app.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const pending = [];
globalThis.task = {
    spawn: (run) => {
        const promise = Promise.resolve().then(run);
        pending.push(promise);
        return promise;
    },
    delay: () => {},
    defer: () => {},
};

function flush() {
    return new Promise((resolve) => setImmediate(resolve));
}

function createEditor(initial) {
    let text = initial || "";
    let version = 1;
    // Every edit a person makes moves the text and the version together.
    return {
        Text: () => text,
        SetText: (value) => {
            text = value;
            version += 1;
        },
        Insert: (value) => {
            text += value;
            version += 1;
        },
        Version: () => version,
        Focus() {},
        Blur() {},
        Focused: () => false,
        SelectAll() {},
        Selection: () => ({ start: 0, stop: 0 }),
        SetSelection() {},
        Undo() {},
        Redo() {},
        Changed: { Connect: () => () => {} },
        Submitted: { Connect: () => () => {} },
        FocusChanged: { Connect: () => () => {} },
        KeyPressed: { Connect: () => () => {} },
    };
}

// ui.* builders become plain nodes; the test walks them.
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
    return (node && node.args && node.args[0]) || {};
}

function button(tree, text) {
    return props(findNode(tree, (node) => node.kind === "button" && props(node).text === text));
}

function createView() {
    // Memo keeps its last tree per key while the version is unchanged, like the host.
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

function setupHost() {
    const session = { id: "ses_1", directory: "/repo", serverId: "local", title: "Main session" };
    const prompt = {
        id: "pr_1",
        sessionID: session.id,
        at: Date.now(),
        description: "Unlock Deadbolt for the Databricks hunt",
        prompts: {
            questions: [],
            procedures: [{ title: "Unlock Deadbolt for the Databricks hunt", description: "The store is locked again.", steps: ["Unlock it"] }],
        },
    };
    const opened = [];
    const services = {
        Server: {
            EncodeUri: (value) => encodeURIComponent(value),
            RequestAsync: async (method, path) => {
                if (path.includes("/prompt/list")) return { ok: true, json: { output: { prompts: [prompt] } } };
                if (path.includes("/prompt/getSettings")) return { ok: true, json: { output: {} } };
                return { ok: true, json: { output: {} } };
            },
            RpcAsync: async (_service, method) => {
                if (method === "getSettings") {
                    return { ok: true, json: { output: { openOnNewPrompt: false, narrowNoAutoOpen: true, discordWebhookEnabled: true, autoDismissDays: 7, hideOldHours: 24 } } };
                }
                return { ok: true, json: { output: { decks: [] } } };
            },
            OnEvent: () => ({ Connect: () => () => {} }),
            Connected: { Connect: () => () => {} },
        },
        Sessions: {
            List: () => [session],
            Get: (id) => (id === session.id ? session : null),
            Routed: () => session,
            Changed: { Version: () => 0 },
        },
        Layout: { Focus() {}, OpenPanel() {} },
        Dialog: {
            Open: (id) => opened.push(id),
            Close() {},
            ConfirmAsync: async () => true,
        },
        Tabs: { Open() {} },
        Toast: { Error() {}, Info() {}, Success() {} },
        Composer: { Active: () => false },
        System: { CopyText() {} },
        Theme: { Resolve: () => "#000" },
    };
    const ctx = {
        GetService: (name) => services[name],
        // One counter per signal, like the host: a shared one would redraw views nobody fired for.
        CreateSignal: () => {
            let version = 0;
            return { Fire: () => { version += 1; }, Version: () => version };
        },
        CreateEditor: (initial) => createEditor(initial),
        AddPanel: (spec) => { ctx.panel = spec; },
        AddSlot: () => {},
        AddDialog: (spec) => { ctx.dialog = spec; },
        AddCommand: () => {},
        AddSettingsPage: () => {},
    };
    return { ctx, session, prompt, opened };
}

test("typing in the report dialog updates the field without another event", async () => {
    const { ctx, session, opened } = setupHost();
    const host = loadPlugin();
    host.setup(ctx);
    const view = createView();
    const propsIn = { sessionId: session.id, directory: session.directory, active: true, placement: "side", width: 600, height: 800 };
    ctx.panel.onFocus(propsIn);
    await flush();
    await flush();

    const panel = ctx.panel.render(view, propsIn);
    const launch = button(panel, "Report outcome");
    assert.ok(launch, "the pending procedure row offers Report outcome");
    launch.onPress();
    assert.deepEqual(opened, ["report"]);
    await flush();

    const first = ctx.dialog.render(view);
    const field = props(findNode(first, (node) => node.kind === "field"));
    assert.ok(field.editor, "the dialog renders the host editor");
    assert.equal(button(first, "Send to agent").disabled, true, "nothing to send yet");

    // Typing moves the editor's text and version; no other event fires.
    field.editor.Insert("unlocked. check now");

    const second = ctx.dialog.render(view);
    assert.equal(button(second, "Send to agent").disabled, false, "typing alone enables Send");
});

test("back from a deck revealed by the Decisions dialog lands on the list", async () => {
    const { ctx, session, prompt } = setupHost();
    const data = {
        sessions: [{ id: session.id, title: session.title, directory: session.directory }],
        prompts: [prompt],
        decks: [{ id: "dk_1", sessionID: session.id, title: "Onboarding look", created: Date.now() }],
    };
    const services = ctx.GetService;
    ctx.GetService = (name) => {
        const service = services(name);
        if (name === "Server") {
            service.RpcAsync = async (_id, method) => ({
                ok: true,
                json: {
                    output:
                        method === "pending"
                            ? data
                            : method === "getSettings"
                              ? { openOnNewPrompt: false, narrowNoAutoOpen: true, discordWebhookEnabled: true, autoDismissDays: 7, hideOldHours: 24 }
                              : { decks: [] },
                },
            });
        }
        if (name === "Dialog") Object.assign(service, { IsOpen: () => false, AnyOpen: () => false });
        if (name === "Theme") Object.assign(service, { Current: () => ({ id: "dark" }), IsDark: () => true });
        return service;
    };
    const dialogs = {};
    ctx.AddDialog = (spec) => { dialogs[spec.id] = spec; };
    ctx.AddCommand = (spec) => { if (spec.id === "decisions") ctx.decisions = spec; };
    loadPlugin().setup(ctx);
    const view = createView();
    const propsIn = { sessionId: session.id, directory: session.directory, active: true, placement: "side", width: 600, height: 800 };
    const press = async (key) => {
        ctx.decisions.run();
        await flush();
        const row = findNode(dialogs.decisions.render(createView()), (node) => props(node).key === key);
        assert.ok(row, key);
        props(row).onPress();
        await flush();
    };
    const panel = () => ctx.panel.render(view, propsIn);

    ctx.panel.onFocus(propsIn);
    await flush();
    await press("decision-row-prompt:pr_1");
    assert.ok(button(panel(), "\u2190 Prompts").onPress, "the prompt's detail is on show");

    await press("decision-row-deck:dk_1");
    const back = button(panel(), "\u2190 Pending");
    assert.ok(back.onPress, "the deck is on show");
    back.onPress();
    assert.equal(button(panel(), "\u2190 Prompts").onPress, undefined, "the old detail stays closed");
});

// Dismissing a deck emits no server event, so the dialog has to redraw the panel itself.
test("a deck dismissed from the Decisions dialog leaves the open panel", async () => {
    const { ctx, session, prompt } = setupHost();
    prompt.answeredAt = 1;
    const deck = { id: "dk_1", sessionID: session.id, title: "Onboarding look", created: Date.now(), status: "open" };
    const data = { sessions: [{ id: session.id, title: session.title, directory: session.directory }], prompts: [], decks: [deck] };
    const services = ctx.GetService;
    ctx.GetService = (name) => {
        const service = services(name);
        if (name === "Server") {
            service.RpcAsync = async (_id, method) => ({
                ok: true,
                json: {
                    output:
                        method === "pending"
                            ? data
                            : method === "getSettings"
                              ? { openOnNewPrompt: false, narrowNoAutoOpen: true, discordWebhookEnabled: true, autoDismissDays: 7, hideOldHours: 24 }
                              : { decks: [deck] },
                },
            });
        }
        if (name === "Dialog") Object.assign(service, { IsOpen: () => false, AnyOpen: () => false });
        if (name === "Theme") Object.assign(service, { Current: () => ({ id: "dark" }), IsDark: () => true });
        return service;
    };
    const dialogs = {};
    ctx.AddDialog = (spec) => { dialogs[spec.id] = spec; };
    ctx.AddCommand = (spec) => { if (spec.id === "decisions") ctx.decisions = spec; };
    loadPlugin().setup(ctx);
    const view = createView();
    const propsIn = { sessionId: session.id, directory: session.directory, active: true, placement: "side", width: 600, height: 800 };
    ctx.panel.onFocus(propsIn);
    for (let i = 0; i < 4; i++) await flush();
    const listed = () => !!findNode(ctx.panel.render(view, propsIn), (node) => node.kind === "text" && node.args[0] === "Onboarding look");
    assert.ok(listed(), "the panel lists the deck");

    ctx.decisions.run();
    await flush();
    const dismiss = () => props(findNode(dialogs.decisions.render(createView()), (node) => props(node).key === "decision-dismiss-deck:dk_1"));
    dismiss().onPress();
    dismiss().onPress();
    for (let i = 0; i < 4; i++) await flush();
    assert.equal(listed(), false, "the pending tab no longer offers it");
});

// The panel on a host that records its writes and has no confirm dialog to fall back on.
async function panelWith(extra, decks = [], more = [], children = []) {
    const host = setupHost();
    host.ctx.GetService("Sessions").List = () => [host.session, ...children.map((id) => ({ ...host.session, id, parentId: host.session.id }))];
    Object.assign(host.prompt, extra);
    const others = more.map((item) => Object.assign({}, host.prompt, { reportingAt: undefined }, item));
    const writes = [];
    const services = host.ctx.GetService;
    host.ctx.GetService = (name) => {
        const service = services(name);
        if (name === "Dialog") delete service.ConfirmAsync;
        // Once: init.js and decisions.js both ask for the same service object.
        if (name === "Server" && !service.wrapped) {
            service.wrapped = true;
            const request = service.RequestAsync;
            service.RequestAsync = async (method, path, ...rest) => {
                if (path.includes("/prompt/list")) return { ok: true, json: { output: { prompts: [host.prompt, ...others] } } };
                const called = /\/prompt\/(dismiss|dismissAll|resolveReport)\b/.exec(path);
                if (called) writes.push(called[1]);
                return request(method, path, ...rest);
            };
            service.RpcAsync = async (id, method) => {
                if (method === "dismiss") writes.push(id + ".dismiss");
                if (method === "getSettings") {
                    return {
                        ok: true,
                        json: { output: { openOnNewPrompt: false, narrowNoAutoOpen: true, discordWebhookEnabled: true, autoDismissDays: 7, hideOldHours: 24 } },
                    };
                }
                const listed = decks.map((deck) => Object.assign({ sessionID: host.session.id, status: "open" }, deck));
                return { ok: true, json: { output: { decks: listed } } };
            };
        }
        return service;
    };
    loadPlugin().setup(host.ctx);
    const view = createView();
    const propsIn = { sessionId: host.session.id, directory: host.session.directory, active: true, placement: "side", width: 600, height: 800 };
    host.ctx.panel.onFocus(propsIn);
    for (let i = 0; i < 4; i++) await flush();
    const render = () => host.ctx.panel.render(view, propsIn);
    const press = async (text) => {
        const found = button(render(), text);
        assert.ok(found.onPress, "button " + text);
        found.onPress();
        for (let i = 0; i < 4; i++) await flush();
    };
    const choose = (key, value) => {
        const found = props(findNode(render(), (node) => node.kind === "select" && props(node).key === key));
        assert.ok(found.onChange, "select " + key);
        found.onChange({ value });
    };
    return { writes, render, press, choose };
}

for (const [first, second, write, extra] of [
    ["Dismiss", "Confirm", "dismiss", {}],
    ["Dismiss all", "Confirm dismiss 1", "dismissAll", {}],
    ["Mark sent", "Confirm sent", "resolveReport", { reportingAt: 1 }],
    ["Retry", "Confirm retry", "resolveReport", { reportingAt: 1 }],
]) {
    test(`the panel's ${first} takes a second press`, async () => {
        const panel = await panelWith(extra);
        await panel.press(first);
        assert.deepEqual(panel.writes, []);
        await panel.press(second);
        assert.deepEqual(panel.writes, [write]);
    });
}

test("the panel's deck Dismiss takes a second press", async () => {
    const panel = await panelWith({ answeredAt: 1 }, [{ id: "dk_1", title: "Onboarding look", created: Date.now() }]);
    await panel.press("Dismiss");
    assert.deepEqual(panel.writes, []);
    await panel.press("Confirm");
    assert.deepEqual(panel.writes, ["settle.dismiss"]);
});

test("an armed panel button falls back on its own", async () => {
    const delayed = [];
    const delay = task.delay;
    task.delay = (seconds, run) => delayed.push({ seconds, run });
    try {
        const panel = await panelWith({});
        await panel.press("Dismiss");
        const disarm = delayed.find((item) => item.seconds === 5);
        assert.ok(disarm, "a 5 second timer");
        disarm.run();
        assert.equal(button(panel.render(), "Confirm").onPress, undefined);
        await panel.press("Dismiss");
        assert.deepEqual(panel.writes, []);
    } finally {
        task.delay = delay;
    }
});

test("Dismiss all counts only what the server dismisses", async () => {
    const panel = await panelWith({ reportingAt: 1 }, [], [{ id: "pr_2" }]);
    await panel.press("Dismiss all");
    assert.ok(button(panel.render(), "Confirm dismiss 1").onPress);
});

test("an unconfirmed outcome alone offers no Dismiss all", async () => {
    const panel = await panelWith({ reportingAt: 1 });
    assert.equal(button(panel.render(), "Dismiss all").onPress, undefined);
});

test("switching tabs disarms a panel button", async () => {
    const panel = await panelWith({});
    await panel.press("Dismiss");
    await panel.press("Responses");
    await panel.press("Pending");
    assert.equal(button(panel.render(), "Confirm").onPress, undefined);
});

test("changing the kind filter disarms a panel button", async () => {
    const panel = await panelWith({});
    await panel.press("Dismiss");
    panel.choose("kind-filter", "procedure");
    assert.equal(button(panel.render(), "Confirm").onPress, undefined);
    assert.ok(button(panel.render(), "Dismiss").onPress);
});

test("picking another session disarms a panel button", async () => {
    const panel = await panelWith({}, [], [{ id: "pr_2", sessionID: "ses_2" }], ["ses_2"]);
    await panel.press("Dismiss all");
    panel.choose("session-select", "ses_2");
    assert.equal(button(panel.render(), "Confirm dismiss 2").onPress, undefined);
});

test("Show all types disarms a panel button", async () => {
    const panel = await panelWith({});
    panel.choose("kind-filter", "question");
    await panel.press("Dismiss all");
    await panel.press("Show all types");
    assert.equal(button(panel.render(), "Confirm dismiss 1").onPress, undefined);
});

test("the timer of an earlier arm leaves a newly armed button alone", async () => {
    const delayed = [];
    const delay = task.delay;
    task.delay = (seconds, run) => delayed.push({ seconds, run });
    try {
        const panel = await panelWith({});
        await panel.press("Dismiss");
        await panel.press("Dismiss all");
        const [first] = delayed.filter((item) => item.seconds === 5);
        first.run();
        assert.ok(button(panel.render(), "Confirm dismiss 1").onPress);
    } finally {
        task.delay = delay;
    }
});

test("Dismiss all counts the waiting decks too", async () => {
    const panel = await panelWith({}, [{ id: "dk_1", title: "Onboarding look", created: Date.now() }]);
    await panel.press("Dismiss all");
    assert.ok(button(panel.render(), "Confirm dismiss 2").onPress);
});

test("an armed panel button still names its record", async () => {
    const panel = await panelWith({});
    await panel.press("Dismiss");
    assert.equal(button(panel.render(), "Confirm").label, "Confirm dismiss: Unlock Deadbolt for the Databricks hunt");
});

// The list stops at 100 records while dismissAll takes every one, so a full list gives no number.
for (const [records, label] of [[99, "Confirm dismiss 99"], [100, "Confirm dismiss all"]]) {
    test(`Dismiss all with ${records} records loaded reads ${label}`, async () => {
        const more = Array.from({ length: records - 1 }, (_, index) => ({ id: "pr_more_" + index }));
        const panel = await panelWith({}, [], more);
        await panel.press("Dismiss all");
        assert.ok(button(panel.render(), label).onPress);
    });
}
