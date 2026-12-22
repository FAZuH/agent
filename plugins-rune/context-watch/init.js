// Context Watch settings: a native Settings page for the Context Watch server plugin's
// thresholds, sidebar visibility, verbose logging, compact model, and warning message.
// The server plugin owns storage and validation; this page reads and writes it over RPC.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const PAGE_ID = "fazuh-context-watch";
const PANEL_ID = "idle";
const PROVIDER_POPULAR_ORDER = [
    "opencode-go",
    "opencode",
    "google-ai-plan",
    "openai",
    "anthropic",
    "claude-agent",
    "github-copilot",
    "google",
    "openrouter",
    "vercel",
];

function errorText(error) {
    if (error && error.message) return String(error.message);
    return String(error || "Request failed");
}

function settingOn(settings, key) {
    if (settings && settings[key] !== undefined) return settings[key] === true;
    return key !== "verbose" && key !== "idleCompactSubagents" && key !== "compactSubagents";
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
    if (field.auto) return field.title + " must be auto or a number greater than or equal to 0.";
    return field.title + (nonNegative
        ? " must be a number greater than or equal to 0."
        : " must be a positive number.");
}

function parseField(field, raw) {
    const text = raw.trim();
    if (field.nullable && text === "") return { ok: true, value: null };
    const nonNegative = field.nonNegative === true;
    if (field.auto && text === "auto") return { ok: true, value: "auto" };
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

function countdownText(ms) {
    const total = Math.ceil(ms / 1000);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = String(total % 60).padStart(2, "0");
    if (hours === 0) return minutes + ":" + seconds;
    return hours + ":" + String(minutes).padStart(2, "0") + ":" + seconds;
}

// Events may wrap their fields once, depending on the server build.
function eventPayload(event) {
    const data = (event && event.data) || {};
    if (data.sessionID !== undefined) return data;
    return data.properties || data.data || {};
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Models = ctx.GetService("Models");
    const Menu = ctx.GetService("Menu");
    const Layout = ctx.GetService("Layout");
    const changed = ctx.CreateSignal();
    if (Models && Models.Changed && typeof Models.Changed.Connect === "function") {
        Models.Changed.Connect(() => changed.Fire());
    }
    const idleCompactMinutesEditor = ctx.CreateEditor();
    const idleCompactMinTokensEditor = ctx.CreateEditor();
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
            note: "Context window fraction that warns; blank disables",
            placeholder: "0.77",
            nullable: true,
            editor: warnPercentEditor,
        },
        {
            key: "warnTokens",
            title: "Warn tokens",
            note: "Token count that warns; blank disables",
            placeholder: "150000",
            nullable: true,
            editor: warnTokensEditor,
        },
        {
            key: "windowTokens",
            title: "Window tokens",
            note: "Override context window; blank uses default",
            placeholder: "Model default",
            nullable: true,
            editor: windowTokensEditor,
        },
        {
            key: "rearmPercent",
            title: "Rearm percent",
            note: "Percentage rise before warning again",
            placeholder: "5",
            nullable: false,
            editor: rearmPercentEditor,
        },
        {
            key: "rearmTokens",
            title: "Rearm tokens",
            note: "Token rise before warning again",
            placeholder: "5000",
            nullable: false,
            editor: rearmTokensEditor,
        },
    ];
    const idleCompactToggleSetting = {
        id: "idleCompact",
        key: "idleCompactMinutes",
        title: "Idle auto-compaction",
        note: "Compact idle sessions after the timeout",
    };
    const idleCompactMinutesField = {
        key: "idleCompactMinutes",
        title: "Idle compact minutes",
        note: "Minutes, or auto to follow the cache lifetime; 0 disables",
        placeholder: "auto",
        nullable: false,
        nonNegative: true,
        auto: true,
        editor: idleCompactMinutesEditor,
    };
    const idleCompactMinTokensField = {
        key: "idleCompactMinTokens",
        title: "Idle compact min tokens",
        note: "Minimum context tokens that arm idle compaction; default 200000",
        placeholder: "200000",
        nullable: false,
        nonNegative: true,
        editor: idleCompactMinTokensEditor,
    };
    const idleRowMinutesField = {
        title: "Minutes",
        nonNegative: true,
    };
    const idleCompactSubagentsSetting = {
        key: "idleCompactSubagents",
        title: "Compact idle subagents",
        note: "Allow idle compaction on subagents",
    };
    const compactSubagentsSetting = {
        key: "compactSubagents",
        title: "Compact subagents at threshold",
        note: "Allow threshold warnings and compaction on subagents",
    };
    const numberFields = [idleCompactMinutesField, idleCompactMinTokensField].concat(numericFields);
    const messageField = {
        key: "message",
        title: "Message",
        note: "Warning template",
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

    function catalogEntries() {
        if (!Models || typeof Models.List !== "function") return [];
        try {
            const entries = Models.List();
            return Array.isArray(entries) ? entries : [];
        } catch {
            // Keep the raw ids when the catalog cannot be listed.
            return [];
        }
    }

    function modelLookupInfo(providerID, modelID) {
        let provider = providerID;
        let model = modelID;
        if (Models && typeof Models.Get === "function") {
            try {
                const info = Models.Get(providerID, modelID);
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
        return { provider: provider, model: model };
    }

    function modelDisplayLabel(providerID, modelID) {
        for (const entry of catalogEntries()) {
            if (!entry || typeof entry.providerId !== "string" || typeof entry.modelId !== "string") continue;
            if (entry.providerId === providerID && entry.modelId === modelID) {
                const provider = entry.providerName || entry.providerId;
                const model = entry.name || entry.modelId;
                return provider + " · " + model;
            }
        }
        const info = modelLookupInfo(providerID, modelID);
        return info.provider + " · " + info.model;
    }

    function idleModelKey(entry) {
        if (!entry || typeof entry.providerId !== "string" || typeof entry.modelId !== "string") return "";
        if (entry.providerId.length === 0 || entry.modelId.length === 0) return "";
        return entry.providerId + "/" + entry.modelId;
    }

    function splitModelKey(key) {
        if (typeof key !== "string" || key.length === 0) return null;
        const slash = key.indexOf("/");
        if (slash <= 0 || slash === key.length - 1) return null;
        return { providerID: key.slice(0, slash), modelID: key.slice(slash + 1) };
    }

    function providerRank(providerID) {
        const index = PROVIDER_POPULAR_ORDER.indexOf(providerID);
        return index >= 0 ? index : PROVIDER_POPULAR_ORDER.length;
    }

    function buildModelGroups(current, idOf) {
        const groups = new Map();
        function ensureGroup(providerID, providerName) {
            let group = groups.get(providerID);
            if (!group) {
                group = { providerID: providerID, providerName: providerName || providerID, models: new Map() };
                groups.set(providerID, group);
            } else if (providerName && group.providerName === group.providerID) {
                group.providerName = providerName;
            }
            return group;
        }
        function addModel(providerID, modelID, providerName, modelName) {
            if (typeof providerID !== "string" || typeof modelID !== "string") return;
            if (providerID.length === 0 || modelID.length === 0) return;
            const group = ensureGroup(providerID, providerName);
            if (providerName && group.providerName === group.providerID) {
                group.providerName = providerName;
            }
            if (!group.models.has(modelID)) {
                group.models.set(modelID, {
                    modelID: modelID,
                    name: modelName && modelName.length > 0 ? modelName : modelID,
                });
            }
        }
        for (const entry of catalogEntries()) {
            if (!entry || typeof entry.providerId !== "string" || typeof entry.modelId !== "string") continue;
            if (entry.providerId.length === 0 || entry.modelId.length === 0) continue;
            addModel(entry.providerId, entry.modelId, entry.providerName || entry.providerId, entry.name || entry.modelId);
        }
        if (
            current &&
            typeof current.providerID === "string" &&
            typeof current.modelID === "string" &&
            current.providerID.length > 0 &&
            current.modelID.length > 0
        ) {
            const group = groups.get(current.providerID);
            if (!group || !group.models.has(current.modelID)) {
                const info = modelLookupInfo(current.providerID, current.modelID);
                addModel(current.providerID, current.modelID, info.provider, info.model);
            }
        }
        const currentValue =
            current &&
            typeof current.providerID === "string" &&
            typeof current.modelID === "string" &&
            current.providerID.length > 0 &&
            current.modelID.length > 0
                ? idOf(current.providerID, current.modelID)
                : "";
        return Array.from(groups.values())
            .sort(
                (a, b) =>
                    providerRank(a.providerID) - providerRank(b.providerID) ||
                    a.providerName.localeCompare(b.providerName) ||
                    a.providerID.localeCompare(b.providerID)
            )
            .map((group) => ({
                id: "prov:" + group.providerID,
                title: group.providerName,
                children: Array.from(group.models.values())
                    .sort((a, b) => a.name.localeCompare(b.name) || a.modelID.localeCompare(b.modelID))
                    .map((model) => {
                        const value = idOf(group.providerID, model.modelID);
                        return { id: value, title: model.name, checked: value === currentValue };
                    }),
            }));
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
            const modelMenuTrigger = (anchorKey, label, items, triggerLabel, onPick) => {
                const triggerDisabled = disabled || !Menu || typeof Menu.OpenAsync !== "function";
                return ui.row(
                    {
                        key: anchorKey,
                        role: "button",
                        label: label,
                        h: 24,
                        py: 4,
                        pl: 8,
                        pr: 4,
                        gap: 4,
                        radius: 4,
                        align: "center",
                        hover: "surface-hover",
                        press: "surface-press",
                        hoverTransition: "instant",
                        shrink: true,
                        minW: 0,
                        menuTrigger: true,
                        disabled: triggerDisabled,
                        onPress: async () => {
                            if (disabled || !Menu || typeof Menu.OpenAsync !== "function") return;
                            let picked;
                            try {
                                picked = await Menu.OpenAsync({
                                    anchorKey: anchorKey,
                                    label: label,
                                    align: "end",
                                    minWidth: 240,
                                    items: typeof items === "function" ? items() : items,
                                });
                            } catch (error) {
                                if (s) {
                                    s.error = errorText(error);
                                    changed.Fire();
                                }
                                return;
                            }
                            onPick(picked);
                        },
                    },
                    [
                        ui.text(triggerLabel, {
                            size: 13,
                            weight: "medium",
                            lineHeight: 16,
                            color: "text-chrome",
                            truncate: true,
                            shrink: true,
                            minW: 0,
                        }),
                        ui.icon("select-chevron", { size: 16, color: "icon-weak" }),
                    ]
                );
            };
            const compactValue = modelValue(compactModel);
            const compactCurrent =
                compactValue && compactModel && typeof compactModel === "object"
                    ? { providerID: compactModel.providerID, modelID: compactModel.id }
                    : null;
            const compactItems = () =>
                [{ id: "", title: "Same as session model", checked: compactValue === "" }].concat(
                    buildModelGroups(compactCurrent, (providerID, modelID) =>
                        modelValue({ providerID: providerID, id: modelID })
                    )
                );
            const compactTriggerLabel =
                compactValue === "" ? "Same as session model" : modelDisplayLabel(compactModel.providerID, compactModel.id);
            const compactRow = () =>
                ui.settingsRow(
                    {
                        id: "context-watch-setting-compactModel",
                        title: "Compact model",
                        description: "Model for manual compaction",
                    },
                    ui.col({ w: 220, shrink: false }, [
                        ui.row({ w: "full", justify: "end" }, [
                            modelMenuTrigger(
                                "context-watch-compact-model",
                                "Compact model",
                                compactItems,
                                compactTriggerLabel,
                                (picked) => {
                                    if (picked === null || picked === undefined) return;
                                    if (picked === compactValue) return;
                                    if (picked === "") {
                                        task.spawn(() => writeSetting(key, sid, directory, "compactModel", null));
                                        return;
                                    }
                                    const next = modelRef(picked, compactModel);
                                    if (next === undefined) return;
                                    task.spawn(() => writeSetting(key, sid, directory, "compactModel", next));
                                }
                            ),
                        ]),
                    ])
                );
            const switchRow = (setting) =>
                ui.settingsRow(
                    {
                        id: "context-watch-setting-" + (setting.id || setting.key),
                        title: setting.title,
                        description: setting.note,
                    },
                    ui.switch({
                        checked: setting.checked ? setting.checked() : settingOn(s && s.settings, setting.key),
                        disabled: disabled,
                        label: setting.title,
                        onChange:
                            setting.onChange ||
                            ((event) => {
                                task.spawn(() => writeSetting(key, sid, directory, setting.key, event.checked));
                            }),
                    })
                );
            const idleCompactOn = () => {
                const value = s && s.settings ? s.settings.idleCompactMinutes : undefined;
                return value === "auto" || (typeof value === "number" && value > 0);
            };
            const idleCompactSwitchRow = () =>
                switchRow({
                    id: idleCompactToggleSetting.id,
                    key: idleCompactToggleSetting.key,
                    title: idleCompactToggleSetting.title,
                    note: idleCompactToggleSetting.note,
                    checked: idleCompactOn,
                    onChange: (event) => {
                        if (event.checked && idleCompactOn()) return;
                        const value = event.checked ? "auto" : 0;
                        task.spawn(async () => {
                            const saved = await writeSetting(
                                key,
                                sid,
                                directory,
                                idleCompactToggleSetting.key,
                                value
                            );
                            if (saved) idleCompactMinutesEditor.SetText(String(value));
                        });
                    },
                });
            const fieldRow = (field) => {
                const error = s && s.fieldErrors ? s.fieldErrors[field.key] : null;
                const control = [
                    ui.field({
                        label: field.title,
                        editor: field.editor,
                        w: "full",
                        placeholder: field.placeholder,
                        disabled: disabled,
                        invalid: !!error,
                        onSubmit: () => task.spawn(() => saveFields(key, sid, directory)),
                    }),
                ];
                if (error) control.push(ui.text(error, { size: 12, color: "status-danger", wrap: true }));
                return ui.settingsRow(
                    { id: "context-watch-setting-" + field.key, title: field.title, description: field.note },
                    ui.col({ w: 220, gap: 4, shrink: false }, control)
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
                    const parsed = splitModelKey(row.model);
                    const rowItems = () =>
                        buildModelGroups(
                            parsed ? { providerID: parsed.providerID, modelID: parsed.modelID } : null,
                            (providerID, modelID) => idleModelKey({ providerId: providerID, modelId: modelID })
                        );
                    const rowTriggerLabel =
                        row.model.length === 0
                            ? "Choose model"
                            : parsed
                              ? modelDisplayLabel(parsed.providerID, parsed.modelID)
                              : row.model;
                    const modelColumn = [
                        ui.row({ w: "full", justify: "end" }, [
                            modelMenuTrigger(
                                "context-watch-idle-model-" + row.id,
                                "Idle compact model",
                                rowItems,
                                rowTriggerLabel,
                                (picked) => {
                                    if (!idleEditable()) return;
                                    if (picked === null || picked === undefined || picked === "") return;
                                    if (row.model === picked) return;
                                    row.model = picked;
                                    s.idleErrors = null;
                                    changed.Fire();
                                }
                            ),
                        ]),
                    ];
                    if (modelError) {
                        modelColumn.push(ui.text(modelError, { size: 12, color: "status-danger", wrap: true }));
                    }
                    const minutesColumn = [
                        ui.field({
                            label: "Minutes",
                            editor: row.editor,
                            w: "full",
                            placeholder: "5",
                            disabled: disabled,
                            invalid: !!minutesError,
                            onSubmit: () => task.spawn(() => saveFields(key, sid, directory)),
                        }),
                    ];
                    if (minutesError) {
                        minutesColumn.push(ui.text(minutesError, { size: 12, color: "status-danger", wrap: true }));
                    }
                    const rowChildren = [
                        ui.row({ gap: 8, wrap: true, align: "center" }, [
                            ui.col({ w: 220, gap: 4, shrink: false }, modelColumn),
                            ui.col({ w: 220, gap: 4, shrink: false }, minutesColumn),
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
                        ui.text("Per-model idle minutes; 0 disables a model", {
                            size: 13,
                            weight: "regular",
                            lineHeight: 20,
                            color: "text-muted",
                            wrap: true,
                        }),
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
                    switchRow({ key: "sidebar", title: "Sidebar", note: "Show Context Watch in the sidebar" }),
                    switchRow({ key: "verbose", title: "Verbose logging", note: "Log every context warning" }),
                ])
            );
            children.push(
                ui.settingsList({ title: "Compaction", w: "full" }, [
                    compactRow(),
                    idleCompactSwitchRow(),
                    fieldRow(idleCompactMinutesField),
                    fieldRow(idleCompactMinTokensField),
                    switchRow(idleCompactSubagentsSetting),
                    idleByModelBlock(),
                ])
            );
            children.push(
                ui.settingsList(
                    { title: "Thresholds", w: "full" },
                    numericFields.map(fieldRow).concat([switchRow(compactSubagentsSetting)])
                )
            );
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

    // The idle countdown per session. `endsAt` is on this machine's clock, built
    // from the server's remaining time, so clock skew cannot bend the countdown.
    const countdowns = {};
    let ticker = null;

    function countdownState(sid) {
        if (!countdowns[sid]) {
            countdowns[sid] = { idle: null, endsAt: 0, compacting: false, error: null, loading: false, generation: 0 };
        }
        return countdowns[sid];
    }

    function applyIdle(c, idle) {
        c.idle = idle;
        c.error = null;
        c.endsAt = idle.armed ? Date.now() + idle.remainingMs : 0;
        if (idle.armed) c.compacting = false;
    }

    async function loadCountdown(sid, directory) {
        const c = countdownState(sid);
        c.generation += 1;
        const generation = c.generation;
        c.loading = true;
        changed.Fire();
        try {
            const [result, err] = await rpc("idleStatus", { sessionID: sid }, directory);
            if (c.generation !== generation) return;
            if (err || !result || !result.ok || !result.idle) c.error = err || "No reply from Context Watch";
            else applyIdle(c, result.idle);
        } catch (error) {
            if (c.generation === generation) c.error = errorText(error);
        } finally {
            if (c.generation === generation) {
                c.loading = false;
                changed.Fire();
            }
        }
    }

    function onServerEvent(name, apply) {
        if (!Server.OnEvent) return;
        Server.OnEvent("rpc.context-watch." + name).Connect((event) => {
            const payload = eventPayload(event);
            // Only sessions the panel has shown are tracked.
            const c = countdowns[payload.sessionID];
            if (!c) return;
            apply(c, payload);
            changed.Fire();
        });
    }

    onServerEvent("idleChanged", (c, payload) => {
        if (!payload.idle) return;
        // A reply still in flight is older than this event.
        c.generation += 1;
        c.loading = false;
        applyIdle(c, payload.idle);
    });
    onServerEvent("changed", (c, payload) => {
        if (payload.status) c.compacting = payload.status.compacting === true;
    });

    // One redraw per second, asked for by the render that shows a countdown. A
    // hidden panel is not rendered, so the chain ends by itself.
    function tick() {
        if (ticker !== null) return;
        ticker = true;
        task.delay(1, () => {
            ticker = null;
            changed.Fire();
        });
    }

    function renderCountdown(v, props) {
        const sid = props.sessionId;
        const directory = props.directory;
        if (!sid) return ui.text("Open a session to see its countdown", { size: 12, color: "text-weak", wrap: true });
        const c = countdownState(sid);
        if (!c.idle && !c.error && !c.loading) task.spawn(() => loadCountdown(sid, directory));
        const armed = !!c.idle && c.idle.armed && !c.compacting;
        const remaining = armed ? Math.max(0, c.endsAt - Date.now()) : 0;
        if (armed && remaining > 0 && props.active) tick();
        const version = changed.Version() + ":" + Math.ceil(remaining / 1000);
        return v.Memo("context-watch-countdown:" + sid, version, () => {
            const note = (text) => ui.text(text, { size: 12, color: "text-weak", wrap: true });
            const headline = (text) => ui.text(text, { size: 15, weight: "semibold", wrap: true });
            let body;
            if (c.compacting) {
                body = [headline("Compacting")];
            } else if (c.error) {
                body = [headline("No data"), ui.text(c.error, { size: 12, color: "status-danger", wrap: true })];
            } else if (!c.idle) {
                body = [note("Loading")];
            } else if (!armed) {
                body = [
                    headline("No countdown"),
                    note(
                        "Starts when a turn ends above " +
                            Math.round(c.idle.minTokens / 1000) +
                            "k tokens and idle compaction is on"
                    ),
                ];
            } else if (remaining === 0) {
                body = [headline("Compaction due")];
            } else {
                body = [
                    ui.text(countdownText(remaining), { size: 32, weight: "semibold", tabular: true, lineHeight: 40 }),
                    note("Until idle compaction, " + c.idle.minutes + " min timeout"),
                ];
            }
            return ui.col(
                { w: "full", gap: 8, px: 16, py: 16 },
                body.concat([
                    ui.row({ gap: 8, wrap: true }, [
                        ui.button({
                            text: "Refresh",
                            variant: "ghost-muted",
                            size: "small",
                            disabled: c.loading,
                            onPress: () => task.spawn(() => loadCountdown(sid, directory)),
                        }),
                        ui.button({
                            text: "Settings",
                            variant: "ghost-muted",
                            size: "small",
                            onPress: () => Layout.OpenSettings(PAGE_ID),
                        }),
                    ]),
                ])
            );
        });
    }

    ctx.AddPanel({
        id: PANEL_ID,
        title: "Idle compaction",
        icon: "window-analytics",
        pane: "side",
        mobile: { title: "Idle compaction", order: 60, kind: "menu", icon: "window-analytics" },
        onFocus: (props) => {
            if (props.sessionId) task.spawn(() => loadCountdown(props.sessionId, props.directory));
        },
        render: (v, props) => renderCountdown(v, props),
    });

    ctx.AddCommand({
        id: "countdown",
        title: "Context Watch countdown",
        group: "View",
        run: () => Layout.OpenPanel(PANEL_ID),
    });

    ctx.AddCommand({
        id: "settings",
        title: "Context Watch settings",
        group: "View",
        run: () => Layout.OpenSettings(PAGE_ID),
    });

    ctx.AddSettingsPage({
        id: PAGE_ID,
        icon: "window-analytics",
        title: "Context Watch",
        description: "Thresholds, sidebar, logging, compaction, and message",
        entries: [
            { id: "context-watch-setting-sidebar", title: "Sidebar" },
            { id: "context-watch-setting-verbose", title: "Verbose logging" },
            { id: "context-watch-setting-compactModel", title: "Compact model" },
            { id: "context-watch-setting-idleCompact", title: "Idle auto-compaction" },
            { id: "context-watch-setting-idleCompactMinutes", title: "Idle compact minutes" },
            { id: "context-watch-setting-idleCompactMinTokens", title: "Idle compact min tokens" },
            { id: "context-watch-setting-idleCompactSubagents", title: "Compact idle subagents" },
            { id: "context-watch-setting-idleCompactByModel", title: "Idle compact by model" },
            { id: "context-watch-setting-warnPercent", title: "Warn percent" },
            { id: "context-watch-setting-warnTokens", title: "Warn tokens" },
            { id: "context-watch-setting-windowTokens", title: "Window tokens" },
            { id: "context-watch-setting-rearmPercent", title: "Rearm percent" },
            { id: "context-watch-setting-rearmTokens", title: "Rearm tokens" },
            { id: "context-watch-setting-compactSubagents", title: "Compact subagents at threshold" },
            { id: "context-watch-setting-message", title: "Message" },
        ],
        render: (v) => renderSettings(v),
    });
});
