// Context Watch settings: a native Settings page for the Context Watch server plugin's
// thresholds, sidebar visibility, verbose logging, compact model, and warning message.
// The server plugin owns storage and validation; this page reads and writes it over RPC.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const PAGE_ID = "fazuh-context-watch";

function errorText(error) {
    if (error && error.message) return String(error.message);
    return String(error || "Request failed");
}

function settingOn(settings, key) {
    if (settings && settings[key] !== undefined) return settings[key] === true;
    return key !== "verbose";
}

function editorText(value) {
    return value === null || value === undefined ? "" : String(value);
}

function modelValue(ref) {
    if (!ref || typeof ref !== "object") return "";
    if (typeof ref.providerID !== "string" || typeof ref.id !== "string") return "";
    if (ref.providerID.length === 0 || ref.id.length === 0) return "";
    return JSON.stringify([ref.providerID, ref.id]);
}

function modelRef(value, current) {
    if (value === "" || value === null || value === undefined) return null;
    let pair;
    try {
        pair = JSON.parse(value);
    } catch {
        return undefined;
    }
    if (!Array.isArray(pair) || pair.length !== 2) return undefined;
    if (typeof pair[0] !== "string" || typeof pair[1] !== "string") return undefined;
    if (pair[0].length === 0 || pair[1].length === 0) return undefined;
    const ref = { providerID: pair[0], id: pair[1] };
    if (
        current &&
        typeof current === "object" &&
        current.providerID === ref.providerID &&
        current.id === ref.id &&
        typeof current.variant === "string" &&
        current.variant.length > 0
    ) {
        ref.variant = current.variant;
    }
    return ref;
}

function parseField(field, raw) {
    const text = raw.trim();
    if (field.nullable && text === "") return { ok: true, value: null };
    if (text === "") return { ok: false, error: field.title + " must be a positive number." };
    const value = Number(text);
    if (!Number.isFinite(value) || value <= 0) {
        return { ok: false, error: field.title + " must be a positive number." };
    }
    return { ok: true, value: value };
}

