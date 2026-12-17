// Run with: node --test plugins-rune/announce/
// A headless Rune host: it loads init.js with fake @opencode/plugin and
// @opencode/ui modules, so the Announce Settings page renders into a plain
// tree and Save / Retry handlers drive the real page handlers. Typing is
// simulated on the host editor (text plus Version). The Server stub is stateful
// and records every RPC call. Nothing here touches the running Rune app.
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
};

function flush() {
    return new Promise((resolve) => setImmediate(resolve));
}

async function settle() {
    await flush();
    await flush();
    await flush();
}

function createEditor(initial) {
    let text = initial || "";
    let version = 1;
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
        Changed: { Connect: () => () => {} },
        Submitted: { Connect: () => () => {} },
        FocusChanged: { Connect: () => () => {} },
        KeyPressed: { Connect: () => () => {} },
    };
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
    return (node && node.args && node.args[0]) || {};
}

function button(tree, text) {
    return props(findNode(tree, (node) => node.kind === "button" && props(node).text === text));
}

function fieldNode(tree, label) {
    const node = findNode(tree, (n) => n.kind === "field" && props(n).label === label);
    assert.ok(node, "the " + label + " field exists");
    return props(node);
}

function rowIds(tree) {
    const ids = [];
    walk(tree, (node) => {
        if (node.kind === "settingsRow") ids.push(props(node).id);
    });
    return ids;
}

function texts(tree) {
    const out = [];
    walk(tree, (node) => {
        if (node.kind === "text" && typeof node.args[0] === "string") out.push(node.args[0]);
    });
    return out;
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

const FIELD_LABEL = "Recent activity window (minutes)";
const DEFAULT_SETTINGS = { recentActivityMinutes: 15 };

function setupHost(options) {
    const opts = options || {};
    const session = { id: "ses_1", directory: "/repo", serverId: "local", title: "Main session" };
    const calls = [];
    const openedSettings = [];
    let editorCount = 0;
    const remote = {
        settings: Object.assign({}, DEFAULT_SETTINGS, opts.settings || {}),
        failGetCount: opts.failGetCount !== undefined ? opts.failGetCount : opts.failGet ? 1 : 0,
        failSet: Object.assign({}, opts.failSet || {}),
        holdSet: !!opts.holdSet,
        releaseSet: null,
    };
    const services = {
        Server: {
            EncodeUri: (value) => encodeURIComponent(value),
            RequestAsync: async (method, path, body) => {
                calls.push({ method, path, input: body && body.input });
                if (path.includes("/announce/getSettings")) {
                    if (remote.failGetCount > 0) {
                        remote.failGetCount -= 1;
                        return { ok: false, error: "load boom" };
                    }
                    return { ok: true, json: { output: Object.assign({}, remote.settings) } };
                }
                if (path.includes("/announce/setSetting")) {
                    if (remote.holdSet) await new Promise((resolve) => { remote.releaseSet = resolve; });
                    const input = body && body.input;
                    if (remote.failSet[input.key]) {
                        const message = remote.failSet[input.key];
                        delete remote.failSet[input.key];
                        return { ok: true, json: { output: { ok: false, error: message } } };
                    }
                    remote.settings[input.key] = input.value;
                    return { ok: true, json: { output: { ok: true } } };
                }
                return { ok: true, json: { output: {} } };
            },
        },
        Sessions: {
            List: () => [session],
            Get: () => session,
            Routed: () => (opts.noSession ? null : session),
            Changed: { Version: () => 0 },
        },
        Layout: { Focus() {}, OpenPanel() {}, OpenSettings(page) { openedSettings.push(page); } },
    };
    const ctx = {
        commands: [],
        GetService: (name) => services[name],
        CreateSignal: () => {
            let version = 0;
            return { Fire: () => { version += 1; }, Version: () => version };
        },
        CreateEditor: (initial) => {
            editorCount += 1;
            return createEditor(initial);
        },
        AddCommand: (spec) => { ctx.commands.push(spec); },
        AddSettingsPage: (spec) => { ctx.settingsPage = spec; },
    };
    return { ctx, session, calls, remote, openedSettings, editorCount: () => editorCount };
}

async function openSettingsPage(host) {
    const view = createView();
    host.ctx.settingsPage.render(view, {});
    await settle();
    const panel = host.ctx.settingsPage.render(view, {});
    return { view, panel };
}

function rpcCalls(calls, method) {
    return calls.filter((call) => call.path.includes("/announce/" + method));
}

test("registers the settings page, search entry, and command", () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const page = host.ctx.settingsPage;
    assert.equal(page.id, "fazuh-announce", "the page id matches the plugin id");
    assert.equal(page.title, "Announce");
    assert.equal(page.icon, "status");
    assert.deepEqual(
        page.entries.map((entry) => entry.id),
        ["announce-setting-recentActivityMinutes"],
        "search entries name every settings row id"
    );
    const command = host.ctx.commands.find((c) => c.id === "settings");
    assert.ok(command, "a settings command is registered");
    assert.equal(command.title, "Announce settings");
    assert.equal(command.group, "View");
});

