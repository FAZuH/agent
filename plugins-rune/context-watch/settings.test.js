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
    delay: (seconds, run) => {
        run.delaySeconds = seconds;
        delayed.push(run);
    },
};
const delayed = [];

function takeDelay(seconds) {
    const index = delayed.findIndex((run) => run.delaySeconds === seconds);
    assert.ok(index >= 0, "a " + seconds + " second timer is pending");
    return delayed.splice(index, 1)[0];
}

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

// The node's props: a builder takes one object, or a frozen style and then the
// node's own props laid over it. `text` and `icon` take their content first.
function props(node) {
    if (!node) return {};
    const start = node.kind === "text" || node.kind === "icon" ? 1 : 0;
    const objects = node.args
        .slice(start, start + 2)
        .filter((value) => value && typeof value === "object" && !Array.isArray(value) && value.kind === undefined);
    return Object.assign({}, ...objects);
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

function triggerLabel(node) {
    const text = findNode(node, (n) => n.kind === "text");
    return text ? text.args[0] : null;
}

function compactTriggerNode(tree) {
    const row = findNode(tree, (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-compactModel");
    assert.ok(row, "the Compact model row exists");
    const node = findNode(row, (n) => n.kind === "row" && props(n).menuTrigger === true);
    assert.ok(node, "the Compact model row has a menu trigger");
    return node;
}

function compactTrigger(tree) {
    return props(compactTriggerNode(tree));
}

function compactTriggerLabel(tree) {
    return triggerLabel(compactTriggerNode(tree));
}

async function openMenu(host, triggerNode, pick) {
    const before = host.remote.menuCalls.length;
    host.remote.menuPick = pick;
    await props(triggerNode).onPress();
    return host.remote.menuCalls.length > before ? host.remote.menuCalls[host.remote.menuCalls.length - 1] : null;
}

function menuLeaves(items) {
    const leaves = [];
    for (const item of items || []) {
        if (Array.isArray(item.children)) leaves.push(...menuLeaves(item.children));
        else leaves.push(item);
    }
    return leaves;
}

function menuGroup(items, title) {
    return (items || []).find((item) => Array.isArray(item.children) && item.title === title);
}

function idleByModelBlock(tree) {
    const block = findNode(
        tree,
        (node) => node.kind === "col" && props(node).key === "setting-context-watch-setting-idleCompactByModel"
    );
    assert.ok(block, "the Idle Compact by model full-width block exists");
    return block;
}

function idleRows(tree) {
    const row = idleByModelBlock(tree);
    const triggers = [];
    const fields = [];
    const removes = [];
    walk(row, (node) => {
        if (node.kind === "row" && props(node).menuTrigger === true) triggers.push(node);
        else if (node.kind === "field" && props(node).label === "Minutes") fields.push(props(node));
        else if (node.kind === "button" && props(node).text === "Remove") removes.push(props(node));
    });
    assert.equal(fields.length, triggers.length, "each idle model row has a Minutes field");
    assert.equal(removes.length, triggers.length, "each idle model row has a Remove button");
    return triggers.map((node, index) => ({
        trigger: props(node),
        triggerNode: node,
        label: triggerLabel(node),
        minutes: fields[index],
        remove: removes[index],
    }));
}

function idleRowCols(tree) {
    const block = idleByModelBlock(tree);
    const cols = [];
    walk(block, (node) => {
        if (
            node.kind === "col" &&
            typeof props(node).key === "string" &&
            props(node).key.startsWith("context-watch-idle-row-")
        ) {
            cols.push(node);
        }
    });
    return cols;
}

function idleModelCol(rowCol) {
    return findNode(
        rowCol,
        (node) =>
            node.kind === "col" &&
            props(node).grow === 1 &&
            findNode(node, (child) => child.kind === "row" && props(child).menuTrigger === true)
    );
}

function idleMinutesCol(rowCol) {
    return findNode(
        rowCol,
        (node) =>
            node.kind === "col" &&
            props(node).w === 220 &&
            props(node).shrink === false &&
            findNode(node, (child) => child.kind === "field" && props(child).label === "Minutes")
    );
}

function hasDirectText(node, text) {
    return (Array.isArray(node.args[1]) ? node.args[1] : []).some(
        (child) => child && child.kind === "text" && child.args[0] === text
    );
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
    thresholdCompact: true,
    idleCompactMinutes: 5,
    idleCompactMinTokens: 200000,
    idleCompactSubagents: false,
    idleCompactByModel: {},
    compactSubagents: false,
};

function pathDirectory(path) {
    const match = /location%5Bdirectory%5D=([^&]*)/.exec(path);
    return match ? decodeURIComponent(match[1]) : "";
}

function setupHost(options) {
    const opts = options || {};
    const session = { id: "ses_1", directory: "/repo", serverId: "local", title: "Main session" };
    const calls = [];
    const signals = [];
    const openedSettings = [];
    const snapshotMap = {};
    if (Array.isArray(opts.snapshots)) {
        snapshotMap["/repo"] = opts.snapshots;
    } else if (opts.snapshots && typeof opts.snapshots === "object") {
        for (const key of Object.keys(opts.snapshots)) snapshotMap[key] = opts.snapshots[key];
    }
    const defaultModels = [
        { providerId: "anthropic", modelId: "claude-sonnet", name: "Claude Sonnet", providerName: "Anthropic", free: false, paid: true },
        { providerId: "openai", modelId: "gpt-5-mini", name: "GPT-5 Mini", providerName: "OpenAI", free: false, paid: true },
        { providerId: "openrouter", modelId: "gpt-5-mini", name: "GPT-5 Mini", providerName: "OpenRouter", free: false, paid: true },
        { providerId: "local", modelId: "llama", name: "Llama", providerName: null, free: true, paid: false },
    ];
    const remote = {
        events: {},
        idle: opts.idle || { armed: false, minTokens: 200000 },
        idleError: opts.idleError || null,
        settings: Object.assign({}, DEFAULT_SETTINGS, opts.settings || {}),
        failGetCount: opts.failGetCount !== undefined ? opts.failGetCount : opts.failGet ? 1 : 0,
        failSet: Object.assign({}, opts.failSet || {}),
        holdSet: !!opts.holdSet,
        releaseSet: null,
        models: (opts.models || defaultModels).map((entry) => Object.assign({}, entry)),
        modelInfo: Object.assign({}, opts.modelInfo || {}),
        modelChangedCallbacks: [],
        menuCalls: [],
        menuPick: opts.menuPick,
        menuReject: opts.menuReject || null,
        snapshots: snapshotMap,
        snapshotErrors: Object.assign({}, opts.snapshotErrors || {}),
        snapshotHook: opts.snapshotHook || null,
        loadedLocations: opts.loadedLocations !== undefined ? opts.loadedLocations : null,
        debugLocationFails: !!opts.debugLocationFails,
        sessionListOptions: [],
        tabCalls: [],
        tabResult: opts.tabResult !== undefined ? opts.tabResult : "tab_1",
        overrides: opts.overrides ? JSON.parse(JSON.stringify(opts.overrides)) : {},
        subagentOwners: Object.assign({}, opts.subagentOwners || {}),
        failSessionSettings: Object.assign({}, opts.failSessionSettings || {}),
        failSessionOverride: Object.assign({}, opts.failSessionOverride || {}),
        holdSessionOverride: !!opts.holdSessionOverride,
        releaseSessionOverride: null,
        holdSessionSettings: !!opts.holdSessionSettings,
        releaseSessionSettings: null,
    };
    remote.fireModelsChanged = () => {
        for (const callback of remote.modelChangedCallbacks) callback();
    };
    const snapshotSession = (sessionID) => {
        for (const directory of Object.keys(remote.snapshots)) {
            for (const entry of remote.snapshots[directory] || []) {
                if (entry && entry.sessionID === sessionID) return entry;
            }
        }
        return null;
    };
    const ownerFor = (sessionID) => {
        const owner = remote.subagentOwners[sessionID];
        if (owner) {
            return {
                ownerSessionID: owner.ownerSessionID || sessionID,
                ownerTitle: owner.ownerTitle || "",
                isSubagent: true,
            };
        }
        return { ownerSessionID: sessionID, ownerTitle: "", isSubagent: false };
    };
    const globalFor = (sessionID) => {
        const global = Object.assign({}, remote.settings);
        const entry = snapshotSession(sessionID);
        const model = entry && entry.model;
        const byModel = remote.settings.idleCompactByModel || {};
        if (model && typeof model.providerID === "string" && typeof model.id === "string") {
            const key = model.providerID + "/" + model.id;
            if (Object.prototype.hasOwnProperty.call(byModel, key)) global.idleCompactMinutes = byModel[key];
        }
        return global;
    };
    const sessionSettingsOutput = (sessionID) => {
        const owner = ownerFor(sessionID);
        const overrides = Object.assign({}, remote.overrides[owner.ownerSessionID] || {});
        const global = globalFor(sessionID);
        const effective = Object.assign({}, global, overrides);
        if (Object.prototype.hasOwnProperty.call(overrides, "idleCompactMinutes")) {
            effective.idleCompactByModel = {};
        }
        const output = {
            ok: true,
            sessionID,
            ownerSessionID: owner.ownerSessionID,
            isSubagent: owner.isSubagent,
            overrides,
            overrideCount: Object.keys(overrides).length,
            global,
            effective,
        };
        if (owner.ownerTitle) output.ownerTitle = owner.ownerTitle;
        return output;
    };
    const services = {
        Server: {
            EncodeUri: (value) => encodeURIComponent(value),
            RequestAsync: async (method, path, body) => {
                calls.push({ method, path, input: body && body.input });
                if (path.includes("/api/debug/location")) {
                    if (remote.debugLocationFails) return { ok: false, error: "location boom" };
                    const dirs = [];
                    const add = (directory) => {
                        if (typeof directory !== "string" || directory.length === 0) return;
                        if (!dirs.includes(directory)) dirs.push(directory);
                    };
                    if (remote.loadedLocations !== null) {
                        for (const directory of remote.loadedLocations) add(directory);
                    } else {
                        add(session.directory);
                        for (const directory of Object.keys(remote.snapshots)) add(directory);
                    }
                    return { ok: true, json: dirs.map((directory) => ({ directory })) };
                }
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
                if (path.includes("/context-watch/idleStatus")) {
                    if (remote.idleError) return { ok: false, error: remote.idleError };
                    return { ok: true, json: { output: { ok: true, idle: remote.idle } } };
                }
                if (path.includes("/context-watch/getSessionSettings")) {
                    if (remote.holdSessionSettings) {
                        await new Promise((resolve) => {
                            remote.releaseSessionSettings = resolve;
                        });
                    }
                    const input = body && body.input;
                    const sessionID = input && input.sessionID;
                    if (remote.failSessionSettings[sessionID]) {
                        const message = remote.failSessionSettings[sessionID];
                        delete remote.failSessionSettings[sessionID];
                        return { ok: true, json: { output: { ok: false, error: message } } };
                    }
                    return { ok: true, json: { output: sessionSettingsOutput(sessionID) } };
                }
                if (path.includes("/context-watch/setSessionOverride")) {
                    if (remote.holdSessionOverride) {
                        await new Promise((resolve) => {
                            remote.releaseSessionOverride = resolve;
                        });
                    }
                    const input = body && body.input;
                    if (remote.failSessionOverride[input.key]) {
                        const message = remote.failSessionOverride[input.key];
                        delete remote.failSessionOverride[input.key];
                        return { ok: true, json: { output: { ok: false, error: message } } };
                    }
                    remote.overrides[input.sessionID] = Object.assign({}, remote.overrides[input.sessionID] || {}, {
                        [input.key]: input.value,
                    });
                    return { ok: true, json: { output: { ok: true } } };
                }
                if (path.includes("/context-watch/resetSessionOverride")) {
                    const input = body && body.input;
                    const overrides = Object.assign({}, remote.overrides[input.sessionID] || {});
                    delete overrides[input.key];
                    remote.overrides[input.sessionID] = overrides;
                    return { ok: true, json: { output: { ok: true } } };
                }
                if (path.includes("/context-watch/resetSessionAllOverrides")) {
                    const input = body && body.input;
                    remote.overrides[input.sessionID] = {};
                    return { ok: true, json: { output: { ok: true } } };
                }
                if (path.includes("/context-watch/snapshot")) {
                    const directory = pathDirectory(path);
                    if (typeof remote.snapshotHook === "function") {
                        await remote.snapshotHook(directory, remote, calls);
                    }
                    const error = remote.snapshotErrors[directory];
                    if (error) return { ok: false, error: error };
                    const sessions = (remote.snapshots[directory] || []).map((entry) => {
                        if (!entry || typeof entry !== "object" || entry.overrideCount !== undefined) return entry;
                        const count = Object.keys(remote.overrides[entry.sessionID] || {}).length;
                        return Object.assign({}, entry, { overrideCount: count });
                    });
                    return {
                        ok: true,
                        json: { output: { ok: true, generatedAt: Date.now(), sessions: sessions } },
                    };
                }
                return { ok: true, json: { output: {} } };
            },
            OnEvent: (name) => ({
                Connect: (callback) => {
                    remote.events[name] = callback;
                },
            }),
        },
        Sessions: {
            List: (options) => {
                remote.sessionListOptions.push(options);
                if (opts.sessionsListThrows) throw new Error("list boom");
                const list = typeof opts.sessions === "function" ? opts.sessions(options) : opts.sessions || [session];
                return Array.isArray(list) ? list : [];
            },
            Get: () => session,
            Routed: () => (opts.noSession ? null : opts.routedSession !== undefined ? opts.routedSession : session),
            Changed: { Version: () => 0 },
        },
        Models: {
            List: opts.noModelsList
                ? undefined
                : () => {
                      if (opts.modelsListThrows) throw new Error("list boom");
                      return remote.models;
                  },
            Get: opts.noModelsGet
                ? undefined
                : (providerID, modelID) =>
                      remote.modelInfo[providerID + "/" + modelID] || { providerName: null, modelName: null },
            Changed: {
                Connect: (callback) => {
                    remote.modelChangedCallbacks.push(callback);
                    return { Disconnected: () => {} };
                },
            },
        },
        Menu: opts.noMenu
            ? undefined
            : {
                  OpenAsync: async (spec) => {
                      remote.menuCalls.push(spec);
                      if (remote.menuReject) throw new Error(remote.menuReject);
                      return remote.menuPick;
                  },
              },
        Layout: { Focus() {}, OpenPanel() {}, OpenSettings(page) { openedSettings.push(page); } },
        Tabs: {
            Open: (spec) => {
                remote.tabCalls.push(spec);
                return remote.tabResult;
            },
        },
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
        AddPanel: (spec) => { ctx.panel = spec; },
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
    assert.equal(page.icon, "outline-eye", "the page uses the Idle Compact outline-eye icon");
    assert.notEqual(page.icon, "status", "the page does not use the generic status icon");
    assert.deepEqual(
        page.entries.map((entry) => entry.id),
        [
            "context-watch-setting-sidebar",
            "context-watch-setting-verbose",
            "context-watch-setting-thresholdCompact",
            "context-watch-setting-idleCompact",
            "context-watch-setting-compactModel",
            "context-watch-setting-idleCompactMinutes",
            "context-watch-setting-idleCompactMinTokens",
            "context-watch-setting-idleCompactSubagents",
            "context-watch-setting-idleCompactByModel",
            "context-watch-setting-warnPercent",
            "context-watch-setting-warnTokens",
            "context-watch-setting-windowTokens",
            "context-watch-setting-rearmPercent",
            "context-watch-setting-rearmTokens",
            "context-watch-setting-compactSubagents",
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
        "rendered settingsRow ids match the search entries except the full-width Message and Idle Compact by model blocks"
    );
    const messageBlock = findNode(
        panel,
        (node) => node.kind === "col" && props(node).key === "setting-context-watch-setting-message"
    );
    assert.ok(messageBlock, "the Message full-width block carries the setting-context-watch-setting-message search key");
    assert.equal(switchNode(panel, "Sidebar").checked, true);
    assert.equal(switchNode(panel, "Verbose logging").checked, false);
    assert.equal(switchNode(panel, "Warn and compact").checked, true);
    assert.equal(switchNode(panel, "Idle Compact").checked, true);
    assert.equal(switchNode(panel, "Compact idle subagents").checked, false);
    assert.equal(switchNode(panel, "Include subagents").checked, false);
    assert.equal(compactTriggerLabel(panel), "Same as session model", "compactModel defaults to no override");
    assert.equal(fieldNode(panel, "Compact after (minutes)").editor.Text(), "5");
    assert.equal(fieldNode(panel, "Minimum context").editor.Text(), "200000");
    assert.equal(idleRows(panel).length, 0, "idle compact by model starts with no rows");
    assert.equal(fieldNode(panel, "Warn percent").editor.Text(), "0.77");
    assert.equal(fieldNode(panel, "Warn tokens").editor.Text(), "150000");
    assert.equal(fieldNode(panel, "Compact at tokens").editor.Text(), "");
    assert.equal(fieldNode(panel, "Rearm percent").editor.Text(), "5");
    assert.equal(fieldNode(panel, "Rearm tokens").editor.Text(), "5000");
    assert.equal(fieldNode(panel, "Message").editor.Text(), DEFAULT_SETTINGS.message);
    assert.equal(fieldNode(panel, "Message").multiline, true, "the message field is multiline");
    const placeholder = fieldNode(panel, "Message").placeholder;
    for (const token of ["{usage}", "{percent}", "{tokens}", "{window}", "{compactAt}"]) {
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
        blockTexts.includes("Warning template"),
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
        "there is no Idle Compact by model settingsRow"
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
    assert.ok(blockTexts.includes("Idle Compact by model"), "the block shows its title as text");
    assert.ok(
        blockTexts.includes("Per-model Idle Compact minutes; 0 disables a model"),
        "the block shows its description as full-width text"
    );
    assert.ok(
        findNode(block, (node) => node.kind === "button" && props(node).text === "Add"),
        "the block contains the Add button"
    );
    assert.ok(
        findNode(block, (node) => node.kind === "row" && props(node).menuTrigger === true),
        "the block contains the model menu trigger"
    );
});

test("compact model defaults to Same as session model and opens a provider-grouped menu", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    assert.equal(compactTriggerLabel(panel), "Same as session model", "the default selection is no override");
    const trigger = compactTrigger(panel);
    assert.equal(trigger.role, "button");
    assert.equal(trigger.menuTrigger, true);
    assert.equal(trigger.h, 24);
    assert.equal(trigger.py, 4);
    assert.equal(trigger.pl, 8);
    assert.equal(trigger.pr, 4);
    assert.equal(trigger.gap, 4);
    assert.equal(trigger.radius, 4);
    assert.equal(trigger.align, "center");
    assert.equal(trigger.hover, "surface-hover");
    assert.equal(trigger.press, "surface-press");
    assert.equal(trigger.hoverTransition, "instant");
    assert.equal(trigger.shrink, true);
    assert.equal(trigger.minW, 0);
    assert.equal(trigger.disabled, false);
    const triggerNode = compactTriggerNode(panel);
    const icon = findNode(triggerNode, (node) => node.kind === "icon");
    assert.equal(icon.args[0], "select-chevron", "the trigger has the chevron icon");

    const spec = await openMenu(host, triggerNode, null);
    assert.equal(spec.anchorKey, "context-watch-compact-model");
    assert.equal(spec.label, "Compact model");
    assert.equal(spec.align, "end");
    assert.equal(spec.minWidth, 240);
    assert.deepEqual(spec.items[0], { id: "", title: "Same as session model", checked: true });
    assert.deepEqual(
        spec.items.slice(1).map((group) => group.title),
        ["OpenAI", "Anthropic", "OpenRouter", "local"],
        "providers follow the built-in popular order then label"
    );
    assert.equal(spec.items[1].id, "prov:openai");
    const openaiLeaves = spec.items[1].children;
    assert.deepEqual(openaiLeaves, [
        { id: JSON.stringify(["openai", "gpt-5-mini"]), title: "GPT-5 Mini", checked: false },
    ]);
    const anthropicLeaf = menuLeaves(spec.items).find(
        (item) => item.id === JSON.stringify(["anthropic", "claude-sonnet"])
    );
    assert.ok(anthropicLeaf, "leaf ids use the existing structured modelValue encoding");
    assert.equal(anthropicLeaf.title, "Claude Sonnet");
    assert.equal(anthropicLeaf.checked, false);
    const localLeaf = menuLeaves(spec.items).find((item) => item.id === JSON.stringify(["local", "llama"]));
    assert.ok(localLeaf, "providers without a name fall back to providerId");
    assert.equal(localLeaf.title, "Llama");
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "cancelling the menu writes nothing");

    await openMenu(host, triggerNode, "");
    await settle();
    assert.equal(
        rpcCalls(host.calls, "setSetting").length,
        0,
        "picking Same as session model when already null writes nothing"
    );
});

test("compact menu sorts models by name within a provider", async () => {
    const host = setupHost({
        models: [
            { providerId: "google", modelId: "gemini", name: "Gemini", providerName: "Google" },
            { providerId: "openai", modelId: "z", name: "Zeta Model", providerName: "OpenAI" },
            { providerId: "openai", modelId: "a", name: "Alpha Model", providerName: "OpenAI" },
            { providerId: "aaa", modelId: "m", name: "Model A", providerName: "Aaa" },
            { providerId: "zzz", modelId: "m", name: "Model Z", providerName: "Zzz" },
        ],
    });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const spec = await openMenu(host, compactTriggerNode(panel), null);
    assert.deepEqual(
        spec.items.slice(1).map((group) => group.title),
        ["OpenAI", "Google", "Aaa", "Zzz"],
        "popular providers come first, then provider label"
    );
    assert.deepEqual(
        spec.items[1].children.map((leaf) => leaf.title),
        ["Alpha Model", "Zeta Model"],
        "models within a provider sort by name"
    );
});

test("selecting a compact model writes a structured ref and updates the trigger label", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const spec = await openMenu(host, compactTriggerNode(panel), null);
    const leaf = menuLeaves(spec.items).find(
        (item) => item.id === JSON.stringify(["openai", "gpt-5-mini"])
    );
    assert.ok(leaf, "the OpenAI model leaf exists");
    await openMenu(host, compactTriggerNode(panel), leaf.id);
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "the menu pick posts setSetting once");
    assert.deepEqual(writes[0].input, {
        key: "compactModel",
        value: { providerID: "openai", id: "gpt-5-mini" },
    });
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(compactTriggerLabel(reloaded), "OpenAI · GPT-5 Mini", "the trigger shows the saved model");
});

test("selecting Same as session model clears compactModel and cancelling does nothing", async () => {
    const host = setupHost({ settings: { compactModel: { providerID: "openai", id: "gpt-5-mini" } } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    assert.equal(compactTriggerLabel(panel), "OpenAI · GPT-5 Mini", "the configured model is shown");

    const beforeCancel = host.remote.menuCalls.length;
    await openMenu(host, compactTriggerNode(panel), null);
    await openMenu(host, compactTriggerNode(panel), undefined);
    await settle();
    assert.equal(host.remote.menuCalls.length, beforeCancel + 2, "both menu opens were recorded");
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "cancelling the menu writes nothing");

    const spec = await openMenu(host, compactTriggerNode(panel), null);
    assert.equal(spec.items[0].checked, false);
    const openai = menuLeaves(spec.items).find((item) => item.id === JSON.stringify(["openai", "gpt-5-mini"]));
    assert.equal(openai.checked, true, "the configured model leaf is checked");

    await openMenu(host, compactTriggerNode(panel), "");
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [{ key: "compactModel", value: null }],
        "the Same as session model item clears the override"
    );
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(compactTriggerLabel(reloaded), "Same as session model", "the trigger shows no override after saving");
});

test("a configured compact model missing from the catalog stays as a fallback leaf", async () => {
    const host = setupHost({
        settings: { compactModel: { providerID: "gone", id: "old-model", variant: "high" } },
        modelInfo: { "gone/old-model": { providerName: "Gone", modelName: "Old Model" } },
    });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    assert.equal(compactTriggerLabel(panel), "Gone · Old Model");
    const spec = await openMenu(host, compactTriggerNode(panel), null);
    const leaves = menuLeaves(spec.items).filter((item) => item.id === JSON.stringify(["gone", "old-model"]));
    assert.equal(leaves.length, 1, "the configured model is kept as one fallback leaf");
    assert.deepEqual(leaves[0], {
        id: JSON.stringify(["gone", "old-model"]),
        title: "Old Model",
        checked: true,
    });
    const group = menuGroup(spec.items, "Gone");
    assert.ok(group, "the fallback leaf is grouped under its provider");
    assert.deepEqual(group.children, leaves);
});

test("re-picking the configured compact model sends no RPC and keeps its variant while another model drops it", async () => {
    const host = setupHost({ settings: { compactModel: { providerID: "openai", id: "gpt-5-mini", variant: "high" } } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const spec = await openMenu(host, compactTriggerNode(panel), null);
    const openai = menuLeaves(spec.items).find((item) => item.id === JSON.stringify(["openai", "gpt-5-mini"]));
    assert.equal(openai.checked, true);
    await openMenu(host, compactTriggerNode(panel), openai.id);
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "re-picking the current model writes nothing");
    assert.deepEqual(
        host.remote.settings.compactModel,
        { providerID: "openai", id: "gpt-5-mini", variant: "high" },
        "the existing variant stays in settings"
    );
    assert.equal(compactTriggerLabel(host.ctx.settingsPage.render(view, {})), "OpenAI · GPT-5 Mini");
    const anthropic = menuLeaves(spec.items).find(
        (item) => item.id === JSON.stringify(["anthropic", "claude-sonnet"])
    );
    await openMenu(host, compactTriggerNode(panel), anthropic.id);
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "a different model writes once");
    assert.deepEqual(
        writes[0].input,
        { key: "compactModel", value: { providerID: "anthropic", id: "claude-sonnet" } },
        "switching models drops the variant"
    );
    assert.equal(host.remote.settings.compactModel.variant, undefined, "the replaced model has no variant");
    assert.equal(
        compactTriggerLabel(host.ctx.settingsPage.render(view, {})),
        "Anthropic · Claude Sonnet",
        "the trigger shows the new model"
    );
});

test("model catalog changes refresh the compact model menu", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const before = await openMenu(host, compactTriggerNode(panel), null);
    assert.ok(!menuGroup(before.items, "Google"), "no Google group before the catalog changes");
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
    const refreshedPanel = host.ctx.settingsPage.render(view, {});
    const refreshed = await openMenu(host, compactTriggerNode(refreshedPanel), null);
    const group = menuGroup(refreshed.items, "Google");
    assert.ok(group, "new models appear after Models.Changed");
    assert.deepEqual(group.children, [
        { id: JSON.stringify(["google", "gemini"]), title: "Gemini", checked: false },
    ]);
});

