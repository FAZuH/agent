// Run with: node --test plugins-rune/prompt/discord-settings.test.js
// A headless Rune host: it loads init.js with fake @opencode/plugin and
// @opencode/ui modules, so the Settings tab renders into a plain tree and
// Save / Clear / Send test press through the real panel handlers. Typing is
// simulated on the host editor (text plus Version). The Server stub is
// stateful: saving a webhook flips its configured flag, and one test makes
// the post-save list reload fail on purpose. Nothing here touches the
// running Rune app.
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

function texts(tree) {
    const out = [];
    walk(tree, (node) => {
        if (node.kind === "text" && typeof node.args[0] === "string") out.push(node.args[0]);
    });
    return out;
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

const FAKE_WEBHOOK = "https://discord.com/api/webhooks/1234567890/FAKEtokenwxyz";

function setupHost(options) {
    const opts = options || {};
    const session = { id: "ses_1", directory: "/repo", serverId: "local", title: "Main session" };
    const calls = [];
    const remote = { configured: !!opts.configured, failNextList: false };
    let changedVersion = 0;
    const services = {
        Server: {
            EncodeUri: (value) => encodeURIComponent(value),
            RequestAsync: async (method, path, body) => {
                calls.push({ path, input: body && body.input });
                if (path.includes("/prompt/list")) {
                    if (remote.failNextList) {
                        remote.failNextList = false;
                        return { ok: false, error: "list boom" };
                    }
                    return { ok: true, json: { output: { prompts: [] } } };
                }
                if (path.includes("/prompt/getSettings")) {
                    return {
                        ok: true,
                        json: {
                            output: {
                                sidebar: true,
                                showPrompts: true,
                                discordWebhookConfigured: remote.configured,
                                discordWebhookHint: remote.configured ? "wxyz" : "",
                            },
                        },
                    };
                }
                if (path.includes("/prompt/setDiscordWebhook")) {
                    remote.configured = !!(body.input && body.input.value);
                    return { ok: true, json: { output: { ok: true } } };
                }
                if (path.includes("/prompt/testDiscordWebhook")) {
                    return { ok: true, json: { output: { ok: true } } };
                }
                return { ok: true, json: { output: {} } };
            },
            RpcAsync: async () => ({ ok: true, json: { output: { decks: [] } } }),
            OnEvent: () => ({ Connect: () => () => {} }),
            Connected: { Connect: () => () => {} },
        },
        Sessions: {
            List: () => [session],
            Get: () => session,
            Routed: () => session,
            Changed: { Version: () => 0 },
        },
        Layout: { Focus() {}, OpenPanel() {} },
        Dialog: { Open() {}, Close() {}, ConfirmAsync: async () => true },
        Tabs: { Open() {} },
        Toast: { Error() {}, Info() {}, Success() {} },
        Composer: { Active: () => false },
        System: { CopyText() {} },
        Theme: { Resolve: () => "#000" },
    };
    const ctx = {
        GetService: (name) => services[name],
        CreateSignal: () => ({ Fire: () => { changedVersion += 1; }, Version: () => changedVersion }),
        CreateEditor: (initial) => createEditor(initial),
        AddPanel: (spec) => { ctx.panel = spec; },
        AddDialog: (spec) => { ctx.dialog = spec; },
        AddCommand: () => {},
    };
    return { ctx, session, calls, remote };
}

// Open the panel on the Settings tab; returns the rendered tree.
async function openSettingsTab(host) {
    const view = createView();
    const propsIn = { sessionId: host.session.id, directory: host.session.directory, active: true, placement: "side", width: 600, height: 800 };
    host.ctx.panel.onFocus(propsIn);
    await settle();
    let panel = host.ctx.panel.render(view, propsIn);
    const tab = button(panel, "Settings");
    assert.ok(tab, "the Settings tab button exists");
    tab.onPress();
    panel = host.ctx.panel.render(view, propsIn);
    return { view, propsIn, panel };
}

function webhookField(panel) {
    const node = findNode(panel, (n) => n.kind === "field" && props(n).label === "Discord webhook URL");
    assert.ok(node, "the Discord webhook field exists");
    return props(node);
}

function rpcCalls(calls, method) {
    return calls.filter((call) => call.path.includes("/prompt/" + method));
}

test("settings tab renders Notifications with unset status and an empty webhook field", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);

    const { panel } = await openSettingsTab(host);
    const shown = texts(panel).join("\n");

    assert.ok(shown.includes("Notifications"), "the Notifications section renders");
    assert.ok(shown.includes("Not set"), "the unset status renders");
    const field = webhookField(panel);
    assert.equal(field.placeholder, "https://discord.com/api/webhooks/...", "the field names the expected shape");
    assert.equal(field.editor.Text(), "", "the field starts empty, never prefilled with a stored URL");
});

