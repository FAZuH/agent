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
            RpcAsync: async () => ({ ok: true, json: { output: { decks: [] } } }),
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
            service.RpcAsync = async (_id, method) => ({ ok: true, json: { output: method === "pending" ? data : { decks: [] } } });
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
            service.RpcAsync = async (_id, method) => ({ ok: true, json: { output: method === "pending" ? data : { decks: [deck] } } });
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