test("missing Models.List/Get still offers Same as session and fallback models", async () => {
    const host = setupHost({
        noModelsList: true,
        noModelsGet: true,
        settings: {
            compactModel: { providerID: "gone", id: "old-model" },
            idleCompactByModel: { "gone/old-model": 2 },
        },
    });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    assert.equal(compactTriggerLabel(panel), "gone · old-model", "compact trigger falls back to raw ids");
    const compactSpec = await openMenu(host, compactTriggerNode(panel), null);
    assert.equal(compactSpec.items[0].title, "Same as session model");
    assert.deepEqual(compactSpec.items.slice(1), [
        {
            id: "prov:gone",
            title: "gone",
            children: [{ id: JSON.stringify(["gone", "old-model"]), title: "old-model", checked: true }],
        },
    ]);
    const rows = idleRows(panel);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].label, "gone · old-model", "idle trigger falls back to raw ids");
    const idleSpec = await openMenu(host, rows[0].triggerNode, null);
    assert.deepEqual(idleSpec.items, [
        {
            id: "prov:gone",
            title: "gone",
            children: [{ id: "gone/old-model", title: "old-model", checked: true }],
        },
    ]);
});

test("Models.List throwing keeps pickers rendering with Models.Get fallback labels", async () => {
    const host = setupHost({
        modelsListThrows: true,
        settings: {
            compactModel: { providerID: "gone", id: "old-model", variant: "high" },
            idleCompactByModel: { "gone/old-model": 3 },
        },
        modelInfo: { "gone/old-model": { providerName: "Gone", modelName: "Old Model" } },
    });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    assert.equal(compactTriggerLabel(panel), "Gone · Old Model", "compact trigger uses the Models.Get fallback");
    assert.equal(idleRows(panel)[0].label, "Gone · Old Model", "idle trigger uses the Models.Get fallback");
    const compactSpec = await openMenu(host, compactTriggerNode(panel), null);
    assert.equal(compactSpec.items[0].title, "Same as session model");
    assert.deepEqual(compactSpec.items.slice(1), [
        {
            id: "prov:gone",
            title: "Gone",
            children: [{ id: JSON.stringify(["gone", "old-model"]), title: "Old Model", checked: true }],
        },
    ]);
    const idleSpec = await openMenu(host, idleRows(panel)[0].triggerNode, null);
    assert.deepEqual(idleSpec.items, [
        {
            id: "prov:gone",
            title: "Gone",
            children: [{ id: "gone/old-model", title: "Old Model", checked: true }],
        },
    ]);
    assert.equal(
        texts(host.ctx.settingsPage.render(view, {})).join("\n").includes("list boom"),
        false,
        "the catalog list failure does not surface"
    );
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0);
});

test("a missing Menu service disables model pickers and presses do nothing", async () => {
    const host = setupHost({ noMenu: true, settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const compactNode = compactTriggerNode(panel);
    const rows = idleRows(panel);
    assert.equal(props(compactNode).disabled, true, "the compact trigger is disabled without Menu");
    assert.equal(rows[0].trigger.disabled, true, "the idle row trigger is disabled without Menu");
    await props(compactNode).onPress();
    await props(rows[0].triggerNode).onPress();
    await settle();
    const reopened = host.ctx.settingsPage.render(view, {});
    assert.equal(compactTriggerLabel(reopened), "Same as session model");
    assert.equal(idleRows(reopened)[0].label, "OpenAI · GPT-5 Mini");
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "disabled triggers write nothing");
    assert.equal(host.remote.menuCalls.length, 0, "no menu opens");
});

test("a rejected Menu.OpenAsync surfaces a page error and writes nothing", async () => {
    const host = setupHost({ menuReject: "menu boom" });
    loadPlugin().setup(host.ctx);
    const { view } = await openSettingsPage(host);
    let panel = host.ctx.settingsPage.render(view, {});
    assert.equal(texts(panel).join("\n").includes("menu boom"), false, "no menu error before opening");
    await props(compactTriggerNode(panel)).onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "the rejected menu writes nothing");
    panel = host.ctx.settingsPage.render(view, {});
    assert.ok(texts(panel).join("\n").includes("menu boom"), "the menu error shows on the page");
    assert.equal(props(compactTriggerNode(panel)).disabled, false, "the picker stays usable after the error");
    host.remote.menuReject = null;
    host.remote.menuPick = JSON.stringify(["openai", "gpt-5-mini"]);
    await props(compactTriggerNode(panel)).onPress();
    await settle();
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(texts(reloaded).join("\n").includes("menu boom"), false, "a successful pick clears the page error");
    assert.equal(compactTriggerLabel(reloaded), "OpenAI · GPT-5 Mini");
});

test("numeric fields align to the built-in 220 pt column and keep errors inside it", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const numericIds = [
        "context-watch-setting-idleCompactMinutes",
        "context-watch-setting-idleCompactMinTokens",
        "context-watch-setting-warnPercent",
        "context-watch-setting-warnTokens",
        "context-watch-setting-windowTokens",
        "context-watch-setting-rearmPercent",
        "context-watch-setting-rearmTokens",
    ];
    for (const id of numericIds) {
        const row = findNode(panel, (node) => node.kind === "settingsRow" && props(node).id === id);
        assert.ok(row, id + " settingsRow exists");
        const col = findNode(
            row,
            (node) => node.kind === "col" && props(node).w === 220 && props(node).shrink === false && props(node).gap === 4
        );
        assert.ok(col, id + " wraps the field in a 220 pt column");
        const field = findNode(col, (node) => node.kind === "field");
        assert.ok(field, id + " field sits inside the 220 pt column");
        assert.equal(props(field).w, "full", id + " field fills the 220 pt column");
    }
    const compactRow = findNode(
        panel,
        (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-compactModel"
    );
    const compactCol = findNode(
        compactRow,
        (node) => node.kind === "col" && props(node).w === 220 && props(node).shrink === false
    );
    assert.ok(compactCol, "the compact model picker sits in a 220 pt column");
    const compactAlign = findNode(
        compactCol,
        (node) => node.kind === "row" && props(node).w === "full" && props(node).justify === "end"
    );
    assert.ok(compactAlign, "the compact trigger sits in an end-aligned full-width row");
    assert.ok(
        findNode(compactAlign, (node) => node.kind === "row" && props(node).menuTrigger === true),
        "the compact model menu trigger sits inside the 220 pt column"
    );

    fieldNode(panel, "Warn percent").editor.SetText("abc");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    const withError = host.ctx.settingsPage.render(view, {});
    const errorRow = findNode(
        withError,
        (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-warnPercent"
    );
    const errorCol = findNode(
        errorRow,
        (node) => node.kind === "col" && props(node).w === 220 && props(node).shrink === false && props(node).gap === 4
    );
    assert.ok(errorCol, "the field and error still share the 220 pt column");
    const errorField = findNode(errorCol, (node) => node.kind === "field");
    assert.ok(errorField, "the field stays inside the 220 pt column with its error");
    assert.equal(props(errorField).w, "full");
    assert.ok(
        findNode(errorCol, (node) => node.kind === "text" && node.args[0] === "Warn percent must be a positive number."),
        "the validation error renders inside the 220 pt column"
    );
});

test("idle model rows end-align controls and use visible buttons", async () => {
    const host = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const block = idleByModelBlock(panel);
    const rowCol = idleRowCols(panel)[0];
    const wrapRow = findNode(rowCol, (node) => node.kind === "row" && props(node).wrap === true);
    assert.equal(props(wrapRow).w, "full", "the row spans the block");
    assert.equal(props(wrapRow).justify, "end", "row controls align to the right");
    assert.equal(props(wrapRow).align, "center", "row controls sit on one line");

    const removeCol = findNode(
        wrapRow,
        (node) =>
            node.kind === "col" &&
            findNode(node, (child) => child.kind === "button" && props(child).text === "Remove")
    );
    assert.ok(removeCol, "the Remove button has its own column");
    assert.equal(props(removeCol).w, 88, "the Remove column has a fixed width");
    assert.equal(props(removeCol).align, "end", "the Remove button aligns to the right edge");
    assert.equal(props(removeCol).shrink, false);
    const remove = button(block, "Remove");
    assert.equal(remove.variant, "neutral", "Remove uses the visible button variant");
    assert.equal(remove.size, "small");

    const addRow = findNode(
        block,
        (node) =>
            node.kind === "row" &&
            props(node).justify === "end" &&
            findNode(node, (child) => child.kind === "button" && props(child).text === "Add")
    );
    assert.ok(addRow, "Add sits in an end-aligned action row");
    const add = button(block, "Add");
    assert.equal(add.variant, "neutral", "Add uses the visible button variant");
    assert.equal(add.size, "small");
});

test("idle row model columns grow full-width beside 220 pt minutes columns inside a wrapping row", async () => {
    const host = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const block = idleByModelBlock(panel);
    const rowCol = findNode(
        block,
        (node) => node.kind === "col" && typeof props(node).key === "string" && props(node).key.startsWith("context-watch-idle-row-")
    );
    assert.ok(rowCol, "the idle row column exists");
    const wrapRow = findNode(rowCol, (node) => node.kind === "row" && props(node).wrap === true);
    assert.ok(wrapRow, "idle row controls sit in a wrapping row");
    const minutesCol = findNode(
        wrapRow,
        (node) =>
            node.kind === "col" &&
            props(node).w === 220 &&
            props(node).shrink === false &&
            findNode(node, (child) => child.kind === "field" && props(child).label === "Minutes")
    );
    assert.ok(minutesCol, "the Minutes field sits in a 220 pt column");
    assert.equal(props(minutesCol).gap, 4, "the Minutes column keeps the field column gap");
    const minutesField = findNode(minutesCol, (node) => node.kind === "field");
    assert.equal(props(minutesField).w, "full", "the Minutes field fills its 220 pt column");
    const modelCol = findNode(
        wrapRow,
        (node) =>
            node.kind === "col" &&
            props(node).grow === 1 &&
            findNode(node, (child) => child.kind === "row" && props(child).menuTrigger === true)
    );
    assert.ok(modelCol, "the idle model trigger sits in a growing column");
    assert.equal(props(modelCol).gap, 4, "the model column keeps the field column gap");
    assert.equal(props(modelCol).minW, 220, "the model column keeps a 220 pt minimum so it wraps instead of collapsing");
    const modelAlign = findNode(
        modelCol,
        (node) => node.kind === "row" && props(node).w === "full" && props(node).justify === "start"
    );
    assert.ok(modelAlign, "the idle model trigger is start-aligned in its grown column");
    assert.ok(
        findNode(modelAlign, (node) => node.kind === "row" && props(node).menuTrigger === true),
        "the idle model trigger sits inside the start-aligned row"
    );
    const removeCol = findNode(
        wrapRow,
        (node) =>
            node.kind === "col" &&
            findNode(node, (child) => child.kind === "button" && props(child).text === "Remove")
    );
    assert.ok(removeCol, "the Remove button keeps its own column");
    assert.equal(props(removeCol).w, 88, "the Remove column keeps its 88 pt width");
    assert.equal(props(removeCol).shrink, false, "the Remove column stays fixed");
});

test("page and row descriptions are short and have no trailing period", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    assert.equal(host.ctx.settingsPage.description, "Thresholds, sidebar, logging, compaction, and message");
    const expected = {
        "context-watch-setting-sidebar": "Show Context Watch in the sidebar",
        "context-watch-setting-verbose": "Log every context warning",
        "context-watch-setting-thresholdCompact": "Warn at the threshold and allow compact_context",
        "context-watch-setting-compactModel": "Model used for compacting",
        "context-watch-setting-idleCompact": "Compact idle sessions after the timeout",
        "context-watch-setting-idleCompactMinutes": "Minutes, or auto to follow the cache lifetime; 0 disables",
        "context-watch-setting-idleCompactMinTokens": "Minimum context tokens that arm Idle Compact; default 200000",
        "context-watch-setting-idleCompactSubagents": "Allow Idle Compact on subagents",
        "context-watch-setting-warnPercent": "Context window fraction that warns; blank disables",
        "context-watch-setting-warnTokens": "Token count that warns; blank disables",
        "context-watch-setting-windowTokens": "Auto-compaction threshold; blank uses the model context window",
        "context-watch-setting-rearmPercent": "Percentage rise before warning again",
        "context-watch-setting-rearmTokens": "Token rise before warning again",
        "context-watch-setting-compactSubagents": "Allow threshold warnings and compaction on subagents",
    };
    for (const [id, description] of Object.entries(expected)) {
        const row = findNode(panel, (node) => node.kind === "settingsRow" && props(node).id === id);
        assert.ok(row, id + " settingsRow exists");
        assert.equal(props(row).description, description, id + " description matches");
        assert.ok(!description.endsWith("."), id + " description has no trailing period");
    }
    const idleDescription = findNode(
        idleByModelBlock(panel),
        (node) => node.kind === "text" && node.args[0] === "Per-model Idle Compact minutes; 0 disables a model"
    );
    assert.ok(idleDescription, "the Idle Compact by model description matches");
    const idleStyle = idleDescription.args[1] || {};
    assert.equal(idleStyle.size, 13);
    assert.equal(idleStyle.color, "text-muted", "the idle description uses the settingsRow description color");
    const messageBlock = findNode(
        panel,
        (node) => node.kind === "col" && props(node).key === "setting-context-watch-setting-message"
    );
    assert.ok(texts(messageBlock).includes("Warning template"), "the Message description matches");
    assert.ok(!host.ctx.settingsPage.description.endsWith("."), "the page description has no trailing period");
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

test("missing switch keys keep sidebar on, verbose off, and subagents off", async () => {
    const host = setupHost();
    delete host.remote.settings.sidebar;
    delete host.remote.settings.verbose;
    delete host.remote.settings.idleCompactSubagents;
    delete host.remote.settings.compactSubagents;
    delete host.remote.settings.thresholdCompact;
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    assert.equal(switchNode(panel, "Sidebar").checked, true, "missing sidebar defaults on");
    assert.equal(switchNode(panel, "Verbose logging").checked, false, "missing verbose defaults off");
    assert.equal(switchNode(panel, "Warn and compact").checked, true, "missing thresholdCompact defaults on");
    assert.equal(switchNode(panel, "Compact idle subagents").checked, false, "missing idle subagents defaults off");
    assert.equal(switchNode(panel, "Include subagents").checked, false, "missing compact subagents defaults off");
});

test("Compact idle subagents switch defaults off and reflects only server true", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const entries = host.ctx.settingsPage.entries.filter(
        (entry) => entry.id === "context-watch-setting-idleCompactSubagents"
    );
    assert.deepEqual(entries, [{ id: "context-watch-setting-idleCompactSubagents", title: "Compact idle subagents" }]);
    const row = findNode(
        panel,
        (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-idleCompactSubagents"
    );
    assert.ok(row, "the Compact idle subagents settingsRow exists");
    const compactionList = findNode(
        panel,
        (node) => node.kind === "settingsList" && props(node).title === "Compaction"
    );
    assert.ok(compactionList, "the Compaction settingsList exists");
    assert.ok(
        findNode(
            compactionList,
            (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-idleCompactSubagents"
        ),
        "the Compact idle subagents row sits in the Compaction section"
    );
    const sidebarRow = findNode(
        panel,
        (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-sidebar"
    );
    assert.equal(row.args[1].kind, sidebarRow.args[1].kind, "the switch row matches the other switch rows");
    assert.equal(props(row).title, "Compact idle subagents");
    assert.equal(props(row).description, "Allow Idle Compact on subagents");
    assert.equal(props(row).description.endsWith("."), false, "the description has no trailing period");
    const switchProps = switchNode(panel, "Compact idle subagents");
    assert.equal(switchProps.checked, false, "the switch defaults off");
    assert.equal(switchProps.disabled, false);

    const onHost = setupHost({ settings: { idleCompactSubagents: true } });
    loadPlugin().setup(onHost.ctx);
    const onOpened = await openSettingsPage(onHost);
    assert.equal(switchNode(onOpened.panel, "Compact idle subagents").checked, true, "server true checks the switch");

    const missingHost = setupHost();
    delete missingHost.remote.settings.idleCompactSubagents;
    loadPlugin().setup(missingHost.ctx);
    const missingOpened = await openSettingsPage(missingHost);
    assert.equal(
        switchNode(missingOpened.panel, "Compact idle subagents").checked,
        false,
        "a missing key is treated as off"
    );

    const truthyHost = setupHost({ settings: { idleCompactSubagents: "true" } });
    loadPlugin().setup(truthyHost.ctx);
    const truthyOpened = await openSettingsPage(truthyHost);
    assert.equal(
        switchNode(truthyOpened.panel, "Compact idle subagents").checked,
        false,
        "a non-boolean true value is treated as off"
    );
});

test("Compact idle subagents switch writes through setSetting and updates state", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    switchNode(panel, "Compact idle subagents").onChange({ checked: true });
    await settle();
    let writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "the switch posts setSetting once");
    assert.equal(writes[0].method, "POST");
    assert.deepEqual(writes[0].input, { key: "idleCompactSubagents", value: true });
    let reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(switchNode(reloaded, "Compact idle subagents").checked, true, "the switch shows the saved value");
    switchNode(reloaded, "Compact idle subagents").onChange({ checked: false });
    await settle();
    writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 2, "toggling back posts setSetting once");
    assert.deepEqual(writes[1].input, { key: "idleCompactSubagents", value: false });
    reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(switchNode(reloaded, "Compact idle subagents").checked, false);
    assert.equal(host.remote.settings.idleCompactSubagents, false);
});

test("Compact idle subagents switch respects the disabled guard", async () => {
    const noSessionHost = setupHost({ noSession: true });
    loadPlugin().setup(noSessionHost.ctx);
    const noSessionView = createView();
    noSessionHost.ctx.settingsPage.render(noSessionView, {});
    await settle();
    const noSessionPanel = noSessionHost.ctx.settingsPage.render(noSessionView, {});
    const disabledSwitch = switchNode(noSessionPanel, "Compact idle subagents");
    assert.equal(disabledSwitch.disabled, true, "no routed session disables the switch");
    disabledSwitch.onChange({ checked: true });
    await settle();
    assert.equal(rpcCalls(noSessionHost.calls, "setSetting").length, 0, "a disabled switch writes nothing");

    const busyHost = setupHost({ holdSet: true });
    loadPlugin().setup(busyHost.ctx);
    const opened = await openSettingsPage(busyHost);
    switchNode(opened.panel, "Sidebar").onChange({ checked: false });
    await flush();
    const busyPanel = busyHost.ctx.settingsPage.render(opened.view, {});
    const busySwitch = switchNode(busyPanel, "Compact idle subagents");
    assert.equal(busySwitch.disabled, true, "a busy page disables the switch");
    busySwitch.onChange({ checked: true });
    await flush();
    assert.equal(rpcCalls(busyHost.calls, "setSetting").length, 1, "an overlapping switch write is ignored");
    busyHost.remote.releaseSet();
    await settle();
    assert.equal(busyHost.remote.settings.idleCompactSubagents, false, "the ignored write leaves state unchanged");
});

test("Include subagents switch defaults off and reflects only server true", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const entries = host.ctx.settingsPage.entries.filter(
        (entry) => entry.id === "context-watch-setting-compactSubagents"
    );
    assert.deepEqual(entries, [
        { id: "context-watch-setting-compactSubagents", title: "Include subagents" },
    ]);
    const row = findNode(
        panel,
        (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-compactSubagents"
    );
    assert.ok(row, "the Include subagents settingsRow exists");
    const thresholdsList = findNode(
        panel,
        (node) => node.kind === "settingsList" && props(node).title === "As it fills up"
    );
    assert.ok(thresholdsList, "the As it fills up settingsList exists");
    assert.ok(
        findNode(
            thresholdsList,
            (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-compactSubagents"
        ),
        "the Include subagents row sits in the As it fills up section"
    );
    const compactionList = findNode(
        panel,
        (node) => node.kind === "settingsList" && props(node).title === "Compaction"
    );
    assert.ok(compactionList, "the Compaction settingsList exists");
    assert.equal(
        findNode(
            compactionList,
            (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-compactSubagents"
        ),
        null,
        "the Include subagents row is not in the Compaction section"
    );
    assert.ok(
        !findNode(
            thresholdsList,
            (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-idleCompactSubagents"
        ),
        "the idle subagent switch stays in the Compaction section"
    );
    const sidebarRow = findNode(
        panel,
        (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-sidebar"
    );
    assert.equal(row.args[1].kind, sidebarRow.args[1].kind, "the switch row matches the other switch rows");
    assert.equal(props(row).title, "Include subagents");
    assert.equal(props(row).description, "Allow threshold warnings and compaction on subagents");
    assert.equal(props(row).description.endsWith("."), false, "the description has no trailing period");
    const switchProps = switchNode(panel, "Include subagents");
    assert.equal(switchProps.checked, false, "the switch defaults off");
    assert.equal(switchProps.disabled, false);

    const onHost = setupHost({ settings: { compactSubagents: true } });
    loadPlugin().setup(onHost.ctx);
    const onOpened = await openSettingsPage(onHost);
    assert.equal(
        switchNode(onOpened.panel, "Include subagents").checked,
        true,
        "server true checks the switch"
    );

    const missingHost = setupHost();
    delete missingHost.remote.settings.compactSubagents;
    loadPlugin().setup(missingHost.ctx);
    const missingOpened = await openSettingsPage(missingHost);
    assert.equal(
        switchNode(missingOpened.panel, "Include subagents").checked,
        false,
        "a missing key is treated as off"
    );

    const truthyHost = setupHost({ settings: { compactSubagents: "true" } });
    loadPlugin().setup(truthyHost.ctx);
    const truthyOpened = await openSettingsPage(truthyHost);
    assert.equal(
        switchNode(truthyOpened.panel, "Include subagents").checked,
        false,
        "a non-boolean true value is treated as off"
    );
});

test("Include subagents switch writes through setSetting and updates state", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    switchNode(panel, "Include subagents").onChange({ checked: true });
    await settle();
    let writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "the switch posts setSetting once");
    assert.equal(writes[0].method, "POST");
    assert.deepEqual(writes[0].input, { key: "compactSubagents", value: true });
    let reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(
        switchNode(reloaded, "Include subagents").checked,
        true,
        "the switch shows the saved value"
    );
    switchNode(reloaded, "Include subagents").onChange({ checked: false });
    await settle();
    writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 2, "toggling back posts setSetting once");
    assert.deepEqual(writes[1].input, { key: "compactSubagents", value: false });
    reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(switchNode(reloaded, "Include subagents").checked, false);
    assert.equal(host.remote.settings.compactSubagents, false);
});

test("Include subagents switch respects the disabled guard", async () => {
    const noSessionHost = setupHost({ noSession: true });
    loadPlugin().setup(noSessionHost.ctx);
    const noSessionView = createView();
    noSessionHost.ctx.settingsPage.render(noSessionView, {});
    await settle();
    const noSessionPanel = noSessionHost.ctx.settingsPage.render(noSessionView, {});
    const disabledSwitch = switchNode(noSessionPanel, "Include subagents");
    assert.equal(disabledSwitch.disabled, true, "no routed session disables the switch");
    disabledSwitch.onChange({ checked: true });
    await settle();
    assert.equal(rpcCalls(noSessionHost.calls, "setSetting").length, 0, "a disabled switch writes nothing");

    const busyHost = setupHost({ holdSet: true });
    loadPlugin().setup(busyHost.ctx);
    const opened = await openSettingsPage(busyHost);
    switchNode(opened.panel, "Sidebar").onChange({ checked: false });
    await flush();
    const busyPanel = busyHost.ctx.settingsPage.render(opened.view, {});
    const busySwitch = switchNode(busyPanel, "Include subagents");
    assert.equal(busySwitch.disabled, true, "a busy page disables the switch");
    busySwitch.onChange({ checked: true });
    await flush();
    assert.equal(rpcCalls(busyHost.calls, "setSetting").length, 1, "an overlapping switch write is ignored");
    busyHost.remote.releaseSet();
    await settle();
    assert.equal(busyHost.remote.settings.compactSubagents, false, "the ignored write leaves state unchanged");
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
    const busyCompactNode = compactTriggerNode(busy);
    assert.equal(props(busyCompactNode).disabled, true, "the compact model trigger is disabled while busy");
    assert.equal(button(busy, "Save").disabled, true);
    switchNode(busy, "Verbose logging").onChange({ checked: true });
    const menuCallsBefore = host.remote.menuCalls.length;
    host.remote.menuPick = JSON.stringify(["openai", "gpt-5-mini"]);
    await props(busyCompactNode).onPress();
    assert.equal(host.remote.menuCalls.length, menuCallsBefore, "a disabled trigger does not open the menu");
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
    fieldNode(panel, "Compact at tokens").editor.SetText("");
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
    assert.equal(switchNode(panel, "Warn and compact").disabled, true);
    assert.equal(switchNode(panel, "Compact idle subagents").disabled, true);
    assert.equal(switchNode(panel, "Include subagents").disabled, true);
    assert.equal(compactTrigger(panel).disabled, true, "the compact model picker is disabled without a session");
    assert.equal(fieldNode(panel, "Compact after (minutes)").disabled, true);
    assert.equal(fieldNode(panel, "Minimum context").disabled, true);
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
    const field = fieldNode(panel, "Compact after (minutes)");
    assert.equal(field.placeholder, "auto");
    field.editor.SetText("0");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [{ key: "idleCompactMinutes", value: 0 }],
        "0 is accepted and saved as a number"
    );
    assert.equal(fieldNode(host.ctx.settingsPage.render(view, {}), "Compact after (minutes)").editor.Text(), "0");
});

test("idle compact min tokens defaults to 200000 and saves through setSetting", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const entries = host.ctx.settingsPage.entries.filter(
        (entry) => entry.id === "context-watch-setting-idleCompactMinTokens"
    );
    assert.deepEqual(entries, [
        { id: "context-watch-setting-idleCompactMinTokens", title: "Minimum context" },
    ]);
    const compactionList = findNode(
        panel,
        (node) => node.kind === "settingsList" && props(node).title === "Compaction"
    );
    assert.ok(compactionList, "the Compaction settingsList exists");
    assert.deepEqual(
        rowIds(compactionList).slice(0, 5),
        [
            "context-watch-setting-thresholdCompact",
            "context-watch-setting-idleCompact",
            "context-watch-setting-compactModel",
            "context-watch-setting-idleCompactMinutes",
            "context-watch-setting-idleCompactMinTokens",
        ],
        "the min tokens field sits immediately after the minutes field"
    );

    const field = fieldNode(panel, "Minimum context");
    assert.equal(field.placeholder, "200000");
    assert.equal(field.editor.Text(), "200000");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "the default sends no RPC");

    fieldNode(panel, "Minimum context").editor.SetText("150000");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    let writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [{ key: "idleCompactMinTokens", value: 150000 }],
        "a changed min tokens value saves as a number"
    );
    assert.equal(host.remote.settings.idleCompactMinTokens, 150000);
    let reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(fieldNode(reloaded, "Minimum context").editor.Text(), "150000");
    button(reloaded, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 1, "an unchanged value sends no RPC");

    fieldNode(reloaded, "Minimum context").editor.SetText("0");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 2, "0 is accepted and saves once");
    assert.deepEqual(writes[1].input, { key: "idleCompactMinTokens", value: 0 });
    assert.equal(fieldNode(host.ctx.settingsPage.render(view, {}), "Minimum context").editor.Text(), "0");
});

