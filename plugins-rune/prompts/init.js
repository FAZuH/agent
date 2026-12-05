// Prompts: a side panel for the prompt records the app's prompt RPC keeps for a session family.
// The entry the host loads is init.js (plugin.toml sets no entry, and the manifest default is init.js).

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const MAX_SESSION_IDS = 200;
const TABS = [
    { key: "awaiting", label: "Awaiting" },
    { key: "answered", label: "Responses" },
    { key: "dismissed", label: "Dismissed" },
    { key: "settings", label: "Settings" },
];
const KIND_FILTERS = [
    { key: "all", label: "All" },
    { key: "question", label: "Questions" },
    { key: "procedure", label: "Procedures" },
];
const OUTCOME_CHOICES = [
    { value: "worked", label: "Worked as expected" },
    { value: "issue", label: "Hit an issue" },
    { value: "couldnt-run", label: "Couldn't run it" },
];

// The record rules the v2 plugin owns (shared.ts), mirrored here: the Rune
// panel reads the same records and must name them the same way.
function kindOf(item) {
    const hasQuestions = ((item.prompts && item.prompts.questions) || []).length > 0;
    const hasProcedures = ((item.prompts && item.prompts.procedures) || []).length > 0;
    if (hasQuestions && hasProcedures) return "mixed";
    if (hasProcedures) return "procedure";
    return "question";
}

function kindLabel(kind) {
    if (kind === "procedure") return "Procedure";
    if (kind === "mixed") return "Question + procedure (legacy)";
    return "Question";
}

function kindIcon(kind) {
    if (kind === "procedure") return "checklist";
    if (kind === "mixed") return "task";
    return "help";
}

function matchesKindFilter(item, filter) {
    return filter === "all" || kindOf(item) === filter;
}

function statusOf(item) {
    if (item.reportedAt != null) return "reported";
    if (item.answeredAt != null) return "answered";
    if (item.dismissedAt != null) return "dismissed";
    if (item.reportingAt != null) return "unconfirmed";
    if (item.deferredAt != null) return "deferred";
    return "pending";
}

function statusLabel(status) {
    if (status === "answered") return "Answered";
    if (status === "reported") return "Outcome sent";
    if (status === "unconfirmed") return "Outcome unconfirmed";
    if (status === "dismissed") return "Dismissed";
    if (status === "deferred") return "Deferred";
    return "Awaiting";
}

function statusColor(status) {
    if (status === "answered" || status === "reported") return "status-success";
    if (status === "unconfirmed") return "status-danger";
    if (status === "dismissed") return "text-weak";
    if (status === "deferred") return "status-warning";
    return "status-warning";
}

// Both a question answer and a procedure outcome land in Responses.
function tabOf(item) {
    const status = statusOf(item);
    if (status === "answered" || status === "reported") return "answered";
    if (status === "dismissed") return "dismissed";
    return "awaiting";
}

function needsAnswer(item) {
    return ((item.prompts && item.prompts.questions) || []).length > 0 && !item.answeredAt && !item.dismissedAt;
}

function titleOf(item) {
    const questions = (item.prompts && item.prompts.questions) || [];
    const procedures = (item.prompts && item.prompts.procedures) || [];
    const title = questions.length > 0 ? questions[0].title : procedures.length > 0 ? procedures[0].title : "";
    return title || "Prompts";
}

function previewOf(item) {
    const questions = (item.prompts && item.prompts.questions) || [];
    const body = questions.length > 0 && questions[0].body ? String(questions[0].body).trim() : "";
    if (body) return body;
    const procedures = (item.prompts && item.prompts.procedures) || [];
    if (procedures.length > 0) {
        let steps = 0;
        for (const procedure of procedures) steps += (procedure.steps || []).length;
        return steps + (steps === 1 ? " step" : " steps");
    }
    return String(item.description || titleOf(item)).trim();
}

// Coarse age for lists: now, 5m, 3h, 2d.
function ago(at) {
    const seconds = Math.max(0, Math.round((Date.now() - (at || 0)) / 1000));
    if (seconds < 60) return "now";
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return minutes + "m";
    const hours = Math.round(minutes / 60);
    if (hours < 48) return hours + "h";
    return Math.round(hours / 24) + "d";
}

