// Run with: node --test plugins-rune/context-watch/
// A headless Rune host: it loads init.js with fake @opencode/plugin and
// @opencode/ui modules, so the Context Watch Settings page renders into a plain
// tree and Save / Retry / switch handlers drive the real page handlers. Typing is
// simulated on the host editor (text plus Version). The Server stub is stateful
// and records every RPC call; the Models stub serves a mutable model catalog.
// Nothing here touches the running Rune app.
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

function switchNode(tree, label) {
    const node = findNode(tree, (n) => n.kind === "switch" && props(n).label === label);
    assert.ok(node, "the " + label + " switch exists");
    return props(node);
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

function compactSelect(tree) {
    const row = findNode(tree, (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-compactModel");
    assert.ok(row, "the Compact model row exists");
    const node = findNode(row, (n) => n.kind === "select");
    assert.ok(node, "the Compact model row has a select");
    return props(node);
}

function idleByModelBlock(tree) {
    const block = findNode(
        tree,
        (node) => node.kind === "col" && props(node).key === "setting-context-watch-setting-idleCompactByModel"
    );
    assert.ok(block, "the Idle compact by model full-width block exists");
    return block;
}

function idleRows(tree) {
    const row = idleByModelBlock(tree);
    const selects = [];
    const fields = [];
    const removes = [];
    walk(row, (node) => {
        if (node.kind === "select") selects.push(props(node));
        else if (node.kind === "field" && props(node).label === "Minutes") fields.push(props(node));
        else if (node.kind === "button" && props(node).text === "Remove") removes.push(props(node));
    });
    assert.equal(fields.length, selects.length, "each idle model row has a Minutes field");
    assert.equal(removes.length, selects.length, "each idle model row has a Remove button");
    return selects.map((select, index) => ({ select: select, minutes: fields[index], remove: removes[index] }));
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

const DEFAULT_SETTINGS = {
    sidebar: true,
    warnPercent: 0.77,
    warnTokens: 150000,
    windowTokens: null,
    rearmPercent: 5,
    rearmTokens: 5000,
    verbose: false,
    message: "Context {usage} is above {percent} ({tokens}/{window}).",
    compactModel: null,
    idleCompactMinutes: 5,
    idleCompactByModel: {},
};

function setupHost(options) {
    const opts = options || {};
    const session = { id: "ses_1", directory: "/repo", serverId: "local", title: "Main session" };
    const calls = [];
    const signals = [];
    const openedSettings = [];
    const defaultModels = [
        { providerId: "anthropic", modelId: "claude-sonnet", name: "Claude Sonnet", providerName: "Anthropic", free: false, paid: true },
        { providerId: "openai", modelId: "gpt-5-mini", name: "GPT-5 Mini", providerName: "OpenAI", free: false, paid: true },
        { providerId: "openrouter", modelId: "gpt-5-mini", name: "GPT-5 Mini", providerName: "OpenRouter", free: false, paid: true },
        { providerId: "local", modelId: "llama", name: "Llama", providerName: null, free: true, paid: false },
    ];
    const remote = {
        settings: Object.assign({}, DEFAULT_SETTINGS, opts.settings || {}),
        failGetCount: opts.failGetCount !== undefined ? opts.failGetCount : opts.failGet ? 1 : 0,
        failSet: Object.assign({}, opts.failSet || {}),
        holdSet: !!opts.holdSet,
        releaseSet: null,
        models: (opts.models || defaultModels).map((entry) => Object.assign({}, entry)),
        modelInfo: Object.assign({}, opts.modelInfo || {}),
        modelChangedCallbacks: [],
    };
    remote.fireModelsChanged = () => {
        for (const callback of remote.modelChangedCallbacks) callback();
    };
    const services = {
        Server: {
            EncodeUri: (value) => encodeURIComponent(value),
            RequestAsync: async (method, path, body) => {
                calls.push({ method, path, input: body && body.input });
                if (path.includes("/context-watch/getSettings")) {
                    if (remote.failGetCount > 0) {
                        remote.failGetCount -= 1;
                        return { ok: false, error: "load boom" };
                    }
                    return { ok: true, json: { output: Object.assign({}, remote.settings) } };
                }
                if (path.includes("/context-watch/setSetting")) {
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
        Models: {
            List: () => remote.models,
            Get: (providerID, modelID) =>
                remote.modelInfo[providerID + "/" + modelID] || { providerName: null, modelName: null },
            Changed: {
                Connect: (callback) => {
                    remote.modelChangedCallbacks.push(callback);
                    return { Disconnected: () => {} };
                },
            },
        },
        Layout: { Focus() {}, OpenPanel() {}, OpenSettings(page) { openedSettings.push(page); } },
    };
    const ctx = {
        commands: [],
        GetService: (name) => services[name],
        CreateSignal: () => {
            let version = 0;
            const signal = { Fire: () => { version += 1; }, Version: () => version };
            signals.push(signal);
            return signal;
        },
        CreateEditor: (initial) => createEditor(initial),
        AddCommand: (spec) => { ctx.commands.push(spec); },
        AddSettingsPage: (spec) => { ctx.settingsPage = spec; },
    };
    return { ctx, session, calls, remote, openedSettings, signals };
}

async function openSettingsPage(host) {
    const view = createView();
    host.ctx.settingsPage.render(view, {});
    await settle();
    const panel = host.ctx.settingsPage.render(view, {});
    return { view, panel };
}

function rpcCalls(calls, method) {
    return calls.filter((call) => call.path.includes("/context-watch/" + method));
}

test("registers the settings page, search entries, and command", () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const page = host.ctx.settingsPage;
    assert.equal(page.id, "fazuh-context-watch", "the page id matches the plugin id");
    assert.equal(page.title, "Context Watch");
    assert.equal(page.icon, "status");
    assert.deepEqual(
        page.entries.map((entry) => entry.id),
        [
            "context-watch-setting-sidebar",
            "context-watch-setting-verbose",
            "context-watch-setting-compactModel",
            "context-watch-setting-idleCompactMinutes",
            "context-watch-setting-idleCompactByModel",
            "context-watch-setting-warnPercent",
            "context-watch-setting-warnTokens",
            "context-watch-setting-windowTokens",
            "context-watch-setting-rearmPercent",
            "context-watch-setting-rearmTokens",
            "context-watch-setting-message",
        ],
        "search entries name every settings row id"
    );
    const command = host.ctx.commands.find((c) => c.id === "settings");
    assert.ok(command, "a settings command is registered");
    assert.equal(command.title, "Context Watch settings");
    assert.equal(command.group, "View");
});

test("the settings command opens the native page", () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const command = host.ctx.commands.find((c) => c.id === "settings");
    command.run();
    assert.deepEqual(host.openedSettings, ["fazuh-context-watch"], "the command opens the context watch page");
});

test("loads getSettings values and shows them in switches and fields", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const calls = rpcCalls(host.calls, "getSettings");
    assert.equal(calls.length, 1, "getSettings is called once");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].path, "/api/rpc/context-watch/getSettings?location%5Bdirectory%5D=%2Frepo");
    assert.deepEqual(calls[0].input, {});
    assert.deepEqual(
        rowIds(panel),
        host.ctx.settingsPage.entries
            .map((entry) => entry.id)
            .filter((id) => id !== "context-watch-setting-message" && id !== "context-watch-setting-idleCompactByModel"),
        "rendered settingsRow ids match the search entries except the full-width Message and Idle compact by model blocks"
    );
    const messageBlock = findNode(
        panel,
        (node) => node.kind === "col" && props(node).key === "setting-context-watch-setting-message"
    );
    assert.ok(messageBlock, "the Message full-width block carries the setting-context-watch-setting-message search key");
    assert.equal(switchNode(panel, "Sidebar").checked, true);
    assert.equal(switchNode(panel, "Verbose logging").checked, false);
    assert.equal(compactSelect(panel).value, "", "compactModel defaults to no override");
    assert.equal(fieldNode(panel, "Idle compact minutes").editor.Text(), "5");
    assert.equal(idleRows(panel).length, 0, "idle compact by model starts with no rows");
    assert.equal(fieldNode(panel, "Warn percent").editor.Text(), "0.77");
    assert.equal(fieldNode(panel, "Warn tokens").editor.Text(), "150000");
    assert.equal(fieldNode(panel, "Window tokens").editor.Text(), "");
    assert.equal(fieldNode(panel, "Rearm percent").editor.Text(), "5");
    assert.equal(fieldNode(panel, "Rearm tokens").editor.Text(), "5000");
    assert.equal(fieldNode(panel, "Message").editor.Text(), DEFAULT_SETTINGS.message);
    assert.equal(fieldNode(panel, "Message").multiline, true, "the message field is multiline");
    const placeholder = fieldNode(panel, "Message").placeholder;
    for (const token of ["{usage}", "{percent}", "{tokens}", "{window}"]) {
        assert.ok(placeholder.includes(token), "the message placeholder mentions " + token);
    }
});

test("the Message editor sits in a full-width block outside any settingsRow slot", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const message = fieldNode(panel, "Message");
    assert.equal(message.w, "full", "the Message field carries w: full in the rendered tree");
    assert.equal(message.multiline, true, "the Message field stays multiline");
    assert.equal(message.minH, 96, "the Message field keeps minH: 96");
    assert.equal(message.minW, 0, "the Message field carries minW: 0 in the rendered tree");

    const settingsRows = [];
    walk(panel, (node) => {
        if (node.kind === "settingsRow") settingsRows.push(node);
    });
    for (const row of settingsRows) {
        const inside = findNode(row, (node) => node.kind === "field" && props(node).label === "Message");
        assert.ok(!inside, "no settingsRow slot contains the Message field (row " + props(row).id + ")");
    }
    assert.ok(
        !findNode(panel, (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-message"),
        "there is no Message settingsRow"
    );

    const list = findNode(panel, (node) => node.kind === "settingsList" && props(node).title === "Message");
    assert.ok(list, "the Message settingsList exists");
    const block = findNode(
        list,
        (node) => node.kind === "col" && props(node).key === "setting-context-watch-setting-message"
    );
    assert.ok(block, "the Message block lives inside the Message settingsList");
    assert.equal(props(block).w, "full", "the Message block is full width");
    assert.ok(
        findNode(block, (node) => node.kind === "field" && props(node).label === "Message"),
        "the Message block contains the editor"
    );
    const blockTexts = texts(block);
    assert.ok(blockTexts.includes("Message"), "the Message block shows its title as text");
    assert.ok(
        blockTexts.includes("Template for the warning injected into the session."),
        "the Message block shows the description as full-width text"
    );

    fieldNode(panel, "Message").editor.SetText("   ");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    const withError = host.ctx.settingsPage.render(view, {});
    const errorBlock = findNode(
        withError,
        (node) => node.kind === "col" && props(node).key === "setting-context-watch-setting-message"
    );
    assert.ok(errorBlock, "the Message block exists in the error state");
    assert.equal(props(errorBlock).w, "full", "the Message block stays full width in the error state");
    assert.ok(
        texts(errorBlock).includes("Message must be a non-empty string."),
        "the validation error renders inside the Message block"
    );
    assert.equal(fieldNode(withError, "Message").invalid, true, "the Message field is invalid in the error state");
});

test("the idle compact by model block sits in a full-width block outside any settingsRow slot", async () => {
    const host = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const settingsRows = [];
    walk(panel, (node) => {
        if (node.kind === "settingsRow") settingsRows.push(node);
    });
    for (const row of settingsRows) {
        const inside = findNode(
            row,
            (node) => node.kind === "col" && props(node).key === "setting-context-watch-setting-idleCompactByModel"
        );
        assert.ok(!inside, "no settingsRow slot contains the idle model block (row " + props(row).id + ")");
    }
    assert.ok(
        !findNode(panel, (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-idleCompactByModel"),
        "there is no Idle compact by model settingsRow"
    );
    assert.ok(
        host.ctx.settingsPage.entries.some((entry) => entry.id === "context-watch-setting-idleCompactByModel"),
        "the search entry id is unchanged"
    );

    const list = findNode(panel, (node) => node.kind === "settingsList" && props(node).title === "Compaction");
    assert.ok(list, "the Compaction settingsList exists");
    const block = findNode(
        list,
        (node) => node.kind === "col" && props(node).key === "setting-context-watch-setting-idleCompactByModel"
    );
    assert.ok(block, "the idle model block lives inside the Compaction settingsList");
    assert.equal(props(block).w, "full", "the idle model block is full width");
    assert.equal(props(block).gap, 8, "the idle model block uses the Message-style gap");
    assert.equal(props(block).py, 20, "the idle model block uses the Message-style vertical padding");
    const blockTexts = texts(block);
    assert.ok(blockTexts.includes("Idle compact by model"), "the block shows its title as text");
    assert.ok(
        blockTexts.includes(
            "Per-model idle compaction overrides in minutes; 0 disables that model and missing models fall back to Idle compact minutes."
        ),
        "the block shows its description as full-width text"
    );
    assert.ok(
        findNode(block, (node) => node.kind === "button" && props(node).text === "Add"),
        "the block contains the Add button"
    );
    assert.ok(findNode(block, (node) => node.kind === "select"), "the block contains the model select");
});

test("compact model defaults to Same as session model and lists provider-qualified models", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const select = compactSelect(panel);
    assert.equal(select.value, "", "the default selection is no override");
    assert.deepEqual(select.options[0], { value: "", label: "Same as session model" });
    const labels = select.options.map((option) => option.label);
    assert.ok(labels.includes("Anthropic · Claude Sonnet"));
    assert.ok(labels.includes("OpenAI · GPT-5 Mini"));
    assert.ok(labels.includes("OpenRouter · GPT-5 Mini"), "same model names across providers stay distinct");
    assert.ok(labels.includes("local · Llama"), "providers without a name fall back to providerId");
});

test("selecting a compact model writes a structured ref through setSetting", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const select = compactSelect(panel);
    const option = select.options.find((item) => item.label === "OpenAI · GPT-5 Mini");
    assert.ok(option, "the OpenAI model option exists");
    select.onChange({ value: option.value });
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "the select posts setSetting once");
    assert.deepEqual(writes[0].input, {
        key: "compactModel",
        value: { providerID: "openai", id: "gpt-5-mini" },
    });
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(compactSelect(reloaded).value, option.value, "the saved model is selected");
});

test("selecting Same as session model clears compactModel to null", async () => {
    const host = setupHost({ settings: { compactModel: { providerID: "openai", id: "gpt-5-mini" } } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    let select = compactSelect(panel);
    assert.notEqual(select.value, "", "the configured model is selected");
    select.onChange({ value: "" });
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [{ key: "compactModel", value: null }],
        "the default option clears the override"
    );
    select = compactSelect(host.ctx.settingsPage.render(view, {}));
    assert.equal(select.value, "", "the select shows no override after saving");
});

test("a configured compact model missing from the catalog stays as a fallback option", async () => {
    const host = setupHost({
        settings: { compactModel: { providerID: "gone", id: "old-model", variant: "high" } },
        modelInfo: { "gone/old-model": { providerName: "Gone", modelName: "Old Model" } },
    });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const select = compactSelect(panel);
    const fallbacks = select.options.filter((option) => option.label === "Gone · Old Model");
    assert.equal(fallbacks.length, 1, "the configured model is kept as one fallback option");
    assert.equal(select.value, fallbacks[0].value, "the configured model is selected");
});

test("reselecting the configured model preserves its variant while another model drops it", async () => {
    const host = setupHost({ settings: { compactModel: { providerID: "openai", id: "gpt-5-mini", variant: "high" } } });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const select = compactSelect(panel);
    select.onChange({ value: select.value });
    await settle();
    let writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(writes[0].input, {
        key: "compactModel",
        value: { providerID: "openai", id: "gpt-5-mini", variant: "high" },
    });
    const other = select.options.find((option) => option.label === "Anthropic · Claude Sonnet");
    select.onChange({ value: other.value });
    await settle();
    writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(writes[1].input, {
        key: "compactModel",
        value: { providerID: "anthropic", id: "claude-sonnet" },
    });
});

test("model catalog changes refresh the compact model options", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    assert.ok(!compactSelect(panel).options.some((option) => option.label === "Google · Gemini"));
    host.remote.models.push({
        providerId: "google",
        modelId: "gemini",
        name: "Gemini",
        providerName: "Google",
        free: false,
        paid: true,
    });
    host.remote.fireModelsChanged();
    await settle();
    const refreshed = compactSelect(host.ctx.settingsPage.render(view, {}));
    assert.ok(
        refreshed.options.some((option) => option.label === "Google · Gemini"),
        "new models appear after Models.Changed"
    );
});

test("switches write through setSetting and update state", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const toggle = switchNode(panel, "Sidebar");
    toggle.onChange({ checked: false });
    await settle();
    let writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "the switch posts setSetting once");
    assert.equal(writes[0].method, "POST");
    assert.deepEqual(writes[0].input, { key: "sidebar", value: false });
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(switchNode(reloaded, "Sidebar").checked, false, "the switch shows the saved value");
    switchNode(reloaded, "Verbose logging").onChange({ checked: true });
    await settle();
    writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 2, "the verbose switch posts setSetting once");
    assert.equal(writes[1].method, "POST");
    assert.deepEqual(writes[1].input, { key: "verbose", value: true });
    const afterVerbose = host.ctx.settingsPage.render(view, {});
    assert.equal(switchNode(afterVerbose, "Verbose logging").checked, true, "the verbose switch shows the saved value");
});