test("blank, negative, and non-numeric idle compact min tokens are rejected client-side", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const expected = "Minimum context must be a number greater than or equal to 0.";
    for (const raw of ["", "-1", "abc", "Infinity"]) {
        fieldNode(host.ctx.settingsPage.render(view, {}), "Minimum context").editor.SetText(raw);
        button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
        await settle();
        assert.equal(rpcCalls(host.calls, "setSetting").length, 0, raw + " sends no RPC");
        const shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
        assert.ok(shown.includes(expected), raw + " shows the non-negative error");
        assert.equal(fieldNode(host.ctx.settingsPage.render(view, {}), "Minimum context").invalid, true);
    }
});

test("auto idle compact minutes shows, saves, and turns the switch on", async () => {
    const host = setupHost({ settings: { idleCompactMinutes: "auto" } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    assert.equal(fieldNode(panel, "Compact after (minutes)").editor.Text(), "auto");
    assert.equal(switchNode(panel, "Idle Compact").checked, true);
    button(panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "an unchanged auto value sends no RPC");

    fieldNode(panel, "Compact after (minutes)").editor.SetText("7");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    fieldNode(panel, "Compact after (minutes)").editor.SetText(" auto ");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.deepEqual(
        rpcCalls(host.calls, "setSetting").map((call) => call.input.value),
        [7, "auto"]
    );
});

test("blank and negative idle compact minutes are rejected client-side", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    fieldNode(panel, "Compact after (minutes)").editor.SetText("-1");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "a negative value sends no RPC");
    let shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
    assert.ok(
        shown.includes("Compact after (minutes) must be auto or a number greater than or equal to 0."),
        "the non-negative error shows"
    );
    assert.equal(fieldNode(host.ctx.settingsPage.render(view, {}), "Compact after (minutes)").invalid, true);

    fieldNode(host.ctx.settingsPage.render(view, {}), "Compact after (minutes)").editor.SetText("");
    button(host.ctx.settingsPage.render(view, {}), "Save").onPress();
    await settle();
    assert.equal(rpcCalls(host.calls, "setSetting").length, 0, "a blank value sends no RPC");
    shown = texts(host.ctx.settingsPage.render(view, {})).join("\n");
    assert.ok(shown.includes("Compact after (minutes) must be auto or a number greater than or equal to 0."), "the blank error shows");
});

test("Idle Compact switch is checked only when idleCompactMinutes is above 0", async () => {
    const zeroHost = setupHost({ settings: { idleCompactMinutes: 0 } });
    loadPlugin().setup(zeroHost.ctx);
    assert.equal(
        switchNode((await openSettingsPage(zeroHost)).panel, "Idle Compact").checked,
        false,
        "0 leaves the switch unchecked"
    );

    const defaultHost = setupHost();
    loadPlugin().setup(defaultHost.ctx);
    assert.equal(
        switchNode((await openSettingsPage(defaultHost)).panel, "Idle Compact").checked,
        true,
        "the default 5 checks the switch"
    );

    const tunedHost = setupHost({ settings: { idleCompactMinutes: 55 } });
    loadPlugin().setup(tunedHost.ctx);
    assert.equal(
        switchNode((await openSettingsPage(tunedHost)).panel, "Idle Compact").checked,
        true,
        "a tuned 55 checks the switch"
    );
});

test("missing or non-numeric idleCompactMinutes leaves the Idle Compact switch unchecked", async () => {
    const missingHost = setupHost();
    delete missingHost.remote.settings.idleCompactMinutes;
    loadPlugin().setup(missingHost.ctx);
    assert.equal(
        switchNode((await openSettingsPage(missingHost)).panel, "Idle Compact").checked,
        false,
        "a missing key is unchecked"
    );

    const textHost = setupHost({ settings: { idleCompactMinutes: "5" } });
    loadPlugin().setup(textHost.ctx);
    assert.equal(
        switchNode((await openSettingsPage(textHost)).panel, "Idle Compact").checked,
        false,
        "a non-number is unchecked"
    );
});

test("Idle Compact switch writes auto from 0 or off, and preserves a tuned value", async () => {
    const host = setupHost({ settings: { idleCompactMinutes: 0 } });
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    switchNode(panel, "Idle Compact").onChange({ checked: true });
    await settle();
    let writes = rpcCalls(host.calls, "setSetting");
    assert.deepEqual(
        writes.map((call) => call.input),
        [{ key: "idleCompactMinutes", value: "auto" }],
        "turning on from 0 writes the documented default"
    );
    let reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(switchNode(reloaded, "Idle Compact").checked, true, "the switch shows the saved value");
    assert.equal(fieldNode(reloaded, "Compact after (minutes)").editor.Text(), "auto", "the minutes field follows");

    switchNode(reloaded, "Idle Compact").onChange({ checked: false });
    await settle();
    writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 2, "turning off posts setSetting once");
    assert.deepEqual(writes[1].input, { key: "idleCompactMinutes", value: 0 }, "turning off writes 0");
    reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(switchNode(reloaded, "Idle Compact").checked, false);
    assert.equal(fieldNode(reloaded, "Compact after (minutes)").editor.Text(), "0");

    const tunedHost = setupHost({ settings: { idleCompactMinutes: 55 } });
    loadPlugin().setup(tunedHost.ctx);
    const tuned = await openSettingsPage(tunedHost);
    switchNode(tuned.panel, "Idle Compact").onChange({ checked: true });
    await settle();
    assert.equal(rpcCalls(tunedHost.calls, "setSetting").length, 0, "turning on a tuned value writes nothing");
    assert.equal(tunedHost.remote.settings.idleCompactMinutes, 55, "the tuned value is preserved");
});

test("Warn and compact switch sits first in Compaction and persists off through setSetting", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { view, panel } = await openSettingsPage(host);
    const entries = host.ctx.settingsPage.entries.filter(
        (entry) => entry.id === "context-watch-setting-thresholdCompact"
    );
    assert.deepEqual(entries, [
        { id: "context-watch-setting-thresholdCompact", title: "Warn and compact" },
    ]);
    const row = findNode(
        panel,
        (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-thresholdCompact"
    );
    assert.ok(row, "the Threshold compaction settingsRow exists");
    const compactionList = findNode(
        panel,
        (node) => node.kind === "settingsList" && props(node).title === "Compaction"
    );
    assert.ok(compactionList, "the Compaction settingsList exists");
    assert.equal(
        rowIds(compactionList)[0],
        "context-watch-setting-thresholdCompact",
        "the Threshold compaction row is first in the Compaction section"
    );
    const sidebarRow = findNode(
        panel,
        (node) => node.kind === "settingsRow" && props(node).id === "context-watch-setting-sidebar"
    );
    assert.equal(row.args[1].kind, sidebarRow.args[1].kind, "the switch row matches the other switch rows");
    assert.equal(props(row).title, "Warn and compact");
    assert.equal(props(row).description, "Warn at the threshold and allow compact_context");
    assert.equal(props(row).description.endsWith("."), false, "the description has no trailing period");
    assert.equal(switchNode(panel, "Warn and compact").checked, true, "the switch defaults on");
    assert.equal(switchNode(panel, "Warn and compact").disabled, false);

    switchNode(panel, "Warn and compact").onChange({ checked: false });
    await settle();
    const writes = rpcCalls(host.calls, "setSetting");
    assert.equal(writes.length, 1, "the switch posts setSetting once");
    assert.equal(writes[0].method, "POST");
    assert.deepEqual(writes[0].input, { key: "thresholdCompact", value: false });
    const reloaded = host.ctx.settingsPage.render(view, {});
    assert.equal(switchNode(reloaded, "Warn and compact").checked, false, "the switch shows the saved value");
    assert.equal(host.remote.settings.thresholdCompact, false);

    const offHost = setupHost({ settings: { thresholdCompact: false } });
    loadPlugin().setup(offHost.ctx);
    const reopened = await openSettingsPage(offHost);
    assert.equal(
        switchNode(reopened.panel, "Warn and compact").checked,
        false,
        "a reopened page with server false shows the switch off"
    );
});

test("Idle Compact search entry matches its rendered row id and sits before the minutes entry", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const { panel } = await openSettingsPage(host);
    const row = findNode(
        panel,
        (node) => node.kind === "settingsRow" && props(node).title === "Idle Compact"
    );
    assert.ok(row, "the Idle Compact settingsRow exists");
    const entry = host.ctx.settingsPage.entries.find((item) => item.title === "Idle Compact");
    assert.deepEqual(entry, { id: props(row).id, title: "Idle Compact" }, "the search entry matches the row id");
    assert.equal(
        host.ctx.settingsPage.entries.indexOf(entry) + 1,
        host.ctx.settingsPage.entries.findIndex((item) => item.id === "context-watch-setting-compactModel"),
        "the entry sits before the Compact model entry"
    );
    const compactionList = findNode(
        panel,
        (node) => node.kind === "settingsList" && props(node).title === "Compaction"
    );
    assert.ok(compactionList, "the Compaction settingsList exists");
    assert.deepEqual(
        rowIds(compactionList).slice(0, 4),
        [
            "context-watch-setting-thresholdCompact",
            "context-watch-setting-idleCompact",
            "context-watch-setting-compactModel",
            "context-watch-setting-idleCompactMinutes",
        ],
        "the threshold row sits first, then the switch, compact model, and minutes field"
    );
});

test("existing idleCompactByModel map loads into rows with provider menus and fallback", async () => {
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
    assert.equal(rows[0].trigger.key.startsWith("context-watch-idle-model-"), true, "row triggers use unique anchor keys");
    assert.equal(rows[0].trigger.menuTrigger, true);
    assert.equal(rows[0].trigger.disabled, false);
    assert.equal(rows[0].label, "OpenAI · GPT-5 Mini");
    assert.equal(rows[0].minutes.editor.Text(), "10");
    assert.equal(rows[0].minutes.placeholder, "5");

    const spec0 = await openMenu(host, rows[0].triggerNode, null);
    assert.equal(spec0.anchorKey, rows[0].trigger.key);
    assert.equal(spec0.label, "Model for Idle Compact minutes");
    assert.equal(spec0.align, "end");
    assert.equal(spec0.minWidth, 240);
    assert.deepEqual(
        spec0.items.map((group) => group.title),
        ["OpenAI", "Anthropic", "OpenRouter", "local"],
        "idle row menus group providers in built-in order"
    );
    const checkedLeaf = menuLeaves(spec0.items).find((leaf) => leaf.id === "openai/gpt-5-mini");
    assert.ok(checkedLeaf, "idle leaf ids are plain providerID/id keys");
    assert.deepEqual(checkedLeaf, { id: "openai/gpt-5-mini", title: "GPT-5 Mini", checked: true });
    assert.ok(
        !menuLeaves(spec0.items).some((leaf) => leaf.id === "gone/old-model"),
        "the fallback leaf only appears on the row that uses it"
    );
    assert.ok(
        !menuLeaves(spec0.items).some((leaf) => leaf.id === ""),
        "idle row menus have no empty Choose model item"
    );

    assert.equal(rows[1].label, "Gone · Old Model");
    assert.equal(rows[1].minutes.editor.Text(), "0");
    const spec1 = await openMenu(host, rows[1].triggerNode, null);
    const fallbackGroup = menuGroup(spec1.items, "Gone");
    assert.ok(fallbackGroup, "the stored missing model is grouped under its provider");
    assert.deepEqual(fallbackGroup.children, [
        { id: "gone/old-model", title: "Old Model", checked: true },
    ]);
    assert.equal(
        menuLeaves(spec1.items).filter((leaf) => leaf.id === "gone/old-model").length,
        1,
        "a stored key missing from the catalog stays one fallback leaf"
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
    assert.equal(rows[1].label, "Choose model");
    assert.equal(rows[1].trigger.key.startsWith("context-watch-idle-model-"), true);
    assert.notEqual(rows[1].trigger.key, rows[0].trigger.key, "row menu anchors are unique");
    assert.equal(rows[1].minutes.editor.Text(), "");

    const newSpec = await openMenu(host, rows[1].triggerNode, null);
    assert.equal(menuLeaves(newSpec.items).some((leaf) => leaf.id === ""), false);
    const target = menuLeaves(newSpec.items).find((leaf) => leaf.id === "anthropic/claude-sonnet");
    assert.ok(target, "new rows list catalog models");
    before = changed.Version();
    await openMenu(host, rows[1].triggerNode, target.id);
    assert.ok(changed.Version() > before, "picking a model fires the changed signal");
    rows[1].minutes.editor.SetText("15");
    panel = host.ctx.settingsPage.render(view, {});
    rows = idleRows(panel);
    assert.equal(rows[1].label, "Anthropic · Claude Sonnet");
    assert.equal(rows[1].minutes.editor.Text(), "15");

    before = changed.Version();
    await openMenu(host, rows[1].triggerNode, null);
    await openMenu(host, rows[1].triggerNode, undefined);
    await openMenu(host, rows[1].triggerNode, "");
    await openMenu(host, rows[1].triggerNode, "anthropic/claude-sonnet");
    assert.equal(changed.Version(), before, "cancel and unchanged picks leave row state alone");

    before = changed.Version();
    rows[0].remove.onPress();
    assert.ok(changed.Version() > before, "Remove fires the changed signal");
    panel = host.ctx.settingsPage.render(view, {});
    rows = idleRows(panel);
    assert.equal(rows.length, 1, "Remove drops the row");
    assert.equal(rows[0].label, "Anthropic · Claude Sonnet");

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
    const blankCols = idleRowCols(panel);
    assert.equal(blankCols.length, 1);
    const blankModelCol = idleModelCol(blankCols[0]);
    assert.ok(blankModelCol, "the empty row model trigger sits in a growing column");
    assert.equal(props(blankModelCol).grow, 1);
    assert.equal(props(blankModelCol).gap, 4, "the model column uses the field column gap");
    assert.equal(props(blankModelCol).minW, 220);
    assert.ok(
        findNode(blankModelCol, (node) => node.kind === "text" && node.args[0] === "Choose a model."),
        "the empty model error renders inside the model column"
    );
    assert.equal(
        hasDirectText(blankCols[0], "Choose a model."),
        false,
        "the model error is not appended below the row"
    );

    const duplicateHost = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(duplicateHost.ctx);
    opened = await openSettingsPage(duplicateHost);
    button(idleByModelBlock(opened.panel), "Add").onPress();
    panel = duplicateHost.ctx.settingsPage.render(opened.view, {});
    await openMenu(duplicateHost, idleRows(panel)[1].triggerNode, "openai/gpt-5-mini");
    panel = duplicateHost.ctx.settingsPage.render(opened.view, {});
    idleRows(panel)[1].minutes.editor.SetText("12");
    button(panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(duplicateHost.calls, "setSetting").length, 0, "a duplicate model blocks save");
    panel = duplicateHost.ctx.settingsPage.render(opened.view, {});
    assert.equal(idleRows(panel)[1].label, "OpenAI · GPT-5 Mini");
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
    const minuteCols = idleRowCols(panel);
    const minutesCol = idleMinutesCol(minuteCols[0]);
    assert.ok(minutesCol, "the Minutes field sits in a 220 pt column");
    assert.equal(props(minutesCol).w, 220);
    assert.equal(props(minutesCol).gap, 4, "the Minutes column uses the field column gap");
    assert.equal(props(minutesCol).shrink, false);
    assert.ok(
        findNode(
            minutesCol,
            (node) =>
                node.kind === "text" && node.args[0] === "Minutes must be a number greater than or equal to 0."
        ),
        "the row minutes error renders inside the Minutes column"
    );
    assert.equal(
        hasDirectText(minuteCols[0], "Minutes must be a number greater than or equal to 0."),
        false,
        "the row minutes error is not appended below the row"
    );
    rows[0].minutes.editor.SetText("");
    button(panel, "Save").onPress();
    await settle();
    assert.equal(rpcCalls(minutesHost.calls, "setSetting").length, 0, "blank row minutes block save");
    panel = minutesHost.ctx.settingsPage.render(opened.view, {});
    assert.equal(idleRows(panel)[0].minutes.invalid, true);
    const blankMinutesCol = idleMinutesCol(idleRowCols(panel)[0]);
    assert.ok(
        findNode(
            blankMinutesCol,
            (node) =>
                node.kind === "text" && node.args[0] === "Minutes must be a number greater than or equal to 0."
        ),
        "the blank minutes error stays inside the Minutes column"
    );
});

test("idle row drafts and edits survive re-renders without recreating editors", async () => {
    const host = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { view } = await openSettingsPage(host);
    let panel = host.ctx.settingsPage.render(view, {});
    let rows = idleRows(panel);
    const editor = rows[0].minutes.editor;
    const triggerKey = rows[0].trigger.key;
    rows[0].minutes.editor.SetText("22");
    await openMenu(host, rows[0].triggerNode, "anthropic/claude-sonnet");
    host.remote.fireModelsChanged();
    await settle();
    panel = host.ctx.settingsPage.render(view, {});
    rows = idleRows(panel);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].label, "Anthropic · Claude Sonnet");
    assert.equal(rows[0].trigger.key, triggerKey, "the row trigger anchor stays stable");
    assert.equal(rows[0].minutes.editor.Text(), "22");
    assert.equal(rows[0].minutes.editor, editor, "the row editor instance is preserved across re-renders");
});

