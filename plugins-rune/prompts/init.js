// Prompts: a side panel for the prompt records the app's prompt RPC keeps for a session family.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Layout = ctx.GetService("Layout");
    const Dialog = ctx.GetService("Dialog");
    const changed = ctx.CreateSignal();
    const states = {};

    function state(sid) {
        if (!states[sid]) {
            states[sid] = { tab: "awaiting", prompts: [], loading: false, generation: 0 };
        }
        return states[sid];
    }

    function family(sid) {
        const all = Sessions.List({});
        const parents = {};
        for (const session of all) {
            if (session.parentId) {
                parents[session.id] = session.parentId;
            }
        }
        let root = sid;
        const seen = {};
        while (parents[root] && !seen[root]) {
            seen[root] = true;
            root = parents[root];
        }
        const ids = [root];
        const included = { [root]: true };
        let added = true;
        while (added) {
            added = false;
            for (const session of all) {
                if (!included[session.id] && session.parentId && included[session.parentId]) {
                    included[session.id] = true;
                    ids.push(session.id);
                    added = true;
                }
            }
        }
        if (!included[sid]) {
            ids.push(sid);
        }
        return ids;
    }

    async function rpc(method, input, directory) {
        const path = `/api/rpc/prompt/${method}?location%5Bdirectory%5D=${Server.EncodeUri(directory)}`;
        const response = await Server.RequestAsync("POST", path, { input });
        if (!response || !response.ok) {
            return [null, response ? response.error || response.text || "Request failed" : "Server unavailable"];
        }
        const result = response.json;
        if (!result || typeof result !== "object") {
            return [null, "Invalid server response"];
        }
        const output = result.output || (result.data && typeof result.data === "object" ? result.data.output : null);
        if (!output || typeof output !== "object") {
            return [null, "Invalid RPC response"];
        }
        return [output, null];
    }

    async function load(sid, directory) {
        const s = state(sid);
        s.generation++;
        const generation = s.generation;
        s.loading = true;
        s.error = null;
        changed.Fire();
        const ids = family(sid);
        const prompts = [];
        for (let first = 0; first < ids.length; first += 200) {
            const batch = ids.slice(first, first + 200);
            const [result, err] = await rpc("list", { sessionIDs: batch }, directory);
            if (s.generation !== generation) {
                return;
            }
            if (err) {
                s.loading = false;
                s.error = err;
                changed.Fire();
                return;
            }
            for (const item of result.prompts || []) {
                prompts.push(item);
            }
        }
        prompts.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
        s.prompts = prompts;
        const [settings] = await rpc("getSettings", {}, directory);
        if (s.generation !== generation) {
            return;
        }
        if (settings) {
            s.settings = settings;
        }
        s.loading = false;
        changed.Fire();
    }

    function refresh(sid, directory) {
        task.spawn(() => load(sid, directory));
    }

    function category(item) {
        if (item.answeredAt) {
            return "answered";
        }
        if (item.dismissedAt) {
            return "dismissed";
        }
        return "awaiting";
    }

    function content(item) {
        const parts = [];
        const prompts = item.prompts || {};
        (prompts.procedures || []).forEach((procedure, i) => {
            parts.push(`### P${i + 1}: ${procedure.title || "Procedure"}`);
            if (procedure.description) {
                parts.push(procedure.description);
            }
            (procedure.steps || []).forEach((step, n) => {
                parts.push(`${n + 1}. ${step}`);
            });
        });
        (prompts.questions || []).forEach((question, i) => {
            parts.push(`### Q${i + 1}: ${question.title || "Question"}`);
            if (question.body) {
                parts.push(question.body);
            }
            if (question.recommendation) {
                parts.push(`Recommendation: ${question.recommendation}`);
            }
            const answer = item.answers && item.answers[String(i)];
            parts.push(`Answer: ${answer || "Not answered"}`);
        });
        return parts.join("\n\n");
    }

    async function action(sid, directory, method, input) {
        const s = state(sid);
        if (s.busy) {
            return;
        }
        s.busy = true;
        changed.Fire();
        const [result, err] = await rpc(method, input, directory);
        s.busy = false;
        if (err || !result || !result.ok) {
            s.error = err || (result && (result.reason || result.error)) || "Action failed";
            changed.Fire();
            return;
        }
        await load(sid, directory);
    }

    Server.OnEvent("rpc.prompt.changed").Connect(() => {
        const session = Sessions.Routed();
        if (session) {
            refresh(session.id, session.directory);
        }
    });
    Server.Connected.Connect((connected) => {
        const session = Sessions.Routed();
        if (connected && session) {
            refresh(session.id, session.directory);
        }
    });

    ctx.AddPanel({
        id: "main",
        title: "Prompts",
        icon: "checklist",
        pane: "side",
        mobile: { title: "Prompts", order: 52, kind: "menu", icon: "checklist" },
        onFocus: (props) => refresh(props.sessionId, props.directory),
        render: (view, props) => {
            const sid = props.sessionId;
            const directory = props.directory;
            const s = state(sid);
            return view.Memo(`prompts:${sid}`, changed.Version(), () => {
                const children = [];
                if (s.loading) {
                    children.push(ui.text("Loading prompts..."));
                }
                if (s.error) {
                    children.push(ui.text(s.error, { color: "status-danger", wrap: true }));
                    children.push(ui.button({ text: "Retry", onPress: view.Handler(() => refresh(sid, directory)) }));
                }
                if (s.viewing) {
                    const item = s.viewing;
                    children.push(
                        ui.button({
                            text: "Back to prompts",
                            variant: "ghost",
                            size: "small",
                            onPress: view.Handler(() => {
                                s.viewing = null;
                                changed.Fire();
                            }),
                        })
                    );
                    children.push(ui.text(item.title || item.description || "Prompt", { weight: "semibold", wrap: true }));
                    children.push(ui.markdown({ source: content(item), w: "full" }));
                } else {
                    const tabs = [];
                    for (const tab of ["awaiting", "answered", "dismissed", "settings"]) {
                        tabs.push(
                            ui.button({
                                text: tab.charAt(0).toUpperCase() + tab.slice(1),
                                variant: s.tab === tab ? "neutral" : "ghost-muted",
                                size: "small",
                                pressed: s.tab === tab,
                                onPress: view.Handler(() => {
                                    s.tab = tab;
                                    changed.Fire();
                                }),
                            })
                        );
                    }
                    children.push(ui.row({ w: "full", wrap: true, gap: 4 }, tabs));
                    if (s.tab === "settings") {
                        children.push(ui.text("Settings", { size: 15, weight: "semibold" }));
                        children.push(ui.text("Control which prompt sections appear.", { color: "text-weak", wrap: true }));
                        const rows = [];
                        for (const setting of [
                            { key: "sidebar", title: "Sidebar", note: "Master visibility toggle" },
                            { key: "showPrompts", title: "Prompts", note: "Prompts section" },
                        ]) {
                            const enabled = !s.settings || s.settings[setting.key] !== false;
                            rows.push(
                                ui.settingsRow({ id: `prompts-setting-${setting.key}`, title: setting.title, description: setting.note },
                                    ui.switch({
                                        checked: enabled,
                                        disabled: s.busy,
                                        label: setting.title,
                                        onChange: view.Handler((event) => {
                                            task.spawn(() => action(sid, directory, "setSetting", { key: setting.key, value: event.checked }));
                                        }),
                                    })
                                )
                            );
                        }
                        children.push(ui.settingsList({ title: "Panel visibility", w: "full" }, rows));
                    }
                    if (s.tab === "awaiting") {
                        let awaiting = 0;
                        for (const item of s.prompts) {
                            if (category(item) === "awaiting") {
                                awaiting++;
                            }
                        }
                        if (awaiting > 0) {
                            children.push(
                                ui.row({ w: "full", align: "center", gap: 8 }, [
                                    ui.text(`${awaiting} awaiting`, { color: "text-weak", grow: 1 }),
                                    ui.button({
                                        text: "Dismiss all",
                                        variant: "ghost-muted",
                                        size: "small",
                                        disabled: s.busy,
                                        onPress: view.Handler(async () => {
                                            const confirmed = await Dialog.ConfirmAsync({
                                                title: "Dismiss all awaiting prompts?",
                                                body: "Every unanswered prompt in this session family is marked dismissed. The records stay.",
                                                confirmLabel: "Dismiss all",
                                                destructive: true,
                                            });
                                            if (confirmed) {
                                                const ids = family(sid);
                                                for (let first = 0; first < ids.length; first += 200) {
                                                    const batch = ids.slice(first, first + 200);
                                                    await action(sid, directory, "dismissAll", { sessionIDs: batch });
                                                    if (s.error) {
                                                        break;
                                                    }
                                                }
                                            }
                                        }),
                                    }),
                                ])
                            );
                        }
                    }
                    let count = 0;
                    const rows = [];
                    for (const item of s.prompts) {
                        if (category(item) !== s.tab) {
                            continue;
                        }
                        count++;
                        const buttons = [
                            ui.button({
                                text: "View",
                                variant: "ghost",
                                size: "small",
                                onPress: view.Handler(() => {
                                    s.viewing = item;
                                    changed.Fire();
                                }),
                            }),
                        ];
                        if (s.tab === "awaiting") {
                            if (item.prompts && item.prompts.questions && item.prompts.questions.length > 0) {
                                buttons.push(
                                    ui.button({
                                        text: "Reopen card",
                                        variant: "ghost",
                                        size: "small",
                                        disabled: s.busy,
                                        onPress: view.Handler(() => {
                                            task.spawn(() => action(sid, directory, "reopen", { sessionID: item.sessionID, promptID: item.id }));
                                        }),
                                    })
                                );
                            }
                            buttons.push(
                                ui.button({
                                    text: "Dismiss",
                                    variant: "ghost-muted",
                                    size: "small",
                                    disabled: s.busy,
                                    onPress: view.Handler(() => {
                                        task.spawn(() => action(sid, directory, "dismiss", { sessionID: item.sessionID, promptID: item.id }));
                                    }),
                                })
                            );
                        }
                        const owner = Sessions.Get(item.sessionID);
                        const title = item.title || item.description || "Prompt";
                        const ownerTitle = owner ? owner.title : item.sessionID;
                        if (props.width < 550) {
                            rows.push(
                                ui.col({ w: "full", gap: 4, px: 16, py: 12 }, [
                                    ui.text(title, { weight: "semibold", wrap: true }),
                                    ui.text(ownerTitle, { color: "text-weak", wrap: true }),
                                    ui.row({ w: "full", gap: 4, wrap: true }, buttons),
                                ])
                            );
                        } else {
                            rows.push(ui.settingsRow({ id: `prompt-${item.id}`, title, description: ownerTitle }, ui.row({ gap: 4, wrap: true }, buttons)));
                        }
                    }
                    if (count > 0) {
                        children.push(ui.settingsList({ w: "full", catalog: true }, rows));
                    }
                    if (s.tab !== "settings" && count === 0 && !s.loading && !s.error) {
                        children.push(ui.text(`No ${s.tab} prompts.`, { color: "text-weak" }));
                    }
                }
                return ui.col({ w: "full", h: "full", pad: 16, gap: 12, scrollY: true }, children);
            });
        },
    });
    ctx.AddCommand({
        id: "open",
        title: "Open Prompts",
        group: "View",
        requiresSession: true,
        run: () => Layout.OpenPanel("main"),
    });
});