test("the settings command opens the native page", () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const command = host.ctx.commands.find((c) => c.id === "settings");
    command.run();
    assert.deepEqual(host.openedSettings, ["fazuh-announce"], "the command opens the announce page");
});

test("loads getSettings values into the field", async () => {
    const host = setupHost({ settings: { recentActivityMinutes: 30 } });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const calls = rpcCalls(host.calls, "getSettings");
    assert.equal(calls.length, 1, "getSettings is called once");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].path, "/api/rpc/announce/getSettings?location%5Bdirectory%5D=%2Frepo");
    assert.deepEqual(calls[0].input, {});
    assert.deepEqual(
        rowIds(panel),
        host.ctx.settingsPage.entries.map((entry) => entry.id),
        "rendered row ids match the search entries"
    );
    assert.equal(fieldNode(panel, FIELD_LABEL).editor.Text(), "30");
    assert.equal(fieldNode(panel, FIELD_LABEL).placeholder, "15");
    assert.equal(host.editorCount(), 1, "the field editor is created once");
});

test("Save sends only the changed key and updates state", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, FIELD_LABEL).editor.SetText("45");
    const save = button(host.ctx.settingsPage.render(view, {}), "Save");
    assert.ok(save && !save.disabled, "Save is enabled once settings load");
    save.onPress();
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "setSetting is posted once");
    assert.equal(writes[0].method, "POST");
    assert.equal(writes[0].path, "/api/rpc/announce/setSetting?location%5Bdirectory%5D=%2Frepo");
    assert.deepEqual(writes[0].input, { key: "recentActivityMinutes", value: 45 });
    assert.equal(host.remote.settings.recentActivityMinutes, 45);
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(fieldNode(reloaded, FIELD_LABEL).editor.Text(), "45");
    button(reloaded, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "a second Save sends nothing after state updated");
});

test("saving unchanged value sends no RPC", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    button(panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0);
});

test("invalid values are rejected client-side with an inline error and no RPC", async () => {
    for (const [input, label] of [
        ["", "empty"],
        ["0", "zero"],
        ["-3", "negative"],
        ["1.5", "decimal"],
        ["abc", "non-number"],
    ]) {
        const host = setupHost();
        loadPlugin().setup(host.ctx);
        const { view, panel } = await openSettingsPage(host);
        fieldNode(panel, FIELD_LABEL).editor.SetText(input);
        button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
        await settle();
        assert.equal(rpcCalls(host.calls, "setSetting").length, 0, label + " sends no RPC");
        const shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
        assert.ok(
            shown.includes(FIELD_LABEL + " must be a positive integer."),
            label + " shows the inline validation error"
        );
    }
});