test("Save sends only changed idle keys and skips an unchanged map", async () => {
    const host = setupHost({ settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } } });
    loadPlugin().setup(host.ctx);
    const { view } = await openSettingsPage(host);
    let panel = host.ctx.settingsPage.render(view, {});
    fieldNode(panel, "Compact after (minutes)").editor.SetText("0");
    button(idleByModelBlock(panel), "Add").onPress();
    panel = host.ctx.settingsPage.render(view, {});
    await openMenu(host, idleRows(panel)[1].triggerNode, "anthropic/claude-sonnet");
    panel = host.ctx.settingsPage.render(view, {});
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
    assert.equal(busyRows[0].trigger.disabled, true);
    assert.equal(busyRows[0].minutes.disabled, true);
    assert.equal(busyRows[0].remove.disabled, true);
    assert.equal(button(idleByModelBlock(busy), "Add").disabled, true);
    assert.equal(button(busy, "Save").disabled, true);
    const before = changed.Version();
    const menuBefore = host.remote.menuCalls.length;
    host.remote.menuPick = "anthropic/claude-sonnet";
    await props(busyRows[0].triggerNode).onPress();
    busyRows[0].remove.onPress();
    button(idleByModelBlock(busy), "Add").onPress();
    await flush();
    assert.equal(host.remote.menuCalls.length, menuBefore, "a disabled row trigger does not open the menu");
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

function snapshotFixture(overrides) {
    const opts = overrides || {};
    const base = {
        sessionID: "ses_1",
        title: "Main session",
        directory: "/repo",
        isSubagent: false,
        state: "idle",
        context: { warnPercent: 0.77, warnTokens: 150000, over: false },
        compaction: { active: false, attemptPending: false },
        idle: { armed: false, minTokens: 200000 },
        thresholdCompact: true,
        compactSubagents: false,
        subagents: [],
    };
    return Object.assign({}, base, opts, {
        context: Object.assign({}, base.context, opts.context || {}),
        compaction: Object.assign({}, base.compaction, opts.compaction || {}),
        idle: Object.assign({}, base.idle, opts.idle || {}),
        subagents: opts.subagents || [],
    });
}

function makePanelProps(overrides) {
    return Object.assign(
        {
            sessionId: "ses_1",
            directory: "/repo",
            active: true,
            placement: "side",
            width: 360,
            height: 640,
        },
        overrides || {}
    );
}

async function openPanel(options, overrides) {
    const host = setupHost(options);
    loadPlugin().setup(host.ctx);
    const view = createView();
    const render = (extra) => host.ctx.panel.render(view, makePanelProps(Object.assign({}, overrides || {}, extra || {})));
    render();
    await settle();
    return { host, render, view };
}

async function renderSettled(render, extra) {
    render(extra);
    await settle();
    return render(extra);
}

async function openGlobalPanel(options, overrides) {
    const host = setupHost(options);
    loadPlugin().setup(host.ctx);
    const view = createView();
    const baseProps = Object.assign(
        {
            sessionId: null,
            directory: "",
            active: true,
            placement: "side",
            width: 360,
            height: 640,
        },
        overrides || {}
    );
    const render = (extra) => host.ctx.panel.render(view, Object.assign({}, baseProps, extra || {}));
    const first = render();
    button(first, "All sessions").onPress();
    render();
    await settle();
    return { host, render, view };
}

function snapshotDirs(host) {
    return rpcCalls(host.calls, "snapshot").map((call) => pathDirectory(call.path));
}

function countText(tree, text) {
    return texts(tree).filter((value) => value === text).length;
}

function progressCircleNode(tree) {
    return findNode(tree, (node) => node.kind === "progressCircle");
}

function pickNode(tree, sid, key) {
    const node = findNode(tree, (n) => n.kind === "row" && props(n).key === "cw-pick:" + sid + ":" + key);
    assert.ok(node, "the " + key + " picker exists");
    return node;
}

function pickLabel(tree, sid, key) {
    return triggerLabel(pickNode(tree, sid, key));
}

function resetButton(tree, key) {
    const node = findNode(tree, (n) => n.kind === "button" && props(n).key === "cw-reset:" + key);
    assert.ok(node, "the Reset button for " + key + " exists");
    return props(node);
}

function settingsSection(tree) {
    return findNode(tree, (n) => n.kind === "col" && props(n).key === "cw-session-settings");
}

test("registers the Context Watch panel, eye icon, and commands", () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    const panel = host.ctx.panel;
    assert.equal(panel.id, "idle");
    assert.equal(panel.title, "Context Watch");
    assert.equal(panel.mobile.title, "Context Watch");
    assert.equal(panel.icon, "outline-eye");
    assert.equal(panel.mobile.icon, "outline-eye");
    assert.notEqual(panel.icon, "window-analytics");
    assert.equal(panel.mobile.order, 60);
    assert.equal(panel.mobile.kind, "menu");
    const countdown = host.ctx.commands.find((command) => command.id === "countdown");
    assert.ok(countdown, "the countdown command is registered");
    assert.equal(countdown.title, "Context Watch countdown");
    assert.equal(countdown.group, "View");
    const global = host.ctx.commands.find((command) => command.id === "global");
    assert.ok(global, "the global timers command is registered");
    assert.equal(global.title, "Context Watch global timers");
    assert.equal(global.group, "View");
});

test("the panel follows the sidebar setting and hides when disabled", async () => {
    const host = setupHost({ settings: { sidebar: false } });
    loadPlugin().setup(host.ctx);
    const panel = host.ctx.panel;
    const changed = host.signals[0];
    const before = changed.Version();
    assert.equal(typeof panel.enabled, "function", "the panel has an enabled callback");
    assert.equal(panel.enabled(), true, "the panel is offered before the setting loads");
    assert.equal(panel.enabled(), true, "a second check reuses the in-flight load");
    await settle();
    const calls = rpcCalls(host.calls, "getSettings");
    assert.equal(calls.length, 1, "the sidebar setting is fetched once");
    assert.equal(pathDirectory(calls[0].path), "/repo");
    assert.equal(panel.enabled(), false, "disabling Sidebar withdraws the Rune panel");
    assert.ok(changed.Version() > before, "withdrawing the panel fires the redraw signal");
    assert.equal(rpcCalls(host.calls, "getSettings").length, 1, "the loaded setting is reused");
});

test("a failed sidebar setting read is not retried on every render", async () => {
    const host = setupHost({ failGet: true });
    loadPlugin().setup(host.ctx);
    for (let i = 0; i < 5; i++) {
        assert.equal(host.ctx.panel.enabled(), true, "the panel stays offered on failure");
        await settle();
    }
    assert.equal(rpcCalls(host.calls, "getSettings").length, 1, "the failed read runs once");
});

test("the sidebar switch and settingsChanged update the Rune panel", async () => {
    const host = setupHost();
    loadPlugin().setup(host.ctx);
    assert.equal(host.ctx.panel.enabled(), true);
    await settle();
    assert.equal(host.ctx.panel.enabled(), true, "enabled sidebar keeps the panel");
    const { panel } = await openSettingsPage(host);
    switchNode(panel, "Sidebar").onChange({ checked: false });
    await settle();
    assert.equal(host.remote.settings.sidebar, false);
    assert.equal(host.ctx.panel.enabled(), false, "turning Sidebar off hides the panel");
    host.remote.events["rpc.context-watch.settingsChanged"]({
        data: { settings: Object.assign({}, host.remote.settings, { sidebar: true }) },
    });
    assert.equal(host.ctx.panel.enabled(), true, "settingsChanged brings the panel back");
    host.remote.events["rpc.context-watch.settingsChanged"]({
        data: { settings: Object.assign({}, host.remote.settings, { sidebar: false }) },
    });
    assert.equal(host.ctx.panel.enabled(), false, "settingsChanged hides the panel again");
    delayed.length = 0;
});

test("loading the settings page applies the sidebar setting to the panel", async () => {
    const host = setupHost({ settings: { sidebar: false } });
    loadPlugin().setup(host.ctx);
    await openSettingsPage(host);
    assert.equal(host.ctx.panel.enabled(), false, "the loaded setting reaches the panel");
    assert.equal(rpcCalls(host.calls, "getSettings").length, 1, "the settings page load is reused");
});

test("the countdown and global commands open the panel on their page", async () => {
    const host = setupHost({ snapshots: { "/repo": [snapshotFixture()] } });
    let opened = null;
    host.ctx.GetService("Layout").OpenPanel = (id) => {
        opened = id;
    };
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.commands.find((command) => command.id === "countdown").run();
    assert.equal(opened, host.ctx.panel.id);
    let panel = host.ctx.panel.render(view, makePanelProps());
    assert.equal(button(panel, "Session").pressed, true);
    host.ctx.commands.find((command) => command.id === "global").run();
    assert.equal(opened, host.ctx.panel.id);
    panel = host.ctx.panel.render(view, makePanelProps());
    assert.equal(button(panel, "All sessions").pressed, true);
    await settle();
    panel = host.ctx.panel.render(view, makePanelProps());
    assert.ok(texts(panel).join("\n").includes("No sessions to show"));
});

test("session page shows an active session's fill, model, and warning sentences", async () => {
    const fixture = snapshotFixture({
        state: "busy",
        outcome: "succeeded",
        model: { providerID: "openai", id: "gpt-5-mini" },
        context: { tokens: 180000, window: 200000, percent: 90, over: true, lastStepAt: 1234000 },
    });
    const { host, render } = await openPanel({ snapshots: [fixture] });
    const panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Context Watch"), "the panel header names Context Watch");
    assert.ok(shown.includes("Main session"));
    assert.ok(shown.includes("Working"), "busy is labelled Working");
    assert.ok(shown.includes("repo"), "the identity line names the project");
    assert.ok(shown.includes("openai/gpt-5-mini"), "the identity line carries the model");
    assert.ok(!shown.includes("Busy"), "the old Busy label is gone");
    assert.ok(shown.includes("90% \u00b7 180k of 200k tokens"));
    assert.ok(shown.includes("Past its 150k-token warning."));
    assert.ok(shown.includes("Compacts at 200k tokens."));
    for (const cut of [
        "Over warn band",
        "Compaction",
        "Warn at",
        "Within warn band",
        "Last step",
        "Not compacting",
        "No running subagents",
        "Subagents",
        "succeeded",
        "Starts when a turn ends",
    ]) {
        assert.ok(!shown.includes(cut), cut + " is cut");
    }
    assert.equal(button(panel, "Refresh").disabled, false);
    assert.equal(button(panel, "Global settings").disabled, undefined);
    const ring = progressCircleNode(panel);
    assert.ok(ring, "a context progress ring renders");
    assert.equal(props(ring).size, 36, "the detail ring is 36 px");
    assert.equal(props(ring).percentage, 90);
    assert.equal(props(ring).progress, "status-warning", "an attention detail ring uses the warning color");
    const calls = rpcCalls(host.calls, "snapshot");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].input, {});
    assert.equal(pathDirectory(calls[0].path), "/repo");
});

test("session page shows an idle session's fill and past-warning sentence", async () => {
    const fixture = snapshotFixture({ context: { tokens: 180000, window: 200000, percent: 90, over: true } });
    const { render } = await openPanel({ snapshots: [fixture] });
    const panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("90% \u00b7 180k of 200k tokens"), "the Session page shows fill for an idle session");
    assert.ok(shown.includes("Past its 150k-token warning."), "the Session page says the idle session is past the warning");
    assert.ok(shown.includes("Won't compact under 200k tokens."));
    assert.ok(!shown.includes("Over warn band"));
    const ring = progressCircleNode(panel);
    assert.ok(ring, "an idle session keeps its context progress ring");
    assert.equal(props(ring).percentage, 90);
    assert.equal(props(ring).progress, "accent", "an idle warning alone is not attention");
    assert.ok(!shown.includes("No Idle Compact timer"), "the reason line replaces the old wording");
});

test("session page shows the server idle reason when there is no timer", async () => {
    const fixture = snapshotFixture({
        context: { tokens: 250000, window: 400000, percent: 63 },
        idle: { armed: false, minTokens: 200000, reason: "Session is busy" },
    });
    const { render } = await openPanel({ snapshots: [fixture] });
    const shown = texts(render()).join("\n");
    assert.ok(shown.includes("Session is busy"));
    assert.ok(!shown.includes("floor"));
});

test("session page falls back to the generic no-timer reason above the floor", async () => {
    const fixture = snapshotFixture({ context: { tokens: 250000, window: 400000, percent: 63 } });
    const { render } = await openPanel({ snapshots: [fixture] });
    const shown = texts(render()).join("\n");
    assert.ok(shown.includes("The next turn can start a timer."));
    assert.ok(!shown.includes("floor"));
});

test("session page hides unknown state and missing agent, and shows a real agent", async () => {
    const unknown = await openPanel({ snapshots: [snapshotFixture({ state: "unknown" })] });
    const unknownText = texts(unknown.render()).join("\n");
    assert.ok(!unknownText.includes("Unknown"), "unknown state is not rendered");
    assert.ok(!unknownText.includes("undefined"), "missing agent is not rendered");
    const known = await openPanel({
        snapshots: [snapshotFixture({ state: "busy", agent: "build" })],
    });
    const knownText = texts(known.render()).join("\n");
    assert.ok(knownText.includes("Working"), "real state is rendered");
    assert.ok(knownText.includes("build"), "real agent is rendered");
    assert.ok(!knownText.includes("Unknown"));
});

test("session page counts down an armed idle timer and ticks while active", async (t) => {
    let now = 1000000;
    t.mock.method(Date, "now", () => now);
    delayed.length = 0;
    const fixture = snapshotFixture({
        context: { tokens: 250000, window: 300000, percent: 83, over: true },
        idle: {
            armed: true,
            minTokens: 200000,
            minutes: 5,
            deadline: now + 245000,
            remainingMs: 245000,
            armedAt: now - 1000,
            lastRequestAt: now - 2000,
        },
    });
    const { host, render } = await openPanel({ snapshots: [fixture] });
    let shown = texts(render()).join("\n");
    assert.ok(shown.includes("Compacts in 4:05 unless you use it."));
    assert.ok(shown.includes("Past its 150k-token warning."));
    assert.ok(!shown.includes("min timeout"));
    assert.ok(!shown.includes("floor"), "the floor shows only without a timer");
    assert.ok(!shown.includes("Deadline "));
    assert.ok(!shown.includes("Armed "));
    assert.ok(!shown.includes("Last request "));
    assert.equal(delayed.length, 1, "one pending tick, however often it renders");
    render();
    assert.equal(delayed.length, 1);
    now += 66000;
    delayed.shift()();
    shown = texts(render()).join("\n");
    assert.ok(shown.includes("Compacts in 2:59 unless you use it."));
    assert.equal(delayed.length, 1);
    now += 600000;
    delayed.shift()();
    shown = texts(render()).join("\n");
    assert.ok(shown.includes("Compacts any moment now."));
    assert.equal(delayed.length, 0, "no tick once the deadline passed");
    assert.equal(rpcCalls(host.calls, "snapshot").length, 1);
});

test("session page shows active compaction elapsed, pending attempt, and pending model", async (t) => {
    let now = 2000000;
    t.mock.method(Date, "now", () => now);
    delayed.length = 0;
    const fixture = snapshotFixture({
        state: "compacting",
        compaction: {
            active: true,
            startedAt: now - 5000,
            reason: "context threshold",
            attemptPending: true,
            pendingModel: {
                original: { providerID: "openai", id: "gpt-5-mini" },
                compact: { providerID: "anthropic", id: "claude-sonnet", variant: "high" },
            },
        },
    });
    const { render } = await openPanel({ snapshots: [fixture] });
    let shown = texts(render()).join("\n");
    assert.ok(shown.includes("Compacting now"));
    assert.ok(shown.includes("0:05 so far"));
    assert.ok(shown.includes("Reason: context threshold"));
    assert.ok(shown.includes("Using anthropic/claude-sonnet (high), then back to openai/gpt-5-mini."));
    assert.ok(!shown.includes("Compaction starting"));
    assert.ok(!shown.includes("Pending model override"));
    assert.equal(delayed.length, 1, "active compaction elapsed ticks");
    now += 3000;
    delayed.shift()();
    shown = texts(render()).join("\n");
    assert.ok(shown.includes("0:08 so far"));
});

test("session page lists running subagents with elapsed time and child idle countdown", async (t) => {
    let now = 3000000;
    t.mock.method(Date, "now", () => now);
    delayed.length = 0;
    const fixture = snapshotFixture({
        subagents: [
            {
                sessionID: "ses_child",
                title: "Explore repo",
                agent: "explore",
                startedAt: now - 65000,
                elapsedMs: 65000,
                idle: {
                    armed: true,
                    minTokens: 150000,
                    minutes: 3,
                    deadline: now + 125000,
                    remainingMs: 125000,
                },
            },
            {
                sessionID: "ses_child2",
                title: "Child two",
                agent: "build",
                startedAt: now - 2000,
                elapsedMs: 2000,
                idle: { armed: false, minTokens: 0 },
            },
        ],
    });
    const { render } = await openPanel({ snapshots: [fixture] });
    let shown = texts(render()).join("\n");
    assert.ok(shown.includes("Running subagents (2)"));
    assert.ok(shown.includes("Explore repo"));
    assert.ok(shown.includes("Subagent"));
    assert.ok(shown.includes("explore"));
    assert.ok(shown.includes("Running for 1 min."));
    assert.ok(shown.includes("Compacts in 2 min unless you use it."));
    assert.ok(shown.includes("Child two"));
    assert.ok(shown.includes("build"));
    assert.ok(shown.includes("Running for 2 s."));
    assert.ok(!shown.includes("No running subagents"));
    assert.equal(delayed.length, 1);
    now += 1000;
    delayed.shift()();
    shown = texts(render()).join("\n");
    assert.ok(shown.includes("Running for 1 min."));
    assert.ok(shown.includes("Compacts in 2 min unless you use it."));
    assert.ok(shown.includes("Running for 3 s."));
});

test("session page shows an error with Refresh and reloads on Refresh", async () => {
    const { host, render } = await openPanel({
        snapshots: { "/repo": [snapshotFixture()] },
        snapshotErrors: { "/repo": "snapshot boom" },
    });
    let panel = render();
    let shown = texts(panel).join("\n");
    assert.ok(shown.includes("No data"));
    assert.ok(shown.includes("snapshot boom"));
    const refresh = button(panel, "Refresh");
    assert.equal(refresh.disabled, false);
    delete host.remote.snapshotErrors["/repo"];
    refresh.onPress();
    await settle();
    panel = render();
    shown = texts(panel).join("\n");
    assert.ok(shown.includes("Main session"));
    assert.ok(!shown.includes("snapshot boom"));
    assert.equal(rpcCalls(host.calls, "snapshot").length, 2);
    button(panel, "Global settings").onPress();
    assert.deepEqual(host.openedSettings, ["fazuh-context-watch"]);
});

