// Announce settings: a native Settings page for the Announce server plugin's
// recent activity window. The server plugin owns storage and validation; this
// page reads and writes it over RPC.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const PAGE_ID = "fazuh-announce";
const FIELD_KEY = "recentActivityMinutes";
const FIELD_TITLE = "Recent activity window (minutes)";

function errorText(error) {
    if (error && error.message) return String(error.message);
    return String(error || "Request failed");
}

function editorText(value) {
    return value === null || value === undefined ? "" : String(value);
}

function parseMinutes(raw) {
    const text = String(raw === null || raw === undefined ? "" : raw).trim();
    if (text === "") return { ok: false, error: FIELD_TITLE + " must be a positive integer." };
    const value = Number(text);
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
        return { ok: false, error: FIELD_TITLE + " must be a positive integer." };
    }
    return { ok: true, value: value };
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Layout = ctx.GetService("Layout");
    const changed = ctx.CreateSignal();
    const recentActivityMinutesEditor = ctx.CreateEditor();

    const field = {
        key: FIELD_KEY,
        title: FIELD_TITLE,
        note: "Sessions updated within this many minutes are included in global announcements. Default 15.",
        placeholder: "15",
        editor: recentActivityMinutesEditor,
    };

    const states = {};
    let settingsLoadKey = null;
    let editorsKey = null;

    function stateKeyOf(sid, directory) {
        return sid + "\n" + directory;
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
        field.editor.SetText(editorText(settings.recentActivityMinutes));
    }

    function editorVersions() {
        return String(field.editor.Version());
    }

    async function rpc(method, input, directory) {
        const path = "/api/rpc/announce/" + method + "?location%5Bdirectory%5D=" + Server.EncodeUri(directory);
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

    function collectChange(s) {
        const parsed = parseMinutes(field.editor.Text());
        if (!parsed.ok) return { error: parsed.error, change: null };
        if (parsed.value === s.settings.recentActivityMinutes) return { error: null, change: null };
        return { error: null, change: { key: field.key, value: parsed.value } };
    }

    async function save(key, sid, directory) {
        const s = settingsState(key);
        if (!s.settings || s.busy) return;
        const checked = collectChange(s);
        if (checked.error) {
            s.fieldErrors = {};
            s.fieldErrors[field.key] = checked.error;
            s.error = null;
            changed.Fire();
            return;
        }
        s.fieldErrors = {};
        s.error = null;
        if (!checked.change) {
            changed.Fire();
            return;
        }
        s.busy = true;
        changed.Fire();
        try {
            const [result, err] = await rpc("setSetting", { key: checked.change.key, value: checked.change.value }, directory);
            if (err || !result || !result.ok) {
                s.error = err || (result && result.error) || "Save failed";
                return;
            }
            s.settings[checked.change.key] = checked.change.value;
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
        return v.Memo("announce-settings", version, () => {
            const disabled = !s || !s.settings || s.busy;
            const error = s && s.fieldErrors ? s.fieldErrors[field.key] : null;
            const control = [
                ui.field({
                    label: field.title,
                    editor: field.editor,
                    placeholder: field.placeholder,
                    disabled: disabled,
                    invalid: !!error,
                    onSubmit: () => task.spawn(() => save(key, sid, directory)),
                }),
            ];
            if (error) control.push(ui.text(error, { size: 12, color: "status-danger", wrap: true }));
            const row = ui.settingsRow(
                { id: "announce-setting-" + field.key, title: field.title, description: field.note },
                control.length === 1 ? control[0] : ui.col({ gap: 4 }, control)
            );
            const children = [];
            if (!s) {
                children.push(ui.text("Open a session to change Announce settings.", { size: 12, color: "text-weak", wrap: true }));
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
            children.push(ui.settingsList({ title: "Targeting", w: "full" }, [row]));
            children.push(
                ui.row({ gap: 8, wrap: true }, [
                    ui.button({
                        text: "Save",
                        variant: "neutral",
                        size: "small",
                        disabled: disabled,
                        loading: s ? s.busy : false,
                        onPress: () => task.spawn(() => save(key, sid, directory)),
                    }),
                ])
            );
            return ui.col({ w: "full", gap: 16 }, children);
        });
    }

    ctx.AddCommand({
        id: "settings",
        title: "Announce settings",
        group: "View",
        run: () => Layout.OpenSettings(PAGE_ID),
    });

    ctx.AddSettingsPage({
        id: PAGE_ID,
        icon: "status",
        title: "Announce",
        description: "Recent activity window for global announcements.",
        entries: [{ id: "announce-setting-" + FIELD_KEY, title: FIELD_TITLE }],
        render: (v) => renderSettings(v),
    });
});
