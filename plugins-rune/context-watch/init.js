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

function fieldErrorMessage(field, nonNegative) {
    return field.title + (nonNegative
        ? " must be a number greater than or equal to 0."
        : " must be a positive number.");
}

function parseField(field, raw) {
    const text = raw.trim();
    if (field.nullable && text === "") return { ok: true, value: null };
    const nonNegative = field.nonNegative === true;
    if (text === "") return { ok: false, error: fieldErrorMessage(field, nonNegative) };
    const value = Number(text);
    const valid = Number.isFinite(value) && (nonNegative ? value >= 0 : value > 0);
    if (!valid) {
        return { ok: false, error: fieldErrorMessage(field, nonNegative) };
    }
    return { ok: true, value: value };
}

function idleByModelMap(settings) {
    const map = settings ? settings.idleCompactByModel : null;
    if (!map || typeof map !== "object" || Array.isArray(map)) return {};
    const out = {};
    for (const key of Object.keys(map)) {
        const value = map[key];
        if (key.length === 0) continue;
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
        out[key] = value;
    }
    return out;
}

function idleMapsEqual(a, b) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
        if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false;
    }
    return true;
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
    const idleCompactMinutesEditor = ctx.CreateEditor();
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
    const idleCompactMinutesField = {
        key: "idleCompactMinutes",
        title: "Idle compact minutes",
        note: "Compact an idle session after this many minutes; 0 disables idle compaction.",
        placeholder: "5",
        nullable: false,
        nonNegative: true,
        editor: idleCompactMinutesEditor,
    };
    const idleRowMinutesField = {
        title: "Minutes",
        nonNegative: true,
    };
    const numberFields = [idleCompactMinutesField].concat(numericFields);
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
    let nextIdleRowId = 1;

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

    function idleModelKey(entry) {
        if (!entry || typeof entry.providerId !== "string" || typeof entry.modelId !== "string") return "";
        if (entry.providerId.length === 0 || entry.modelId.length === 0) return "";
        return entry.providerId + "/" + entry.modelId;
    }

    function idleModelOptions(current) {
        const options = [{ value: "", label: "Choose model" }];
        const seen = new Set();
        const entries = Models && typeof Models.List === "function" ? Models.List() : [];
        for (const entry of entries || []) {
            const value = idleModelKey(entry);
            if (!value || seen.has(value)) continue;
            seen.add(value);
            const provider = entry.providerName || entry.providerId;
            const model = entry.name || entry.modelId;
            options.push({ value: value, label: provider + " · " + model });
        }
        if (typeof current === "string" && current.length > 0 && !seen.has(current)) {
            const slash = current.indexOf("/");
            let provider = slash >= 0 ? current.slice(0, slash) : current;
            let model = slash >= 0 ? current.slice(slash + 1) : current;
            if (slash > 0 && Models && typeof Models.Get === "function") {
                try {
                    const info = Models.Get(provider, model);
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
            options.push({ value: current, label: provider + " · " + model });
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
                idleRows: null,
                idleErrors: null,
                generation: 0,
            };
        }
        return states[key];
    }

    function rebuildIdleDraft(s, settings) {
        const map = idleByModelMap(settings);
        s.idleRows = Object.keys(map).map((model) => {
            const editor = ctx.CreateEditor();
            editor.SetText(editorText(map[model]));
            const row = { id: nextIdleRowId, model: model, editor: editor };
            nextIdleRowId += 1;
            return row;
        });
        s.idleErrors = null;
    }

    function idleDraftVersion(s) {
        if (!s || !s.idleRows) return "";
        return s.idleRows
            .map((row) => row.id + ":" + row.model + ":" + row.editor.Version())
            .join("|");
    }

    function populateEditors(settings) {
        for (const field of numberFields) field.editor.SetText(editorText(settings[field.key]));
        messageEditor.SetText(editorText(settings.message));
    }

    function editorVersions() {
        return numberFields.map((field) => field.editor.Version()).concat([messageEditor.Version()]).join(",");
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
            if (editorsKey === key) rebuildIdleDraft(s, settings);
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

    function collectIdleByModel(s) {
        const rows = s.idleRows || [];
        const rowErrors = {};
        const section = [];
        const map = {};
        const seen = new Set();
        for (const row of rows) {
            const errors = {};
            const model = typeof row.model === "string" ? row.model : "";
            const parsed = parseField(idleRowMinutesField, row.editor.Text());
            if (model.length === 0) {
                errors.model = "Choose a model.";
            } else if (seen.has(model)) {
                section.push("Duplicate model: " + model + ".");
            } else {
                seen.add(model);
                if (parsed.ok) map[model] = parsed.value;
            }
            if (!parsed.ok) errors.minutes = parsed.error;
            if (Object.keys(errors).length > 0) rowErrors[row.id] = errors;
        }
        const hasErrors = Object.keys(rowErrors).length > 0 || section.length > 0;
        return { map: map, rowErrors: rowErrors, section: section, hasErrors: hasErrors };
    }

    function collectChanges(s) {
        const changes = [];
        const errors = {};
        for (const field of numberFields) {
            const parsed = parseField(field, field.editor.Text());
            if (!parsed.ok) {
                errors[field.key] = parsed.error;
                continue;
            }
            if (fieldChanged(field, parsed.value, s.settings)) changes.push({ key: field.key, value: parsed.value });
        }
        const idle = collectIdleByModel(s);
        const idleErrors = idle.hasErrors ? { rows: idle.rowErrors, section: idle.section } : null;
        if (!idle.hasErrors && !idleMapsEqual(idle.map, idleByModelMap(s.settings))) {
            changes.push({ key: "idleCompactByModel", value: idle.map });
        }
        const message = messageEditor.Text();
        if (message.trim().length === 0) errors.message = "Message must be a non-empty string.";
        else if (message !== editorText(s.settings.message)) changes.push({ key: "message", value: message });
        return { changes: changes, errors: errors, idleErrors: idleErrors };
    }

    async function saveFields(key, sid, directory) {
        const s = settingsState(key);
        if (!s.settings || s.busy) return;
        const checked = collectChanges(s);
        if (Object.keys(checked.errors).length > 0 || checked.idleErrors) {
            s.fieldErrors = checked.errors;
            s.idleErrors = checked.idleErrors;
            s.error = null;
            changed.Fire();
            return;
        }
        s.fieldErrors = {};
        s.idleErrors = null;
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
            rebuildIdleDraft(s, s.settings);
            editorsKey = key;
        } else if (s && s.settings && !s.idleRows) {
            rebuildIdleDraft(s, s.settings);
        }
        const version =
            (key || "") +
            ":" +
            changed.Version() +
            ":" +
            editorVersions() +
            ":" +
            idleDraftVersion(s) +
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
            const idleEditable = () => !!s && !!s.settings && !s.busy;
            const idleByModelBlock = () => {
                const rows = s && s.idleRows ? s.idleRows : [];
                const rowErrors = (s && s.idleErrors && s.idleErrors.rows) || {};
                const sectionErrors = (s && s.idleErrors && s.idleErrors.section) || [];
                const rowNodes = rows.map((row) => {
                    const errors = rowErrors[row.id] || {};
                    const modelError = errors.model || null;
                    const minutesError = errors.minutes || null;
                    const rowChildren = [
                        ui.row({ gap: 8, wrap: true }, [
                            ui.select({
                                value: row.model,
                                options: idleModelOptions(row.model),
                                disabled: disabled,
                                onChange: (event) => {
                                    if (!idleEditable()) return;
                                    const next = event && typeof event.value === "string" ? event.value : "";
                                    if (row.model === next) return;
                                    row.model = next;
                                    s.idleErrors = null;
                                    changed.Fire();
                                },
                            }),
                            ui.field({
                                label: "Minutes",
                                editor: row.editor,
                                placeholder: "5",
                                disabled: disabled,
                                invalid: !!minutesError,
                                onSubmit: () => task.spawn(() => saveFields(key, sid, directory)),
                            }),
                            ui.button({
                                text: "Remove",
                                variant: "ghost-muted",
                                size: "small",
                                disabled: disabled,
                                onPress: () => {
                                    if (!idleEditable() || !s.idleRows) return;
                                    const index = s.idleRows.indexOf(row);
                                    if (index >= 0) s.idleRows.splice(index, 1);
                                    s.idleErrors = null;
                                    changed.Fire();
                                },
                            }),
                        ]),
                    ];
                    if (modelError) {
                        rowChildren.push(ui.text(modelError, { size: 12, color: "status-danger", wrap: true }));
                    }
                    if (minutesError) {
                        rowChildren.push(ui.text(minutesError, { size: 12, color: "status-danger", wrap: true }));
                    }
                    return ui.col({ key: "context-watch-idle-row-" + row.id, w: "full", gap: 4 }, rowChildren);
                });
                const sectionErrorNodes = sectionErrors.map((message) =>
                    ui.text(message, { size: 12, color: "status-danger", wrap: true })
                );
                const controls = rowNodes.concat(
                    [
                        ui.button({
                            text: "Add",
                            variant: "ghost-muted",
                            size: "small",
                            disabled: disabled,
                            onPress: () => {
                                if (!idleEditable()) return;
                                if (!s.idleRows) s.idleRows = [];
                                const editor = ctx.CreateEditor();
                                const row = { id: nextIdleRowId, model: "", editor: editor };
                                nextIdleRowId += 1;
                                s.idleRows.push(row);
                                s.idleErrors = null;
                                changed.Fire();
                            },
                        }),
                    ],
                    sectionErrorNodes
                );
                return ui.col(
                    { key: "setting-context-watch-setting-idleCompactByModel", w: "full", gap: 8, py: 20 },
                    [
                        ui.text("Idle compact by model", { size: 13, weight: "semibold", wrap: true }),
                        ui.text(
                            "Per-model idle compaction overrides in minutes; 0 disables that model and missing models fall back to Idle compact minutes.",
                            { size: 13, color: "text-weak", wrap: true }
                        ),
                    ].concat(controls)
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
            children.push(
                ui.settingsList({ title: "Compaction", w: "full" }, [
                    compactRow(),
                    fieldRow(idleCompactMinutesField),
                    idleByModelBlock(),
                ])
            );
            children.push(ui.settingsList({ title: "Thresholds", w: "full" }, numericFields.map(fieldRow)));
            const messageError = s && s.fieldErrors ? s.fieldErrors.message : null;
            const messageBlock = [
                ui.text(messageField.title, { size: 13, weight: "semibold", wrap: true }),
                ui.text(messageField.note, { size: 13, color: "text-weak", wrap: true }),
                ui.field({
                    label: messageField.title,
                    editor: messageField.editor,
                    w: "full",
                    multiline: true,
                    minH: 96,
                    minW: 0,
                    placeholder: messageField.placeholder,
                    disabled: disabled,
                    invalid: !!messageError,
                    onSubmit: () => task.spawn(() => saveFields(key, sid, directory)),
                }),
            ];
            if (messageError) messageBlock.push(ui.text(messageError, { size: 12, color: "status-danger", wrap: true }));
            children.push(
                ui.settingsList({ title: "Message", w: "full" }, [
                    ui.col({ key: "setting-context-watch-setting-message", w: "full", gap: 8, py: 20 }, messageBlock),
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
        description: "Thresholds, sidebar visibility, verbose logging, compaction, and warning message for Context Watch.",
        entries: [
            { id: "context-watch-setting-sidebar", title: "Sidebar" },
            { id: "context-watch-setting-verbose", title: "Verbose logging" },
            { id: "context-watch-setting-compactModel", title: "Compact model" },
            { id: "context-watch-setting-idleCompactMinutes", title: "Idle compact minutes" },
            { id: "context-watch-setting-idleCompactByModel", title: "Idle compact by model" },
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