test("session page shows loading before the snapshot lands", async () => {
    const host = setupHost({ snapshots: [snapshotFixture()] });
    loadPlugin().setup(host.ctx);
    const view = createView();
    const panel = host.ctx.panel.render(view, makePanelProps());
    assert.ok(texts(panel).join("\n").includes("Loading Context Watch\u2026"));
    await settle();
});

test("session page reports a snapshot with no entry for the routed session", async () => {
    const { render } = await openPanel({ snapshots: [] });
    const shown = texts(render()).join("\n");
    assert.ok(shown.includes("No context reading yet"));
    assert.ok(shown.includes("Context Watch shows this session after its next reply."));
});

test("session page asks for a session when none is routed", async () => {
    const { render } = await openPanel({}, { sessionId: null, directory: "" });
    const panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("No session open"));
    assert.ok(shown.includes("Open a session to see its context and change its settings."));
    assert.equal(button(panel, "Refresh").disabled, true);
});

test("session page follows context-watch events by reloading the snapshot", async (t) => {
    let now = 6000000;
    t.mock.method(Date, "now", () => now);
    delayed.length = 0;
    const { host, render } = await openPanel({ snapshots: [snapshotFixture()] });
    let shown = texts(render()).join("\n");
    assert.ok(!shown.includes("4:05"));
    host.remote.snapshots["/repo"] = [
        snapshotFixture({
            idle: { armed: true, minTokens: 200000, minutes: 5, deadline: now + 245000, remainingMs: 245000 },
        }),
    ];
    host.remote.events["rpc.context-watch.activityChanged"]({ data: { sessionID: "ses_1", kind: "idle" } });
    await settle();
    assert.equal(delayed.length, 1, "the event waits for one settle timer");
    delayed.shift()();
    await settle();
    assert.equal(rpcCalls(host.calls, "snapshot").length, 1, "the event refresh is throttled just after a load");
    assert.equal(delayed.length, 1, "a trailing refresh is scheduled once");
    now += 1000;
    delayed.shift()();
    await settle();
    shown = texts(render()).join("\n");
    assert.ok(shown.includes("4:05"));
    assert.equal(rpcCalls(host.calls, "snapshot").length, 2);
});

test("panel page switch moves between Session and All sessions both ways", async () => {
    const { host, render } = await openPanel({ snapshots: [snapshotFixture()] });
    let panel = render();
    assert.equal(button(panel, "Session").pressed, true);
    assert.equal(button(panel, "All sessions").pressed, false);
    assert.ok(texts(panel).join("\n").includes("Main session"));
    button(panel, "All sessions").onPress();
    render();
    await settle();
    panel = render();
    assert.equal(button(panel, "All sessions").pressed, true);
    assert.ok(texts(panel).join("\n").includes("No sessions to show"));
    button(panel, "Session").onPress();
    panel = render();
    assert.equal(button(panel, "Session").pressed, true);
    assert.ok(texts(panel).join("\n").includes("Main session"));
    assert.equal(rpcCalls(host.calls, "snapshot").length, 2, "switching back reuses the loaded Session snapshot");
});

// The Global list's rows in order, with fill, title, facts and next-step pieces.
function childNodes(node) {
    const last = node && node.args[node.args.length - 1];
    return Array.isArray(last) ? last : [];
}

function globalRows(tree) {
    const rows = [];
    walk(tree, (node) => {
        if (node.kind !== "row") return;
        const key = props(node).key;
        if (typeof key !== "string" || !key.startsWith("cw-row:")) return;
        const children = childNodes(node);
        const fill = children[0];
        const fillChildren = childNodes(fill);
        const mark = fillChildren[0] || null;
        const pct = fillChildren[1] || null;
        const content = children[1];
        const contentChildren = childNodes(content);
        const title = contentChildren[0] || null;
        const facts = contentChildren[1] || null;
        const next = contentChildren[2] || children[2] || null;
        const factNodes = childNodes(facts);
        const sentenceNodes = childNodes(next);
        let markKind = "";
        if (mark) {
            if (mark.kind === "loader") markKind = "loader";
            else if (mark.kind === "icon") markKind = mark.args[0];
            else if (mark.kind === "progressCircle") markKind = "ring";
            else markKind = mark.kind;
        }
        rows.push({
            id: key.slice("cw-row:".length),
            nested: props(node).pr === 0,
            mark: markKind,
            percentage: mark && mark.kind === "progressCircle" ? props(mark).percentage : undefined,
            markColor: mark
                ? mark.kind === "progressCircle"
                    ? props(mark).progress
                    : props(mark).color
                : undefined,
            markSize: mark ? props(mark).size : undefined,
            percent: pct ? pct.args[0] : "",
            percentColor: pct ? props(pct).color : undefined,
            title: title ? title.args[0] : "",
            facts: factNodes.map((piece) => piece.args[0]),
            factNodes,
            sentences: sentenceNodes.map((piece) => piece.args[0]),
            sentenceNodes,
            nextInColumn: contentChildren.length > 2,
            nextWidth: next ? props(next).w : undefined,
            label: props(node).label,
            help: props(node).help,
            press: props(node).onPress,
        });
    });
    return rows;
}

function rowIdsOf(tree) {
    return globalRows(tree).map((row) => row.id);
}

function rowById(tree, id) {
    const row = globalRows(tree).find((item) => item.id === id);
    assert.ok(row, "row " + id + " is listed");
    return row;
}

function armed(now, ms) {
    return { armed: true, minTokens: 200000, minutes: 5, deadline: now + ms, remainingMs: ms };
}

function full(percent, extra) {
    return Object.assign({ tokens: percent * 4000, window: 400000, percent, over: false }, extra || {});
}

function listedSession(sessionID, directory, extra) {
    return Object.assign({ id: sessionID, directory, serverId: "local", title: "Listed " + sessionID }, extra || {});
}

async function openRows(t, start, sessions, snapshots, options, overrides) {
    const clock = { now: start };
    t.mock.method(Date, "now", () => clock.now);
    delayed.length = 0;
    const opened = await openGlobalPanel(Object.assign({ sessions, snapshots }, options || {}), overrides);
    return Object.assign({ clock }, opened);
}

test("global page fans out by unique directory and merges a session seen twice", async (t) => {
    const now = 4000000;
    const { host, render } = await openRows(
        t,
        now,
        [listedSession("ses_1", "/repo"), listedSession("ses_2", "/other"), listedSession("ses_merge", "/repo")],
        {
            "/repo": [snapshotFixture({ sessionID: "ses_merge", title: undefined })],
            "/other": [
                snapshotFixture({
                    sessionID: "ses_merge",
                    title: "Merged richer title",
                    directory: "/other",
                    idle: armed(now, 60000),
                }),
            ],
        }
    );
    const panel = render();
    assert.deepEqual(snapshotDirs(host), ["/repo", "/other"], "snapshot fans out once per unique directory");
    assert.deepEqual(
        rpcCalls(host.calls, "snapshot").map((call) => call.input),
        [{}, {}],
        "snapshot calls send an empty input"
    );
    assert.deepEqual(rowIdsOf(panel), ["ses_merge"]);
    const row = rowById(panel, "ses_merge");
    assert.equal(row.title, "Merged richer title");
    assert.equal(row.percent, "\u2013");
    assert.equal(row.mark, "ring");
    assert.equal(row.percentage, 0);
    assert.ok(row.facts.includes("No token count yet"));
    assert.ok(row.sentences.includes("Compacts in 1 min unless you use it."));
    assert.equal(delayed.length, 1, "active countdowns share one tick");
});

test("global page lists active sessions, idle token counts, armed timers, failures, and own settings", async (t) => {
    const now = 4200000;
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({ sessionID: "ses_busy", title: "Busy one", state: "busy", context: full(63) }),
            snapshotFixture({
                sessionID: "ses_idle",
                title: "Idle, no timer",
                context: full(12),
                outcome: "succeeded",
            }),
            snapshotFixture({ sessionID: "ses_idle_over", title: "Idle over limit", context: full(95, { over: true }) }),
            snapshotFixture({ sessionID: "ses_idle_failed", title: "Idle failed", outcome: "failed" }),
            snapshotFixture({
                sessionID: "ses_timer",
                title: "Idle with timer",
                context: full(95, { over: true }),
                idle: armed(now, 120000),
            }),
            snapshotFixture({
                sessionID: "ses_hot",
                title: "Busy over limit",
                state: "busy",
                context: full(93, { over: true }),
            }),
            snapshotFixture({ sessionID: "ses_retry", title: "Retrying", state: "retry" }),
        ],
    });
    const panel = render();
    assert.deepEqual(rowIdsOf(panel), [
        "ses_idle_failed",
        "ses_hot",
        "ses_timer",
        "ses_busy",
        "ses_retry",
        "ses_idle",
        "ses_idle_over",
    ]);
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Idle, no timer"), "an idle session with a token count is listed");
    assert.ok(shown.includes("Idle over limit"), "context over the band is listed without attention");
    assert.ok(shown.includes("Idle failed"), "a failure is listed");
    assert.ok(shown.includes("Needs attention (2)"));
    assert.ok(shown.includes("Idle, will compact (1)"));
    assert.ok(shown.includes("Working (2)"));
    assert.ok(shown.includes("Idle, nothing scheduled (2)"));

    const timer = rowById(panel, "ses_timer");
    assert.equal(timer.percent, "95%");
    assert.equal(timer.mark, "ring");
    assert.equal(timer.markColor, "accent", "an idle warning alone is not attention");
    assert.equal(timer.percentColor, "text-base");
    assert.ok(timer.facts.includes("380k of 400k"));
    assert.ok(timer.sentences.includes("Compacts in 2 min unless you use it."));

    const hot = rowById(panel, "ses_hot");
    assert.equal(hot.percent, "93%");
    assert.equal(hot.mark, "ring");
    assert.equal(hot.markColor, "status-warning");
    assert.equal(hot.percentColor, "status-warning");
    assert.ok(hot.facts.includes("372k of 400k"));
    assert.ok(hot.sentences.includes("Past its 150k-token warning."));
    assert.ok(hot.sentences.includes("Compacts at 400k tokens."));
    assert.ok(hot.help.includes("372k of 400k"));

    const busy = rowById(panel, "ses_busy");
    assert.equal(busy.percent, "63%");
    assert.equal(busy.mark, "ring");
    assert.equal(busy.markColor, "accent");
    assert.equal(busy.percentColor, "text-base");
    assert.ok(busy.facts.includes("252k of 400k"));
    assert.ok(busy.sentences.includes("Next: a warning at 150k tokens."));

    const retry = rowById(panel, "ses_retry");
    assert.equal(retry.percent, "\u2013");
    assert.equal(retry.mark, "ring");
    assert.equal(retry.percentage, 0);
    assert.ok(retry.sentences.includes("Retrying after an error."));

    const failed = rowById(panel, "ses_idle_failed");
    assert.equal(failed.mark, "circle-x");
    assert.equal(failed.markColor, "status-danger");
    assert.equal(failed.percent, "\u2013");
    assert.equal(failed.percentColor, "text-base");
    assert.ok(failed.sentences.includes("The last turn failed."));

    assert.equal(rowById(panel, "ses_idle").percent, "12%");
    assert.equal(rowById(panel, "ses_idle_over").percent, "95%");
});

test("global page folds running subagents under their parent, longest first", async (t) => {
    const now = 7000000;
    const sub = (id, title, ms) => ({
        sessionID: id,
        title,
        agent: "explore",
        startedAt: now - ms,
        elapsedMs: ms,
        idle: { armed: false, minTokens: 0 },
    });
    const { render, clock } = await openRows(
        t,
        now,
        [listedSession("ses_root", "/work/alpha"), listedSession("ses_child", "/work/alpha", { parentId: "ses_root" })],
        {
            "/repo": [],
            "/work/alpha": [
                snapshotFixture({
                    sessionID: "ses_root",
                    title: "Root session",
                    directory: "/work/alpha",
                    context: full(88, { over: true }),
                    subagents: [sub("ses_short", "Short one", 5000), sub("ses_child", "Summary title", 65000)],
                }),
                snapshotFixture({
                    sessionID: "ses_child",
                    title: "Child snapshot",
                    directory: "/work/alpha",
                    parentID: "ses_root",
                    isSubagent: true,
                    state: "busy",
                    context: full(41),
                }),
            ],
        }
    );
    let panel = render();
    assert.deepEqual(rowIdsOf(panel), ["ses_root"]);
    const root = rowById(panel, "ses_root");
    assert.equal(root.nested, false);
    assert.equal(root.mark, "ring");
    assert.equal(root.percentage, 88);
    assert.equal(root.markColor, "accent", "an idle warning alone is not attention");
    assert.ok(root.facts.includes("alpha"));
    assert.ok(root.facts.includes("352k of 400k"));
    assert.ok(button(panel, "Show 2 running subagents"));
    button(panel, "Show 2 running subagents").onPress();
    panel = render();
    assert.deepEqual(rowIdsOf(panel), ["ses_root", "ses_child", "ses_short"]);
    const child = rowById(panel, "ses_child");
    assert.equal(child.nested, true);
    assert.equal(child.title, "Child snapshot");
    assert.equal(child.percent, "41%", "the child's fill comes from its own snapshot entry");
    assert.equal(child.markColor, "accent");
    assert.ok(child.facts.includes("Subagent"));
    assert.ok(child.facts.includes("explore"));
    assert.ok(child.facts.includes("164k of 400k"));
    assert.ok(!child.facts.includes("alpha"), "a folded subagent repeats no project");
    assert.ok(child.sentences.includes("Running for 1 min."));
    const short = rowById(panel, "ses_short");
    assert.equal(short.nested, true);
    assert.equal(short.percent, "\u2013");
    assert.ok(short.facts.includes("Subagent"));
    assert.ok(short.facts.includes("explore"));
    assert.ok(short.facts.includes("No token count yet"));
    assert.ok(short.sentences.includes("Running for 5 s."));
    assert.equal(delayed.length, 1, "running time ticks");
    clock.now += 1000;
    delayed.shift()();
    panel = render();
    assert.ok(rowById(panel, "ses_short").sentences.includes("Running for 6 s."));
});

test("global page lists an idle subagent on its own row with its project", async (t) => {
    const now = 7100000;
    const child = (id, parentID) =>
        snapshotFixture({ sessionID: id, title: id, parentID, isSubagent: true, context: full(50), idle: armed(now, 90000) });
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({ sessionID: "ses_root", title: "Root", idle: armed(now, 600000) }),
            child("ses_under", "ses_root"),
            snapshotFixture({ sessionID: "ses_quiet", title: "Quiet parent" }),
            child("ses_alone", "ses_quiet"),
        ],
    });
    const panel = render();
    assert.deepEqual(rowIdsOf(panel), ["ses_alone", "ses_under", "ses_root"]);
    for (const id of ["ses_under", "ses_alone"]) {
        const row = rowById(panel, id);
        assert.equal(row.nested, false, "an idle subagent gets its own row");
        assert.ok(row.facts.includes("Subagent"));
        assert.ok(row.facts.includes("repo"), "a standalone subagent carries its project");
        assert.equal(row.percent, "50%");
        assert.ok(row.sentences.includes("Compacts in 1 min unless you use it."));
    }
    assert.equal(rowById(panel, "ses_root").percent, "\u2013");
});

test("global page shows compacting, starting, due, and failed states", async (t) => {
    const now = 9000000;
    const { render } = await openRows(t, now, [listedSession("ses_error", "/repo", { status: "error" })], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_compacting",
                state: "compacting",
                context: full(91, { over: true }),
                compaction: { active: true, startedAt: now - 42000 },
            }),
            snapshotFixture({ sessionID: "ses_compacting_unknown", compaction: { active: true } }),
            snapshotFixture({ sessionID: "ses_pending", compaction: { attemptPending: true } }),
            snapshotFixture({ sessionID: "ses_due", idle: armed(now, 0), context: full(70) }),
            snapshotFixture({ sessionID: "ses_failed", state: "retry", outcome: "failed", context: full(54) }),
            snapshotFixture({ sessionID: "ses_failed_timer", outcome: "failed", idle: armed(now, 30000) }),
            snapshotFixture({ sessionID: "ses_error", idle: armed(now, 45000) }),
        ],
    });
    const panel = render();
    assert.deepEqual(rowIdsOf(panel), [
        "ses_failed",
        "ses_error",
        "ses_failed_timer",
        "ses_due",
        "ses_compacting",
        "ses_compacting_unknown",
        "ses_pending",
    ]);
    const compacting = rowById(panel, "ses_compacting");
    assert.equal(compacting.mark, "loader");
    assert.equal(compacting.percent, "91%");
    assert.ok(compacting.sentences.includes("Compacting now, 42 s so far."));
    assert.ok(compacting.facts.includes("364k of 400k"));
    const unknown = rowById(panel, "ses_compacting_unknown");
    assert.equal(unknown.mark, "loader");
    assert.equal(unknown.percent, "\u2013");
    assert.ok(unknown.sentences.includes("Compacting now."));
    const pending = rowById(panel, "ses_pending");
    assert.equal(pending.mark, "loader");
    assert.ok(pending.sentences.includes("Compact is starting."));
    const due = rowById(panel, "ses_due");
    assert.equal(due.mark, "ring");
    assert.equal(due.percent, "70%");
    assert.equal(due.markColor, "accent");
    assert.ok(due.sentences.includes("Compacts any moment now."));
    const failed = rowById(panel, "ses_failed");
    assert.equal(failed.mark, "circle-x");
    assert.equal(failed.markColor, "status-danger");
    assert.equal(failed.percent, "54%");
    assert.equal(failed.percentColor, "text-base");
    assert.ok(failed.sentences.includes("The last turn failed."));
    const failedTimer = rowById(panel, "ses_failed_timer");
    assert.equal(failedTimer.mark, "circle-x");
    assert.equal(failedTimer.percent, "\u2013");
    assert.ok(failedTimer.sentences.includes("The last turn failed."));
    assert.equal(rowById(panel, "ses_error").mark, "circle-x");
});

test("global page groups by urgency, and a tick does not reorder countdowns", async (t) => {
    const now = 9500000;
    const { render, clock } = await openRows(
        t,
        now,
        [listedSession("ses_z_first", "/repo"), listedSession("ses_a_second", "/repo")],
        {
            "/repo": [
                snapshotFixture({ sessionID: "ses_a_second", state: "busy" }),
                snapshotFixture({ sessionID: "ses_z_first", state: "busy" }),
                snapshotFixture({ sessionID: "ses_later", idle: armed(now, 600000) }),
                snapshotFixture({ sessionID: "ses_sooner", idle: armed(now, 120000) }),
                snapshotFixture({ sessionID: "ses_pending", compaction: { attemptPending: true } }),
                snapshotFixture({ sessionID: "ses_over", state: "busy", context: full(96, { over: true }) }),
                snapshotFixture({ sessionID: "ses_failed", state: "busy", outcome: "failed" }),
            ],
        }
    );
    const order = [
        "ses_failed",
        "ses_over",
        "ses_sooner",
        "ses_later",
        "ses_z_first",
        "ses_a_second",
        "ses_pending",
    ];
    assert.deepEqual(rowIdsOf(render()), order, "attention, then soonest timer, then fullest work");
    clock.now += 900000;
    delayed.shift()();
    assert.deepEqual(rowIdsOf(render()), order);
});

test("global page ranks a group by its most urgent row and keeps it together", async (t) => {
    const now = 9600000;
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({ sessionID: "ses_timer", idle: armed(now, 60000) }),
            snapshotFixture({
                sessionID: "ses_root",
                state: "busy",
                subagents: [{ sessionID: "ses_hot", startedAt: now - 1000, elapsedMs: 1000 }],
            }),
            snapshotFixture({
                sessionID: "ses_hot",
                parentID: "ses_root",
                isSubagent: true,
                state: "busy",
                context: full(97, { over: true }),
            }),
        ],
    });
    assert.deepEqual(rowIdsOf(render()), ["ses_root", "ses_hot", "ses_timer"]);
});

test("global page tells same-named folders apart and puts the full path in the tooltip", async (t) => {
    const now = 9700000;
    const entry = (id, directory) =>
        snapshotFixture({ sessionID: id, title: id, directory, state: "busy", context: full(20) });
    const { render } = await openRows(t, now, [], {
        "/repo": [entry("ses_1", "/a/one/app"), entry("ses_2", "/a/two/app"), entry("ses_3", "/a/two/lib/")],
    });
    const panel = render();
    assert.ok(rowById(panel, "ses_1").facts.includes("one/app"));
    assert.ok(rowById(panel, "ses_2").facts.includes("two/app"));
    assert.ok(rowById(panel, "ses_3").facts.includes("lib"));
    assert.equal(rowById(panel, "ses_1").help, "ses_1 \u00b7 /a/one/app \u00b7 80k of 400k");
});

test("global page shows an empty state when nothing is active", async (t) => {
    const { render } = await openRows(t, 4100000, [listedSession("ses_1", "/repo")], {
        "/repo": [snapshotFixture()],
    });
    const panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("No sessions to show"));
    assert.ok(!shown.includes("Main session"));
    assert.ok(button(panel, "Refresh"), "Refresh stays available on the empty state");
    assert.equal(delayed.length, 0);
});

test("global page says when a folder could not be loaded", async (t) => {
    const now = 9800000;
    const { host, render } = await openRows(
        t,
        now,
        [listedSession("ses_1", "/repo"), listedSession("ses_2", "/other")],
        { "/repo": [snapshotFixture({ idle: armed(now, 60000) })], "/other": [] },
        { snapshotErrors: { "/other": "other boom" } }
    );
    const panel = render();
    const shown = texts(panel).join("\n");
    assert.deepEqual(snapshotDirs(host), ["/repo", "/other"]);
    assert.deepEqual(rowIdsOf(panel), ["ses_1"]);
    assert.ok(shown.includes("1 folder could not be loaded"));
    assert.ok(!shown.includes("other boom"));
});

