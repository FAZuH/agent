// Run with: node --test plugins-rune/prompt/discord-settings.test.js
// A headless Rune host: it loads init.js with fake @opencode/plugin and
// @opencode/ui modules, so the Settings page renders into a plain tree and
// Save / Clear / Send test press through the real page handlers. Typing is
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
    defer: () => {},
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
    const openedSettings = [];
    const events = {};
    const remote = {
        configured: !!opts.configured,
        settings: {
            openOnNewPrompt: false,
            narrowNoAutoOpen: true,
            discordWebhookEnabled: opts.enabled === undefined ? true : !!opts.enabled,
            autoDismissDays: 7,
            hideOldHours: 24,
        },
        failNextList: false,
        failNextSetSetting: null,
    };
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
                                ...remote.settings,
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
                if (path.includes("/prompt/setSetting")) {
                    if (remote.failNextSetSetting) {
                        const error = remote.failNextSetSetting;
                        remote.failNextSetSetting = null;
                        return { ok: false, error: error };
                    }
                    const key = body.input && body.input.key;
                    if (Object.prototype.hasOwnProperty.call(remote.settings, key)) {
                        remote.settings[key] = body.input.value;
                    }
                    return { ok: true, json: { output: { ok: true } } };
                }
                if (path.includes("/prompt/testDiscordWebhook")) {
                    return { ok: true, json: { output: { ok: true } } };
                }
                return { ok: true, json: { output: {} } };
            },
            RpcAsync: async (_id, method) => ({
                ok: true,
                json: {
                    output:
                        method === "getSettings"
                            ? {
                                  openOnNewPrompt: false,
                                  narrowNoAutoOpen: true,
                                  discordWebhookEnabled: true,
                                  autoDismissDays: 7,
                                  hideOldHours: 24,
                              }
                            : { decks: [] },
                },
            }),
            OnEvent: (name) => ({
                Connect: (handler) => {
                    events[name] = (events[name] || []).concat(handler);
                    return () => {};
                },
            }),
            Connected: { Connect: () => () => {} },
        },
        Sessions: {
            List: () => [session],
            Get: () => session,
            Routed: () => session,
            Changed: { Version: () => 0 },
        },
        Layout: { Focus() {}, OpenPanel() {}, OpenSettings(page) { openedSettings.push(page); } },
        Dialog: { Open() {}, Close() {}, ConfirmAsync: async () => true },
        Tabs: { Open() {} },
        Toast: { Error() {}, Info() {}, Success() {} },
        Composer: { Active: () => false },
        System: { CopyText() {} },
        Theme: { Resolve: () => "#000" },
    };
    const ctx = {
        commands: [],
        GetService: (name) => services[name],
        CreateSignal: () => ({ Fire: () => { changedVersion += 1; }, Version: () => changedVersion }),
        CreateEditor: (initial) => createEditor(initial),
        AddPanel: (spec) => { ctx.panel = spec; },
        AddSlot: () => {},
        AddDialog: (spec) => { ctx.dialog = spec; },
        AddCommand: (spec) => { ctx.commands.push(spec); },
        AddSettingsPage: (spec) => { ctx.settingsPage = spec; },
    };
    const emit = (name, event) => {
        for (const handler of events[name] || []) handler(event);
    };
    return { ctx, session, calls, remote, openedSettings, events, emit };
}

// Render the native Settings page for the routed session; returns the rendered tree as
// `panel` so the assertions below walk the same shape they did for the old tab.
async function openSettingsPage(host) {
    const view = createView();
    const propsIn = { sessionId: host.session.id, directory: host.session.directory };
    let panel = host.ctx.settingsPage.render(view, {});
    await settle();
    panel = host.ctx.settingsPage.render(view, {});
    return { view, propsIn, panel };
}

function webhookField(panel) {
    const node = findNode(panel, (n) => n.kind === "field" && props(n).label === "Discord webhook URL");
    assert.ok(node, "the Discord webhook field exists");
    return props(node);
}

function numericField(panel, label) {
    const node = findNode(panel, (n) => n.kind === "field" && props(n).label === label);
    assert.ok(node, "the " + label + " field exists");
    return props(node);
}

function rpcCalls(calls, method) {
    return calls.filter((call) => call.path.includes("/prompt/" + method));
}

test("settings page renders Notifications with unset status and an empty webhook field", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);

    const { panel } = await openSettingsPage(host);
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
    const { view, propsIn, panel } = await openSettingsPage(host);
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

    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.ok(texts(reloaded).join("\n").includes("Configured"), "the masked configured status shows after the reload");
});