test("busy guard blocks overlapping switch and Save writes", async () => {
    const host = setupHost({ holdSet: true });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    switchNode(panel, "Sidebar").onChange({ checked: false });
    await flush();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "the first switch write is in flight");
    const busy = host.ctx.settingsPage.render(view, {});
    assert.equal(switchNode(busy, "Sidebar").disabled, true);
    assert.equal(switchNode(busy, "Verbose logging").disabled, true);
    const busyCompact = compactSelect(busy);
    assert.equal(busyCompact.disabled, true, "the compact model select is disabled while busy");
    assert.equal(button(busy, "Save").disabled, true);
    switchNode(busy, "Verbose logging").onChange({ checked: true });
    const busyOption = busyCompact.options.find((option) => option.label === "OpenAI · GPT-5 Mini");
    busyCompact.onChange({ value: busyOption.value });
    button(busy, "Save").onPress();
    await flush();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "overlapping writes are ignored");
    host.remote.releaseSet();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "only the first write ran");
    assert.equal(host.remote.settings.sidebar, false);
    assert.equal(host.remote.settings.verbose, false);
});

test("Save sends only changed fields sequentially and updates state", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, "Warn percent").editor.SetText("0.8");
    fieldNode(panel, "Message").editor.SetText("Updated {usage} of {window}");
    const save = button(host.ctx.settingsPage.render(view, {}), "Save");
    assert.ok(save && !save.disabled, "Save is enabled once settings load");
    save.onPress();
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [
            { key: "warnPercent", value: 0.8 },
            { key: "message", value: "Updated {usage} of {window}" },
        ],
        "only changed keys are sent, numeric then message"
    );
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(fieldNode(reloaded, "Warn percent").editor.Text(), "0.8");
    button(reloaded, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 2, "a second Save sends nothing after state updated");
});