test("global page shows the error and Retry when every directory fails", async (t) => {
    const now = 9900000;
    const { host, render } = await openRows(
        t,
        now,
        [listedSession("ses_1", "/repo"), listedSession("ses_2", "/other")],
        { "/repo": [snapshotFixture({ idle: armed(now, 60000) })], "/other": [] },
        { snapshotErrors: { "/repo": "repo boom", "/other": "other boom" } }
    );
    let panel = render();
    assert.ok(texts(panel).join("\n").includes("repo boom"));
    assert.equal(findNode(panel, (node) => node.kind === "button" && props(node).text === "Refresh"), null);
    host.remote.snapshotErrors = {};
    button(panel, "Retry").onPress();
    await settle();
    panel = render();
    assert.deepEqual(rowIdsOf(panel), ["ses_1"]);
    assert.ok(!texts(panel).join("\n").includes("repo boom"));
    assert.equal(rpcCalls(host.calls, "snapshot").length, 4, "Retry fans out by directory again");
});

async function openDetail(t, options) {
    const now = 10000000;
    const opened = await openRows(
        t,
        now,
        [listedSession("ses_1", "/repo")],
        {
            "/repo": [
                snapshotFixture({
                    state: "busy",
                    model: { providerID: "openai", id: "gpt-5-mini" },
                    context: full(63),
                    subagents: [{ sessionID: "ses_sum", title: "Summary only", agent: "explore", startedAt: now - 5000 }],
                }),
            ],
        },
        options
    );
    return opened;
}

test("pressing a row shows its detail, with Back and Open session", async (t) => {
    const { host, render } = await openDetail(t);
    rowById(render(), "ses_1").press();
    let panel = render();
    let shown = texts(panel).join("\n");
    assert.deepEqual(rowIdsOf(panel), ["ses_sum"], "the detail replaces the list and keeps its running subagents");
    assert.ok(shown.includes("Working"));
    assert.ok(shown.includes("repo"));
    assert.ok(shown.includes("openai/gpt-5-mini"));
    assert.ok(shown.includes("63% \u00b7 252k of 400k tokens"));
    assert.ok(shown.includes("Next: a warning at 150k tokens."));
    assert.ok(shown.includes("Compacts at 400k tokens."));
    assert.ok(button(panel, "All sessions"), "the header stays");
    button(panel, "Open session").onPress();
    assert.deepEqual(host.remote.tabCalls, [{ sessionId: "ses_1", focus: true, server: "local" }]);
    assert.ok(!texts(render()).join("\n").includes("Could not open"));
    button(panel, "\u2190 All sessions").onPress();
    assert.deepEqual(rowIdsOf(render()), ["ses_1"]);
});

test("the All sessions button also leaves the detail, and a running subagent has one", async (t) => {
    const { host, render } = await openDetail(t);
    let panel = render();
    button(panel, "Show 1 running subagent").onPress();
    panel = render();
    rowById(panel, "ses_sum").press();
    panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Summary only"));
    assert.ok(shown.includes("Subagent"));
    assert.ok(shown.includes("explore"));
    assert.ok(shown.includes("No token count yet"));
    assert.ok(shown.includes("Running for 0:05."));
    button(panel, "Open session").onPress();
    assert.equal(host.remote.tabCalls[0].sessionId, "ses_sum");
    button(panel, "All sessions").onPress();
    assert.deepEqual(rowIdsOf(render()), ["ses_1", "ses_sum"]);
});

test("the detail says when the session cannot be opened or is gone", async (t) => {
    const { host, render } = await openDetail(t, { tabResult: null });
    rowById(render(), "ses_1").press();
    button(render(), "Open session").onPress();
    assert.ok(texts(render()).join("\n").includes("Could not open that session."));
    host.remote.snapshots["/repo"] = [];
    host.remote.events["rpc.context-watch.changed"]({ data: {} });
    await settle();
    takeDelay(0.25)();
    await settle();
    assert.equal(rpcCalls(host.calls, "snapshot").length, 1, "the Global reload waits for its throttle window");
    takeDelay(5)();
    await settle();
    const panel = render();
    assert.ok(texts(panel).join("\n").includes("No context reading for this session."));
    assert.ok(button(panel, "\u2190 All sessions"));
});

test("context-watch events refresh the Global page once per batch", async (t) => {
    const now = 5000000;
    const { host, render } = await openRows(t, now, [listedSession("ses_1", "/repo")], {
        "/repo": [snapshotFixture()],
    });
    assert.ok(texts(render()).join("\n").includes("No sessions to show"));
    const before = rpcCalls(host.calls, "snapshot").length;
    host.remote.snapshots["/repo"] = [snapshotFixture({ idle: armed(now, 245000) })];
    for (const name of ["activityChanged", "idleChanged", "changed", "settingsChanged"]) {
        host.remote.events["rpc.context-watch." + name]({ data: {} });
    }
    await settle();
    assert.equal(delayed.length, 1, "events in one batch coalesce into one settle timer");
    delayed.shift()();
    await settle();
    assert.equal(rpcCalls(host.calls, "snapshot").length, before, "a quick burst stays throttled");
    assert.equal(delayed.length, 1, "one trailing refresh is queued");
    delayed.shift()();
    await settle();
    const panel = render();
    assert.equal(rpcCalls(host.calls, "snapshot").length, before + 1, "events in one batch trigger one snapshot");
    assert.ok(rowById(panel, "ses_1").sentences.includes("Compacts in 4 min unless you use it."));
});

test("global page fans out only to loaded locations, skipping historical directories", async (t) => {
    const now = 5100000;
    const sessions = [listedSession("ses_repo", "/repo"), listedSession("ses_other", "/other")];
    const snapshots = {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_repo",
                title: "Repo active",
                directory: "/repo",
                state: "busy",
                context: full(30),
            }),
        ],
        "/other": [
            snapshotFixture({
                sessionID: "ses_other",
                title: "Other active",
                directory: "/other",
                state: "busy",
                context: full(40),
            }),
        ],
    };
    for (let i = 0; i < 151; i++) {
        const directory = "/old/" + i;
        sessions.push(listedSession("ses_old_" + i, directory));
        snapshots[directory] = [
            snapshotFixture({
                sessionID: "ses_old_" + i,
                title: "Historical " + i,
                directory,
                state: "busy",
                context: full(50),
            }),
        ];
    }
    const { host, render } = await openRows(t, now, sessions, snapshots, {
        loadedLocations: ["/repo", "/other"],
    });
    const panel = render();
    assert.deepEqual(snapshotDirs(host), ["/repo", "/other"], "only loaded locations are queried");
    assert.equal(rpcCalls(host.calls, "snapshot").length, 2);
    const debug = host.calls.filter((call) => call.path.includes("/api/debug/location"));
    assert.equal(debug.length, 1, "the loaded location route is read once per load");
    assert.equal(debug[0].method, "GET");
    assert.equal(debug[0].path, "local:/api/debug/location");
    assert.deepEqual(rowIdsOf(panel).sort(), ["ses_other", "ses_repo"]);
    assert.ok(!texts(panel).join("\n").includes("Historical"));
});

test("global page falls back to the routed directory when loaded locations cannot be read", async (t) => {
    const now = 5200000;
    const { host, render } = await openRows(
        t,
        now,
        [listedSession("ses_1", "/repo"), listedSession("ses_2", "/other")],
        {
            "/repo": [snapshotFixture({ state: "busy", context: full(30) })],
            "/other": [
                snapshotFixture({
                    sessionID: "ses_2",
                    title: "Other active",
                    directory: "/other",
                    state: "busy",
                    context: full(40),
                }),
            ],
        },
        { debugLocationFails: true }
    );
    const panel = render();
    assert.deepEqual(snapshotDirs(host), ["/repo"], "a failed lookup falls back to the routed directory only");
    assert.equal(rpcCalls(host.calls, "snapshot").length, 1);
    assert.ok(!texts(panel).join("\n").includes("Other active"));
});

test("global page keeps at most six snapshot requests in flight", async (t) => {
    const now = 5300000;
    const directories = [];
    const sessions = [];
    const snapshots = {};
    for (let i = 0; i < 12; i++) {
        const directory = "/work/" + i;
        directories.push(directory);
        sessions.push(listedSession("ses_" + i, directory));
        snapshots[directory] = [
            snapshotFixture({
                sessionID: "ses_" + i,
                title: "Active " + i,
                directory,
                state: "busy",
                context: full(50),
            }),
        ];
    }
    let inFlight = 0;
    let maxInFlight = 0;
    const waiters = [];
    const { host, render } = await openRows(t, now, sessions, snapshots, {
        loadedLocations: directories,
        routedSession: sessions[0],
        snapshotHook: async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => waiters.push(resolve));
            inFlight -= 1;
        },
    });
    assert.equal(waiters.length, 6, "the first wave fills the concurrency cap");
    while (waiters.length > 0) {
        const batch = waiters.splice(0);
        for (const release of batch) release();
        await settle();
    }
    const panel = render();
    assert.equal(maxInFlight, 6, "snapshot fanout never exceeds the concurrency cap");
    assert.equal(rpcCalls(host.calls, "snapshot").length, 12);
    assert.equal(rowIdsOf(panel).length, 5, "the Working group shows five rows before Show more");
    button(panel, "Show 7 more").onPress();
    assert.equal(rowIdsOf(render()).length, 12);
});

test("global events during an in-flight load coalesce into one throttled follow-up", async (t) => {
    const now = 5400000;
    const { host, render, clock } = await openRows(t, now, [listedSession("ses_1", "/repo")], {
        "/repo": [snapshotFixture()],
    });
    assert.equal(rpcCalls(host.calls, "snapshot").length, 1);
    assert.equal(delayed.length, 0);
    clock.now += 6000;
    let held = 0;
    const releases = [];
    host.remote.snapshotHook = async () => {
        held += 1;
        await new Promise((resolve) => releases.push(resolve));
    };
    host.remote.events["rpc.context-watch.changed"]({ data: {} });
    await settle();
    assert.equal(delayed.length, 1, "the event waits for one settle timer");
    delayed.shift()();
    await settle();
    assert.equal(rpcCalls(host.calls, "snapshot").length, 2);
    assert.equal(releases.length, 1, "the refresh is now held in flight");
    assert.equal(held, 1);
    for (let i = 0; i < 3; i++) {
        host.remote.events["rpc.context-watch.changed"]({ data: {} });
        await settle();
        assert.equal(delayed.length, 1);
        delayed.shift()();
        await settle();
    }
    assert.equal(rpcCalls(host.calls, "snapshot").length, 2, "no overlapping Global load starts");
    assert.equal(releases.length, 1, "bursts do not stack snapshot work");
    host.remote.snapshotHook = null;
    releases.shift()();
    await settle();
    assert.equal(delayed.length, 1, "the follow-up waits for the throttle window");
    assert.equal(rpcCalls(host.calls, "snapshot").length, 2);
    delayed.shift()();
    await settle();
    assert.equal(rpcCalls(host.calls, "snapshot").length, 3, "one trailing refresh runs after the throttle window");
    render();
});

test("session events during an in-flight load coalesce into one throttled follow-up", async (t) => {
    const clock = { now: 5500000 };
    t.mock.method(Date, "now", () => clock.now);
    delayed.length = 0;
    const { host, render } = await openPanel({ snapshots: [snapshotFixture()] });
    assert.equal(rpcCalls(host.calls, "snapshot").length, 1);
    assert.equal(delayed.length, 0);
    clock.now += 2000;
    let held = 0;
    const releases = [];
    host.remote.snapshotHook = async () => {
        held += 1;
        await new Promise((resolve) => releases.push(resolve));
    };
    host.remote.events["rpc.context-watch.activityChanged"]({ data: { sessionID: "ses_1", kind: "step" } });
    await settle();
    assert.equal(delayed.length, 1);
    delayed.shift()();
    await settle();
    assert.equal(rpcCalls(host.calls, "snapshot").length, 2);
    assert.equal(releases.length, 1);
    for (let i = 0; i < 3; i++) {
        host.remote.events["rpc.context-watch.changed"]({ data: {} });
        await settle();
        delayed.shift()();
        await settle();
    }
    assert.equal(rpcCalls(host.calls, "snapshot").length, 2, "no overlapping Session load starts");
    assert.equal(releases.length, 1, "bursts do not stack snapshot work");
    assert.equal(held, 1);
    host.remote.snapshotHook = null;
    releases.shift()();
    await settle();
    assert.equal(delayed.length, 1, "the follow-up waits for the throttle window");
    delayed.shift()();
    await settle();
    assert.equal(rpcCalls(host.calls, "snapshot").length, 3);
    render();
});

test("an inactive panel does not tick", async (t) => {
    let now = 8000000;
    t.mock.method(Date, "now", () => now);
    delayed.length = 0;
    const fixture = snapshotFixture({ idle: armed(now, 60000) });
    const host = setupHost({ snapshots: [fixture] });
    loadPlugin().setup(host.ctx);
    const view = createView();
    const hidden = makePanelProps({ active: false });
    host.ctx.panel.render(view, hidden);
    await settle();
    const panelHidden = host.ctx.panel.render(view, hidden);
    assert.ok(texts(panelHidden).join("\n").includes("1:00"));
    assert.equal(delayed.length, 0, "hidden panel asks for no tick");
    const panelShown = host.ctx.panel.render(view, makePanelProps({ active: true }));
    assert.ok(texts(panelShown).join("\n").includes("1:00"));
    assert.equal(delayed.length, 1, "visible panel starts one tick");
});

test("panel width controls the next-step column, max width, and tight header", async (t) => {
    const now = 8100000;
    const { render } = await openRows(
        t,
        now,
        [],
        { "/repo": [snapshotFixture({ idle: armed(now, 60000) })] },
        {},
        { width: 750 }
    );
    const pad = (panel) => props(findNode(panel, (node) => node.kind === "col" && props(node).key === "cw-panel")).pad;
    const inner = (panel) => props(findNode(panel, (node) => node.kind === "col" && props(node).key === "cw-inner"));
    const eye = (panel) =>
        findNode(panel, (node) => node.kind === "icon" && node.args[0] === "outline-eye");
    const title = (panel) =>
        findNode(panel, (node) => node.kind === "text" && node.args[0] === "Context Watch");

    const narrow = render();
    assert.equal(pad(narrow), 12);
    assert.equal(inner(narrow).maxW, 880);
    assert.ok(eye(narrow), "the eye icon stays above 420 px");
    assert.equal(rowById(narrow, "ses_1").nextInColumn, true, "below 800 px the next step sits under the title");
    assert.equal(rowById(narrow, "ses_1").nextWidth, "full");

    const wide = render({ width: 900 });
    assert.equal(pad(wide), 12);
    assert.equal(inner(wide).maxW, 880);
    assert.equal(rowById(wide, "ses_1").nextInColumn, false, "from 800 px the next step is a right-hand column");
    assert.equal(rowById(wide, "ses_1").nextWidth, 280);
    assert.ok(eye(wide));

    for (const extra of [{ width: 360 }, { placement: "mobile", width: 750 }]) {
        const tight = render(extra);
        assert.equal(pad(tight), 8);
        assert.equal(eye(tight), null, "below 420 px or on mobile the header drops its eye icon");
        assert.equal(props(title(tight)).noWrap, true, "the header title stays on one line");
        assert.ok(button(tight, "Session"));
        assert.ok(button(tight, "All sessions"));
    }
});

test("session settings section starts inherited and Change opens all rows in fixed order", async () => {
    const { render } = await openPanel({ snapshots: [snapshotFixture()] });
    let panel = await renderSettled(render);
    let shown = texts(panel).join("\n");
    assert.ok(shown.includes("Settings for this session"));
    assert.ok(shown.includes("Uses global settings."));
    assert.ok(button(panel, "Change"));
    assert.equal(button(panel, "Reset all").text, undefined);
    button(panel, "Change").onPress();
    panel = render();
    shown = texts(panel).join("\n");
    assert.ok(!shown.includes("Uses global settings."));
    const labels = [
        "Compact after",
        "Minimum context",
        "Compact idle subagents",
        "Warn and compact",
        "Include subagents",
        "Warn at tokens",
        "Warn at percent",
        "Compact model",
    ];
    const order = labels.map((label) => shown.indexOf(label));
    order.forEach((at, index) => assert.ok(at >= 0, labels[index] + " is shown"));
    for (let index = 1; index < order.length; index++) {
        assert.ok(order[index] > order[index - 1], labels[index] + " stays after " + labels[index - 1]);
    }
    assert.ok(shown.includes("When idle"));
    assert.ok(shown.includes("As it fills up"));
    assert.ok(shown.includes("Both"));
    assert.equal(pickLabel(panel, "ses_1", "idleCompactMinutes"), "Global: 5 min");
    assert.equal(pickLabel(panel, "ses_1", "idleCompactMinTokens"), "Global: 200k");
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "Global: Off");
    assert.equal(pickLabel(panel, "ses_1", "thresholdCompact"), "Global: On");
    assert.equal(pickLabel(panel, "ses_1", "compactSubagents"), "Global: Off");
    assert.equal(pickLabel(panel, "ses_1", "warnTokens"), "Global: 150k");
    assert.equal(pickLabel(panel, "ses_1", "warnPercent"), "Global: 77%");
    assert.equal(pickLabel(panel, "ses_1", "compactModel"), "Global: Session model");
    assert.ok(button(panel, "Show less"));
    button(panel, "Show less").onPress();
    panel = render();
    assert.ok(texts(panel).join("\n").includes("Uses global settings."));
});

test("session settings pickers list the spec choices, save at once, and Reset removes one", async () => {
    const { host, render } = await openPanel({ snapshots: [snapshotFixture()] });
    let panel = await renderSettled(render);
    button(panel, "Change").onPress();
    panel = render();
    const minutesMenu = await openMenu(host, pickNode(panel, "ses_1", "idleCompactMinutes"), "auto");
    assert.deepEqual(
        menuLeaves(minutesMenu.items).map((item) => item.title),
        ["Use global (5 min)", "Auto", "Off", "Custom\u2026"]
    );
    await settle();
    panel = render();
    assert.deepEqual(rpcCalls(host.calls, "setSessionOverride")[0].input, {
        sessionID: "ses_1",
        key: "idleCompactMinutes",
        value: "auto",
    });
    assert.equal(pickLabel(panel, "ses_1", "idleCompactMinutes"), "Auto");
    assert.ok(texts(panel).join("\n").includes("1 own setting. It applies to this session and its subagents."));

    const subagentsMenu = await openMenu(host, pickNode(panel, "ses_1", "idleCompactSubagents"), "true");
    assert.deepEqual(
        menuLeaves(subagentsMenu.items).map((item) => item.title),
        ["Use global (Off)", "On", "Off"]
    );
    await settle();
    panel = render();
    let shown = texts(panel).join("\n");
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
    assert.ok(shown.includes("Global: Off") && shown.includes("Own setting"));
    assert.ok(shown.includes("2 own settings. They apply to this session and its subagents."));
    assert.ok(button(panel, "Reset all"));

    resetButton(panel, "idleCompactMinutes").onPress();
    await settle();
    panel = render();
    shown = texts(panel).join("\n");
    assert.deepEqual(rpcCalls(host.calls, "resetSessionOverride")[0].input, {
        sessionID: "ses_1",
        key: "idleCompactMinutes",
    });
    assert.equal(pickLabel(panel, "ses_1", "idleCompactMinutes"), "Global: 5 min");
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On", "the other override stays");
    assert.ok(shown.includes("1 own setting. It applies to this session and its subagents."));
    assert.ok(!shown.includes("2 own settings"));

    await openMenu(host, pickNode(panel, "ses_1", "idleCompactSubagents"), "__use_global__");
    await settle();
    panel = render();
    const resets = rpcCalls(host.calls, "resetSessionOverride");
    assert.equal(resets.length, 2);
    assert.deepEqual(resets[1].input, { sessionID: "ses_1", key: "idleCompactSubagents" });
    assert.ok(texts(panel).join("\n").includes("Uses global settings."));
});

test("choosing the same value as global still creates a session override", async () => {
    const { host, render } = await openPanel({ snapshots: [snapshotFixture()] });
    let panel = await renderSettled(render);
    button(panel, "Change").onPress();
    panel = render();
    await openMenu(host, pickNode(panel, "ses_1", "idleCompactSubagents"), "false");
    await settle();
    panel = render();
    const shown = texts(panel).join("\n");
    assert.deepEqual(rpcCalls(host.calls, "setSessionOverride")[0].input, {
        sessionID: "ses_1",
        key: "idleCompactSubagents",
        value: false,
    });
    assert.ok(shown.includes("1 own setting. It applies to this session and its subagents."));
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "Off");
    assert.ok(shown.includes("Global: Off") && shown.includes("Own setting"));
    assert.ok(button(panel, "Reset all"));
});

test("session custom field validates, sets on Set and Enter, and saves nothing until then", async () => {
    const { host, render } = await openPanel({ snapshots: [snapshotFixture()] });
    let panel = await renderSettled(render);
    button(panel, "Change").onPress();
    panel = render();
    await openMenu(host, pickNode(panel, "ses_1", "idleCompactMinutes"), "__custom__");
    panel = render();
    let field = fieldNode(panel, "Minutes");
    assert.equal(field.editor.Text(), "5");
    assert.ok(texts(panel).join("\n").includes("Global: 5 min"));
    assert.ok(texts(panel).join("\n").includes("Minutes"));
    assert.equal(rpcCalls(host.calls, "setSessionOverride").length, 0, "nothing saves until Set");
    field.editor.SetText("-5");
    button(panel, "Set").onPress();
    panel = render();
    assert.ok(texts(panel).join("\n").includes("Enter 0 or more minutes. The setting has not changed."));
    assert.equal(fieldNode(panel, "Minutes").invalid, true);
    assert.equal(rpcCalls(host.calls, "setSessionOverride").length, 0);
    fieldNode(panel, "Minutes").editor.SetText("15");
    button(panel, "Set").onPress();
    await settle();
    panel = render();
    assert.deepEqual(rpcCalls(host.calls, "setSessionOverride")[0].input, {
        sessionID: "ses_1",
        key: "idleCompactMinutes",
        value: 15,
    });
    assert.equal(pickLabel(panel, "ses_1", "idleCompactMinutes"), "15 min");
    assert.equal(findNode(panel, (n) => n.kind === "field" && props(n).label === "Minutes"), null);

    await openMenu(host, pickNode(panel, "ses_1", "warnPercent"), "__custom__");
    panel = render();
    fieldNode(panel, "Percent").editor.SetText("60");
    fieldNode(panel, "Percent").onSubmit();
    await settle();
    panel = render();
    const calls = rpcCalls(host.calls, "setSessionOverride");
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].input, { sessionID: "ses_1", key: "warnPercent", value: 0.6 });
    assert.equal(pickLabel(panel, "ses_1", "warnPercent"), "60%");
});