function fieldChanged(field, value, settings) {
    const current = settings ? settings[field.key] : undefined;
    if (value === null) return current !== null && current !== undefined;
    return current !== value;
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Models = ctx.GetService("Models");
    const Layout = ctx.GetService("Layout");
    const changed = ctx.CreateSignal();
    if (Models && Models.Changed && typeof Models.Changed.Connect === "function") {
        Models.Changed.Connect(() => changed.Fire());
    }
    const warnPercentEditor = ctx.CreateEditor();
    const warnTokensEditor = ctx.CreateEditor();
    const windowTokensEditor = ctx.CreateEditor();
    const rearmPercentEditor = ctx.CreateEditor();
    const rearmTokensEditor = ctx.CreateEditor();
    const messageEditor = ctx.CreateEditor();

    const numericFields = [
        {
            key: "warnPercent",
            title: "Warn percent",
            note: "Fraction of the context window that triggers a warning; leave blank to disable the percent band.",
            placeholder: "0.77",
            nullable: true,
            editor: warnPercentEditor,
        },
        {
            key: "warnTokens",
            title: "Warn tokens",
            note: "Token count that triggers a warning; leave blank to disable the tokens band.",
            placeholder: "150000",
            nullable: true,
            editor: warnTokensEditor,
        },
        {
            key: "windowTokens",
            title: "Window tokens",
            note: "Override the model context window in tokens; leave blank to use the model default.",
            placeholder: "Model default",
            nullable: true,
            editor: windowTokensEditor,
        },
        {
            key: "rearmPercent",
            title: "Rearm percent",
            note: "Percentage points the context must rise before warning again.",
            placeholder: "5",
            nullable: false,
            editor: rearmPercentEditor,
        },
        {
            key: "rearmTokens",
            title: "Rearm tokens",
            note: "Tokens the context must rise before warning again.",
            placeholder: "5000",
            nullable: false,
            editor: rearmTokensEditor,
        },
    ];
    const messageField = {
        key: "message",
        title: "Message",
        note: "Template for the warning injected into the session.",
        placeholder: "Warning text using {usage}, {percent}, {tokens}, {window}",
        editor: messageEditor,
    };

    const states = {};
    let settingsLoadKey = null;
    let editorsKey = null;

    function stateKeyOf(sid, directory) {
        return sid + "\n" + directory;
    }

    function compactModelOptions(current) {
        const options = [{ value: "", label: "Same as session model" }];
        const seen = new Set();
        const entries = Models && typeof Models.List === "function" ? Models.List() : [];
        for (const entry of entries || []) {
            if (!entry || typeof entry.providerId !== "string" || typeof entry.modelId !== "string") continue;
            const value = modelValue({ providerID: entry.providerId, id: entry.modelId });
            if (!value || seen.has(value)) continue;
            seen.add(value);
            const provider = entry.providerName || entry.providerId;
            const model = entry.name || entry.modelId;
            options.push({ value: value, label: provider + " · " + model });
        }
        if (current && typeof current === "object") {
            const value = modelValue(current);
            if (value && !seen.has(value)) {
                let provider = current.providerID;
                let model = current.id;
                if (Models && typeof Models.Get === "function") {
                    try {
                        const info = Models.Get(current.providerID, current.id);
                        if (info && typeof info.providerName === "string" && info.providerName.length > 0) {
                            provider = info.providerName;
                        }
                        if (info && typeof info.modelName === "string" && info.modelName.length > 0) {
                            model = info.modelName;
                        }
                    } catch {
                        // Keep the raw ids when the catalog cannot name the model.
                    }
                }
                options.push({ value: value, label: provider + " · " + model });
            }
        }
        return options;
    }

    function settingsState(key) {
        if (!states[key]) {
            states[key] = {
                settings: null,
                loading: false,
                busy: false,
                error: null,
                fieldErrors: {},
                generation: 0,
            };
        }
        return states[key];
    }

    function populateEditors(settings) {
        for (const field of numericFields) field.editor.SetText(editorText(settings[field.key]));
        messageEditor.SetText(editorText(settings.message));
    }

    function editorVersions() {
        return numericFields.map((field) => field.editor.Version()).concat([messageEditor.Version()]).join(",");
    }

    async function rpc(method, input, directory) {
        const path = "/api/rpc/context-watch/" + method + "?location%5Bdirectory%5D=" + Server.EncodeUri(directory);
        const response = await Server.RequestAsync("POST", path, { input });
        if (!response || !response.ok) {
            return [null, response ? response.error || response.text || "Request failed" : "Server unavailable"];
        }
        const result = response.json;
        if (!result || typeof result !== "object") return [null, "Invalid server response"];
        const output = result.output || (result.data && typeof result.data === "object" ? result.data.output : null);
        if (!output || typeof output !== "object") return [null, "Invalid RPC response"];
        return [output, null];
    }

    async function load(key, sid, directory) {
        const s = settingsState(key);
        s.generation += 1;
        const generation = s.generation;
        s.loading = true;
        s.error = null;
        changed.Fire();
        try {
            const [settings, err] = await rpc("getSettings", {}, directory);
            if (s.generation !== generation) return;
            if (err || !settings) {
                s.error = err || "Failed to load settings";
                return;
            }
            s.settings = settings;
            s.fieldErrors = {};
        } catch (error) {
            if (s.generation === generation) s.error = errorText(error);
        } finally {
            if (s.generation === generation) {
                s.loading = false;
                changed.Fire();
            }
        }
    }

    function refresh(key, sid, directory) {
        task.spawn(() => load(key, sid, directory));
    }

    async function writeSetting(key, sid, directory, settingKey, value) {
        const s = settingsState(key);
        if (!s.settings || s.busy) return false;
        s.busy = true;
        s.error = null;
        changed.Fire();
        try {
            const [result, err] = await rpc("setSetting", { key: settingKey, value: value }, directory);
            if (err || !result || !result.ok) {
                s.error = err || (result && result.error) || "Save failed";
                return false;
            }
            s.settings[settingKey] = value;
            return true;
        } catch (error) {
            s.error = errorText(error);
            return false;
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    function collectChanges(s) {
        const changes = [];
        const errors = {};
        for (const field of numericFields) {
            const parsed = parseField(field, field.editor.Text());
            if (!parsed.ok) {
                errors[field.key] = parsed.error;
                continue;
            }
            if (fieldChanged(field, parsed.value, s.settings)) changes.push({ key: field.key, value: parsed.value });
        }
        const message = messageEditor.Text();
        if (message.trim().length === 0) errors.message = "Message must be a non-empty string.";
        else if (message !== editorText(s.settings.message)) changes.push({ key: "message", value: message });
        return { changes: changes, errors: errors };
    }

    async function saveFields(key, sid, directory) {
        const s = settingsState(key);
        if (!s.settings || s.busy) return;
        const checked = collectChanges(s);
        if (Object.keys(checked.errors).length > 0) {
            s.fieldErrors = checked.errors;
            s.error = null;
            changed.Fire();
            return;
        }
        s.fieldErrors = {};
        s.error = null;
        if (checked.changes.length === 0) {
            changed.Fire();
            return;
        }
        s.busy = true;
        changed.Fire();
        try {
            for (const change of checked.changes) {
                const [result, err] = await rpc("setSetting", { key: change.key, value: change.value }, directory);
                if (err || !result || !result.ok) {
                    s.error = err || (result && result.error) || "Save failed";
                    return;
                }
                s.settings[change.key] = change.value;
            }
        } catch (error) {
            s.error = errorText(error);
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    function renderSettings(v) {
        const routed = Sessions.Routed();
        const sid = routed ? routed.id : null;
        const directory = routed ? routed.directory : null;
        const key = sid ? stateKeyOf(sid, directory) : null;
        const s = key ? settingsState(key) : null;
        if (s && !s.settings && !s.loading) {
            if (settingsLoadKey !== key) {
                settingsLoadKey = key;
                refresh(key, sid, directory);
            }
        }
        if (s && s.settings && editorsKey !== key) {
            populateEditors(s.settings);
            editorsKey = key;
        }
        const version =
            (key || "") +
            ":" +
            changed.Version() +
            ":" +
            editorVersions() +
            ":" +
            (s && s.settings ? "loaded" : "unloaded") +
            ":" +
            (s && s.loading ? "loading" : "");
        return v.Memo("context-watch-settings", version, () => {
            const disabled = !s || !s.settings || s.busy;
            const compactModel = s && s.settings ? s.settings.compactModel : null;
            const compactRow = () =>
                ui.settingsRow(
                    {
                        id: "context-watch-setting-compactModel",
                        title: "Compact model",
                        description: "Model for manual compact_context compaction; auto-compaction keeps the session model.",
                    },
                    ui.select({
                        value: modelValue(compactModel),
                        options: compactModelOptions(compactModel),
                        disabled: disabled,
                        onChange: (event) => {
                            const next = modelRef(event.value, compactModel);
                            if (next === undefined) return;
                            task.spawn(() => writeSetting(key, sid, directory, "compactModel", next));
                        },
                    })
                );
            const switchRow = (setting) =>
                ui.settingsRow(
                    { id: "context-watch-setting-" + setting.key, title: setting.title, description: setting.note },
                    ui.switch({
                        checked: settingOn(s && s.settings, setting.key),
                        disabled: disabled,
                        label: setting.title,
                        onChange: (event) => {
                            task.spawn(() => writeSetting(key, sid, directory, setting.key, event.checked));
                        },
                    })
                );
            const fieldRow = (field) => {
                const error = s && s.fieldErrors ? s.fieldErrors[field.key] : null;
                const control = [
                    ui.field({
                        label: field.title,
                        editor: field.editor,
                        placeholder: field.placeholder,
                        disabled: disabled,
                        invalid: !!error,
                        onSubmit: () => task.spawn(() => saveFields(key, sid, directory)),
                    }),
                ];
                if (error) control.push(ui.text(error, { size: 12, color: "status-danger", wrap: true }));
                return ui.settingsRow(
                    { id: "context-watch-setting-" + field.key, title: field.title, description: field.note },
                    control.length === 1 ? control[0] : ui.col({ gap: 4 }, control)
                );
            };
            const children = [];
            if (!s) {
                children.push(ui.text("Open a session to change Context Watch settings.", { size: 12, color: "text-weak", wrap: true }));
            } else if (!s.settings && s.error) {
                children.push(ui.text(s.error, { size: 12, color: "status-danger", wrap: true }));
                children.push(
                    ui.button({
                        text: "Retry",
                        variant: "ghost-muted",
                        size: "small",
                        onPress: () => {
                            settingsLoadKey = key;
                            refresh(key, sid, directory);
                        },
                    })
                );
            }
            if (s && s.settings && s.error) {
                children.push(ui.text(s.error, { size: 12, color: "status-danger", wrap: true }));
            }
            children.push(
                ui.settingsList({ title: "General", w: "full" }, [
                    switchRow({ key: "sidebar", title: "Sidebar", note: "Show Context Watch in the TUI sidebar" }),
                    switchRow({ key: "verbose", title: "Verbose logging", note: "Log every context warning" }),
                ])
            );
            children.push(ui.settingsList({ title: "Compaction", w: "full" }, [compactRow()]));
            children.push(ui.settingsList({ title: "Thresholds", w: "full" }, numericFields.map(fieldRow)));
            const messageError = s && s.fieldErrors ? s.fieldErrors.message : null;
            const messageControl = [
                ui.field({
                    label: messageField.title,
                    editor: messageField.editor,
                    multiline: true,
                    minH: 96,
                    grow: 1,
                    shrink: true,
                    minW: 0,
                    placeholder: messageField.placeholder,
                    disabled: disabled,
                    invalid: !!messageError,
                    onSubmit: () => task.spawn(() => saveFields(key, sid, directory)),
                }),
            ];
            if (messageError) messageControl.push(ui.text(messageError, { size: 12, color: "status-danger", wrap: true }));
            children.push(
                ui.settingsList({ title: "Message", w: "full" }, [
                    ui.settingsRow(
                        { id: "context-watch-setting-message", title: messageField.title, description: messageField.note },
                        messageControl.length === 1 ? messageControl[0] : ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, messageControl)
                    ),
                ])
            );
            children.push(
                ui.row({ gap: 8, wrap: true }, [
                    ui.button({
                        text: "Save",
                        variant: "neutral",
                        size: "small",
                        disabled: disabled,
                        loading: s ? s.busy : false,
                        onPress: () => task.spawn(() => saveFields(key, sid, directory)),
                    }),
                ])
            );
            return ui.col({ w: "full", gap: 16 }, children);
        });
    }

    ctx.AddCommand({
        id: "settings",
        title: "Context Watch settings",
        group: "View",
        run: () => Layout.OpenSettings(PAGE_ID),
    });

    ctx.AddSettingsPage({
        id: PAGE_ID,
        icon: "status",
        title: "Context Watch",
        description: "Thresholds, sidebar visibility, verbose logging, compact model, and warning message for Context Watch.",
        entries: [
            { id: "context-watch-setting-sidebar", title: "Sidebar" },
            { id: "context-watch-setting-verbose", title: "Verbose logging" },
            { id: "context-watch-setting-compactModel", title: "Compact model" },
            { id: "context-watch-setting-warnPercent", title: "Warn percent" },
            { id: "context-watch-setting-warnTokens", title: "Warn tokens" },
            { id: "context-watch-setting-windowTokens", title: "Window tokens" },
            { id: "context-watch-setting-rearmPercent", title: "Rearm percent" },
            { id: "context-watch-setting-rearmTokens", title: "Rearm tokens" },
            { id: "context-watch-setting-message", title: "Message" },
        ],
        render: (v) => renderSettings(v),
    });
});