test("saving unchanged fields sends no RPC", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    button(panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0);
});

test("blank nullable thresholds send null", async () => {
    const host = setupHost({ settings: { windowTokens: 200000 } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, "Warn tokens").editor.SetText("");
    fieldNode(panel, "Window tokens").editor.SetText("");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [
            { key: "warnTokens", value: null },
            { key: "windowTokens", value: null },
        ],
        "blank nullable fields send null"
    );
});

test("invalid numbers and empty messages are rejected client-side", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    let { view, panel } = await openSettingsPage(host);
    fieldNode(panel, "Warn tokens").editor.SetText("abc");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "an invalid number sends no RPC");
    let shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
    assert.ok(shown.includes("Warn tokens must be a positive number."), "the invalid number error shows");

    const host2 = setupHost();
    loadPlugin().setup(host2.ctx);
    ({ view, panel } = await openSettingsPage(host2));
    fieldNode(panel, "Message").editor.SetText("   ");
    button(host2.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host2.calls, "setSetting").length, 0, "an empty message sends no RPC");
    shown = texts(host2.ctx.settingsPage.render(view, {})).join("\n");
    assert.ok(shown.includes("Message must be a non-empty string."), "the empty message error shows");
});

test("blank rearm fields are rejected client-side with no RPC", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, "Rearm percent").editor.SetText("");
    fieldNode(panel, "Warn percent").editor.SetText("0.8");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "validation stops all RPC calls");
    const shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
    assert.ok(shown.includes("Rearm percent must be a positive number."), "the rearm error shows inline");
});