test("session custom drafts are keyed by session ID and setting", async () => {
    const fixtures = [
        snapshotFixture({ sessionID: "ses_1", title: "Alpha", state: "busy" }),
        snapshotFixture({ sessionID: "ses_2", title: "Beta", state: "busy" }),
    ];
    const { host, render } = await openPanel({ snapshots: fixtures });
    let panel = await renderSettled(render);
    button(panel, "Change").onPress();
    panel = render();
    await openMenu(host, pickNode(panel, "ses_1", "warnPercent"), "__custom__");
    panel = render();
    fieldNode(panel, "Percent").editor.SetText("60");

    panel = render({ sessionId: "ses_2", directory: "/repo" });
    await settle();
    panel = render({ sessionId: "ses_2", directory: "/repo" });
    button(panel, "Change").onPress();
    panel = render({ sessionId: "ses_2", directory: "/repo" });
    await openMenu(host, pickNode(panel, "ses_2", "warnPercent"), "__custom__");
    panel = render({ sessionId: "ses_2", directory: "/repo" });
    assert.equal(fieldNode(panel, "Percent").editor.Text(), "77", "the other session starts from its own global");

    panel = render({ sessionId: "ses_1", directory: "/repo" });
    assert.equal(fieldNode(panel, "Percent").editor.Text(), "60", "the first session keeps its draft");
    assert.equal(rpcCalls(host.calls, "setSessionOverride").length, 0);
});

test("session override save failure keeps the old value and shows the error under the row", async () => {
    const { host, render } = await openPanel({
        snapshots: [snapshotFixture()],
        overrides: { ses_1: { idleCompactSubagents: true } },
    });
    let panel = await renderSettled(render);
    button(panel, "Show all settings").onPress();
    panel = render();
    host.remote.failSessionOverride.idleCompactMinutes = "save boom";
    await openMenu(host, pickNode(panel, "ses_1", "idleCompactMinutes"), "auto");
    await settle();
    panel = render();
    assert.equal(pickLabel(panel, "ses_1", "idleCompactMinutes"), "Global: 5 min", "the old value stays");
    assert.ok(texts(panel).join("\n").includes("save boom"));
    assert.ok(texts(panel).join("\n").includes("1 own setting. It applies to this session and its subagents."));
});

test("session settings controls are disabled while a save is in flight", async () => {
    const { host, render } = await openPanel({ snapshots: [snapshotFixture()], holdSessionOverride: true });
    let panel = await renderSettled(render);
    button(panel, "Change").onPress();
    panel = render();
    await openMenu(host, pickNode(panel, "ses_1", "idleCompactSubagents"), "true");
    await settle();
    panel = render();
    assert.equal(props(pickNode(panel, "ses_1", "idleCompactSubagents")).disabled, true);
    assert.equal(button(panel, "Show less").disabled, true);
    host.remote.holdSessionOverride = false;
    host.remote.releaseSessionOverride();
    await settle();
    panel = render();
    assert.equal(props(pickNode(panel, "ses_1", "idleCompactSubagents")).disabled, false);
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
});

test("session settings loading shows Loading settings in the section only", async () => {
    const host = setupHost({ snapshots: [snapshotFixture()], holdSessionSettings: true });
    loadPlugin().setup(host.ctx);
    const view = createView();
    host.ctx.panel.render(view, makePanelProps());
    await settle();
    let panel = host.ctx.panel.render(view, makePanelProps());
    let shown = texts(panel).join("\n");
    assert.ok(shown.includes("Main session"), "the status stays visible while settings load");
    assert.ok(shown.includes("Loading settings\u2026"));
    assert.ok(!shown.includes("Loading Context Watch\u2026"));
    await settle();
    host.remote.holdSessionSettings = false;
    host.remote.releaseSessionSettings();
    await settle();
    panel = host.ctx.panel.render(view, makePanelProps());
    assert.ok(texts(panel).join("\n").includes("Uses global settings."));
});

test("session settings failure shows error and Retry while status stays visible", async () => {
    const { host, render } = await openPanel({
        snapshots: [snapshotFixture({ context: { tokens: 250000, window: 400000, percent: 63 } })],
        failSessionSettings: { ses_1: "settings boom" },
    });
    let panel = await renderSettled(render);
    let shown = texts(panel).join("\n");
    assert.ok(shown.includes("Main session"));
    assert.ok(shown.includes("63% \u00b7 250k of 400k tokens"), "the status stays visible");
    assert.ok(shown.includes("settings boom"));
    button(panel, "Retry").onPress();
    await settle();
    panel = render();
    shown = texts(panel).join("\n");
    assert.ok(!shown.includes("settings boom"));
    assert.ok(shown.includes("Uses global settings."));
    assert.equal(rpcCalls(host.calls, "getSessionSettings").length, 2);
});

test("a session without a snapshot still shows working settings", async () => {
    const { host, render } = await openPanel({
        snapshots: [],
        overrides: { ses_1: { idleCompactSubagents: true } },
    });
    let panel = await renderSettled(render);
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("No context reading yet"));
    assert.ok(shown.includes("1 own setting. It applies to this session and its subagents."));
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
    button(panel, "Reset all").onPress();
    await settle();
    panel = render();
    assert.ok(texts(panel).join("\n").includes("Uses global settings."));
    assert.equal(rpcCalls(host.calls, "resetSessionAllOverrides").length, 1);
});

test("no session open shows the help line and Global settings", async () => {
    const { host, render } = await openPanel({}, { sessionId: null, directory: "" });
    const panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("No session open"));
    assert.ok(shown.includes("Open a session to see its context and change its settings."));
    assert.ok(shown.includes("Context Watch"));
    button(panel, "Global settings").onPress();
    assert.deepEqual(host.openedSettings, ["fazuh-context-watch"]);
});

test("a subagent shows the parent's settings read-only and Show parent opens it", async () => {
    const parent = snapshotFixture({ sessionID: "ses_1", title: "Main session", state: "busy" });
    const { host, render } = await openPanel(
        {
            snapshots: [parent],
            overrides: { ses_1: { idleCompactSubagents: true, idleCompactMinutes: 15 } },
            subagentOwners: { ses_child: { ownerSessionID: "ses_1", ownerTitle: "Main session" } },
        },
        { sessionId: "ses_child", directory: "/repo" }
    );
    const panel = await renderSettled(render);
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Settings from the parent session"));
    assert.ok(shown.includes("\u201cMain session\u201d has 2 own settings. They apply here too."));
    assert.ok(button(panel, "Show parent"));
    assert.equal(
        findNode(panel, (n) => n.kind === "row" && typeof props(n).key === "string" && props(n).key.startsWith("cw-pick:")),
        null,
        "a subagent has no editing pickers"
    );
    assert.equal(button(panel, "Reset all").text, undefined);
    button(panel, "Show parent").onPress();
    assert.deepEqual(host.remote.tabCalls, [{ sessionId: "ses_1", focus: true, server: "local" }]);
});

test("the All sessions detail shows the session settings section", async () => {
    const parent = snapshotFixture({ sessionID: "ses_1", title: "Main session", state: "busy", context: full(63) });
    const { render } = await openGlobalPanel({
        snapshots: { "/repo": [parent] },
        overrides: { ses_1: { idleCompactSubagents: true } },
        sessions: [listedSession("ses_1", "/repo")],
    });
    let panel = render();
    rowById(panel, "ses_1").press();
    panel = render();
    await settle();
    panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(button(panel, "\u2190 All sessions"));
    assert.ok(shown.includes("Settings for this session"));
    assert.ok(shown.includes("1 own setting. It applies to this session and its subagents."));
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
});

test("a subagent detail's Show parent switches the detail to the parent session", async () => {
    const now = Date.now();
    const parent = snapshotFixture({
        sessionID: "ses_1",
        title: "Main session",
        state: "idle",
        subagents: [
            {
                sessionID: "ses_child",
                title: "Child task",
                agent: "explore",
                startedAt: now - 1000,
                elapsedMs: 1000,
            },
        ],
    });
    const { render } = await openGlobalPanel({
        snapshots: { "/repo": [parent] },
        overrides: { ses_1: { idleCompactSubagents: true } },
        subagentOwners: { ses_child: { ownerSessionID: "ses_1", ownerTitle: "Main session" } },
        sessions: [listedSession("ses_1", "/repo")],
    });
    let panel = render();
    button(panel, "Show 1 running subagent").onPress();
    panel = render();
    rowById(panel, "ses_child").press();
    panel = render();
    await settle();
    panel = render();
    let shown = texts(panel).join("\n");
    assert.ok(shown.includes("Settings from the parent session"));
    assert.ok(shown.includes("\u201cMain session\u201d has 1 own setting. It applies here too."));
    button(panel, "Show parent").onPress();
    panel = render();
    await settle();
    panel = render();
    shown = texts(panel).join("\n");
    assert.ok(shown.includes("Settings for this session"));
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
    assert.ok(button(panel, "\u2190 All sessions"));
});

test("global settings changes flow to inherited rows but not overridden ones", async () => {
    const { host, render } = await openPanel({
        snapshots: [snapshotFixture()],
        overrides: { ses_1: { idleCompactSubagents: true } },
    });
    let panel = await renderSettled(render);
    button(panel, "Show all settings").onPress();
    panel = render();
    assert.equal(pickLabel(panel, "ses_1", "idleCompactMinutes"), "Global: 5 min");
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
    host.remote.settings.idleCompactMinutes = 9;
    host.remote.settings.idleCompactSubagents = true;
    host.remote.events["rpc.context-watch.settingsChanged"]({
        data: { settings: Object.assign({}, host.remote.settings) },
    });
    await settle();
    panel = render();
    assert.equal(pickLabel(panel, "ses_1", "idleCompactMinutes"), "Global: 9 min", "the inherited row follows");
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On", "the override stays");
    assert.ok(texts(panel).join("\n").includes("Global: On") && texts(panel).join("\n").includes("Own setting"));
    delayed.length = 0;
});

test("Compact after inherits the by-model global value for the session model", async () => {
    const fixtures = [
        snapshotFixture({ sessionID: "ses_1", title: "Alpha", state: "busy", model: { providerID: "openai", id: "gpt-5-mini" } }),
        snapshotFixture({ sessionID: "ses_2", title: "Beta", state: "busy", model: { providerID: "anthropic", id: "claude-sonnet" } }),
    ];
    const { render } = await openPanel({
        snapshots: fixtures,
        settings: { idleCompactByModel: { "openai/gpt-5-mini": 10 } },
        overrides: { ses_1: { idleCompactMinutes: 20 } },
    });
    let panel = await renderSettled(render);
    button(panel, "Show all settings").onPress();
    panel = render();
    assert.equal(pickLabel(panel, "ses_1", "idleCompactMinutes"), "20 min");
    assert.ok(texts(panel).join("\n").includes("Global: 10 min"));
    assert.ok(texts(panel).join("\n").includes("Own setting"));
    panel = render({ sessionId: "ses_2", directory: "/repo" });
    await settle();
    panel = render({ sessionId: "ses_2", directory: "/repo" });
    button(panel, "Change").onPress();
    panel = render({ sessionId: "ses_2", directory: "/repo" });
    assert.equal(pickLabel(panel, "ses_2", "idleCompactMinutes"), "Global: 5 min");
});

test("switching sessions shows each session's own title, values, and count", async () => {
    const fixtures = [
        snapshotFixture({ sessionID: "ses_1", title: "Alpha", state: "busy" }),
        snapshotFixture({ sessionID: "ses_2", title: "Beta", state: "busy" }),
    ];
    const { render } = await openPanel({
        snapshots: fixtures,
        overrides: {
            ses_1: { idleCompactSubagents: true },
            ses_2: { idleCompactMinutes: 15, warnPercent: 0.5 },
        },
    });
    let panel = await renderSettled(render);
    let shown = texts(panel).join("\n");
    assert.ok(shown.includes("Alpha"));
    assert.ok(shown.includes("1 own setting. It applies to this session and its subagents."));
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
    panel = render({ sessionId: "ses_2", directory: "/repo" });
    await settle();
    panel = render({ sessionId: "ses_2", directory: "/repo" });
    shown = texts(panel).join("\n");
    assert.ok(shown.includes("Beta"));
    assert.ok(shown.includes("2 own settings. They apply to this session and its subagents."));
    assert.equal(pickLabel(panel, "ses_2", "idleCompactMinutes"), "15 min");
    assert.equal(pickLabel(panel, "ses_2", "warnPercent"), "50%");
    assert.equal(
        findNode(panel, (n) => n.kind === "row" && props(n).key === "cw-pick:ses_2:idleCompactSubagents"),
        null,
        "only overridden rows show without Show all"
    );
    panel = render({ sessionId: "ses_1", directory: "/repo" });
    assert.ok(texts(panel).join("\n").includes("Alpha"));
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
});

test("a pick opened before a session switch lands on the session from when the menu opened", async () => {
    const fixtures = [
        snapshotFixture({ sessionID: "ses_1", title: "Alpha", state: "busy" }),
        snapshotFixture({ sessionID: "ses_2", title: "Beta", state: "busy" }),
    ];
    const { host, render } = await openPanel({ snapshots: fixtures });
    let panel = await renderSettled(render);
    button(panel, "Change").onPress();
    panel = render();
    let resolvePick;
    host.remote.menuPick = new Promise((resolve) => {
        resolvePick = resolve;
    });
    const pressing = props(pickNode(panel, "ses_1", "idleCompactSubagents")).onPress();
    render({ sessionId: "ses_2", directory: "/repo" });
    await settle();
    render({ sessionId: "ses_2", directory: "/repo" });
    resolvePick("true");
    await pressing;
    await settle();
    const calls = rpcCalls(host.calls, "setSessionOverride");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].input, {
        sessionID: "ses_1",
        key: "idleCompactSubagents",
        value: true,
    });
    panel = render({ sessionId: "ses_1", directory: "/repo" });
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
});

test("All sessions marks override rows, lists idle override sessions, and labels them", async (t) => {
    const now = 9000000;
    const { render } = await openRows(
        t,
        now,
        [],
        {
            "/repo": [
                snapshotFixture({ sessionID: "ses_1", title: "Busy one", state: "busy", context: full(63) }),
                snapshotFixture({ sessionID: "ses_2", title: "Idle override", state: "idle", context: full(10) }),
            ],
        },
        {
            overrides: {
                ses_1: { idleCompactSubagents: true, idleCompactMinutes: 15 },
                ses_2: { idleCompactSubagents: true },
            },
        }
    );
    const panel = render();
    const busy = rowById(panel, "ses_1");
    const busyOwn = busy.factNodes.find((node) => node.args[0] === "Own settings (2)");
    assert.ok(busyOwn, "the row carries its own-settings count");
    assert.equal(props(busyOwn).color, "accent");
    assert.ok(busy.facts.includes("repo"));
    assert.equal(busy.label, "Busy one \u00b7 Own settings (2)");
    assert.ok(busy.help.includes("Busy one"));
    assert.ok(busy.help.includes("/repo"));
    assert.ok(busy.help.includes("252k of 400k"));
    const idle = rowById(panel, "ses_2");
    const idleOwn = idle.factNodes.find((node) => node.args[0] === "Own settings (1)");
    assert.ok(idleOwn, "an idle session with own settings is listed with its count");
    assert.equal(props(idleOwn).color, "accent");
    assert.equal(idle.label, "Idle override \u00b7 Own settings (1)");
    assert.equal(idle.percent, "10%");
});

test("unknown overrides appear under Other with value and Reset so the count matches rows", async () => {
    const { host, render } = await openPanel({
        snapshots: [snapshotFixture()],
        overrides: {
            ses_1: { message: "custom text", idleCompactSubagents: true, futureKey: "raw value" },
        },
    });
    let panel = await renderSettled(render);
    let shown = texts(panel).join("\n");
    assert.ok(shown.includes("3 own settings. They apply to this session and its subagents."));
    assert.ok(shown.includes("Other"));
    assert.ok(shown.includes("Message"), "a known override uses the Global settings label");
    assert.ok(!shown.includes("message"), "the raw key is not shown for a known override");
    assert.ok(shown.includes("custom text"));
    assert.ok(shown.includes("futureKey"), "an unknown key stays raw");
    assert.ok(shown.includes("raw value"));
    const resetOther = props(
        findNode(panel, (n) => n.kind === "button" && props(n).key === "cw-reset-other:message")
    );
    resetOther.onPress();
    await settle();
    panel = render();
    assert.deepEqual(rpcCalls(host.calls, "resetSessionOverride")[0].input, {
        sessionID: "ses_1",
        key: "message",
    });
    assert.ok(!texts(panel).join("\n").includes("custom text"));
});

test("overridesChanged updates cached session settings without a reload", async () => {
    const { host, render } = await openPanel({ snapshots: [snapshotFixture()] });
    let panel = await renderSettled(render);
    host.remote.overrides.ses_1 = { idleCompactSubagents: true };
    host.remote.events["rpc.context-watch.overridesChanged"]({
        data: { sessionID: "ses_1", overrides: { idleCompactSubagents: true }, count: 1 },
    });
    panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("1 own setting. It applies to this session and its subagents."));
    assert.equal(pickLabel(panel, "ses_1", "idleCompactSubagents"), "On");
    assert.equal(rpcCalls(host.calls, "getSessionSettings").length, 1, "the event updates cached settings");
    delayed.length = 0;
});

test("session settings wrap and keep pickers and Reset reachable at the narrowest width", async () => {
    const { render } = await openPanel({
        snapshots: [snapshotFixture()],
        overrides: { ses_1: { idleCompactSubagents: true } },
    });
    let panel = await renderSettled(render, { placement: "mobile", width: 300 });
    assert.ok(pickNode(panel, "ses_1", "idleCompactSubagents"));
    const labelRow = findNode(panel, (n) => n.kind === "row" && props(n).key === "cw-pick-row:idleCompactSubagents");
    assert.equal(props(labelRow).wrap, true);
    resetButton(panel, "idleCompactSubagents");
    button(panel, "Show all settings").onPress();
    panel = render({ placement: "mobile", width: 300 });
    assert.ok(pickNode(panel, "ses_1", "compactModel"));
    const overrideLine = findNode(
        panel,
        (n) => n.kind === "row" && props(n).key === "cw-override-line:idleCompactSubagents"
    );
    assert.equal(props(overrideLine).wrap, true);
    resetButton(panel, "idleCompactSubagents");
});

test("fractional percent overrides show enough precision and round-trip through Custom…", async () => {
    const { host, render } = await openPanel({
        snapshots: [snapshotFixture()],
        settings: { warnPercent: 0.005 },
        overrides: { ses_1: { warnPercent: 0.025 } },
    });
    let panel = await renderSettled(render);
    assert.equal(pickLabel(panel, "ses_1", "warnPercent"), "2.5%");
    assert.ok(texts(panel).join("\n").includes("Global: 0.5%") && texts(panel).join("\n").includes("Own setting"));
    await openMenu(host, pickNode(panel, "ses_1", "warnPercent"), "__custom__");
    panel = render();
    assert.equal(fieldNode(panel, "Percent").editor.Text(), "2.5", "the custom field round-trips the fraction");
    fieldNode(panel, "Percent").editor.SetText("0.5");
    fieldNode(panel, "Percent").onSubmit();
    await settle();
    panel = render();
    assert.deepEqual(rpcCalls(host.calls, "setSessionOverride")[0].input, {
        sessionID: "ses_1",
        key: "warnPercent",
        value: 0.005,
    });
    assert.equal(pickLabel(panel, "ses_1", "warnPercent"), "0.5%");
});

test("a deleted session's cached settings are dropped so the next render reloads them", async () => {
    const { host, render } = await openPanel({ snapshots: [snapshotFixture()] });
    await renderSettled(render);
    assert.equal(rpcCalls(host.calls, "getSessionSettings").length, 1);
    host.remote.events["rpc.context-watch.activityChanged"]({
        data: { sessionID: "ses_1", kind: "session.deleted" },
    });
    await settle();
    render();
    await settle();
    render();
    assert.equal(rpcCalls(host.calls, "getSessionSettings").length, 2);
    delayed.length = 0;
});

test("global page caps long groups and expands one group with Show more", async (t) => {
    const now = 10000000;
    const soon = [0, 1, 2, 3, 4, 5].map((index) =>
        snapshotFixture({
            sessionID: "ses_soon_" + index,
            title: "Soon " + index,
            idle: armed(now, (index + 1) * 60000),
        })
    );
    const work = [0, 1, 2, 3, 4, 5].map((index) =>
        snapshotFixture({
            sessionID: "ses_work_" + index,
            title: "Work " + index,
            state: "busy",
            context: full(20 + index),
        })
    );
    const idle = [0, 1, 2, 3].map((index) =>
        snapshotFixture({
            sessionID: "ses_idle_" + index,
            title: "Idle " + index,
            context: full(10 + index),
        })
    );
    const attention = [
        snapshotFixture({ sessionID: "ses_attn_a", title: "Attn A", outcome: "failed" }),
        snapshotFixture({ sessionID: "ses_attn_b", title: "Attn B", outcome: "failed" }),
    ];
    const { render } = await openRows(t, now, [], {
        "/repo": attention.concat(soon, work, idle),
    });
    let panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Needs attention (2)"));
    assert.ok(shown.includes("Idle, will compact (6)"));
    assert.ok(shown.includes("Working (6)"));
    assert.ok(shown.includes("Idle, nothing scheduled (4)"));
    const showMoreCount = (tree) => {
        let count = 0;
        walk(tree, (node) => {
            if (node.kind === "button" && props(node).text === "Show 1 more") count += 1;
        });
        return count;
    };
    assert.equal(rowIdsOf(panel).length, 15, "attention 2, soon 5, work 5, idle 3");
    assert.equal(showMoreCount(panel), 3);
    button(panel, "Show 1 more").onPress();
    panel = render();
    assert.equal(rowIdsOf(panel).length, 16, "the first Show more reveals one more row");
    assert.equal(showMoreCount(panel), 2);
});

test("global page says Nothing needs attention and hides empty groups", async (t) => {
    const now = 10100000;
    const { render } = await openRows(t, now, [], {
        "/repo": [snapshotFixture({ sessionID: "ses_idle", title: "Quiet", context: full(10) })],
    });
    const panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Nothing needs attention"));
    assert.ok(shown.includes("% is how much of the context window is used."));
    assert.ok(shown.includes("Sizes are in tokens."));
    assert.ok(!shown.includes("Needs attention ("));
    assert.ok(!shown.includes("Idle, will compact ("));
    assert.ok(!shown.includes("Working ("));
    assert.ok(shown.includes("Idle, nothing scheduled (1)"));
    assert.ok(!shown.includes("Show 1 more"));
});