test("a successful save clears the editor even when the post-save reload fails", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, propsIn, panel } = await openSettingsPage(host);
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
    const reloaded = host.ctx.settingsPage.render(view, {});
    const shown = texts(reloaded).join("\n");
    assert.ok(!shown.includes("list boom"), "no stale reload error stays on screen");
    assert.ok(shown.includes("Configured"), "the masked configured status shows after a clean reload");
});

test("clear posts an empty value and clears the editor", async () => {
    const host = setupHost({ configured: true });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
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
    const { panel } = await openSettingsPage(host);

    const sendTest = button(panel, "Send test");
    assert.ok(sendTest && !sendTest.disabled, "Send test is enabled when a webhook is configured");
    sendTest.onPress();
    await settle();

    const tests = rpcCalls(host.calls, "testDiscordWebhook");
    assert.equal(tests.length, 1, "Send test posts testDiscordWebhook exactly once");
});

test("settings page toggles write through setSetting", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    assert.equal(host.ctx.settingsPage.id, "fazuh-prompts", "the page id matches the plugin id");
    assert.deepEqual(
        host.ctx.settingsPage.entries.map((entry) => entry.id),
        [
            "prompts-setting-autoDismissDays",
            "prompts-setting-hideOldHours",
            "prompts-setting-openOnNewPrompt",
            "prompts-setting-narrowNoAutoOpen",
            "prompts-setting-discordWebhookEnabled",
        ],
        "search entries name each settings row id"
    );
    assert.equal(
        host.ctx.settingsPage.entries.some((entry) => entry.id === "prompts-setting-sidebar" || entry.id === "prompts-setting-showPrompts"),
        false,
        "removed dead settings have no search entries"
    );
    const discordEntry = host.ctx.settingsPage.entries.find((entry) => entry.id === "prompts-setting-discordWebhookEnabled");
    assert.equal(discordEntry.title, "Discord notifications", "the search entry names the Discord notifications switch");
    const { panel } = await openSettingsPage(host);

    const toggle = props(findNode(panel, (n) => n.kind === "switch" && props(n).label === "Don't open on narrow windows"));
    assert.ok(toggle.label, "the narrow-window switch renders");
    assert.equal(toggle.checked, true, "the switch starts from the server settings");
    toggle.onChange({ checked: false });
    await settle();

    const writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "the toggle posts setSetting exactly once");
    assert.deepEqual(writes[0].input, { key: "narrowNoAutoOpen", value: false }, "the toggle sends its key and value");
});

test("Discord notifications switch posts setSetting and persists its checked state", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);

    const findSwitch = (tree) =>
        props(findNode(tree, (n) => n.kind === "switch" && props(n).label === "Discord notifications"));
    const toggle = findSwitch(panel);
    assert.ok(toggle.label, "the Discord notifications switch renders");
    assert.equal(toggle.checked, true, "the switch defaults on from the server settings");
    assert.equal(toggle.disabled, false, "the switch is enabled when no webhook is configured");

    toggle.onChange({ checked: false });
    await settle();

    const writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "the toggle posts setSetting exactly once");
    assert.deepEqual(writes[0].input, { key: "discordWebhookEnabled", value: false }, "the toggle sends its key and value");

    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(findSwitch(reloaded).checked, false, "the switch shows the saved off value after reload");
});

test("Discord notifications switch stays enabled when a webhook is configured", async () => {
    const host = setupHost({ configured: true });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);

    const toggle = props(findNode(panel, (n) => n.kind === "switch" && props(n).label === "Discord notifications"));
    assert.ok(toggle.label, "the Discord notifications switch renders with a configured webhook");
    assert.equal(toggle.checked, true, "the switch starts on");
    assert.equal(toggle.disabled, false, "the switch is enabled with a configured webhook");
});

test("saving and clearing the webhook URL preserve the Discord notifications switch", async () => {
    const host = setupHost({ enabled: false });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const findSwitch = (tree) =>
        props(findNode(tree, (n) => n.kind === "switch" && props(n).label === "Discord notifications"));
    assert.equal(findSwitch(panel).checked, false, "the switch starts from the stored off value");

    webhookField(panel).editor.Insert(FAKE_WEBHOOK);
    button(panel, "Save").onPress();
    await settle();
    assert.equal(findSwitch(host.ctx.settingsPage.render(view, {})).checked, false, "saving the URL keeps the switch off");

    button(host.ctx.settingsPage.render(view, {}), "Clear").onPress();
    await settle();
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(findSwitch(reloaded).checked, false, "clearing the URL keeps the switch off");
});

test("settings page shows numeric retention fields with their stored values and no dead switches", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);

    const days = numericField(panel, "Auto-dismiss days");
    const hours = numericField(panel, "Hide old hours");
    assert.equal(days.editor.Text(), "7", "autoDismissDays starts from the server setting");
    assert.equal(hours.editor.Text(), "24", "hideOldHours starts from the server setting");
    assert.equal(findNode(panel, (n) => n.kind === "switch" && props(n).label === "Sidebar"), null);
    assert.equal(findNode(panel, (n) => n.kind === "switch" && props(n).label === "Prompts"), null);
});