test("a failed setSetting reports the first error and stops", async () => {
    const host = setupHost({ failSet: { warnPercent: "percent boom" } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, "Warn percent").editor.SetText("0.8");
    fieldNode(panel, "Rearm percent").editor.SetText("7");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "the save stops at the first failed key");
    assert.deepEqual(writes[0].input, { key: "warnPercent", value: 0.8 });
    const shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
    assert.ok(shown.includes("percent boom"), "the first error is shown");
});

test("failed load shows an error and Retry reloads", async () => {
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
    assert.equal(fieldNode(panel, "Warn percent").editor.Text(), "0.77");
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
    assert.equal(fieldNode(panel, "Warn percent").editor.Text(), "0.77");
});

test("no routed session disables the controls and explains why", async () => {
    const host = setupHost({ noSession: true });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.settingsPage.render(view, {});
    await settle();
    const panel = host.ctx.settingsPage.render(view, {});
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Open a session to change Context Watch settings."), "the no-session hint shows");
    assert.equal(switchNode(panel, "Sidebar").disabled, true);
    assert.equal(switchNode(panel, "Verbose logging").disabled, true);
    assert.equal(compactSelect(panel).disabled, true, "the compact model select is disabled without a session");
    assert.equal(fieldNode(panel, "Idle compact minutes").disabled, true);
    assert.equal(button(idleByModelBlock(panel), "Add").disabled, true, "the idle model Add button is disabled without a session");
    assert.equal(fieldNode(panel, "Warn percent").disabled, true);
    assert.equal(fieldNode(panel, "Message").disabled, true);
    assert.equal(button(panel, "Save").disabled, true);
    assert.equal(rpcCalls(host.calls, "getSettings").length, 0, "no session sends no getSettings");
});

