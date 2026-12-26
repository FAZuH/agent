// Prompts: a side panel for the prompt records the app's prompt RPC keeps for a session family.
// The session-header Decisions button and its dialog, across sessions, live in decisions.js.
// Settle decks sit in the same lists as a third kind (see prompt-rows.js): waiting decks are
// pending, sent decks are answered, dismissed decks are dismissed, and a deck opens in place
// (see settle-run.js, settle-format.js, settle-view.js).
// The entry the host loads is init.js (plugin.toml sets no entry, and the manifest default is init.js).

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const settleRun = require("./settle-run");
const settleFormat = require("./settle-format");
const settleLoad = require("./settle-load");
const settleView = require("./settle-view");
const decisions = require("./decisions");
const { kindOf, kindLabel, statusOf, statusLabel, tabOf, tabOfDeck, deckStatusLabel, tabOfEntry, matchesKindFilter, emptyTextOf, mergeRows, sortSessionGroups, dismissAllDeckTargets, dismissAllPrompts, showDismissAll, isNewPromptEvent, settingOn, settingNumber } = require("./prompt-rows");

const MAX_SESSION_IDS = 200;
// The most records one list request returns (readMany in the server plugin).
const LIST_CAP = 100;
// The most HTML mockup embeds kept alive; the oldest closes past it (the host caps 16 per plugin).
const EMBED_LIMIT = 12;
// How long a button that takes two presses waits for the second.
const DISARM_AFTER = 5;
// How long a settle note waits after the last keystroke before it is saved.
const NOTE_SAVE_DELAY = 0.5;
const TABS = [
    { key: "pending", label: "Pending" },
    { key: "answered", label: "Responses" },
    { key: "dismissed", label: "Dismissed" },
];
const KIND_FILTERS = [
    { key: "all", label: "All" },
    { key: "question", label: "Questions" },
    { key: "procedure", label: "Procedures" },
    { key: "settle", label: "Settles" },
];
const OUTCOME_CHOICES = [
    { value: "worked", label: "Worked as expected" },
    { value: "issue", label: "Hit an issue" },
    { value: "couldnt-run", label: "Couldn't run it" },
];

// The record rules (kindOf, statusOf, tabOf and friends) live in prompt-rows.js.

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
    const body = questions.length > 0 && questions[0].body ? String(questions[0].body).replace(/\s+/g, " ").trim() : "";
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

function outcomeChoiceLabel(choice) {
    const found = OUTCOME_CHOICES.find((item) => item.value === choice);
    return found ? found.label : "";
}

function shortTitle(value) {
    const text = String(value || "");
    return text.length > 28 ? text.slice(0, 27) + "\u2026" : text;
}