test("numeric retention fields save through setSetting and reload their values", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);

    numericField(panel, "Auto-dismiss days").editor.SetText("3");
    numericField(panel, "Hide old hours").editor.SetText("12");
    button(panel, "Save retention").onPress();
    await settle();

    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(writes.map((call) => call.input), [
        { key: "autoDismissDays", value: 3 },
        { key: "hideOldHours", value: 12 },
    ]);
    assert.equal(host.remote.settings.autoDismissDays, 3);
    assert.equal(host.remote.settings.hideOldHours, 12);

    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(numericField(reloaded, "Auto-dismiss days").editor.Text(), "3");
    assert.equal(numericField(reloaded, "Hide old hours").editor.Text(), "12");
});

test("invalid retention numbers stay local with an error and are not saved", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);

    const days = numericField(panel, "Auto-dismiss days");
    days.editor.SetText("-2");
    numericField(panel, "Hide old hours").editor.SetText("");
    button(panel, "Save retention").onPress();
    await settle();

    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "invalid values post no setSetting");
    const shown = host.ctx.settingsPage.render(view, {});
    assert.ok(texts(shown).join("\n").includes("Auto-dismiss days must be a number greater than or equal to 0."));
    assert.ok(texts(shown).join("\n").includes("Hide old hours must be a number greater than or equal to 0."));
    assert.equal(numericField(shown, "Auto-dismiss days").invalid, true);
    assert.equal(numericField(shown, "Hide old hours").invalid, true);

    numericField(shown, "Auto-dismiss days").editor.SetText("0");
    numericField(shown, "Hide old hours").editor.SetText("6");
    button(shown, "Save retention").onPress();
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(writes.map((call) => call.input), [
        { key: "autoDismissDays", value: 0 },
        { key: "hideOldHours", value: 6 },
    ]);
});

test("the settings command opens the native page", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const command = host.ctx.commands.find((c) => c.id === "settings");
    assert.ok(command, "a settings command is registered");
    command.run();
    assert.deepEqual(host.openedSettings, ["fazuh-prompts"], "the command opens the prompts page");
});

test("the panel no longer has a Settings tab button", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const view = createView();
    const propsIn = { sessionId: host.session.id, directory: host.session.directory, active: true, placement: "side", width: 600, height: 800 };
    host.ctx.panel.onFocus(propsIn);
    await settle();
    const panel = host.ctx.panel.render(view, propsIn);
    assert.equal(button(panel, "Pending").text, "Pending", "the Pending tab remains");
    assert.equal(button(panel, "Settings").text, undefined, "no Settings tab remains");
});
test("a failed retention save shows an error and a successful retry clears it", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);

    numericField(panel, "Auto-dismiss days").editor.SetText("3");
    host.remote.failNextSetSetting = "Could not save settings.";
    button(panel, "Save retention").onPress();
    await settle();

    let shown = host.ctx.settingsPage.render(view, {});
    assert.ok(texts(shown).join("\n").includes("Could not save settings."), "the failed save error is visible");
    assert.equal(host.remote.settings.autoDismissDays, 7, "the failed save did not change the stored setting");

    button(shown, "Save retention").onPress();
    await settle();

    shown = host.ctx.settingsPage.render(view, {});
    assert.ok(!texts(shown).join("\n").includes("Could not save settings."), "the error clears after a successful retry");
    assert.equal(host.remote.settings.autoDismissDays, 3, "the retry saves the value");
    assert.equal(numericField(shown, "Auto-dismiss days").editor.Text(), "3");
});

test("external settings changes refresh clean retention fields but keep an edited one", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);

    host.remote.settings.autoDismissDays = 5;
    host.emit("rpc.prompt.changed", { data: { topic: "settings" } });
    await settle();

    let shown = host.ctx.settingsPage.render(view, {});
    assert.equal(numericField(shown, "Auto-dismiss days").editor.Text(), "5", "a clean field follows an external change");
    assert.equal(numericField(shown, "Hide old hours").editor.Text(), "24");

    numericField(shown, "Auto-dismiss days").editor.SetText("9");
    host.remote.settings.autoDismissDays = 6;
    host.remote.settings.hideOldHours = 12;
    host.emit("rpc.prompt.changed", { data: { topic: "settings" } });
    await settle();

    shown = host.ctx.settingsPage.render(view, {});
    assert.equal(numericField(shown, "Auto-dismiss days").editor.Text(), "9", "an unsaved edit is not clobbered");
    assert.equal(numericField(shown, "Hide old hours").editor.Text(), "12", "another clean field still refreshes");
});