function emptyTextOf(kind, tabLabel) {
    if (kind === "question") return "No question prompts in " + tabLabel + ".";
    if (kind === "procedure") return "No procedure prompts in " + tabLabel + ".";
    return "No prompts in " + tabLabel + ".";
}

function outcomeChoiceLabel(choice) {
    const found = OUTCOME_CHOICES.find((item) => item.value === choice);
    return found ? found.label : "";
}

function shortTitle(value) {
    const text = String(value || "");
    return text.length > 28 ? text.slice(0, 27) + "\u2026" : text;
}

function groupBySession(items) {
    const byID = {};
    const groups = [];
    for (const item of items) {
        let group = byID[item.sessionID];
        if (!group) {
            group = { sessionID: item.sessionID, prompts: [] };
            byID[item.sessionID] = group;
            groups.push(group);
        }
        group.prompts.push(item);
    }
    for (const group of groups) group.prompts.sort((a, b) => (a.at || 0) - (b.at || 0));
    return groups;
}

// The answer and outcome lines a Responses card shows under its title.
function responseLines(item) {
    const lines = [];
    const questions = (item.prompts && item.prompts.questions) || [];
    questions.forEach((question, index) => {
        const answer = item.answers ? item.answers[String(index)] : undefined;
        lines.push("Q" + (index + 1) + " " + (question.title || "Question") + ": " + (answer || "Not answered"));
    });
    if (item.outcome) {
        const label = item.outcome.choice ? outcomeChoiceLabel(item.outcome.choice) : "";
        const detail = [label, item.outcome.comment || ""].filter(Boolean).join(" \u00b7 ");
        if (detail) lines.push("Outcome: " + detail);
    }
    if (item.reportingAt != null && item.pendingOutcome) {
        lines.push("Outcome unconfirmed \u2014 check the session, then mark it sent or retry.");
    }
    return lines;
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Layout = ctx.GetService("Layout");
    const Dialog = ctx.GetService("Dialog");
    const Tabs = ctx.GetService("Tabs");
    const Toast = ctx.GetService("Toast");
    const changed = ctx.CreateSignal();
    const states = {};
    // The report dialog's multiline field and its state. The editor is made once
    // so a hot reload keeps the text the user typed.
    const reportComment = ctx.CreateEditor();
    const report = { prompt: null, choice: null, sending: false, locked: false, error: null, open: false, launchKey: null };

    function state(sid) {
        if (!states[sid]) {
            states[sid] = {
                tab: "awaiting",
                kind: "all",
                active: null,
                viewing: null,
                prompts: [],
                settings: null,
                loading: false,
                busy: false,
                error: null,
                generation: 0,
            };
        }
        return states[sid];
    }

    function family(sid) {
        const all = Sessions.List({});
        const parents = {};
        for (const session of all) {
            if (session.parentId) parents[session.id] = session.parentId;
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
        if (!included[sid]) ids.push(sid);
        return ids;
    }

    async function rpc(method, input, directory) {
        const path = "/api/rpc/prompt/" + method + "?location%5Bdirectory%5D=" + Server.EncodeUri(directory);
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

    function errorText(error) {
        if (error && error.message) return String(error.message);
        return String(error || "Request failed");
    }

    async function load(sid, directory) {
        const s = state(sid);
        s.generation++;
        const generation = s.generation;
        s.loading = true;
        s.error = null;
        changed.Fire();
        try {
            const ids = family(sid);
            const prompts = [];
            for (let first = 0; first < ids.length; first += MAX_SESSION_IDS) {
                const batch = ids.slice(first, first + MAX_SESSION_IDS);
                const [result, err] = await rpc("list", { sessionIDs: batch }, directory);
                if (s.generation !== generation) return;
                if (err) {
                    s.error = err;
                    return;
                }
                for (const item of result.prompts || []) prompts.push(item);
            }
            prompts.sort((a, b) => (b.at || 0) - (a.at || 0));
            s.prompts = prompts;
            const [settings] = await rpc("getSettings", {}, directory);
            if (s.generation !== generation) return;
            if (settings) s.settings = settings;
        } catch (error) {
            if (s.generation === generation) s.error = errorText(error);
        } finally {
            if (s.generation === generation) {
                s.loading = false;
                changed.Fire();
            }
        }
    }

    function refresh(sid, directory) {
        task.spawn(() => load(sid, directory));
    }

    function sessionInfo(id) {
        try {
            return Sessions.Get(id);
        } catch (error) {
            return null;
        }
    }

    function isMain(id) {
        const info = sessionInfo(id);
        return !!info && !info.parentId;
    }

    function sessionLabel(id) {
        const info = sessionInfo(id);
        if (!info) return "Session unavailable";
        return info.title || id;
    }

    function openSession(id) {
        const info = sessionInfo(id);
        if (!info) {
            Toast.Error("Prompts", "That session is no longer available.");
            return;
        }
        Tabs.Open({ sessionId: id, server: info.serverId, focus: true });
    }

    async function action(sid, directory, method, input) {
        const s = state(sid);
        if (s.busy) return;
        s.busy = true;
        changed.Fire();
        try {
            const [result, err] = await rpc(method, input, directory);
            if (err || !result || !result.ok) {
                s.error = err || (result && (result.reason || result.error)) || "Action failed";
                return;
            }
            await load(sid, directory);
        } catch (error) {
            s.error = errorText(error);
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    async function dismissPrompt(sid, directory, item) {
        const confirmed = await Dialog.ConfirmAsync({
            title: "Dismiss this prompt?",
            body: "The prompt is marked dismissed. The record stays.",
            confirmLabel: "Dismiss",
            destructive: true,
        });
        if (confirmed) await action(sid, directory, "dismiss", { sessionID: item.sessionID, promptID: item.id });
    }

    async function dismissAllPrompts(sid, directory) {
        const confirmed = await Dialog.ConfirmAsync({
            title: "Dismiss all awaiting prompts?",
            body: "This is family-wide: every unresolved prompt in every session of this family is marked dismissed, including prompts the session or type filters hide. The records stay.",
            confirmLabel: "Dismiss all",
            destructive: true,
        });
        if (!confirmed) return;
        const ids = family(sid);
        for (let first = 0; first < ids.length; first += MAX_SESSION_IDS) {
            const batch = ids.slice(first, first + MAX_SESSION_IDS);
            await action(sid, directory, "dismissAll", { sessionIDs: batch });
            if (state(sid).error) break;
        }
    }

    async function resolveOutcome(sid, directory, item, delivered) {
        const confirmed = await Dialog.ConfirmAsync({
            title: delivered ? "Mark this outcome sent?" : "Retry this outcome?",
            body: delivered
                ? "Only if the outcome appears in the session. This records it without sending again."
                : "Only after checking the session. This releases the claim so you can send the outcome again.",
            confirmLabel: delivered ? "Mark sent" : "Retry",
            destructive: !delivered,
        });
        if (!confirmed) return;
        const s = state(sid);
        if (s.busy) return;
        s.busy = true;
        changed.Fire();
        try {
            const [result, err] = await rpc("resolveReport", { sessionID: item.sessionID, promptID: item.id, delivered, reportToken: item.reportToken }, directory);
            // The reload clears s.error, so the resolve error is restored after it
            // and stays until the next load (a retry or an event refresh).
            if (err || !result || !result.ok) {
                const message = err || (result && result.error) || "Could not resolve the outcome";
                await load(sid, directory);
                s.error = message;
                return;
            }
            await load(sid, directory);
            const stored = state(sid).prompts.find((prompt) => prompt.id === item.id);
            if (!delivered && stored) {
                openReport(sid, directory, stored, stored.pendingOutcome);
                report.launchKey = "retry-outcome:" + stored.id;
            }
        } catch (error) {
            const message = errorText(error);
            await load(sid, directory);
            s.error = message;
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    function openReport(sid, directory, item, initial) {
        const start = initial || item.pendingOutcome || null;
        report.prompt = item;
        report.sid = sid;
        report.directory = directory;
        report.choice = start && start.choice ? start.choice : null;
        report.sending = false;
        report.locked = false;
        report.error = null;
        report.open = true;
        report.launchKey = "report-launch:" + item.id;
        reportComment.SetText(start && start.comment ? start.comment : "");
        Dialog.Open("report");
        changed.Fire();
    }

    function closeReport() {
        if (report.sending) return;
        const launchKey = report.launchKey;
        report.prompt = null;
        report.choice = null;
        report.error = null;
        report.open = false;
        report.launchKey = null;
        Dialog.Close();
        changed.Fire();
        if (launchKey) Layout.Focus(launchKey);
    }

    function reportSent(sid, directory, item) {
        report.sending = false;
        report.locked = false;
        report.error = null;
        report.prompt = null;
        report.open = false;
        report.launchKey = null;
        Dialog.Close();
        const s = state(sid);
        s.tab = "answered";
        s.viewing = item.id;
        changed.Fire();
        task.spawn(() => Layout.Focus("detail-heading:" + item.id));
        refresh(sid, directory);
    }

    // The host owns dialog dismissal, so a send that outlives its dialog
    // reopens it when the outcome could not be confirmed.
    function reopenReport(item) {
        if (report.open) return;
        report.open = true;
        report.prompt = item;
        Dialog.Open("report");
    }

    async function sendReport(sid, directory) {
        const item = report.prompt;
        if (!item || report.sending || report.locked) return;
        const comment = reportComment.Text().trim();
        const choice = report.choice || undefined;
        if (!choice && !comment) return;
        report.sending = true;
        report.error = null;
        changed.Fire();
        try {
            const [result, err] = await rpc("report", { sessionID: item.sessionID, promptID: item.id, comment, choice }, directory);
            if (!err && result && (result.ok || result.duplicate)) {
                reportSent(sid, directory, item);
                return;
            }
            // A lost response is not a lost send: the stored record decides.
            await load(sid, directory);
            const stored = state(sid).prompts.find((prompt) => prompt.id === item.id);
            if (stored && stored.reportedAt != null) {
                reportSent(sid, directory, item);
                return;
            }
            if (stored && stored.reportingAt != null) report.locked = true;
            reopenReport(stored || item);
            report.error = err || (result && result.error) || "Could not send the outcome.";
        } catch (error) {
            reopenReport(item);
            report.error = errorText(error);
        } finally {
            report.sending = false;
            changed.Fire();
        }
    }

    Server.OnEvent("rpc.prompt.changed").Connect(() => {
        const session = Sessions.Routed();
        if (session) refresh(session.id, session.directory);
    });
    Server.Connected.Connect((connected) => {
        const session = Sessions.Routed();
        if (connected && session) refresh(session.id, session.directory);
    });

    // The family's prompts as Markdown, for the detail pane.
    function content(item) {
        const parts = [];
        const prompts = item.prompts || {};
        for (const [i, procedure] of (prompts.procedures || []).entries()) {
            parts.push("### P" + (i + 1) + ": " + (procedure.title || "Procedure"));
            if (procedure.description) parts.push(procedure.description);
            (procedure.steps || []).forEach((step, n) => parts.push(n + 1 + ". " + step));
        }
        for (const [i, question] of (prompts.questions || []).entries()) {
            parts.push("### Q" + (i + 1) + ": " + (question.title || "Question"));
            if (question.body) parts.push(question.body);
            if (question.recommendation) parts.push("Recommendation: " + question.recommendation);
            const answer = item.answers ? item.answers[String(i)] : undefined;
            parts.push("Answer: " + (answer || "Not answered"));
        }
        if (item.outcome) {
            const label = item.outcome.choice ? outcomeChoiceLabel(item.outcome.choice) : "";
            parts.push("### Outcome" + (label ? ": " + label : ""));
            if (item.outcome.comment) parts.push(item.outcome.comment);
        }
        if (item.reportingAt != null && item.pendingOutcome) {
            const label = item.pendingOutcome.choice ? outcomeChoiceLabel(item.pendingOutcome.choice) : "";
            parts.push("### Outcome (unconfirmed)" + (label ? ": " + label : ""));
            if (item.pendingOutcome.comment) parts.push(item.pendingOutcome.comment);
        }
        return parts.join("\n\n");
    }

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

            const groups = () =>
                groupBySession(s.prompts).sort((a, b) => {
                    const awaitingA = a.prompts.some((item) => tabOf(item) === "awaiting") ? 1 : 0;
                    const awaitingB = b.prompts.some((item) => tabOf(item) === "awaiting") ? 1 : 0;
                    return awaitingB - awaitingA || ((b.prompts[b.prompts.length - 1] || {}).at || 0) - ((a.prompts[a.prompts.length - 1] || {}).at || 0);
                });
            const group = () => groups().find((item) => item.sessionID === s.active) || groups()[0];
            const visible = () => ((group() && group().prompts) || []).filter((item) => matchesKindFilter(item, s.kind));
            const counts = () => {
                const result = { awaiting: 0, answered: 0, dismissed: 0, settings: 0 };
                for (const item of visible()) result[tabOf(item)]++;
                return result;
            };
            const familyAwaiting = () => s.prompts.filter((item) => tabOf(item) === "awaiting").length;
            const tabPrompts = () =>
                visible()
                    .filter((item) => tabOf(item) === s.tab)
                    .sort((a, b) => (b.at || 0) - (a.at || 0));
            const viewed = () => (s.viewing ? s.prompts.find((item) => item.id === s.viewing) : null);
            const tabLabel = () => (TABS.find((item) => item.key === s.tab) || {}).label || "Prompts";

            function statusNode(item, always) {
                const status = statusOf(item);
                if (status === "pending" && !always) return null;
                return ui.text(statusLabel(status), { size: 11, color: statusColor(status) });
            }

            function kindNode(item) {
                const kind = kindOf(item);
                return ui.row({ gap: 4, align: "center" }, [
                    ui.icon(kindIcon(kind), { size: 12, color: "icon-weak" }),
                    ui.text(kindLabel(kind), { size: 11, color: "text-weak" }),
                ]);
            }

            function sessionLine(item) {
                const children = [];
                if (!isMain(item.sessionID)) {
                    const info = sessionInfo(item.sessionID);
                    if (info) {
                        children.push(ui.button({ text: sessionLabel(item.sessionID), variant: "ghost", size: "small", onPress: view.Handler(() => openSession(item.sessionID)) }));
                    } else {
                        children.push(ui.text("Session unavailable", { size: 11, color: "text-weak" }));
                    }
                    children.push(ui.text("\u00b7", { size: 11, color: "text-weak" }));
                }
                children.push(ui.text(ago(item.at), { size: 11, color: "text-weak" }));
                return ui.row({ gap: 4, align: "center", wrap: true }, children);
            }

            function actionsNode(item) {
                const buttons = [];
                buttons.push(ui.button({ text: "View full prompt", variant: "ghost", size: "small", onPress: view.Handler(() => { s.viewing = item.id; changed.Fire(); }) }));
                if (needsAnswer(item)) {
                    buttons.push(ui.button({ text: "Open question card", variant: "contrast", size: "small", disabled: s.busy, onPress: view.Handler(() => task.spawn(() => action(sid, directory, "reopen", { sessionID: item.sessionID, promptID: item.id }))) }));
                }
                if (statusOf(item) === "unconfirmed") {
                    buttons.push(ui.button({ text: "Mark outcome sent", variant: "contrast", size: "small", disabled: s.busy, onPress: view.Handler(() => task.spawn(() => resolveOutcome(sid, directory, item, true))) }));
                    buttons.push(ui.button({ key: "retry-outcome:" + item.id, text: "Retry outcome", variant: "ghost", size: "small", disabled: s.busy, onPress: view.Handler(() => task.spawn(() => resolveOutcome(sid, directory, item, false))) }));
                } else {
                    if (kindOf(item) === "procedure" && tabOf(item) === "awaiting") {
                        buttons.push(ui.button({ key: "report-launch:" + item.id, text: "Report outcome", variant: "contrast", size: "small", disabled: s.busy, onPress: view.Handler(() => openReport(sid, directory, item)) }));
                    }
                    if (tabOf(item) === "awaiting") {
                        buttons.push(ui.button({ text: "Dismiss", variant: "danger", size: "small", disabled: s.busy, onPress: view.Handler(() => task.spawn(() => dismissPrompt(sid, directory, item))) }));
                    }
                }
                return ui.row({ gap: 4, wrap: true }, buttons);
            }

            function cardNode(item) {
                const children = [];
                const top = [kindNode(item)];
                const status = statusNode(item);
                if (status) top.push(status);
                children.push(ui.row({ gap: 8, align: "center", w: "full" }, top));
                children.push(ui.text(titleOf(item), { weight: "semibold", wrap: true }));
                children.push(ui.text(previewOf(item), { size: 12, color: "text-weak", wrap: true }));
                if (tabOf(item) === "answered") {
                    for (const line of responseLines(item)) children.push(ui.text(line, { size: 12, color: "text-base", wrap: true }));
                }
                children.push(sessionLine(item));
                children.push(actionsNode(item));
                return ui.col({ w: "full", gap: 4, py: 12 }, children);
            }

            function detailNode(item) {
                const children = [];
                children.push(ui.button({ text: "\u2190 Prompts", variant: "ghost", size: "small", onPress: view.Handler(() => { s.viewing = null; changed.Fire(); }) }));
                const head = [ui.row({ gap: 4, align: "center" }, [kindNode(item), statusNode(item, true)])];
                head.push(ui.text(titleOf(item), { size: 15, weight: "semibold", wrap: true }));
                children.push(ui.col({ gap: 2, key: "detail-heading:" + item.id, focusable: true }, head));
                children.push(sessionLine(item));
                children.push(ui.markdown({ source: content(item), w: "full" }));
                if (tabOf(item) === "awaiting") children.push(actionsNode(item));
                return ui.col({ w: "full", gap: 8 }, children);
            }

            return view.Memo("prompts:" + sid, changed.Version() + ":" + Sessions.Changed.Version(), () => {
                const children = [];
                if (s.loading) children.push(ui.text("Loading prompts..."));
                if (s.error) {
                    children.push(ui.text(s.error, { color: "status-danger", wrap: true }));
                    children.push(ui.button({ text: "Retry", onPress: view.Handler(() => refresh(sid, directory)) }));
                }

                const current = viewed();
                if (current) {
                    children.push(detailNode(current));
                } else {
                    const groupNow = group();
                    if (groups().length > 0 && s.tab !== "settings") {
                        const head = [];
                        if (groupNow && !isMain(groupNow.sessionID)) {
                            head.push(ui.button({ text: sessionLabel(groupNow.sessionID), variant: "ghost", size: "small", onPress: view.Handler(() => openSession(groupNow.sessionID)) }));
                        }
                        head.push(ui.text(visible().length + " prompts \u00b7 " + counts().awaiting + " awaiting", { size: 12, color: "text-weak" }));
                        children.push(ui.row({ gap: 8, align: "center", wrap: true }, head));
                    }
                    if (s.tab !== "settings" && groups().length > 1) {
                        const chips = groups().map((item) => {
                            const awaiting = item.prompts.filter((prompt) => tabOf(prompt) === "awaiting").length;
                            const label = isMain(item.sessionID) ? "Main session" : sessionLabel(item.sessionID);
                            return ui.button({
                                text: shortTitle(label) + (awaiting > 0 ? " (" + awaiting + ")" : ""),
                                variant: groupNow && groupNow.sessionID === item.sessionID ? "neutral" : "ghost",
                                size: "small",
                                pressed: !!groupNow && groupNow.sessionID === item.sessionID,
                                onPress: view.Handler(() => { s.active = item.sessionID; changed.Fire(); }),
                            });
                        });
                        children.push(ui.row({ gap: 6, wrap: true }, chips));
                    }

                    const tabs = TABS.map((tab) =>
                        ui.button({
                            text: tab.key === "settings" ? tab.label : tab.label + " " + counts()[tab.key],
                            variant: s.tab === tab.key ? "neutral" : "ghost-muted",
                            size: "small",
                            pressed: s.tab === tab.key,
                            onPress: view.Handler(() => { s.tab = tab.key; changed.Fire(); }),
                        })
                    );
                    children.push(ui.row({ w: "full", wrap: true, gap: 4 }, tabs));

                    if (s.tab !== "settings") {
                        const filters = KIND_FILTERS.map((filter) =>
                            ui.button({
                                text: filter.label,
                                variant: s.kind === filter.key ? "neutral" : "ghost-muted",
                                size: "small",
                                pressed: s.kind === filter.key,
                                onPress: view.Handler(() => { s.kind = filter.key; changed.Fire(); }),
                            })
                        );
                        children.push(ui.row({ gap: 4, wrap: true }, filters));
                    }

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
                                ui.settingsRow({ id: "prompts-setting-" + setting.key, title: setting.title, description: setting.note },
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

                    if (s.tab === "awaiting" && familyAwaiting() > 0) {
                        children.push(ui.row({ w: "full", align: "center", gap: 8 }, [
                            ui.text(familyAwaiting() + " awaiting", { color: "text-weak", grow: 1 }),
                            ui.button({ text: "Dismiss all", variant: "ghost-muted", size: "small", disabled: s.busy, onPress: view.Handler(() => task.spawn(() => dismissAllPrompts(sid, directory))) }),
                        ]));
                    }

                    if (s.tab !== "settings") {
                        const list = tabPrompts();
                        if (list.length === 0 && !s.loading && !s.error) {
                            children.push(ui.text(emptyTextOf(s.kind, tabLabel()), { color: "text-weak" }));
                            if (s.kind !== "all") {
                                children.push(ui.button({ text: "Show all types", variant: "ghost", size: "small", onPress: view.Handler(() => { s.kind = "all"; changed.Fire(); }) }));
                            }
                        }
                        for (const item of list) {
                            if (children.length > 0) children.push(ui.divider());
                            children.push(cardNode(item));
                        }
                    }
                }
                return ui.col({ w: "full", h: "full", pad: 16, gap: 12, scrollY: true }, children);
            });
        },
    });

    ctx.AddDialog({
        id: "report",
        title: "Report outcome",
        size: "normal",
        onDismiss: () => {
            // Escape or a click outside is Cancel: restore focus to the launch
            // control unless a send is in flight (a failure reopens the dialog).
            const launchKey = report.sending ? null : report.launchKey;
            if (!report.sending) {
                report.prompt = null;
                report.launchKey = null;
            }
            report.open = false;
            changed.Fire();
            if (launchKey) Layout.Focus(launchKey);
        },
        render: (view) => {
            return view.Memo("prompts-report", changed.Version(), () => {
                const item = report.prompt;
                if (!item) return ui.text("No prompt selected.", { color: "text-weak" });
                const choices = OUTCOME_CHOICES.map((choice) =>
                    ui.button({
                        text: choice.label,
                        variant: report.choice === choice.value ? "neutral" : "ghost",
                        size: "small",
                        pressed: report.choice === choice.value,
                        disabled: report.sending || report.locked,
                        onPress: view.Handler(() => {
                            report.choice = report.choice === choice.value ? null : choice.value;
                            changed.Fire();
                        }),
                    })
                );
                const typed = reportComment.Text().trim();
                const canSend = !report.sending && !report.locked && (report.choice != null || typed.length > 0);
                const children = [
                    ui.text(titleOf(item), { size: 12, color: "text-weak", wrap: true }),
                    ui.text("Quick outcome", { size: 12, color: "text-weak" }),
                    ui.row({ gap: 6, wrap: true }, choices),
                    ui.field({
                        label: "What happened?",
                        editor: reportComment,
                        multiline: true,
                        minH: 96,
                        placeholder: report.choice ? "Add notes (optional)\u2026" : "Describe what happened\u2026",
                        disabled: report.sending || report.locked,
                        onSubmit: view.Handler(() => task.spawn(() => sendReport(report.sid, report.directory))),
                    }),
                ];
                if (report.error) children.push(ui.text(report.error, { color: "status-danger", wrap: true }));
                children.push(ui.row({ gap: 8, justify: "end", w: "full" }, [
                    ui.button({ text: "Cancel", variant: "ghost", disabled: report.sending, onPress: view.Handler(() => closeReport()) }),
                    ui.button({ text: "Send to agent", variant: "primary", disabled: !canSend, loading: report.sending, onPress: view.Handler(() => task.spawn(() => sendReport(report.sid, report.directory))) }),
                ]));
                return ui.col({ w: "full", gap: 12, pad: 16 }, children);
            });
        },
    });

    ctx.AddCommand({ id: "open", title: "Open Prompts", group: "View", requiresSession: true, run: () => Layout.OpenPanel("main") });
});