test("idle compact minutes saves 0 through setSetting", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const field = fieldNode(panel, "Idle compact minutes");
    assert.equal(field.placeholder, "5");
    field.editor.SetText("0");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [{ key: "idleCompactMinutes", value: 0 }],
        "0 is accepted and saved as a number"
    );
    assert.equal(fieldNode(host.ctx.settingsPage.render(view, {}), "Idle compact minutes").editor.Text(), "0");
});

test("blank and negative idle compact minutes are rejected client-side", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, "Idle compact minutes").editor.SetText("-1");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "a negative value sends no RPC");
    let shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
    assert.ok(
        shown.includes("Idle compact minutes must be a number greater than or equal to 0."),
        "the non-negative error shows"
    );
    assert.equal(fieldNode(host.ctx.settingsPage.render(view, {}), "Idle compact minutes").invalid, true);

    fieldNode(host.ctx.settingsPage.render(view, {}), "Idle compact minutes").editor.SetText("");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "a blank value sends no RPC");
    shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
    assert.ok(shown.includes("Idle compact minutes must be a number greater than or equal to 0."), "the blank error shows");
});

test("existing idleCompactByModel map loads into rows with catalog and fallback options", async () => {
    const host = setupHost({
        settings: {
            idleCompactByModel: {
                "openai/gpt-5-mini": 10,
                "gone/old-model": 0,
            },
        },
        modelInfo: { "gone/old-model": { providerName: "Gone", modelName: "Old Model" } },
    });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const rows = idleRows(panel);
    assert.equal(rows.length, 2, "one row per stored map entry");
    assert.deepEqual(rows[0].select.options[0], { value: "", label: "Choose model" });
    const catalogOption = rows[0].select.options.find((option) => option.value === "openai/gpt-5-mini");
    assert.ok(catalogOption, "catalog options use providerID/id values");
    assert.equal(catalogOption.label, "OpenAI · GPT-5 Mini");
    assert.equal(rows[0].select.value, "openai/gpt-5-mini");
    assert.equal(rows[0].minutes.editor.Text(), "10");
    assert.equal(rows[0].minutes.placeholder, "5");
    assert.equal(rows[1].select.value, "gone/old-model");
    const fallback = rows[1].select.options.filter((option) => option.value === "gone/old-model");
    assert.equal(fallback.length, 1, "a stored key missing from the catalog stays one fallback option");
    assert.equal(fallback[0].label, "Gone · Old Model");
    assert.equal(rows[1].minutes.editor.Text(), "0");
    assert.ok(
        !rows[0].select.options.some((option) => option.value === "gone/old-model"),
        "the fallback option only appears on the row that uses it"
    );
});