test("a failed setSetting reports the server error and keeps the old state", async () => {
    const host = setupHost({ failSet: { recentActivityMinutes: "save boom" } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, FIELD_LABEL).editor.SetText("45");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1);
    let shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
    assert.ok(shown.includes("save boom"), "the server error is shown");
    assert.equal(host.remote.settings.recentActivityMinutes, 15, "the old setting is unchanged");
    const retry = button(host.ctx.settingsPage.render(view, {}), "Save");
    retry.onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 2, "the unchanged state sends the value again");
    assert.equal(host.remote.settings.recentActivityMinutes, 45);
});

test("busy guard blocks overlapping Save writes", async () => {
    const host = setupHost({ holdSet: true });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, FIELD_LABEL).editor.SetText("45");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await flush();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "the first Save write is in flight");
    const busy = host.ctx.settingsPage.render(view, {});
    assert.equal(fieldNode(busy, FIELD_LABEL).disabled, true);
    assert.equal(button(busy, "Save").disabled, true);
    button(busy, "Save").onPress();
    fieldNode(busy, FIELD_LABEL).onSubmit();
    await flush();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "overlapping writes are ignored");
    host.remote.releaseSet();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "only the first write ran");
    assert.equal(host.remote.settings.recentActivityMinutes, 45);
});

test("failed load shows an error and Retry reloads without a retry loop", async () => {
    const host = setupHost({ failGetCount: 1 });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.settingsPage.render(view, {});
    await settle();
    let panel = host.ctx.settingsPage.render(view, {});
    await settle();
    let shown = texts(panel).join("\n");
    assert.ok(shown.includes("load boom"), "the load error shows");
    const retry = button(panel, "Retry");
    assert.ok(retry, "the Retry button shows");
    host.ctx.settingsPage.render(view, {});
    await settle();
    assert.equal(rpcCalls(host.calls, "getSettings").length, 1, "the guard prevents a retry loop");
    retry.onPress();
    await settle();
    panel = host.ctx.settingsPage.render(view, {});
    await settle();
    assert.equal(rpcCalls(host.calls, "getSettings").length, 2, "Retry reloads getSettings");
    shown = texts(panel).join("\n");
    assert.ok(!shown.includes("load boom"), "the load error clears");
    assert.equal(fieldNode(panel, FIELD_LABEL).editor.Text(), "15");
});

test("a failing explicit Retry does not trigger an automatic reload", async () => {
    const host = setupHost({ failGetCount: 2 });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.settingsPage.render(view, {});
    await settle();
    let panel = host.ctx.settingsPage.render(view, {});
    await settle();
    assert.ok(texts(panel).join("\n").includes("load boom"));
    button(panel, "Retry").onPress();
    await settle();
    panel = host.ctx.settingsPage.render(view, {});
    await settle();
    assert.equal(rpcCalls(host.calls, "getSettings").length, 2, "the failed retry does not spawn another request");
    let shown = texts(panel).join("\n");
    assert.ok(shown.includes("load boom"), "the retry error still shows");
    button(panel, "Retry").onPress();
    await settle();
    panel = host.ctx.settingsPage.render(view, {});
    await settle();
    assert.equal(rpcCalls(host.calls, "getSettings").length, 3, "explicit Retry runs again");
    shown = texts(panel).join("\n");
    assert.ok(!shown.includes("load boom"), "the load error clears after a successful retry");
    assert.equal(fieldNode(panel, FIELD_LABEL).editor.Text(), "15");
});

test("no routed session disables the controls and explains why", async () => {
    const host = setupHost({ noSession: true });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.settingsPage.render(view, {});
    await settle();
    const panel = host.ctx.settingsPage.render(view, {});
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Open a session to change Announce settings."), "the no-session hint shows");
    assert.equal(fieldNode(panel, FIELD_LABEL).disabled, true);
    assert.equal(button(panel, "Save").disabled, true);
    assert.equal(rpcCalls(host.calls, "getSettings").length, 0, "no session sends no getSettings");
});