function parseNumberField(field, raw) {
    const text = String(raw == null ? "" : raw).trim();
    const error = field.title + " must be a number greater than or equal to 0.";
    if (text === "") return { ok: false, error: error };
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0) return { ok: false, error: error };
    return { ok: true, value: value };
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
    const note = item.answers && item.answers.note ? String(item.answers.note).trim() : "";
    if (note) lines.push("Note: " + note);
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
    const Composer = ctx.GetService("Composer");
    const System = ctx.GetService("System");
    const Embeds = ctx.GetService("Embeds");
    const Theme = ctx.GetService("Theme");
    const changed = ctx.CreateSignal();
    const states = {};
    // The report dialog's multiline field and its state. The editor is made once
    // so a hot reload keeps the text the user typed.
    const reportComment = ctx.CreateEditor();
    // The Discord webhook field in Settings. Made once like the report editor;
    // it starts empty and is cleared after a successful save, never prefilled.
    const discordWebhookUrl = ctx.CreateEditor();
    // Retention numeric fields, made once so typed text survives redraws.
    const autoDismissDaysEditor = ctx.CreateEditor();
    const hideOldHoursEditor = ctx.CreateEditor();
    const retentionFields = [
        {
            key: "autoDismissDays",
            title: "Auto-dismiss days",
            note: "Silently dismiss unresolved prompts and waiting decks older than this many days; 0 disables",
            placeholder: "7",
            editor: autoDismissDaysEditor,
        },
        {
            key: "hideOldHours",
            title: "Hide old hours",
            note: "Fold decisions older than this many hours in the Decisions dialog; 0 disables",
            placeholder: "24",
            editor: hideOldHoursEditor,
        },
    ];
    for (const field of retentionFields) {
        if (field.editor.FocusChanged && typeof field.editor.FocusChanged.Connect === "function") {
            field.editor.FocusChanged.Connect(() => changed.Fire());
        }
    }
    let settingsEditorsKey = null;
    const retentionShown = {};
    // Which session+directory the Settings page last asked to load settings for; the page has no
    // focus signal, so this guard keeps a failed load from respawning on every redraw.
    let settingsLoadKey = null;
    const report = { prompt: null, choice: null, sending: false, locked: false, error: null, open: false, launchKey: null };

    function state(sid) {
        if (!states[sid]) {
            states[sid] = {
                tab: "pending",
                kind: "all",
                active: null,
                viewing: null,
                prompts: [],
                settings: null,
                fieldErrors: {},
                loading: false,
                busy: false,
                // The button that was pressed once and awaits its second press.
                armed: null,
                error: null,
                generation: 0,
                // The settle deck list and the deck on show, per session.
                settle: {
                    decks: [],
                    active: null,
                    viewing: null,
                    viewingTab: null,
                    entries: {},
                    states: {},
                    histories: {},
                    errors: {},
                    attached: {},
                    loadingDecks: {},
                    loaded: false,
                    loading: false,
                    error: null,
                },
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
            if (settings) {
                s.settings = settings;
                s.fieldErrors = {};
            }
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

    // Returns whether the RPC itself succeeded, captured before the reload
    // below: a failed reload sets s.error but must not turn a saved change
    // into a reported failure. Other callers ignore the return value.
    async function action(sid, directory, method, input) {
        const s = state(sid);
        if (s.busy) return false;
        s.busy = true;
        changed.Fire();
        try {
            const [result, err] = await rpc(method, input, directory);
            if (err || !result || !result.ok) {
                s.error = err || (result && (result.reason || result.error)) || "Action failed";
                return false;
            }
            const rpcOk = true;
            await load(sid, directory);
            return rpcOk;
        } catch (error) {
            s.error = errorText(error);
            return false;
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    async function saveDiscordWebhook(sid, directory) {
        const s = state(sid);
        if (s.busy) return;
        const value = discordWebhookUrl.Text().trim();
        if (await action(sid, directory, "setDiscordWebhook", { value })) discordWebhookUrl.SetText("");
    }

    async function clearDiscordWebhook(sid, directory) {
        const s = state(sid);
        if (s.busy) return;
        if (await action(sid, directory, "setDiscordWebhook", { value: "" })) discordWebhookUrl.SetText("");
    }

    // Sync the retention fields to the server settings without clobbering text the
    // user has typed but not saved yet. A clean field follows external changes.
    function syncRetentionEditors(settings, key) {
        const keyChanged = settingsEditorsKey !== key;
        settingsEditorsKey = key;
        for (const field of retentionFields) {
            const next = String(settingNumber(settings, field.key));
            const current = field.editor.Text();
            const shown = retentionShown[field.key];
            if (keyChanged || shown === undefined) {
                if (current !== next) field.editor.SetText(next);
                retentionShown[field.key] = next;
                continue;
            }
            if (shown === next) continue;
            if (current.trim() === next) {
                retentionShown[field.key] = next;
                continue;
            }
            const dirty = current.trim() !== shown;
            const focused = typeof field.editor.Focused === "function" && field.editor.Focused();
            if (dirty || focused) continue;
            field.editor.SetText(next);
            retentionShown[field.key] = next;
        }
    }

    function retentionEditorsVersion() {
        return retentionFields.map((field) => field.editor.Version()).join(",");
    }

    async function saveRetention(sid, directory) {
        const s = state(sid);
        if (!s.settings || s.busy) return;
        const errors = {};
        const changes = [];
        for (const field of retentionFields) {
            const parsed = parseNumberField(field, field.editor.Text());
            if (!parsed.ok) {
                errors[field.key] = parsed.error;
                continue;
            }
            if (parsed.value !== settingNumber(s.settings, field.key)) {
                changes.push({ key: field.key, value: parsed.value });
            }
        }
        s.fieldErrors = errors;
        s.error = null;
        if (Object.keys(errors).length > 0) {
            changed.Fire();
            return;
        }
        if (changes.length === 0) {
            changed.Fire();
            return;
        }
        s.busy = true;
        changed.Fire();
        try {
            for (const change of changes) {
                const [result, err] = await rpc("setSetting", { key: change.key, value: change.value }, directory);
                if (err || !result || !result.ok) {
                    s.error = err || (result && result.error) || "Action failed";
                    return;
                }
                s.settings[change.key] = change.value;
            }
            await load(sid, directory);
        } catch (error) {
            s.error = errorText(error);
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    // What can't be taken back takes two presses: the first arms the button, the second
    // runs it. It disarms on its own, so a press much later doesn't count as the second.
    let arms = 0;
    function twoPress(view, s, spec, run) {
        const { confirm, record, ...button } = spec;
        const armed = !!s.armed && s.armed.key === button.key;
        return ui.button(Object.assign(button, {
            text: armed ? confirm : button.text,
            label: record ? (armed ? "Confirm " + button.text.toLowerCase() : button.text) + ": " + record : undefined,
            variant: armed ? "neutral" : "ghost-muted",
            size: "small",
            disabled: s.busy,
            onPress: view.Handler(() => {
                if (s.armed && s.armed.key === button.key) {
                    s.armed = null;
                    task.spawn(run);
                } else {
                    const token = ++arms;
                    s.armed = { key: button.key, token };
                    task.delay(DISARM_AFTER, () => {
                        if (!s.armed || s.armed.token !== token) return;
                        s.armed = null;
                        changed.Fire();
                    });
                }
                changed.Fire();
            }),
        }));
    }

    async function dismissPrompt(sid, directory, item) {
        await action(sid, directory, "dismiss", { sessionID: item.sessionID, promptID: item.id });
    }

    // Bulk-dismiss the Pending tab: prompts keep their family-wide path, and the waiting
    // decks the kind filter targets (see dismissAllDeckTargets) follow through the settle
    // dismiss RPC one by one. Decks only ever load for this session, so their scope is this
    // session where the prompts scope is the family.
    async function dismissAllPending(sid, directory) {
        const s = state(sid);
        if (s.busy) return;
        const promptCount = dismissAllPrompts(s.prompts).length;
        const deckTargets = dismissAllDeckTargets(s.settle.decks, s.kind);
        if (promptCount === 0 && deckTargets.length === 0) return;
        if (promptCount > 0) {
            const ids = family(sid);
            for (let first = 0; first < ids.length; first += MAX_SESSION_IDS) {
                const batch = ids.slice(first, first + MAX_SESSION_IDS);
                await action(sid, directory, "dismissAll", { sessionIDs: batch });
                if (state(sid).error) break;
            }
            if (state(sid).error) return;
        }
        if (deckTargets.length === 0) return;
        s.busy = true;
        changed.Fire();
        const dismissed = [];
        try {
            for (const deck of deckTargets) {
                try {
                    await settleRpc("dismiss", { deckID: deck.id }, settlePlace(sid, directory));
                    dismissed.push(deck.id);
                } catch (error) {
                    if (Toast) Toast.Error("Couldn't dismiss all decks", errorText(error));
                    break;
                }
            }
            if (dismissed.length > 0) markDecksDismissed(sid, directory, dismissed);
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    async function resolveOutcome(sid, directory, item, delivered) {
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

    // --- Settle: the deck of open decisions, folded in from the settle plugin. ---
    // settle-run.js holds the pairwise state machine, settle-format.js the answer text, and
    // settle-view.js the deck UI; this section wires them to the panel and the settle RPC.

    function settleState(sid) {
        return state(sid).settle;
    }

    function settlePlace(sid, directory, server) {
        return settleLoad.placeFor(sessionInfo(sid), directory, server);
    }

    // The RPC's output, whether the server wraps it as `output` or under `data`.
    function settleOutput(res) {
        const json = res && res.json;
        if (!json || typeof json !== "object") return null;
        if (json.output !== undefined) return json.output;
        if (json.data && typeof json.data === "object" && json.data.output !== undefined) return json.data.output;
        return json;
    }

    async function settleRpc(method, input, place) {
        const options = {};
        if (place && place.directory) options.directory = place.directory;
        if (place && place.server) options.server = place.server;
        const res = await Server.RpcAsync("settle", method, input, options);
        if (!res || !res.ok) throw new Error(res ? res.error || res.text || "HTTP " + res.status : "No answer");
        return settleOutput(res);
    }

    // Reads the session's decks in every status (the lists partition them by tab), keeps
    // the one on show, then loads its entry.
    function refreshSettle(sid, directory, server) {
        const settle = settleState(sid);
        if (!sid || settle.loading) return;
        settle.loading = true;
        settle.error = null;
        changed.Fire();
        const place = settlePlace(sid, directory, server);
        // A server that never answers leaves the tab spinning: give up after a while.
        task.delay(8, () => {
            if (settle.loading) {
                settle.loading = false;
                settle.loaded = true;
                settle.error = settle.error || "The server did not answer.";
                changed.Fire();
            }
        });
        task.spawn(async () => {
            try {
                const listed = await settleRpc("list", { sessionID: sid }, place);
                const decks = listed && Array.isArray(listed.decks) ? listed.decks : [];
                settle.decks = decks;
                settleLoad.onListed(settle, decks);
                if (!settle.active || !settle.decks.some((deck) => deck.id === settle.active)) {
                    const waiting = settle.decks.find((deck) => tabOfDeck(deck) === "pending");
                    settle.active = waiting ? waiting.id : settle.decks.length > 0 ? settle.decks[0].id : null;
                }
                settle.loaded = true;
                settle.error = null;
                if (settle.active) loadSettle(sid, directory, settle.active, false, server);
            } catch (error) {
                settle.error = errorText(error);
            } finally {
                settle.loading = false;
                changed.Fire();
            }
        });
    }

    function loadSettle(sid, directory, deckID, force, server) {
        const settle = settleState(sid);
        if (!settleLoad.shouldLoad(settle, deckID, force)) return;
        settle.loadingDecks[deckID] = true;
        const place = settlePlace(sid, directory, server);
        task.delay(8, () => {
            if (settle.loadingDecks[deckID] && !settle.entries[deckID]) {
                delete settle.loadingDecks[deckID];
                settle.errors[deckID] = settle.errors[deckID] || "The server did not answer.";
                changed.Fire();
            }
        });
        task.spawn(async () => {
            try {
                const entry = await settleRpc("get", { deckID }, place);
                if (!entry || !entry.deck) throw new Error("No deck with that ID.");
                settle.entries[deckID] = entry;
                if (!settle.states[deckID]) settle.states[deckID] = entry.state || settleRun.start(entry.deck);
                dropSettleNotes(deckID);
                delete settle.errors[deckID];
            } catch (error) {
                settle.errors[deckID] = errorText(error);
            } finally {
                delete settle.loadingDecks[deckID];
                changed.Fire();
            }
        });
    }

    function persistSettle(sid, directory, deckID, next, finish) {
        const settle = settleState(sid);
        const entry = settle.entries[deckID];
        if (!entry) return;
        if (!finish && entry.status === "dismissed") return;
        const place = settlePlace(sid, directory);
        task.spawn(async () => {
            try {
                await settleRpc(finish ? "finish" : "save", { deckID, state: next }, place);
                settleChanged();
                if (finish) {
                    settle.entries[deckID] = Object.assign({}, settle.entries[deckID], { status: "sent", state: next });
                    changed.Fire();
                }
            } catch (error) {
                Toast.Error("Couldn't save the deck", errorText(error));
            }
        });
    }

    // Settle notes: one editor per decision, kept in the deck state's `notes` map and
    // saved (not finished) shortly after typing stops.
    const settleNoteEditors = new Map();
    const settleNoteSaves = {};
    const settleNoteShown = {};
    const settleNoteSyncing = new Set();
    let settleNoteRevision = 0;

    function settleNoteKey(deckID, decisionID) {
        return deckID + "\n" + decisionID;
    }

    function clearSettleNoteEditors(deckID) {
        const prefix = deckID + "\n";
        for (const key of [...settleNoteEditors.keys()]) {
            if (key.startsWith(prefix)) settleNoteEditors.delete(key);
        }
        delete settleNoteShown[deckID];
    }

    // A finished or dismissed deck has no pending note save or cached editors left.
    function dropSettleNotes(deckID) {
        delete settleNoteSaves[deckID];
        clearSettleNoteEditors(deckID);
    }

    function settleNoteEditor(sid, directory, deckID, decisionID, initial) {
        const key = settleNoteKey(deckID, decisionID);
        let editor = settleNoteEditors.get(key);
        if (editor) return editor;
        editor = ctx.CreateEditor();
        editor.SetText(initial || "");
        settleNoteEditors.set(key, editor);
        const target = { sid, directory, deckID, decisionID, key };
        if (editor.Changed && typeof editor.Changed.Connect === "function") {
            editor.Changed.Connect(() => {
                if (settleNoteSyncing.has(key)) return;
                writeSettleNote(target, editor.Text());
            });
        }
        return editor;
    }

    // A restored or newly shown decision takes its cached editor's text from the state.
    function visibleSettleNoteEditor(sid, directory, deckID, decisionID, note) {
        const key = settleNoteKey(deckID, decisionID);
        const editor = settleNoteEditor(sid, directory, deckID, decisionID, note);
        if (settleNoteShown[deckID] !== key) {
            settleNoteShown[deckID] = key;
            if (editor.Text() !== note) {
                settleNoteSyncing.add(key);
                try {
                    editor.SetText(note);
                } finally {
                    settleNoteSyncing.delete(key);
                }
            }
        }
        return editor;
    }

    function writeSettleNote(target, text) {
        const settle = settleState(target.sid);
        const entry = settle.entries[target.deckID];
        const current = settle.states[target.deckID];
        if (!entry || !current || entry.status === "dismissed" || entry.status === "sent") return;
        const existing = current.notes && current.notes[target.decisionID] !== undefined ? current.notes[target.decisionID] : "";
        if (existing === text) return;
        const next = settleRun.note(current, target.decisionID, text);
        settle.states[target.deckID] = next;
        const token = ++settleNoteRevision;
        settleNoteSaves[target.deckID] = token;
        task.delay(NOTE_SAVE_DELAY, () => {
            if (settleNoteSaves[target.deckID] !== token) return;
            delete settleNoteSaves[target.deckID];
            const latestSettle = settleState(target.sid);
            const latestEntry = latestSettle.entries[target.deckID];
            const latest = latestSettle.states[target.deckID];
            if (!latestEntry || !latest || latestEntry.status === "dismissed" || latestEntry.status === "sent") return;
            persistSettle(target.sid, target.directory, target.deckID, latest, false);
        });
    }

    // The note on the decision on show, read from its editor before the state moves on.
    function captureSettleNote(deckID, state) {
        const decisionID = state && state.queue[0];
        if (!decisionID) return state;
        const editor = settleNoteEditors.get(settleNoteKey(deckID, decisionID));
        if (!editor) return state;
        const text = editor.Text();
        const existing = state.notes && state.notes[decisionID] !== undefined ? state.notes[decisionID] : "";
        if (existing === text) return state;
        return settleRun.note(state, decisionID, text);
    }

    // Every decision answered: attach the answers as a note on the composer, or copy them
    // when no composer is open.
    function completeSettle(sid, deckID, next) {
        const settle = settleState(sid);
        const entry = settle.entries[deckID];
        if (!entry) return;
        const result = settleRun.result(entry.deck, next);
        const text = settleFormat.answerText(entry.deck, deckID, result);
        if (Composer && Composer.Active()) {
            const old = settle.attached[deckID];
            if (old) Composer.DetachAttachment(old);
            const id = Composer.AttachNote({ text: text, title: entry.deck.title, origin: "settle" });
            if (id) settle.attached[deckID] = id;
            Composer.Focus();
            Toast.Success("Answers attached", "Add anything else in the composer, then send it.");
        } else if (System) {
            System.CopyText(text);
            Toast.Info("Answers copied", "No composer is open, so the answers are on the clipboard.");
        } else {
            Toast.Info("Answers ready", "Copy them from the deck before leaving it.");
        }
        settle.entries[deckID] = Object.assign({}, settle.entries[deckID], { status: "sent", state: next });
        settle.decks = settle.decks.map((deck) => (deck.id === deckID ? Object.assign({}, deck, { status: "sent" }) : deck));
        dropSettleNotes(deckID);
        changed.Fire();
    }

    // Saving, finishing and dismissing a deck emit no server event.
    function settleChanged() {
        if (decisionsButton) decisionsButton.refresh();
    }

    function rememberSettle(sid, deckID, previous) {
        const settle = settleState(sid);
        const history = settle.histories[deckID] || [];
        history.push(previous);
        settle.histories[deckID] = history.slice(-100);
    }

    // A dismissed deck is read-only: picks, snoozes and discards no longer land.
    function settleDismissed(sid, deckID) {
        const entry = settleState(sid).entries[deckID];
        if (entry && entry.status === "dismissed") {
            if (Toast) Toast.Info("This deck is dismissed.");
            return true;
        }
        return false;
    }

    function chooseSettle(sid, directory, deckID, side) {
        const settle = settleState(sid);
        const entry = settle.entries[deckID];
        const current = settle.states[deckID];
        if (!entry || !current || !settleRun.current(entry.deck, current)) return;
        if (settleDismissed(sid, deckID)) return;
        const withNote = captureSettleNote(deckID, current);
        const next = settleRun.pick(entry.deck, withNote, side);
        if (next === withNote) return;
        rememberSettle(sid, deckID, withNote);
        settle.states[deckID] = next;
        changed.Fire();
        const finished = next.queue.length === 0;
        persistSettle(sid, directory, deckID, next, finished);
        if (finished) completeSettle(sid, deckID, next);
    }

    function snoozeSettle(sid, directory, deckID) {
        const settle = settleState(sid);
        if (settleDismissed(sid, deckID)) return;
        const current = settle.states[deckID];
        if (!current || current.queue.length < 2) return;
        const withNote = captureSettleNote(deckID, current);
        const next = settleRun.snooze(withNote);
        rememberSettle(sid, deckID, withNote);
        settle.states[deckID] = next;
        changed.Fire();
        persistSettle(sid, directory, deckID, next, false);
    }

    function discardSettle(sid, directory, deckID) {
        const settle = settleState(sid);
        if (settleDismissed(sid, deckID)) return;
        const current = settle.states[deckID];
        if (!current || current.queue.length === 0) return;
        const withNote = captureSettleNote(deckID, current);
        const next = settleRun.discard(withNote);
        rememberSettle(sid, deckID, withNote);
        settle.states[deckID] = next;
        changed.Fire();
        const finished = next.queue.length === 0;
        persistSettle(sid, directory, deckID, next, finished);
        if (finished) completeSettle(sid, deckID, next);
    }

    function undoSettle(sid, directory, deckID) {
        const settle = settleState(sid);
        if (settleDismissed(sid, deckID)) return;
        const history = settle.histories[deckID] || [];
        const previous = history[history.length - 1];
        if (!previous) return;
        settle.histories[deckID] = history.slice(0, -1);
        dropSettleNotes(deckID);
        settle.states[deckID] = previous;
        // The save reopens a sent deck on the server; mirror it here so the card leaves
        // Responses now instead of at the next refresh.
        const status = previous.queue.length === 0 ? "sent" : "open";
        if (settle.entries[deckID] && settle.entries[deckID].status !== status) {
            settle.entries[deckID] = Object.assign({}, settle.entries[deckID], { status: status });
        }
        settle.decks = settle.decks.map((deck) => (deck.id === deckID && deck.status !== status ? Object.assign({}, deck, { status: status }) : deck));
        changed.Fire();
        persistSettle(sid, directory, deckID, previous, false);
    }

    // From the done view: take the answers off the composer and step back into the deck.
    function reopenSettle(sid, directory, deckID) {
        const settle = settleState(sid);
        const id = settle.attached[deckID];
        if (id && Composer) {
            Composer.DetachAttachment(id);
            delete settle.attached[deckID];
        }
        undoSettle(sid, directory, deckID);
    }

    function copySettle(sid, deckID) {
        const settle = settleState(sid);
        const entry = settle.entries[deckID];
        const current = settle.states[deckID];
        if (!entry || !current || !System) return;
        const now = settleRun.current(entry.deck, current);
        if (!now) return;
        System.CopyText(settleFormat.decisionMarkdown(entry.deck, now.decision));
        Toast.Info("Copied");
    }

    function openSettle(sid, directory, deckID, tab) {
        const settle = settleState(sid);
        settle.active = deckID;
        settle.viewing = deckID;
        if (tab) settle.viewingTab = tab;
        settleLoad.onOpen(settle, deckID);
        loadSettle(sid, directory, deckID, false);
        changed.Fire();
    }

    function backSettle(sid) {
        settleState(sid).viewing = null;
        changed.Fire();
    }

    // Move decks dismissed on the server into the Dismissed tab locally: the deck list,
    // any loaded entry, and the deck on show (the next waiting deck takes its place).
    function markDecksDismissed(sid, directory, ids) {
        settleChanged();
        const settle = settleState(sid);
        const gone = {};
        for (const id of ids) gone[id] = true;
        settle.decks = settle.decks.map((item) => (gone[item.id] ? Object.assign({}, item, { status: "dismissed" }) : item));
        for (const id of ids) {
            dropSettleNotes(id);
            if (settle.entries[id]) settle.entries[id] = Object.assign({}, settle.entries[id], { status: "dismissed" });
        }
        if (settle.viewing && gone[settle.viewing]) settle.viewing = null;
        if (settle.active && gone[settle.active]) {
            const waiting = settle.decks.find((item) => tabOfDeck(item) === "pending");
            settle.active = waiting ? waiting.id : null;
            if (waiting) loadSettle(sid, directory, waiting.id, false);
        }
    }

    // Dismiss a whole deck from its card, like a prompt card's Dismiss: mark it
    // dismissed on the server, and move it to the Dismissed tab. The deck record stays.
    async function dismissSettleDeck(sid, directory, deck) {
        const s = state(sid);
        if (s.busy) return;
        s.busy = true;
        changed.Fire();
        try {
            try {
                await settleRpc("dismiss", { deckID: deck.id }, settlePlace(sid, directory));
            } catch (error) {
                if (Toast) Toast.Error("Couldn't dismiss the deck", errorText(error));
                return;
            }
            markDecksDismissed(sid, directory, [deck.id]);
            changed.Fire();
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    function retrySettle(sid, directory, deckID) {
        const settle = settleState(sid);
        settle.error = null;
        if (deckID && !settle.entries[deckID]) {
            if (settle.loadingDecks[deckID]) return;
            delete settle.errors[deckID];
            loadSettle(sid, directory, deckID, true);
            return;
        }
        settle.loaded = false;
        refreshSettle(sid, directory);
    }

    // HTML mockups in deck cards live in isolated embeds, made once per block and closed
    // oldest first. Without an Embeds service the block falls back to its source.
    const settleEmbeds = new Map();
    const settleEmbedOrder = [];
    const settleLive = new Map();

    function embedDocument(html) {
        const color = Theme ? Theme.Resolve("text-base") : "inherit";
        const background = Theme ? Theme.Resolve("bg-base") : "transparent";
        const css = "html,body{margin:0;padding:8px;background:" + background + ";color:" + color +
            ";font:13px/18px system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}*{box-sizing:border-box}";
        return "<!doctype html><html><head><meta charset=\"utf-8\"><style>" + css + "</style></head><body>" + html + "</body></html>";
    }

    // Mockups are static, so once the embed is ready its page is captured to an image and the
    // live surface is closed: drawing the live surface showed an unpainted first frame.
    function captureEmbed(item) {
        if (!item.id || item.image || item.capturing) return;
        const id = item.id;
        const embedState = Embeds.State(id);
        if (!embedState || embedState.status !== "ready") return;
        item.capturing = true;
        Embeds.CaptureAsync(id)
            .then((image) => {
                item.capturing = false;
                if (image) {
                    item.image = image;
                    item.id = null;
                    settleLive.delete(id);
                    Embeds.Close(id);
                } else if (item.captureTries < 2) {
                    item.captureTries += 1;
                    task.delay(1, () => captureEmbed(item));
                } else {
                    item.captureFailed = true;
                }
                changed.Fire();
            })
            .catch(() => {
                item.capturing = false;
                item.captureFailed = true;
                changed.Fire();
            });
    }

    // Creates the embed for one block, retrying a failed creation a couple of times: the
    // first creation in a panel can fail while the browser host is still coming up.
    function makeEmbed(html, item) {
        if (!Embeds || !Embeds.Available()) return;
        Embeds.CreateAsync({ html: embedDocument(html), backgroundColor: "bg-base", width: 560, height: 220 })
            .then((id) => {
                item.id = id;
                item.error = undefined;
                settleLive.set(id, item);
                changed.Fire();
            })
            .catch((error) => {
                item.error = errorText(error);
                item.tries += 1;
                if (item.tries < 3) {
                    task.delay(1, () => {
                        if (!item.id && settleEmbeds.get(html) === item) makeEmbed(html, item);
                    });
                } else {
                    changed.Fire();
                }
            });
    }

    // The preview for one HTML block: the captured image once it exists, else the live embed
    // and its state, and whether the host can show embeds at all.
    function settleEmbed(html) {
        if (!Embeds) return { available: false };
        let item = settleEmbeds.get(html);
        if (!item) {
            while (settleEmbedOrder.length >= EMBED_LIMIT) {
                const old = settleEmbedOrder.shift();
                const stale = settleEmbeds.get(old);
                if (stale && stale.id) {
                    settleLive.delete(stale.id);
                    Embeds.Close(stale.id);
                    stale.id = null;
                }
                settleEmbeds.delete(old);
            }
            item = { id: null, image: undefined, error: undefined, tries: 0, capturing: false, captureTries: 0, captureFailed: false };
            settleEmbeds.set(html, item);
            settleEmbedOrder.push(html);
            makeEmbed(html, item);
        }
        return {
            id: item.id,
            image: item.image,
            error: item.error,
            available: Embeds.Available(),
            state: item.id ? Embeds.State(item.id) : undefined,
            captureFailed: item.captureFailed,
        };
    }

    if (Embeds) {
        Embeds.Changed.Connect((id) => {
            const item = settleLive.get(id);
            if (item) captureEmbed(item);
            changed.Fire();
        });
    }

    // A newly created prompt opens the panel when the setting is on, as
    // taskgraph does for a new subagent: a visible panel stays, a tab being
    // read in an open region is not taken over (Prompts is added behind
    // it), and narrow windows are left alone while the guard is on. The
    // payload names its session; only the routed session and its family
    // open it, so a prompt in another session never steals the panel.
    async function openPanelForNewPrompt(session) {
        const [settings] = await rpc("getSettings", {}, session.directory);
        if (!settings || !settingOn(settings, "openOnNewPrompt")) return;
        if (Layout.Narrow() && settingOn(settings, "narrowNoAutoOpen")) return;
        const state = Layout.PanelState("main");
        if (state === "visible") return;
        if (Layout.RegionOpen()) {
            if (state === "closed") Layout.OpenPanel("main", { background: true });
            return;
        }
        Layout.OpenPanel("main");
    }

    Server.OnEvent("rpc.prompt.changed").Connect((event) => {
        const session = Sessions.Routed();
        if (!session) return;
        refresh(session.id, session.directory);
        const data = event && event.data && typeof event.data === "object" ? event.data : {};
        const payload = data.properties && typeof data.properties === "object" ? Object.assign({}, data, data.properties) : data;
        if (!isNewPromptEvent(payload)) return;
        if (payload.sessionID && !family(session.id).includes(payload.sessionID)) return;
        task.spawn(() => openPanelForNewPrompt(session));
    });
    Server.Connected.Connect((connected) => {
        const session = Sessions.Routed();
        if (connected && session) refresh(session.id, session.directory);
    });
    // The agent opened a settle deck: refresh the session's list and load the deck, so a
    // waiting deck is ready when the Pending tab is next shown.
    Server.OnEvent("rpc.settle.opened", { server: "*" }).Connect((event) => {
        const data = event && event.data && typeof event.data === "object" ? event.data : {};
        const payload = data.properties && typeof data.properties === "object" ? Object.assign({}, data, data.properties) : data;
        const deckID = payload.deckID;
        const sid = payload.sessionID;
        if (!deckID || !sid) return;
        const routed = Sessions.Routed();
        // The event names where the deck lives: route there even when the panel is
        // showing another session or the session list has not loaded yet.
        const directory = payload.directory || event.directory || (routed && routed.id === sid ? routed.directory : undefined);
        settleState(sid).active = deckID;
        refreshSettle(sid, directory, event.serverId);
        loadSettle(sid, directory, deckID, false, event.serverId);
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
        const note = item.answers && item.answers.note ? String(item.answers.note).trim() : "";
        if (note) {
            parts.push("### Extra note");
            parts.push(note);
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

    // A dialog row opened in its session: put the record on show in that session's panel.
    function revealDecision(row) {
        const s = state(row.sessionID);
        s.tab = "pending";
        if (row.deck) {
            // Back from the deck must land on the list, not on a prompt opened earlier.
            s.viewing = null;
            openSettle(row.sessionID, row.directory, row.deck.id, "pending");
        } else {
            s.kind = "all";
            s.settle.viewing = null;
            s.viewing = row.prompt.id;
        }
        // After the tab switch, so the panel opens on the session just routed.
        task.delay(0.1, () => {
            Layout.OpenPanel("main");
            refresh(row.sessionID, row.directory);
        });
        decisions.retryUnavailable(() => revealState(row), () => reloadRevealed(row), 8);
        changed.Fire();
    }

    function revealState(row) {
        const s = state(row.sessionID);
        const settle = settleState(row.sessionID);
        const deckID = row.deck && row.deck.id;
        if (s.loading || settle.loading || (deckID && settle.loadingDecks[deckID])) return "loading";
        const errors = [s.error, settle.error, deckID ? settle.errors[deckID] : null];
        return errors.some((text) => /unavailable/i.test(text || "")) ? "unavailable" : "done";
    }

    function reloadRevealed(row) {
        refresh(row.sessionID, row.directory);
        refreshSettle(row.sessionID, row.directory);
        if (row.deck) loadSettle(row.sessionID, row.directory, row.deck.id, true);
    }

    const decisionsButton = decisions.register(ctx, {
        titleOf,
        ago,
        errorText,
        outcomeChoices: OUTCOME_CHOICES,
        reveal: revealDecision,
        deckDismissed: (row) => {
            markDecksDismissed(row.sessionID, row.directory, [row.deck.id]);
            changed.Fire();
        },
    });

    ctx.AddPanel({
        id: "main",
        title: "Prompts",
        icon: "checklist",
        pane: "side",
        mobile: { title: "Prompts", order: 52, kind: "menu", icon: "checklist" },
        onFocus: (props) => {
            refresh(props.sessionId, props.directory);
            refreshSettle(props.sessionId, props.directory);
        },
        render: (view, props) => {
            const sid = props.sessionId;
            const directory = props.directory;
            const s = state(sid);

            const groups = () => {
                const list = groupBySession(s.prompts);
                // Decks belong to this session; give it a group even with no prompts, so
                // its decks still render in the lists.
                if (s.settle.decks.length > 0 && !list.some((item) => item.sessionID === sid)) {
                    list.push({ sessionID: sid, prompts: [] });
                }
                return sortSessionGroups(list, sid, s.settle.decks);
            };
            const group = () => groups().find((item) => item.sessionID === s.active) || groups()[0];
            const groupSID = () => {
                const current = group();
                return current ? current.sessionID : sid;
            };
            // The decks of the group on show; refreshSettle only ever loads this session's.
            const groupDecks = () => s.settle.decks.filter((deck) => deck.sessionID === groupSID());
            const promptPending = () => dismissAllPrompts(s.prompts).length;
            const tabRows = () =>
                mergeRows((group() && group().prompts) || [], groupDecks(), s.settle.entries).filter((row) => tabOfEntry(row) === s.tab && matchesKindFilter(row, s.kind));
            const viewed = () => (s.viewing ? s.prompts.find((item) => item.id === s.viewing) : null);
            const tabLabel = () => (TABS.find((item) => item.key === s.tab) || {}).label || "Prompts";

            function statusBadge(item, always) {
                const status = statusOf(item);
                if (status === "pending" && !always) return null;
                return ui.badge({ key: "status-badge:" + item.id, text: statusLabel(status) });
            }

            function kindIcon(kind) {
                if (kind === "procedure") return "checklist";
                if (kind === "mixed") return "unified";
                return "speech-bubble";
            }

            function kindText(item) {
                const kind = kindOf(item);
                return ui.row({ gap: 4, align: "center" }, [
                    ui.icon(kindIcon(kind), { size: 12, color: "text-base" }),
                    ui.text(kindLabel(kind), { size: 12, color: "text-base" }),
                ]);
            }

            function sessionLine(item) {
                const children = [];
                if (!isMain(item.sessionID)) {
                    const info = sessionInfo(item.sessionID);
                    if (info) {
                        children.push(ui.button({ text: sessionLabel(item.sessionID), variant: "ghost-muted", size: "small", onPress: view.Handler(() => openSession(item.sessionID)) }));
                    } else {
                        children.push(ui.text("Session unavailable", { size: 12, color: "text-weak" }));
                    }
                    children.push(ui.text("\u00b7", { size: 12, color: "text-weak" }));
                }
                children.push(ui.text(ago(item.at), { size: 12, color: "text-weak" }));
                return ui.row({ gap: 4, align: "center", wrap: true }, children);
            }

            function actionsNode(item) {
                const buttons = [];
                buttons.push(ui.button({ text: "View", variant: "ghost-muted", size: "small", onPress: view.Handler(() => { s.viewing = item.id; changed.Fire(); }) }));
                if (needsAnswer(item)) {
                    buttons.push(ui.button({ text: "Open card", variant: "ghost-muted", size: "small", disabled: s.busy, onPress: view.Handler(() => task.spawn(() => action(sid, directory, "reopen", { sessionID: item.sessionID, promptID: item.id }))) }));
                }
                if (statusOf(item) === "unconfirmed") {
                    buttons.push(twoPress(view, s, { key: "mark-sent:" + item.id, text: "Mark sent", confirm: "Confirm sent", record: titleOf(item) }, () => resolveOutcome(sid, directory, item, true)));
                    buttons.push(twoPress(view, s, { key: "retry-outcome:" + item.id, text: "Retry", confirm: "Confirm retry", record: titleOf(item) }, () => resolveOutcome(sid, directory, item, false)));
                } else {
                    if (kindOf(item) === "procedure" && tabOf(item) === "pending") {
                        buttons.push(ui.button({ key: "report-launch:" + item.id, text: "Report outcome", variant: "ghost-muted", size: "small", disabled: s.busy, onPress: view.Handler(() => openReport(sid, directory, item)) }));
                    }
                    if (tabOf(item) === "pending") {
                        buttons.push(twoPress(view, s, { key: "dismiss:" + item.id, text: "Dismiss", confirm: "Confirm", record: titleOf(item) }, () => dismissPrompt(sid, directory, item)));
                    }
                }
                return ui.row({ gap: 0, align: "center", justify: "end", wrap: true }, buttons);
            }

            function rowNode(item) {
                const copy = [];
                const titleLine = [ui.text(titleOf(item), { weight: "semibold", size: 13, wrap: true, grow: 1 })];
                const status = statusBadge(item);
                if (status) titleLine.push(status);
                copy.push(ui.row({ gap: 6, align: "center", w: "full", wrap: true }, titleLine));
                copy.push(ui.row({ gap: 6, align: "center", wrap: true }, [
                    kindText(item),
                    ui.text("\u00b7", { size: 12, color: "text-weak" }),
                    sessionLine(item),
                ]));
                copy.push(ui.text(previewOf(item), { size: 12, color: "text-weak", noWrap: true, fadeOut: true }));
                if (tabOf(item) === "answered") {
                    for (const line of responseLines(item)) copy.push(ui.text(line, { size: 12, color: "text-base", wrap: true }));
                }
                return ui.row({ key: "prompt-row:" + item.id, w: "full", gap: 12, align: "center", py: 12 }, [
                    ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, copy),
                    actionsNode(item),
                ]);
            }

            function detailNode(item) {
                const children = [];
                children.push(ui.row({ w: "full" }, [
                    ui.button({ text: "\u2190 Prompts", variant: "ghost-muted", size: "small", onPress: view.Handler(() => { s.viewing = null; changed.Fire(); }) }),
                ]));
                children.push(ui.col({ gap: 4, key: "detail-heading:" + item.id, focusable: true }, [
                    ui.row({ gap: 6, align: "center", wrap: true }, [kindText(item), statusBadge(item, true)]),
                    ui.text(titleOf(item), { size: 15, weight: "semibold", wrap: true }),
                ]));
                children.push(sessionLine(item));
                children.push(ui.markdown({ source: content(item), w: "full" }));
                if (tabOf(item) === "pending") children.push(actionsNode(item));
                return ui.col({ w: "full", gap: 8 }, children);
            }

            // The settle view's environment: the ported settle-view.js reads the deck through
            // these callbacks, and back returns to the card list like the prompt detail does.
            function settleEnv(deckID) {
                const settle = s.settle;
                const entry = settle.entries[deckID];
                const deckState = settle.states[deckID];
                const history = settle.histories[deckID] || [];
                const now = entry && deckState ? settleRun.current(entry.deck, deckState) : undefined;
                const steps = entry && deckState ? settleRun.steps(entry.deck, deckState) : { done: 0, total: 0 };
                return {
                    entry: entry,
                    error: settleLoad.visibleError(settle, deckID),
                    empty: settle.loaded && settle.decks.length === 0 && !entry,
                    done: entry !== undefined && deckState !== undefined && deckState.queue.length === 0,
                    now: now,
                    narrow: props.width < 560,
                    percent: steps.total === 0 ? 0 : Math.round((steps.done / steps.total) * 100),
                    position: entry && deckState ? settleRun.handled(entry.deck, deckState) + 1 : 1,
                    total: entry ? entry.deck.decisions.length : 0,
                    count: entry && deckState ? settleRun.result(entry.deck, deckState).outcomes.length : 0,
                    canSnooze: deckState ? deckState.queue.length >= 2 : false,
                    canUndo: history.length > 0,
                    attachedNow: !!settle.attached[deckID],
                    noteEditor: now
                        ? visibleSettleNoteEditor(sid, directory, deckID, now.decision.id, ((deckState && deckState.notes) || {})[now.decision.id] || "")
                        : null,
                    noteDisabled: !entry || entry.status === "dismissed",
                    // The waiting decks as pills, when there is more than one to switch between.
                    decks: settle.decks.filter((deck) => tabOfDeck(deck) === "pending").map((deck) => ({ id: deck.id, title: deck.title, active: deck.id === deckID })),
                    selectDeck: (id) => {
                        settle.active = id;
                        settle.viewing = id;
                        settleLoad.onOpen(settle, id);
                        loadSettle(sid, directory, id, false);
                        changed.Fire();
                    },
                    embed: settleEmbed,
                    choose: (side) => chooseSettle(sid, directory, deckID, side),
                    snooze: () => snoozeSettle(sid, directory, deckID),
                    discard: () => discardSettle(sid, directory, deckID),
                    undo: () => undoSettle(sid, directory, deckID),
                    reopen: () => reopenSettle(sid, directory, deckID),
                    copy: () => copySettle(sid, deckID),
                    close: () => backSettle(sid),
                    retry: () => retrySettle(sid, directory, deckID),
                };
            }

            // A deck card carries the same actions a prompt card does where the meaning
            // carries over: View always, Copy when the deck is loaded (the decision on
            // show), Dismiss while the deck is still waiting.
            function settleActionsNode(deck) {
                const buttons = [];
                buttons.push(ui.button({ text: "View", variant: "ghost-muted", size: "small", onPress: view.Handler(() => openSettle(sid, directory, deck.id, s.tab)) }));
                const entry = s.settle.entries[deck.id];
                const deckState = s.settle.states[deck.id];
                if (entry && deckState && entry.status !== "dismissed" && settleRun.current(entry.deck, deckState)) {
                    buttons.push(ui.button({ text: "Copy", variant: "ghost-muted", size: "small", onPress: view.Handler(() => copySettle(sid, deck.id)) }));
                }
                if (tabOfDeck(deck) === "pending") {
                    buttons.push(twoPress(view, s, { key: "dismiss-deck:" + deck.id, text: "Dismiss", confirm: "Confirm", record: deck.title }, () => dismissSettleDeck(sid, directory, deck)));
                }
                return ui.row({ gap: 0, align: "center", justify: "end", wrap: true }, buttons);
            }

            function settleRowNode(deck) {
                const entry = s.settle.entries[deck.id];
                const deckState = s.settle.states[deck.id];
                const steps = entry && deckState ? settleRun.steps(entry.deck, deckState) : null;
                const tab = tabOfDeck(deck);
                const badge = tab === "pending" ? (steps ? steps.done + "/" + steps.total + " picks" : "waiting") : deckStatusLabel(deck);
                const copy = [];
                copy.push(ui.row({ gap: 6, align: "center", w: "full", wrap: true }, [
                    ui.text(deck.title || "Untitled deck", { weight: "semibold", size: 13, wrap: true, grow: 1 }),
                    ui.badge({ key: "settle-badge:" + deck.id, text: badge }),
                ]));
                const meta = [
                    ui.icon("checklist", { size: 12, color: "text-base" }),
                    ui.text(kindLabel("settle"), { size: 12, color: "text-base" }),
                ];
                const created = entry ? entry.created || 0 : deck.created || 0;
                if (!isMain(deck.sessionID)) {
                    meta.push(ui.text("\u00b7", { size: 12, color: "text-weak" }));
                    if (sessionInfo(deck.sessionID)) {
                        meta.push(ui.button({ text: sessionLabel(deck.sessionID), variant: "ghost-muted", size: "small", onPress: view.Handler(() => openSession(deck.sessionID)) }));
                    } else {
                        meta.push(ui.text("Session unavailable", { size: 12, color: "text-weak" }));
                    }
                }
                if (created) {
                    meta.push(ui.text("\u00b7", { size: 12, color: "text-weak" }));
                    meta.push(ui.text(ago(created), { size: 12, color: "text-weak" }));
                }
                copy.push(ui.row({ gap: 6, align: "center", wrap: true }, meta));
                const context = entry && entry.deck.context ? String(entry.deck.context).replace(/\s+/g, " ").trim() : "";
                copy.push(ui.text(context || deck.id, { size: 12, color: "text-weak", noWrap: true, fadeOut: true }));
                if (tab !== "pending" && steps) copy.push(ui.text(steps.done + "/" + steps.total + " picks", { size: 12, color: "text-base", wrap: true }));
                return ui.row({ key: "settle-row:" + deck.id, w: "full", gap: 12, align: "center", py: 12 }, [
                    ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, copy),
                    settleActionsNode(deck),
                ]);
            }

            // Deck loading and error lines above the merged list, in the tabs that show decks.
            function settleStatusNodes() {
                const children = [];
                if (s.kind !== "all" && s.kind !== "settle") return children;
                if (s.settle.loading) children.push(ui.text("Loading settle decks\u2026", { size: 12, color: "text-weak" }));
                if (s.settle.error) {
                    children.push(ui.text(s.settle.error, { size: 12, color: "status-danger", wrap: true }));
                    children.push(ui.button({ text: "Retry", variant: "ghost-muted", size: "small", onPress: view.Handler(() => retrySettle(sid, directory)) }));
                }
                return children;
            }

            return view.Memo("prompts:" + sid, changed.Version() + ":" + Sessions.Changed.Version() + ":" + discordWebhookUrl.Version(), () => {
                const children = [];
                if (s.loading) children.push(ui.text("Loading prompts\u2026", { size: 12, color: "text-weak" }));
                if (s.error) {
                    children.push(ui.text(s.error, { size: 12, color: "status-danger", wrap: true }));
                    children.push(ui.button({ text: "Retry", variant: "ghost-muted", size: "small", onPress: view.Handler(() => refresh(sid, directory)) }));
                }

                // The settle view replaces the tab body, like the prompt detail does; its back
                // control clears s.settle.viewing and returns to the list it was opened from.
                const deckID = s.settle.viewing;
                if (deckID) {
                    return ui.col({ w: "full", h: "full", gap: 8, pt: 16, px: 16, pb: 6 }, [
                        ui.row({ w: "full" }, [
                            ui.button({ text: "\u2190 " + ((TABS.find((item) => item.key === s.settle.viewingTab) || {}).label || "Pending"), variant: "ghost-muted", size: "small", onPress: view.Handler(() => backSettle(sid)) }),
                        ]),
                        settleView.render(view, settleEnv(deckID)),
                    ]);
                }

                const current = viewed();
                if (current) {
                    children.push(detailNode(current));
                } else {
                    const groupNow = group();
                    if (groups().length > 1) {
                        children.push(ui.select({
                            key: "session-select",
                            w: "full",
                            shrink: true,
                            value: groupNow ? groupNow.sessionID : undefined,
                            options: groups().map((item) => ({
                                value: item.sessionID,
                                label: shortTitle(isMain(item.sessionID) ? "Main session" : sessionLabel(item.sessionID)),
                            })),
                            onChange: view.Handler((event) => { s.active = event.value; s.armed = null; changed.Fire(); }),
                        }));
                    }

                    const tabs = TABS.map((tab) => ui.row({ gap: 4, align: "center" }, [
                        ui.button({
                            text: tab.label,
                            variant: s.tab === tab.key ? "neutral" : "ghost-muted",
                            size: "small",
                            pressed: s.tab === tab.key,
                            onPress: view.Handler(() => {
                                s.tab = tab.key;
                                s.armed = null;
                                changed.Fire();
                            }),
                        }),
                        tab.key === "pending" && (((group() && group().prompts) || []).some((item) => statusOf(item) === "pending") || groupDecks().some((deck) => tabOfDeck(deck) === "pending") || s.settle.decks.some((deck) => deck.sessionID === sid && tabOfDeck(deck) === "pending"))
                            ? ui.box({ key: "pending-dot", w: 6, h: 6, radius: 3, fill: "accent", label: "Pending prompts" })
                            : null,
                    ]));
                    children.push(ui.row({ w: "full", wrap: true, gap: 8, align: "center" }, tabs));

                    const controls = [
                        ui.select({
                            key: "kind-filter",
                            value: s.kind,
                            options: KIND_FILTERS.map((filter) => ({ value: filter.key, label: filter.label })),
                            onChange: view.Handler((event) => { s.kind = event.value; s.armed = null; changed.Fire(); }),
                        }),
                    ];
                    if (s.tab === "pending" && showDismissAll(promptPending(), s.settle.decks, s.kind)) {
                        // The count covers the whole family, filtered out or not. The list stops at 100
                        // records, so past that a number could fall short of what gets dismissed.
                        const total = s.prompts.length < LIST_CAP ? promptPending() + dismissAllDeckTargets(s.settle.decks, s.kind).length : "all";
                        controls.push(twoPress(view, s, { key: "dismiss-all", text: "Dismiss all", confirm: "Confirm dismiss " + total }, () => dismissAllPending(sid, directory)));
                    }
                    children.push(ui.row({ w: "full", gap: 8, align: "center" }, controls));

                    for (const node of settleStatusNodes()) children.push(node);
                    const list = tabRows();
                    if (list.length === 0 && !s.loading && !s.error && !s.settle.loading) {
                        children.push(ui.text(emptyTextOf(s.kind, tabLabel()), { size: 12, color: "text-weak" }));
                        if (s.kind !== "all") {
                            children.push(ui.button({ text: "Show all types", variant: "ghost-muted", size: "small", onPress: view.Handler(() => { s.kind = "all"; s.armed = null; changed.Fire(); }) }));
                        }
                    }
                    if (list.length > 0) {
                        children.push(ui.settingsList({ catalog: true, w: "full" }, list.map((row) => (row.deck ? settleRowNode(row.deck) : rowNode(row.prompt)))));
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
            // The editor's version changes on every keystroke: without it the field and
            // the Send button keep the text from the last render until something else fires.
            return view.Memo("prompts-report", changed.Version() + ":" + reportComment.Version(), () => {
                const item = report.prompt;
                if (!item) return ui.text("No prompt selected.", { size: 12, color: "text-weak" });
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
                    ui.text("Outcome", { size: 12, weight: "semibold" }),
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
                if (report.error) children.push(ui.text(report.error, { size: 12, color: "status-danger", wrap: true }));
                children.push(ui.row({ gap: 8, justify: "end", w: "full" }, [
                    ui.button({ text: "Cancel", variant: "ghost", disabled: report.sending, onPress: view.Handler(() => closeReport()) }),
                    ui.button({ text: "Send to agent", variant: "neutral", disabled: !canSend, loading: report.sending, onPress: view.Handler(() => task.spawn(() => sendReport(report.sid, report.directory))) }),
                ]));
                return ui.col({ w: "full", gap: 12, pad: 16 }, children);
            });
        },
    });

    ctx.AddCommand({ id: "open", title: "Open Prompts", group: "View", requiresSession: true, run: () => Layout.OpenPanel("main") });

    ctx.AddCommand({ id: "settings", title: "Prompts settings", group: "View", run: () => Layout.OpenSettings("fazuh-prompts") });

    // The native Settings page: the rows the panel Settings tab used to draw, bound to the same
    // server RPC. SettingsPageProps carries no session, so the page resolves the routed session
    // at render and action time; without one (or before the first load lands) rows stay disabled.
    function renderSettings(v) {
        const routed = Sessions.Routed();
        const sid = routed ? routed.id : null;
        const directory = routed ? routed.directory : null;
        const s = sid ? state(sid) : null;
        if (s && !s.settings && !s.loading) {
            const key = sid + "\n" + directory;
            if (settingsLoadKey !== key) {
                settingsLoadKey = key;
                refresh(sid, directory);
            }
        }
        const settingsKey = sid + "\n" + directory;
        if (s && s.settings) syncRetentionEditors(s.settings, settingsKey);
        const version = sid + ":" + directory + ":" + changed.Version() + ":" + discordWebhookUrl.Version() + ":" + retentionEditorsVersion() + ":" + (s && s.settings ? "loaded" : "unloaded");
        return v.Memo("prompts-settings", version, () => {
            const switchRow = (setting) =>
                ui.settingsRow({ id: "prompts-setting-" + setting.key, title: setting.title, description: setting.note },
                    ui.switch({
                        checked: settingOn(s ? s.settings : null, setting.key),
                        disabled: !s || !s.settings || s.busy,
                        label: setting.title,
                        onChange: (event) => {
                            task.spawn(() => action(sid, directory, "setSetting", { key: setting.key, value: event.checked }));
                        },
                    })
                );
            const numberRow = (field) => {
                const error = s && s.fieldErrors ? s.fieldErrors[field.key] : null;
                const control = [
                    ui.field({
                        label: field.title,
                        editor: field.editor,
                        w: "full",
                        placeholder: field.placeholder,
                        disabled: !s || !s.settings || s.busy,
                        invalid: !!error,
                        onSubmit: () => task.spawn(() => saveRetention(sid, directory)),
                    }),
                ];
                if (error) control.push(ui.text(error, { size: 12, color: "status-danger", wrap: true }));
                return ui.settingsRow(
                    { id: "prompts-setting-" + field.key, title: field.title, description: field.note },
                    ui.col({ w: 220, gap: 4, shrink: false }, control)
                );
            };
            const children = [];
            if (!s) {
                children.push(ui.text("Open a session to change Prompts settings.", { size: 12, color: "text-weak", wrap: true }));
            } else if (!s.settings && s.error) {
                children.push(ui.text(s.error, { size: 12, color: "status-danger", wrap: true }));
                children.push(ui.button({
                    text: "Retry", variant: "ghost-muted", size: "small",
                    onPress: () => { settingsLoadKey = null; refresh(sid, directory); },
                }));
            }
            if (s && s.settings && s.error) {
                children.push(ui.row({ gap: 8, wrap: true }, [
                    ui.text(s.error, { size: 12, color: "status-danger", wrap: true }),
                    ui.button({
                        text: "Retry", variant: "ghost-muted", size: "small",
                        onPress: () => { settingsLoadKey = null; refresh(sid, directory); },
                    }),
                ]));
            }
            children.push(ui.settingsList({ title: "Retention", w: "full" }, retentionFields.map(numberRow)));
            children.push(ui.row({ gap: 8, wrap: true }, [
                ui.button({
                    text: "Save retention",
                    variant: "neutral",
                    size: "small",
                    disabled: !s || !s.settings || s.busy,
                    loading: s ? s.busy : false,
                    onPress: () => task.spawn(() => saveRetention(sid, directory)),
                }),
            ]));
            children.push(ui.settingsList({ title: "Opening", w: "full" }, [
                switchRow({ key: "openOnNewPrompt", title: "Open on new prompt", note: "Open the Prompts view when a new prompt arrives in this session family" }),
                switchRow({ key: "narrowNoAutoOpen", title: "Don't open on narrow windows", note: "In a narrow window the side panel covers the conversation, so Prompts never opens by itself there (you can still open it)" }),
            ]));
            const configured = !!(s && s.settings && s.settings.discordWebhookConfigured);
            const hint = s && s.settings && s.settings.discordWebhookHint ? s.settings.discordWebhookHint : "xxxx";
            children.push(ui.col({ w: "full", gap: 8 }, [
                ui.text("Notifications", { size: 13, weight: "semibold" }),
                ui.text(configured ? "Configured (\u2026" + hint + ")" : "Not set", { size: 12, color: "text-weak", wrap: true }),
                switchRow({ key: "discordWebhookEnabled", title: "Discord notifications", note: "Post a short Discord message for each new prompt; the stored webhook stays when off" }),
                ui.field({
                    label: "Discord webhook URL",
                    editor: discordWebhookUrl,
                    placeholder: "https://discord.com/api/webhooks/...",
                    disabled: !s || !s.settings || s.busy,
                    onSubmit: () => task.spawn(() => saveDiscordWebhook(sid, directory)),
                }),
                ui.row({ gap: 8, wrap: true }, [
                    ui.button({ text: "Save", variant: "neutral", size: "small", disabled: !s || !s.settings || s.busy, onPress: () => task.spawn(() => saveDiscordWebhook(sid, directory)) }),
                    ui.button({ text: "Clear", variant: "ghost-muted", size: "small", disabled: !s || !s.settings || s.busy || !configured, onPress: () => task.spawn(() => clearDiscordWebhook(sid, directory)) }),
                    ui.button({ text: "Send test", variant: "ghost-muted", size: "small", disabled: !s || !s.settings || s.busy || !configured, onPress: () => task.spawn(() => action(sid, directory, "testDiscordWebhook", {})) }),
                ]),
                ui.text("New prompts post a short Discord message here. The URL is stored on the server and never shown again.", { size: 12, color: "text-weak", wrap: true }),
            ]));
            return ui.col({ w: "full", gap: 16 }, children);
        });
    }

    ctx.AddSettingsPage({
        id: "fazuh-prompts",
        icon: "checklist",
        title: "Prompts",
        description: "Behaviour of the Prompts panel and its Discord notifications.",
        entries: [
            { id: "prompts-setting-autoDismissDays", title: "Auto-dismiss days" },
            { id: "prompts-setting-hideOldHours", title: "Hide old hours" },
            { id: "prompts-setting-openOnNewPrompt", title: "Open on new prompt" },
            { id: "prompts-setting-narrowNoAutoOpen", title: "Don't open on narrow windows" },
            { id: "prompts-setting-discordWebhookEnabled", title: "Discord notifications" },
        ],
        render: (v) => renderSettings(v),
    });
});