test("idle compact by model add, select, edit, remove, and Save sends the whole map", async () => {
    const host = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { view } = await openSettingsPage(host);
    const changed = host.signals[0];
    let panel = host.ctx.settingsPage.render(view, {});
    assert.equal(idleRows(panel).length, 1);

    let before = changed.Version();
    button(idleByModelBlock(panel), "Add").onPress();
    assert.ok(changed.Version() > before, "Add fires the changed signal");
    panel = host.ctx.settingsPage.render(view, {});
    let rows = idleRows(panel);
    assert.equal(rows.length, 2, "Add appends an empty row");
    assert.equal(rows[1].select.value, "");
    assert.equal(rows[1].minutes.editor.Text(), "");

    const target = rows[1].select.options.find((option) => option.value === "anthropic/claude-sonnet");
    assert.ok(target, "new rows list catalog models");
    before = changed.Version();
    rows[1].select.onChange({ value: target.value });
    assert.ok(changed.Version() > before, "selecting a model fires the changed signal");
    rows[1].minutes.editor.SetText("15");
    panel = host.ctx.settingsPage.render(view, {});
    rows = idleRows(panel);
    assert.equal(rows[1].select.value, "anthropic/claude-sonnet");
    assert.equal(rows[1].minutes.editor.Text(), "15");

    before = changed.Version();
    rows[0].remove.onPress();
    assert.ok(changed.Version() > before, "Remove fires the changed signal");
    panel = host.ctx.settingsPage.render(view, {});
    rows = idleRows(panel);
    assert.equal(rows.length, 1, "Remove drops the row");
    assert.equal(rows[0].select.value, "anthropic/claude-sonnet");

    button(panel, "Save").onPress();
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [{ key: "idleCompactByModel", value: { "anthropic/claude-sonnet": 15 } }],
        "Save posts the whole map as one setSetting call"
    );
    assert.equal(host.remote.settings.idleCompactByModel["anthropic/claude-sonnet"], 15);
});