test("an idle session past its warning stays out of Needs attention but its detail says so", async (t) => {
    const now = 10200000;
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_warned",
                title: "Warned idle",
                context: full(95, { over: true }),
            }),
        ],
    });
    let panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(!shown.includes("Needs attention ("));
    assert.ok(shown.includes("Idle, nothing scheduled (1)"));
    const row = rowById(panel, "ses_warned");
    assert.equal(row.markColor, "accent");
    assert.equal(row.percentColor, "text-base");
    assert.ok(row.sentences.includes("The next turn can start a timer."));
    row.press();
    panel = render();
    assert.ok(texts(panel).join("\n").includes("Past its 150k-token warning."));
});

test("compactAt drives full and the compaction line while percent and warnings use the model window", async (t) => {
    const now = 10250000;
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_under",
                title: "Under threshold",
                state: "busy",
                context: {
                    tokens: 231000,
                    window: 1000000,
                    percent: 23.1,
                    compactAt: 300000,
                    warnPercent: 0.77,
                    warnTokens: null,
                    over: false,
                },
            }),
            snapshotFixture({
                sessionID: "ses_over_warn",
                title: "Over warning",
                state: "busy",
                context: {
                    tokens: 240000,
                    window: 1000000,
                    percent: 24,
                    compactAt: 300000,
                    warnPercent: 0.77,
                    warnTokens: null,
                    over: true,
                },
            }),
            snapshotFixture({
                sessionID: "ses_at_threshold",
                title: "At threshold",
                state: "busy",
                context: {
                    tokens: 300000,
                    window: 1000000,
                    percent: 30,
                    compactAt: 300000,
                    warnPercent: 0.77,
                    warnTokens: null,
                    over: true,
                },
            }),
        ],
    });
    const panel = render();
    const under = rowById(panel, "ses_under");
    assert.equal(under.percent, "23%");
    assert.ok(under.facts.includes("231k of 1M"));
    assert.deepEqual(under.sentences, ["Next: a warning at 770k tokens."], "the warning band uses the model window");
    const overWarn = rowById(panel, "ses_over_warn");
    assert.deepEqual(overWarn.sentences, [
        "Past its 770k-token warning.",
        "Compacts at 300k tokens.",
    ]);
    const atThreshold = rowById(panel, "ses_at_threshold");
    assert.equal(atThreshold.percent, "30%");
    assert.equal(atThreshold.percentColor, "status-danger", "reaching compactAt is full even below 100%");
    assert.deepEqual(atThreshold.sentences, ["Full. Compacts when this turn ends."]);
    assert.ok(texts(panel).join("\n").includes("Needs attention (2)"));
});

test("a full session needs attention unless it is compacting", async (t) => {
    const now = 10300000;
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_full_work",
                title: "Full working",
                state: "busy",
                context: full(105),
            }),
            snapshotFixture({
                sessionID: "ses_full_idle",
                title: "Full idle",
                context: full(100),
            }),
            snapshotFixture({
                sessionID: "ses_full_timer",
                title: "Full timer",
                context: full(100),
                idle: armed(now, 60000),
            }),
            snapshotFixture({
                sessionID: "ses_full_compacting",
                title: "Full compacting",
                state: "compacting",
                context: full(110),
                compaction: { active: true, startedAt: now - 1000 },
            }),
        ],
    });
    const panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Needs attention (3)"));
    assert.ok(shown.includes("Working (1)"));
    const fullWork = rowById(panel, "ses_full_work");
    assert.equal(fullWork.percent, "105%");
    assert.equal(fullWork.percentage, 100, "the ring caps at 100");
    assert.equal(fullWork.markColor, "status-danger");
    assert.equal(fullWork.percentColor, "status-danger");
    assert.deepEqual(fullWork.sentences, ["Full. Compacts when this turn ends."]);
    assert.deepEqual(rowById(panel, "ses_full_idle").sentences, ["Full, and no compact is scheduled."]);
    assert.deepEqual(rowById(panel, "ses_full_timer").sentences, [
        "Full. Compacts in 1 min unless you use it.",
    ]);
    const compacting = rowById(panel, "ses_full_compacting");
    assert.equal(compacting.mark, "loader");
    assert.equal(compacting.percent, "110%");
    assert.equal(compacting.percentage, undefined);
});

test("a full session says only Full. when its compaction gate is off", async (t) => {
    const now = 10400000;
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_parent_off",
                title: "Parent gate off",
                state: "busy",
                context: full(110),
                thresholdCompact: false,
            }),
            snapshotFixture({
                sessionID: "ses_sub_off",
                title: "Subagent gate off",
                state: "busy",
                isSubagent: true,
                context: full(110),
                thresholdCompact: true,
                compactSubagents: false,
            }),
            snapshotFixture({
                sessionID: "ses_sub_on",
                title: "Subagent gate on",
                state: "busy",
                isSubagent: true,
                context: full(110),
                thresholdCompact: true,
                compactSubagents: true,
            }),
        ],
    });
    const panel = render();
    assert.deepEqual(rowById(panel, "ses_parent_off").sentences, ["Full."]);
    assert.deepEqual(rowById(panel, "ses_sub_off").sentences, ["Full."]);
    assert.deepEqual(rowById(panel, "ses_sub_on").sentences, ["Full. Compacts when this turn ends."]);
});

test("a subagent that needs attention moves its parent and opens folded", async (t) => {
    const now = 10500000;
    const sub = (id, title, ms) => ({
        sessionID: id,
        title,
        agent: "explore",
        startedAt: now - ms,
        elapsedMs: ms,
        idle: { armed: false, minTokens: 0 },
    });
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_parent",
                title: "Parent",
                context: full(30),
                subagents: [sub("ses_hot_child", "Hot child", 1000)],
            }),
            snapshotFixture({
                sessionID: "ses_hot_child",
                title: "Hot child",
                parentID: "ses_parent",
                isSubagent: true,
                state: "busy",
                context: full(100),
            }),
            snapshotFixture({
                sessionID: "ses_quiet",
                title: "Quiet parent",
                context: full(20),
                subagents: [sub("ses_quiet_child", "Quiet child", 2000)],
            }),
        ],
    });
    const panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("Needs attention (1)"));
    assert.deepEqual(rowIdsOf(panel), ["ses_parent", "ses_hot_child", "ses_quiet"]);
    const parent = rowById(panel, "ses_parent");
    assert.equal(parent.nested, false);
    assert.deepEqual(parent.sentences, ["A subagent needs attention."]);
    const child = rowById(panel, "ses_hot_child");
    assert.equal(child.nested, true);
    assert.ok(child.facts.includes("Subagent"));
    assert.deepEqual(child.sentences, ["Full.", "Running for 1 s."]);
    assert.ok(button(panel, "Hide 1 running subagent"));
    assert.ok(button(panel, "Show 1 running subagent"));
});

test("percent can exceed 100 while the ring and detail ring cap at 100", async (t) => {
    const now = 10600000;
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_over",
                title: "Over the window",
                state: "busy",
                context: { tokens: 260000, window: 200000, over: true },
            }),
        ],
    });
    let panel = render();
    const row = rowById(panel, "ses_over");
    assert.equal(row.percent, "130%");
    assert.equal(row.percentage, 100);
    row.press();
    panel = render();
    const shown = texts(panel).join("\n");
    assert.ok(shown.includes("130% \u00b7 260k of 200k tokens"));
    const ring = progressCircleNode(panel);
    assert.equal(props(ring).percentage, 100);
    assert.equal(props(ring).size, 36);
});

test("unknown window and missing token count show a dash and explain the amount", async (t) => {
    const now = 10700000;
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_nowindow",
                title: "No window",
                state: "busy",
                context: { tokens: 212000, window: null, over: false },
            }),
            snapshotFixture({
                sessionID: "ses_notokens",
                title: "No count",
                state: "busy",
                context: {},
            }),
        ],
    });
    const panel = render();
    const noWindow = rowById(panel, "ses_nowindow");
    assert.equal(noWindow.percent, "\u2013");
    assert.equal(noWindow.percentage, 0);
    assert.ok(noWindow.facts.includes("212k tokens, window size unknown"));
    const noTokens = rowById(panel, "ses_notokens");
    assert.equal(noTokens.percent, "\u2013");
    assert.equal(noTokens.percentage, 0);
    assert.ok(noTokens.facts.includes("No token count yet"));
    assert.deepEqual(noTokens.sentences, ["The count appears after the first reply."]);
});

test("duplicate long titles get cut, an ID suffix, and a last-reply line", async (t) => {
    const now = 10800000;
    const longTitle =
        "Migrate the customer notification pipeline to the new queue and keep retries in order part one";
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_dup_abcd",
                title: longTitle,
                directory: "/repo",
                agent: "builder",
                state: "busy",
                context: full(20, { lastStepAt: now - 120000 }),
            }),
            snapshotFixture({
                sessionID: "ses_dup_9x2q",
                title: longTitle,
                directory: "/repo",
                agent: "builder",
                state: "busy",
                context: full(30),
            }),
        ],
    });
    let panel = render();
    const first = rowById(panel, "ses_dup_abcd");
    const second = rowById(panel, "ses_dup_9x2q");
    assert.ok(first.title.startsWith("Migrate the customer"));
    assert.ok(first.title.includes("\u2026"));
    assert.ok(first.title.includes("part one"));
    assert.ok(first.title.endsWith("(ID \u2026abcd)"));
    assert.ok(second.title.endsWith("(ID \u20269x2q)"));
    assert.ok(first.facts.includes("last reply 2 min ago"));
    assert.ok(second.facts.includes("no reply yet"));
    first.press();
    panel = render();
    assert.ok(texts(panel).join("\n").includes(longTitle + " (ID \u2026abcd)"));
});

test("next steps cover full, warnings off, idle off, and retry states", async (t) => {
    const now = 10900000;
    const { render } = await openRows(t, now, [], {
        "/repo": [
            snapshotFixture({
                sessionID: "ses_warn_off",
                title: "Warnings off",
                state: "busy",
                context: { tokens: 100000, window: 400000, warnTokens: null, warnPercent: null, over: false },
            }),
            snapshotFixture({
                sessionID: "ses_idle_off",
                title: "Idle off",
                context: full(20),
                idle: { armed: false, minTokens: 200000, reason: "Idle Compact is off" },
            }),
            snapshotFixture({
                sessionID: "ses_sub_idle_off",
                title: "Subagent idle off",
                isSubagent: true,
                context: full(20),
                idle: { armed: false, minTokens: 200000, reason: "Off for subagents" },
            }),
            snapshotFixture({
                sessionID: "ses_retry",
                title: "Retrying",
                state: "retry",
            }),
        ],
    });
    const panel = render();
    assert.deepEqual(rowById(panel, "ses_warn_off").sentences, ["Warnings are off."]);
    assert.deepEqual(rowById(panel, "ses_idle_off").sentences, [
        "Won't compact while idle (turned off).",
    ]);
    assert.deepEqual(rowById(panel, "ses_sub_idle_off").sentences, [
        "Won't compact while idle (off for subagents).",
    ]);
    assert.deepEqual(rowById(panel, "ses_retry").sentences, ["Retrying after an error."]);
});

test("session settings sit in cards and Compact model says Session model with its menu unchanged", async () => {
    const { host, render } = await openPanel({
        snapshots: [snapshotFixture()],
        overrides: {
            ses_1: { idleCompactMinutes: 15, idleCompactSubagents: true, compactModel: null },
        },
    });
    const panel = await renderSettled(render);
    const card = findNode(
        panel,
        (node) => node.kind === "col" && props(node).key === "cw-settings-card:When idle"
    );
    assert.ok(card, "the When idle card exists");
    assert.equal(props(card).fill, "surface-2");
    assert.equal(props(card).border, "border-weak");
    assert.equal(props(card).radius, 6);
    assert.ok(
        findNode(card, (node) => node.kind === "divider"),
        "rows in a card are separated by dividers"
    );
    const label = findNode(panel, (node) => node.kind === "text" && node.args[0] === "Compact model");
    assert.equal(props(label).noWrap, true, "setting labels do not wrap");
    assert.equal(pickLabel(panel, "ses_1", "compactModel"), "Session model");
    const own = findNode(panel, (node) => node.kind === "text" && node.args[0] === "Own setting");
    assert.equal(props(own).color, "accent");
    assert.ok(texts(panel).join("\n").includes("Global: Session model"));
    const spec = await openMenu(host, pickNode(panel, "ses_1", "compactModel"), null);
    assert.equal(spec.items[0].title, "Use global (Session model)");
    const same = spec.items.find((item) => item.title === "Same as session model");
    assert.ok(same, "the menu keeps Same as session model");
    assert.equal(same.checked, true);
});

test("an orphan running subagent gets its own row with its project", async (t) => {
    const now = 11000000;
    const { render } = await openRows(
        t,
        now,
        [listedSession("ses_other", "/repo")],
        {
            "/repo": [
                snapshotFixture({
                    sessionID: "ses_parent",
                    title: "Unlisted parent",
                    subagents: [
                        {
                            sessionID: "ses_orphan",
                            title: "Orphan child",
                            agent: "explore",
                            startedAt: now - 5000,
                            elapsedMs: 5000,
                            idle: { armed: false, minTokens: 0 },
                        },
                    ],
                }),
                snapshotFixture({
                    sessionID: "ses_orphan",
                    title: "Orphan child",
                    parentID: "ses_parent",
                    isSubagent: true,
                    state: "busy",
                    context: full(20),
                }),
            ],
        }
    );
    const panel = render();
    assert.deepEqual(rowIdsOf(panel), ["ses_orphan"]);
    const row = rowById(panel, "ses_orphan");
    assert.ok(row.facts.includes("Subagent"));
    assert.ok(row.facts.includes("repo"), "the orphan row carries its project");
    assert.ok(row.help.includes("/repo"), "the tooltip keeps its folder");
    assert.deepEqual(row.sentences, ["Running for 5 s."]);
});

test("a nested running subagent folds under its closest listed parent", async (t) => {
    const now = 11100000;
    const { render } = await openRows(
        t,
        now,
        [
            listedSession("ses_top", "/repo"),
            listedSession("ses_mid", "/repo", { parentId: "ses_top" }),
        ],
        {
            "/repo": [
                snapshotFixture({
                    sessionID: "ses_top",
                    title: "Top session",
                    state: "busy",
                    context: full(20),
                }),
                snapshotFixture({
                    sessionID: "ses_mid",
                    title: "Mid subagent",
                    parentID: "ses_top",
                    isSubagent: true,
                    state: "busy",
                    context: full(10),
                    subagents: [
                        {
                            sessionID: "ses_leaf",
                            title: "Leaf",
                            agent: "explore",
                            startedAt: now - 2000,
                            elapsedMs: 2000,
                            idle: { armed: false, minTokens: 0 },
                        },
                    ],
                }),
            ],
        }
    );
    const panel = render();
    assert.deepEqual(rowIdsOf(panel), ["ses_top", "ses_mid"], "the leaf is folded, not a top-level row");
    assert.ok(
        findNode(panel, (node) => node.kind === "button" && props(node).key === "cw-fold:ses_mid"),
        "the leaf folds under its listed parent"
    );
    assert.equal(
        findNode(panel, (node) => node.kind === "button" && props(node).key === "cw-fold:ses_top"),
        null,
        "the leaf does not skip to the topmost listed ancestor"
    );
});

test("session page running subagents use the 280 px next-step column from 800 px", async (t) => {
    const now = 11200000;
    t.mock.method(Date, "now", () => now);
    const fixture = snapshotFixture({
        context: full(20),
        subagents: [
            {
                sessionID: "ses_child",
                title: "Explore repo",
                agent: "explore",
                startedAt: now - 65000,
                elapsedMs: 65000,
                idle: { armed: false, minTokens: 0 },
            },
        ],
    });
    const { render } = await openPanel({ snapshots: [fixture] }, { width: 900 });
    const wide = rowById(render(), "ses_child");
    assert.equal(wide.nextInColumn, false, "from 800 px the next step is a sibling column");
    assert.equal(wide.nextWidth, 280);
    const narrow = rowById(render({ width: 360 }), "ses_child");
    assert.equal(narrow.nextInColumn, true, "below 800 px the next step sits under the title");
    assert.equal(narrow.nextWidth, "full");
});

test("pinned-server snapshots without gate fields fall back to global and session settings", async (t) => {
    const now = 11300000;
    const sub = (id) => ({ sessionID: id, title: id, agent: "explore", startedAt: now - 5000, elapsedMs: 5000, idle: { armed: false, minTokens: 0 } });
    const pinned = (fixture) => {
        delete fixture.thresholdCompact;
        delete fixture.compactSubagents;
        return fixture;
    };
    const { render, host } = await openRows(
        t,
        now,
        [
            listedSession("ses_root", "/repo"),
            listedSession("ses_off", "/repo"),
            listedSession("ses_p0", "/repo"),
            listedSession("ses_p1", "/repo"),
        ],
        {
            "/repo": [
                pinned(snapshotFixture({ sessionID: "ses_root", title: "Root", state: "busy", context: full(100) })),
                Object.assign(pinned(snapshotFixture({ sessionID: "ses_off", title: "Root off", state: "busy", context: full(100) })), { thresholdCompact: false }),
                pinned(snapshotFixture({ sessionID: "ses_p0", title: "P0", state: "busy", context: full(10), subagents: [sub("ses_s0")] })),
                pinned(snapshotFixture({ sessionID: "ses_s0", title: "S0", parentID: "ses_p0", isSubagent: true, state: "busy", context: full(100) })),
                pinned(snapshotFixture({ sessionID: "ses_p1", title: "P1", state: "busy", context: full(10), overrideCount: 1, subagents: [sub("ses_s1")] })),
                pinned(snapshotFixture({ sessionID: "ses_s1", title: "S1", parentID: "ses_p1", isSubagent: true, state: "busy", context: full(100), overrideCount: 1 })),
            ],
        },
        { settings: { thresholdCompact: true, compactSubagents: false }, overrides: { ses_p1: { compactSubagents: true } } }
    );
    await settle();
    let panel = render();
    await settle();
    panel = render();
    assert.ok(rowById(panel, "ses_root").sentences.includes("Full. Compacts when this turn ends."));
    assert.ok(rowById(panel, "ses_off").sentences.includes("Full."), "a snapshot field still wins when present");
    assert.ok(rowById(panel, "ses_s0").sentences.includes("Full."), "global Include subagents off means a full subagent does not compact");
    assert.ok(rowById(panel, "ses_s1").sentences.includes("Full. Compacts when this turn ends."), "a session override enables subagent compaction");
    assert.equal(typeof host, "object");
});

test("pinned-server root fallback follows the global Warn and compact setting", async (t) => {
    const now = 11400000;
    const fixture = snapshotFixture({ sessionID: "ses_root", title: "Root", state: "busy", context: full(100) });
    delete fixture.thresholdCompact;
    delete fixture.compactSubagents;
    const { render } = await openRows(t, now, [listedSession("ses_root", "/repo")], { "/repo": [fixture] }, {
        settings: { thresholdCompact: false, compactSubagents: false },
    });
    render();
    await settle();
    const panel = render();
    assert.ok(rowById(panel, "ses_root").sentences.includes("Full."), "global Warn and compact off");
});

test("narrow rows wrap long titles to two lines and keep the distinguishing end", async (t) => {
    const now = 11500000;
    const long = "Migrate the customer notification pipeline to the new queue and keep retries in order, ";
    const { render } = await openRows(
        t,
        now,
        [listedSession("ses_part1", "/repo"), listedSession("ses_part2", "/repo")],
        {
            "/repo": [
                snapshotFixture({
                    sessionID: "ses_part1",
                    title: long + "part 1: email",
                    state: "busy",
                    context: full(20),
                }),
                snapshotFixture({
                    sessionID: "ses_part2",
                    title: long + "part 2: push",
                    state: "busy",
                    context: full(20),
                }),
            ],
        }
    );
    const panel = render({ width: 360 });
    const first = rowById(panel, "ses_part1");
    const second = rowById(panel, "ses_part2");
    assert.ok(first.title.includes("part 1: email"));
    assert.ok(second.title.includes("part 2: push"));
    for (const id of ["ses_part1", "ses_part2"]) {
        const node = findNode(
            panel,
            (item) => item.kind === "text" && props(item).key === "cw-row-title:" + id
        );
        assert.equal(props(node).wrap, true, "the row title wraps instead of clipping on one line");
        assert.equal(props(node).maxLines, 2, "the row title stops at two lines");
        assert.equal(props(node).truncate, true);
        assert.equal(props(node).noWrap, undefined);
    }
});

test("nested subagent rows sit in a padded inset wrapper without full-width margins", async (t) => {
    const now = 11600000;
    const { render } = await openRows(
        t,
        now,
        [listedSession("ses_root", "/repo")],
        {
            "/repo": [
                snapshotFixture({
                    sessionID: "ses_root",
                    title: "Root session",
                    state: "busy",
                    context: full(20),
                    subagents: [
                        {
                            sessionID: "ses_child",
                            title: "Read every storage caller and list the unsafe ones",
                            agent: "research",
                            startedAt: now - 5000,
                            elapsedMs: 5000,
                            idle: { armed: false, minTokens: 0 },
                        },
                    ],
                }),
                snapshotFixture({
                    sessionID: "ses_child",
                    title: "Read every storage caller and list the unsafe ones",
                    parentID: "ses_root",
                    isSubagent: true,
                    state: "busy",
                    context: full(20),
                }),
            ],
        }
    );
    let panel = render({ width: 360 });
    button(panel, "Show 1 running subagent").onPress();
    panel = render({ width: 360 });
    const wrapper = findNode(
        panel,
        (node) => node.kind === "col" && props(node).key === "cw-subagent-wrap:ses_root"
    );
    assert.ok(wrapper, "the inset has a padded wrapper");
    assert.equal(props(wrapper).w, "full");
    assert.equal(props(wrapper).pl, 16);
    assert.equal(props(wrapper).pr, 8);
    assert.equal(props(wrapper).ml, undefined);
    assert.equal(props(wrapper).mr, undefined);
    const inset = findNode(
        panel,
        (node) => node.kind === "col" && props(node).key === "cw-subagent-inset:ses_root"
    );
    assert.ok(inset);
    assert.equal(props(inset).w, "full");
    assert.equal(props(inset).ml, undefined, "full width plus margins would overflow the card");
    assert.equal(props(inset).mr, undefined);
    const titleNode = findNode(
        panel,
        (item) => item.kind === "text" && props(item).key === "cw-row-title:ses_child"
    );
    assert.equal(props(titleNode).wrap, true);
    assert.equal(props(titleNode).maxLines, 2);
});