test("saving the webhook posts the typed URL once and clears the editor", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, propsIn, panel } = await openSettingsTab(host);
    const editor = webhookField(panel).editor;

    editor.Insert(FAKE_WEBHOOK);
    const save = button(panel, "Save");
    assert.ok(save, "the Save button exists");
    save.onPress();
    await settle();

    const saves = rpcCalls(host.calls, "setDiscordWebhook");
    assert.equal(saves.length, 1, "Save posts setDiscordWebhook exactly once");
    assert.deepEqual(saves[0].input, { value: FAKE_WEBHOOK }, "Save sends the typed URL");
    assert.equal(editor.Text(), "", "the editor is cleared after a successful save");

    const reloaded = host.ctx.panel.render(view, propsIn);
    assert.ok(texts(reloaded).join("\n").includes("Configured"), "the masked configured status shows after the reload");
});

test("a successful save clears the editor even when the post-save reload fails", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, propsIn, panel } = await openSettingsTab(host);
    const editor = webhookField(panel).editor;

    editor.Insert(FAKE_WEBHOOK);
    host.remote.failNextList = true;
    const save = button(panel, "Save");
    assert.ok(save, "the Save button exists");
    save.onPress();
    await settle();

    const saves = rpcCalls(host.calls, "setDiscordWebhook");
    assert.equal(saves.length, 1, "Save posts setDiscordWebhook exactly once");
    assert.deepEqual(saves[0].input, { value: FAKE_WEBHOOK }, "Save sends the typed URL");
    assert.equal(editor.Text(), "", "the editor clears on RPC success even though the reload failed");

    // The reload error is real and shown, but it is not a save failure: once
    // a later reload succeeds, no error stays on screen and the configured
    // status appears.
    host.ctx.panel.onFocus(propsIn);
    await settle();
    const reloaded = host.ctx.panel.render(view, propsIn);
    const shown = texts(reloaded).join("\n");
    assert.ok(!shown.includes("list boom"), "no stale reload error stays on screen");
    assert.ok(shown.includes("Configured"), "the masked configured status shows after a clean reload");
});

test("clear posts an empty value and clears the editor", async () => {
    const host = setupHost({ configured: true });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsTab(host);
    const editor = webhookField(panel).editor;
    editor.Insert("leftover text");

    const clear = button(panel, "Clear");
    assert.ok(clear && !clear.disabled, "Clear is enabled when a webhook is configured");
    clear.onPress();
    await settle();

    const clears = rpcCalls(host.calls, "setDiscordWebhook");
    assert.equal(clears.length, 1, "Clear posts setDiscordWebhook exactly once");
    assert.deepEqual(clears[0].input, { value: "" }, "Clear sends the empty value");
    assert.equal(editor.Text(), "", "the editor is cleared after a successful clear");
});

test("send test posts testDiscordWebhook through the stored URL", async () => {
    const host = setupHost({ configured: true });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsTab(host);

    const sendTest = button(panel, "Send test");
    assert.ok(sendTest && !sendTest.disabled, "Send test is enabled when a webhook is configured");
    sendTest.onPress();
    await settle();

    const tests = rpcCalls(host.calls, "testDiscordWebhook");
    assert.equal(tests.length, 1, "Send test posts testDiscordWebhook exactly once");
});