test("idle compact by model validation blocks Save with field and section errors", async () => {
    const blankHost = setupHost();
    loadPlugin().setup(blankHost.ctx);
    let opened = await openSettingsPage(blankHost);
    button(idleByModelBlock(opened.panel), "Add").onPress();
    let panel = blankHost.ctx.settingsPage.render(opened.view, {});
    idleRows(panel)[0].minutes.editor.SetText("7");
    button(panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(blankHost.calls, "setSetting").length, 0, "an empty model blocks save");
    panel = blankHost.ctx.settingsPage.render(opened.view, {});
    assert.ok(texts(panel).join("\n").includes("Choose a model."), "the empty model error shows");

    const duplicateHost = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(duplicateHost.ctx);
    opened = await openSettingsPage(duplicateHost);
    button(idleByModelBlock(opened.panel), "Add").onPress();
    panel = duplicateHost.ctx.settingsPage.render(opened.view, {});
    idleRows(panel)[1].select.onChange({ value: "openai/gpt-5-mini" });
    idleRows(panel)[1].minutes.editor.SetText("12");
    button(panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(duplicateHost.calls, "setSetting").length, 0, "a duplicate model blocks save");
    panel = duplicateHost.ctx.settingsPage.render(opened.view, {});
    const duplicateText = "Duplicate model: openai/gpt-5-mini.";
    const duplicateErrors = texts(panel).filter((text) => text === duplicateText);
    assert.equal(duplicateErrors.length, 1, "the duplicate model error renders once");
    idleRows(panel)[1].remove.onPress();
    panel = duplicateHost.ctx.settingsPage.render(opened.view, {});
    assert.equal(idleRows(panel).length, 1, "the duplicate row is removed");
    assert.ok(
        !texts(panel).some((text) => text === duplicateText),
        "removing the duplicate row clears the stale duplicate error"
    );

    const minutesHost = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(minutesHost.ctx);
    opened = await openSettingsPage(minutesHost);
    panel = minutesHost.ctx.settingsPage.render(opened.view, {});
    let rows = idleRows(panel);
    rows[0].minutes.editor.SetText("-1");
    button(panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(minutesHost.calls, "setSetting").length, 0, "negative row minutes block save");
    panel = minutesHost.ctx.settingsPage.render(opened.view, {});
    rows = idleRows(panel);
    assert.equal(rows[0].minutes.invalid, true);
    assert.ok(
        texts(panel).join("\n").includes("Minutes must be a number greater than or equal to 0."),
        "the row minutes error shows"
    );
    rows[0].minutes.editor.SetText("");
    button(panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(minutesHost.calls, "setSetting").length, 0, "blank row minutes block save");
    panel = minutesHost.ctx.settingsPage.render(opened.view, {});
    assert.equal(idleRows(panel)[0].minutes.invalid, true);
});

test("idle row drafts and edits survive re-renders without recreating editors", async () => {
    const host = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { view } = await openSettingsPage(host);
    let panel = host.ctx.settingsPage.render(view, {});
    let rows = idleRows(panel);
    const editor = rows[0].minutes.editor;
    rows[0].minutes.editor.SetText("22");
    rows[0].select.onChange({ value: "anthropic/claude-sonnet" });
    host.remote.fireModelsChanged();
    await settle();
    panel = host.ctx.settingsPage.render(view, {});
    rows = idleRows(panel);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].select.value, "anthropic/claude-sonnet");
    assert.equal(rows[0].minutes.editor.Text(), "22");
    assert.equal(rows[0].minutes.editor, editor, "the row editor instance is preserved across re-renders");
});

test("Save sends only changed idle keys and skips an unchanged map", async () => {
    const host = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { view } = await openSettingsPage(host);
    let panel = host.ctx.settingsPage.render(view, {});
    fieldNode(panel, "Idle compact minutes").editor.SetText("0");
    button(idleByModelBlock(panel), "Add").onPress();
    panel = host.ctx.settingsPage.render(view, {});
    idleRows(panel)[1].select.onChange({ value: "anthropic/claude-sonnet" });
    idleRows(panel)[1].minutes.editor.SetText("7");
    button(panel, "Save").onPress();
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [
            { key: "idleCompactMinutes", value: 0 },
            { key: "idleCompactByModel", value: { "openai/gpt-5-mini": 10, "anthropic/claude-sonnet": 7 } },
        ],
        "only the changed idle keys are sent"
    );

    const unchangedHost = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(unchangedHost.ctx);
    const unchanged = await openSettingsPage(unchangedHost);
    button(unchanged.panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(unchangedHost.calls, "setSetting").length, 0, "an unchanged map sends no RPC");
});

test("busy guard blocks idle row edits and writes", async () => {
    const host = setupHost({ holdSet: true, settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const changed = host.signals[0];
    idleRows(panel)[0].minutes.editor.SetText("20");
    button(panel, "Save").onPress();
    await flush();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "the save is in flight");
    const busy = host.ctx.settingsPage.render(view, {});
    const busyRows = idleRows(busy);
    assert.equal(busyRows[0].select.disabled, true);
    assert.equal(busyRows[0].minutes.disabled, true);
    assert.equal(busyRows[0].remove.disabled, true);
    assert.equal(button(idleByModelBlock(busy), "Add").disabled, true);
    assert.equal(button(busy, "Save").disabled, true);
    const before = changed.Version();
    busyRows[0].select.onChange({ value: "anthropic/claude-sonnet" });
    busyRows[0].remove.onPress();
    button(idleByModelBlock(busy), "Add").onPress();
    await flush();
    assert.equal(changed.Version(), before, "busy row handlers are ignored");
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "busy row handlers do not write");
    host.remote.releaseSet();
    await settle();
    assert.equal(host.remote.settings.idleCompactByModel["openai/gpt-5-mini"], 20);
    assert.equal(idleRows(host.ctx.settingsPage.render(view, {})).length, 1);
});

test("positive-only numeric fields still reject 0", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, "Rearm tokens").editor.SetText("0");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "0 is rejected for positive-only fields");
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.ok(
        texts(reloaded).join("\n").includes("Rearm tokens must be a positive number."),
        "the positive number error shows"
    );
    assert.equal(fieldNode(reloaded, "Rearm tokens").invalid, true);
});

test("a retry after a partial save failure sends only the remaining changed key", async () => {
    const host = setupHost({ failSet: { rearmPercent: "rearm boom" } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, "Warn percent").editor.SetText("0.8");
    fieldNode(panel, "Rearm percent").editor.SetText("7");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    let writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [
            { key: "warnPercent", value: 0.8 },
            { key: "rearmPercent", value: 7 },
        ],
        "the first save attempts both changed keys in order"
    );
    assert.equal(host.remote.settings.warnPercent, 0.8, "the first key succeeded");
    assert.equal(host.remote.settings.rearmPercent, 5, "the second key failed and stayed unchanged");
    assert.ok(
        texts(host.ctx.settingsPage.render(view, {})).join("\n").includes("rearm boom"),
        "the failure shows"
    );
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 3, "the retry writes only once");
    assert.deepEqual(writes[2].input, { key: "rearmPercent", value: 7 }, "the retry sends only the failed key");
    assert.equal(host.remote.settings.rearmPercent, 7);
});
