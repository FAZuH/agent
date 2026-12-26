// Decisions: a session-header button that counts what waits on the user in every session,
// and the centered dialog it opens. Modelled on the inbox plugin: search, a grouped list,
// a row opens its session, and the row's button answers a question or reports a procedure
// inside the dialog. Settle decks open in their session, where the answers attach to the
// composer. The list comes from the prompt server's `pending` RPC.

const ui = require("@opencode/ui");
const { kindOf, kindLabel, statusOf, settingNumber } = require("./prompt-rows");

const DIALOG = "decisions";
// Typed answers: one field per question, reused across cards. A prompt with more
// questions than this is answered in its session.
const ANSWER_FIELDS = 8;
const HOUR_MS = 60 * 60 * 1000;
// Dim opacity for the header icon when every counted decision is folded away.
const DIM_OPACITY = 0.45;
// How long a burst of server events settles before the list is read again.
const SETTLE = 0.4;
// An "unavailable" answer means no handler took the call: the folder's plugins are
// still loading. It is safe to ask again, a second apart, this many times.
const RETRIES = 5;
const UNAVAILABLE = /rpc\.unavailable|RPC is unavailable/i;

const LIST = Object.freeze({ key: "decisions-list", direction: "col", role: "list", focusGroup: true, w: "full", px: 6, pb: 6, gap: 2, grow: 1, shrink: true, minH: 0, scrollY: true });
const GROUP = Object.freeze({ w: "full", h: 30, pt: 8, px: 8, gap: 6, align: "center" });
const GROUP_TEXT = Object.freeze({ size: 12, lineHeight: 18, color: "text-muted", noWrap: true });
const LIT = Object.freeze({ key: "lit", pin: { top: 0, left: 0, right: 0, bottom: 0 }, radius: 4, fill: "surface-hover", revealOnHover: true, enter: "none", exit: "none" });
const ROW = Object.freeze({ direction: "row", grow: 1, shrink: true, minW: 0, h: 44, pl: 8, pr: 6, gap: 10, align: "center", radius: 6, role: "button", hoverGroup: true, hoverTransition: "instant", press: "surface-press" });
const TITLE = Object.freeze({ size: 13, lineHeight: 18, color: "text-chrome", noWrap: true, truncate: true, shrink: true, minW: 0, dir: "auto" });
const LINE = Object.freeze({ size: 12, lineHeight: 16, color: "text-faint", noWrap: true, truncate: true, shrink: true, minW: 0, dir: "auto" });
const AGE = Object.freeze({ size: 11, lineHeight: 16, color: "text-muted", tabular: true, noWrap: true });
const SEARCH = Object.freeze({ w: "full", h: 40, px: 14, gap: 6, align: "center" });
const BODY = Object.freeze({ w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, pad: 14, gap: 14 });
const FOOT = Object.freeze({ w: "full", px: 10, py: 8, gap: 6, align: "center", wrap: true });
const EMPTY = Object.freeze({ w: "full", h: 56, center: true });
const WEAK = Object.freeze({ size: 12, color: "text-weak", wrap: true });
const DANGER = Object.freeze({ size: 12, color: "status-danger", wrap: true });

const ICONS = Object.freeze({ question: "speech-bubble", procedure: "checklist", mixed: "unified", settle: "checklist" });

function folderOf(directory) {
    const parts = String(directory || "").split(/[\\/]/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : "";
}

// The dialog's rows from one `pending` answer, newest first.
function rowsOf(data, titleOf) {
    const sessions = {};
    for (const session of data.sessions || []) sessions[session.id] = session;
    const rows = [];
    function add(row, sessionID) {
        const session = sessions[sessionID] || {};
        rows.push(Object.assign(row, {
            sessionID,
            session: session.title || "Untitled session",
            directory: session.directory || "",
            folder: folderOf(session.directory),
        }));
    }
    for (const prompt of data.prompts || []) {
        const status = statusOf(prompt);
        add({ key: "prompt:" + prompt.id, kind: kindOf(prompt), status, title: titleOf(prompt), at: prompt.at || 0, prompt }, prompt.sessionID);
    }
    for (const deck of data.decks || []) {
        add({ key: "deck:" + deck.id, kind: "settle", status: "pending", title: deck.title || "Untitled deck", at: deck.created || 0, deck }, deck.sessionID);
    }
    return rows.sort((a, b) => b.at - a.at);
}

// Deferred records are listed but not counted: the user already put them off.
function countedRows(rows) {
    return rows.filter((row) => row.status !== "deferred");
}

function countOf(rows) {
    return countedRows(rows).length;
}

function matches(row, query) {
    if (!query) return true;
    return [row.title, row.session, row.folder, kindLabel(row.kind)].some((value) => String(value).toLowerCase().includes(query));
}

function isOld(row, now, hideOldHours) {
    if (!(hideOldHours > 0)) return false;
    return row.at > 0 && now - row.at > hideOldHours * HOUR_MS;
}

function allCountedOld(rows, now, hideOldHours) {
    const counted = countedRows(rows);
    return counted.length > 0 && counted.every((row) => isOld(row, now, hideOldHours));
}

function ageLabel(hours) {
    return hours + " hour" + (hours === 1 ? "" : "s");
}

// What the row's own button does: answer and report happen in the dialog, the rest in the session.
function actionOf(row) {
    if (row.kind === "settle" || row.status === "unconfirmed") return "open";
    if (row.kind === "procedure") return "report";
    const questions = (row.prompt.prompts && row.prompt.prompts.questions) || [];
    return questions.length > ANSWER_FIELDS ? "open" : "answer";
}

const ACTION_LABELS = Object.freeze({ answer: "Answer", report: "Report", open: "Open" });

// The first request to a folder can arrive before its plugins have loaded. Looks again each
// second, asking again after an "unavailable" answer, until done or out of tries.
// look() returns "loading", "unavailable" or "done".
function retryUnavailable(look, retry, tries) {
    task.delay(1, () => {
        const state = look();
        if (state === "done") return;
        if (state === "unavailable") retry();
        if (tries > 1) retryUnavailable(look, retry, tries - 1);
    });
}

/**
 * Adds the header button, the dialog and its command to the window.
 * host: titleOf(prompt), ago(at), outcomeChoices, errorText(error),
 * reveal(row) to show the record in its session's Prompts panel, and
 * deckDismissed(row) so that panel drops a deck dismissed from here.
 */
function register(ctx, host) {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Tabs = ctx.GetService("Tabs");
    const Dialog = ctx.GetService("Dialog");
    const Toast = ctx.GetService("Toast");
    const Theme = ctx.GetService("Theme");

    const changed = ctx.CreateSignal();
    const filter = ctx.CreateEditor();
    const comment = ctx.CreateEditor();
    const fields = [];
    for (let i = 0; i < ANSWER_FIELDS; i++) fields.push(ctx.CreateEditor());
    const note = ctx.CreateEditor();

    let rows = [];
    let settings = null;
    let loaded = false;
    let error = null;
    // The row whose card is on show, what was typed per card, and the card's own state.
    let cardKey = null;
    const drafts = {};
    let choice = null;
    let busy = false;
    let cardError = null;
    let confirming = false;
    // The list's own state: the groups showing their old rows, the row whose Dismiss
    // awaits its second press, and the rows being dismissed.
    let expanded = {};
    let armed = null;
    const dismissing = new Set();

    async function rpc(method, input, directory, service = "prompt") {
        let response;
        for (let attempt = 0; ; attempt++) {
            response = await Server.RpcAsync(service, method, input, directory ? { directory } : {});
            if (response && response.ok) break;
            const failure = response ? response.error || response.text || "HTTP " + response.status : "Server unavailable";
            if (attempt >= RETRIES || !UNAVAILABLE.test(failure)) throw new Error(failure);
            await new Promise((resolve) => task.delay(1, resolve));
        }
        const json = response.json || {};
        const output = json.output !== undefined ? json.output : json.data && json.data.output;
        if (!output || typeof output !== "object") throw new Error("Invalid RPC response");
        return output;
    }

    function hideOldHours() {
        return settingNumber(settings, "hideOldHours");
    }

    // A row crossing hideOldHours changes the fold and the header dim state. A timer
    // scheduled for the soonest crossing invalidates the memos without waiting for an
    // RPC event; it is rescheduled on every refresh and cleared on dispose.
    let ageTimer = null;
    let ageTimerToken = 0;
    let disposed = false;

    function clearAgeTimer() {
        if (ageTimer != null) {
            try {
                clearTimeout(ageTimer);
            } catch {
                // A host without timers still drops the handle below.
            }
        }
        ageTimer = null;
        ageTimerToken += 1;
    }

    function scheduleAgeTimer() {
        clearAgeTimer();
        if (disposed) return;
        const hours = hideOldHours();
        if (!(hours > 0) || rows.length === 0) return;
        const now = Date.now();
        let next = Infinity;
        for (const row of rows) {
            if (!(row.at > 0)) continue;
            const boundary = row.at + hours * HOUR_MS;
            if (boundary > now && boundary < next) next = boundary;
        }
        if (!Number.isFinite(next)) return;
        const token = ageTimerToken;
        const delay = Math.min(Math.max(0, next - now) + 1, 2147483647);
        const handle = setTimeout(() => {
            if (disposed || ageTimerToken !== token) return;
            ageTimer = null;
            changed.Fire();
            scheduleAgeTimer();
        }, delay);
        ageTimer = handle;
        if (handle && typeof handle.unref === "function") handle.unref();
    }

    function dispose() {
        disposed = true;
        clearAgeTimer();
    }

    // Global settings load on register, on open/refresh, and on settings changes.
    // A failed read keeps the last known values, or falls back to the defaults.
    let settingsReading = "idle";
    function loadSettings() {
        if (settingsReading !== "idle") {
            settingsReading = "again";
            return;
        }
        settingsReading = "running";
        task.spawn(async () => {
            do {
                settingsReading = "running";
                try {
                    settings = await rpc("getSettings", {});
                } catch {
                    // Defaults in prompt-rows cover an unavailable settings RPC.
                }
                scheduleAgeTimer();
                changed.Fire();
            } while (settingsReading === "again");
            settingsReading = "idle";
        });
    }

    // One read at a time: a read asked for while one runs runs once more after it.
    let reading = "idle";
    function refresh() {
        loadSettings();
        if (reading !== "idle") {
            reading = "again";
            return;
        }
        reading = "running";
        task.spawn(async () => {
            do {
                reading = "running";
                try {
                    rows = rowsOf(await rpc("pending", {}), host.titleOf);
                    loaded = true;
                    error = null;
                } catch (failure) {
                    error = host.errorText(failure);
                }
                scheduleAgeTimer();
                if (cardKey && !rows.some((row) => row.key === cardKey)) closeCard();
                changed.Fire();
            } while (reading === "again");
            reading = "idle";
        });
    }

    let settling = false;
    function refreshSoon() {
        if (settling) return;
        settling = true;
        task.delay(SETTLE, () => {
            settling = false;
            refresh();
        });
    }

    function cardRow() {
        return cardKey ? rows.find((row) => row.key === cardKey) || null : null;
    }

    function questionsOf(row) {
        return (row.prompt.prompts && row.prompt.prompts.questions) || [];
    }

    function openCard(row) {
        closeCard();
        cardKey = row.key;
        const draft = drafts[row.key] || [];
        fields.forEach((field, i) => field.SetText(draft[i] || ""));
        comment.SetText(draft.comment || "");
        note.SetText(draft.note || "");
        choice = draft.choice || null;
        changed.Fire();
    }

    // Keeps what was typed, so going back to the list loses nothing.
    function closeCard() {
        if (cardKey) {
            const draft = fields.map((field) => field.Text());
            draft.comment = comment.Text();
            draft.note = note.Text();
            draft.choice = choice;
            drafts[cardKey] = draft;
        }
        cardKey = null;
        cardError = null;
        confirming = false;
        armed = null;
        changed.Fire();
    }

    function openInSession(row) {
        closeCard();
        Dialog.Close();
        let info = null;
        try {
            info = Sessions.Get(row.sessionID);
        } catch {
            info = null;
        }
        Tabs.Open({ sessionId: row.sessionID, server: info ? info.serverId : undefined, focus: true });
        host.reveal(row);
    }

    // Runs one write for the card on show; a refusal or a failure stays on the card.
    async function act(row, method, input, done) {
        if (busy) return;
        busy = true;
        cardError = null;
        changed.Fire();
        try {
            const result = await rpc(method, Object.assign({ sessionID: row.sessionID, promptID: row.prompt.id }, input), row.directory);
            // ok with delivered false and an error: the send to the agent failed and the
            // record is still waiting.
            if ((!result.ok && !result.duplicate) || (result.delivered === false && result.error)) {
                cardError = result.error || result.reason || "That did not work.";
                // The record now waits on the user, and nothing announces a refusal:
                // read it so the card stops offering to send.
                if (result.unconfirmed) refresh();
            } else {
                delete drafts[row.key];
                if (cardKey === row.key) cardKey = null;
                confirming = false;
                if (done) Toast.Success(done);
                refresh();
            }
        } catch (failure) {
            cardError = host.errorText(failure);
        } finally {
            busy = false;
            changed.Fire();
        }
    }

    function questionAnswersOf(row) {
        const answers = {};
        questionsOf(row).forEach((_question, i) => {
            const text = fields[i] ? fields[i].Text().trim() : "";
            if (text) answers[String(i)] = text;
        });
        return answers;
    }

    function answersOf(row) {
        const answers = questionAnswersOf(row);
        const text = note.Text().trim();
        if (text) answers.note = text;
        return answers;
    }

    function sendAnswers(row) {
        if (Object.keys(questionAnswersOf(row)).length === 0) return;
        const answers = answersOf(row);
        task.spawn(() => act(row, "answer", { answers }, "Answer sent"));
    }

    function sendOutcome(row) {
        const text = comment.Text().trim();
        if (!choice && !text) return;
        task.spawn(() => act(row, "report", { comment: text, choice: choice || undefined }, "Outcome sent"));
    }

    async function dismissRow(row) {
        const deck = row.kind === "settle";
        try {
            if (deck) {
                await rpc("dismiss", { deckID: row.deck.id }, row.directory, "settle");
                host.deckDismissed(row);
            } else {
                const result = await rpc("dismiss", { sessionID: row.sessionID, promptID: row.prompt.id }, row.directory);
                if (!result.ok) throw new Error(result.error || "That did not work.");
            }
            delete drafts[row.key];
            rows = rows.filter((item) => item.key !== row.key);
            Toast.Success(deck ? "Deck dismissed" : "Prompt dismissed");
            refresh();
        } catch (failure) {
            Toast.Error("Couldn't dismiss", host.errorText(failure));
        } finally {
            dismissing.delete(row.key);
            changed.Fire();
        }
    }

    // Takes two presses, like the card's Dismiss: a dismissal can't be taken back.
    function dismissButton(view, row) {
        // A first press holds only for the search it was made under.
        const isArmed = () => !!armed && armed.key === row.key && armed.search === filter.Version();
        const confirm = isArmed();
        const text = confirm ? "Confirm" : "Dismiss";
        return ui.button({
            key: "decision-dismiss-" + row.key,
            text,
            label: (confirm ? "Confirm dismiss: " : "Dismiss: ") + row.title,
            size: "small",
            variant: confirm ? "neutral" : "ghost-muted",
            w: 68,
            disabled: dismissing.has(row.key),
            onPress: view.Handler(() => {
                if (!isArmed()) {
                    armed = { key: row.key, search: filter.Version() };
                } else {
                    armed = null;
                    dismissing.add(row.key);
                    task.spawn(() => dismissRow(row));
                }
                changed.Fire();
            }),
        });
    }

    function folderMark(folder) {
        const colors = ["avatar-orange", "avatar-yellow", "avatar-cyan", "avatar-green", "avatar-red", "avatar-pink", "avatar-blue", "avatar-purple"];
        let color = 0;
        for (let i = 0; i < folder.length; i++) color = (color * 31 + folder.charCodeAt(i)) % colors.length;
        return ui.box({ w: 16, h: 16, radius: 4, center: true, fill: colors[color], border: "avatar-ring" }, [
            ui.text(([...folder][0] || "?").toUpperCase(), { size: 11, lineHeight: 14, color: "avatar-text", noWrap: true }),
        ]);
    }

    function listRow(view, row) {
        const action = actionOf(row);
        const line = [row.session, row.folder].filter(Boolean).join(" \u00b7 ");
        const frame = ui.frame(Object.assign({}, ROW, {
            key: "decision-row-" + row.key,
            label: [row.title, kindLabel(row.kind), line, host.ago(row.at)].join(", "),
            onPress: view.Handler(() => openInSession(row)),
        }), [
            ui.box(LIT),
            folderMark(row.folder),
            ui.col({ grow: 1, shrink: true, minW: 0 }, [ui.text(row.title, TITLE), ui.text(line, LINE)]),
            ui.row({ gap: 4, align: "center" }, [
                ui.icon(ICONS[row.kind], { size: 12, color: "icon-weak" }),
                ui.text(kindLabel(row.kind), AGE),
            ]),
            ui.text(host.ago(row.at), AGE),
        ]);
        return ui.row({ w: "full", gap: 4, align: "center" }, [
            frame,
            ui.button({
                key: "decision-action-" + row.key,
                text: ACTION_LABELS[action],
                label: ACTION_LABELS[action] + ": " + row.title,
                size: "small",
                variant: "ghost",
                w: 68,
                onPress: view.Handler(() => (action === "open" ? openInSession(row) : openCard(row))),
            }),
            // The server refuses to dismiss a record whose outcome may still arrive.
            row.status === "unconfirmed" ? ui.box({ w: 68 }) : dismissButton(view, row),
        ]);
    }

    function listPage(view) {
        const query = filter.Text().trim().toLowerCase();
        const shown = rows.filter((row) => matches(row, query));
        const list = [];
        const now = Date.now();
        const hideHours = hideOldHours();
        function group(id, title, entries) {
            if (entries.length === 0) return;
            list.push(ui.row(GROUP, { key: "decision-group-" + id }, [ui.text(title, GROUP_TEXT), ui.text(String(entries.length), GROUP_TEXT)]));
            // A search looks through everything, so nothing folds while one is typed.
            const older = query ? [] : entries.filter((row) => isOld(row, now, hideHours));
            for (const row of entries) {
                if (!older.includes(row)) list.push(listRow(view, row));
            }
            if (older.length === 0) return;
            const open = !!expanded[id];
            list.push(ui.row({ w: "full", px: 8 }, [
                ui.button({
                    key: "decision-older-" + id,
                    text: (open ? "Hide " : "Show ") + older.length + " older than " + ageLabel(hideHours),
                    size: "small",
                    variant: "ghost-muted",
                    onPress: view.Handler(() => {
                        expanded[id] = !open;
                        armed = null;
                        changed.Fire();
                    }),
                }),
            ]));
            if (open) for (const row of older) list.push(listRow(view, row));
        }
        group("waiting", "Waiting on you", shown.filter((row) => row.status !== "deferred"));
        group("deferred", "Deferred", shown.filter((row) => row.status === "deferred"));
        if (list.length === 0) {
            const text = query ? "No matching decisions" : loaded ? "Nothing needs your decision" : error ? "Couldn't load decisions" : "Loading\u2026";
            list.push(ui.box(EMPTY, [ui.text(text, { size: 13, color: "text-faint" })]));
        }
        const parts = [
            ui.row(SEARCH, [
                ui.icon("magnifying-glass", { size: 16, color: "icon-weak" }),
                ui.field({ key: "decisions-search", editor: filter, variant: "bare", placeholder: "Search decisions", label: "Search decisions", grow: 1, shrink: true, minW: 0 }),
            ]),
            ui.divider({ color: "border-weak" }),
        ];
        if (error) {
            parts.push(ui.row(FOOT, [
                ui.text(error, Object.assign({}, DANGER, { grow: 1, shrink: true, minW: 0 })),
                ui.button({ text: "Retry", variant: "ghost-muted", size: "small", onPress: view.Handler(refresh) }),
            ]));
        }
        parts.push(ui.frame(LIST, list));
        return ui.col({ key: "decisions-root", w: "full", h: "full" }, parts);
    }

    function questionCard(view, row, body) {
        const questions = questionsOf(row);
        questions.forEach((question, i) => {
            const kids = [ui.text(question.title || "Question", { size: 13, weight: "semibold", color: "text-strong", wrap: true })];
            if (question.body) kids.push(ui.markdown({ source: question.body, size: 13, w: "full" }));
            if (question.recommendation) {
                kids.push(ui.row({ w: "full", gap: 8, align: "start" }, [
                    ui.text("Recommended: " + question.recommendation, Object.assign({}, WEAK, { grow: 1, shrink: true, minW: 0 })),
                    ui.button({
                        key: "decision-recommend-" + i,
                        text: "Use",
                        label: "Use the recommendation",
                        size: "small",
                        variant: "ghost-muted",
                        disabled: busy,
                        onPress: view.Handler(() => {
                            fields[i].SetText(question.recommendation);
                            changed.Fire();
                        }),
                    }),
                ]));
            }
            kids.push(ui.field({ key: "decision-answer-" + i, editor: fields[i], multiline: true, w: "full", minH: 56, placeholder: "Your answer\u2026", label: question.title || "Your answer", disabled: busy }));
            body.push(ui.col({ w: "full", gap: 6 }, kids));
        });
        if (questions.length > 0) {
            body.push(ui.field({ key: "decision-note", editor: note, multiline: true, w: "full", minH: 56, placeholder: "Extra note (optional)\u2026", label: "Extra note", disabled: busy }));
        }
    }

    function procedureCard(view, row, body) {
        const procedures = (row.prompt.prompts && row.prompt.prompts.procedures) || [];
        for (const procedure of procedures) {
            const source = [procedure.description || "", (procedure.steps || []).map((step, i) => i + 1 + ". " + step).join("\n")].filter(Boolean).join("\n\n");
            body.push(ui.col({ w: "full", gap: 6 }, [
                ui.text(procedure.title || "Procedure", { size: 13, weight: "semibold", color: "text-strong", wrap: true }),
                ui.markdown({ source, size: 13, w: "full" }),
            ]));
        }
        body.push(ui.row({ gap: 6, wrap: true }, host.outcomeChoices.map((item) =>
            ui.button({
                key: "decision-outcome-" + item.value,
                text: item.label,
                size: "small",
                variant: choice === item.value ? "neutral" : "ghost",
                pressed: choice === item.value,
                disabled: busy,
                onPress: view.Handler(() => {
                    choice = choice === item.value ? null : item.value;
                    changed.Fire();
                }),
            })
        )));
        body.push(ui.field({ key: "decision-comment", editor: comment, multiline: true, w: "full", minH: 72, placeholder: "What happened?", label: "What happened?", disabled: busy }));
    }

    function cardPage(view, row) {
        // A card can turn into "open" while on show: a report that may or may not have
        // arrived is settled in the session, so nothing here may send it again.
        const action = actionOf(row);
        const report = action === "report";
        const body = [ui.text([row.session, row.folder, host.ago(row.at)].filter(Boolean).join(" \u00b7 "), WEAK)];
        if (report) procedureCard(view, row, body);
        else if (action === "answer") questionCard(view, row, body);
        else if (!cardError) body.push(ui.text("Open the session to finish this one.", WEAK));
        if (cardError) body.push(ui.text(cardError, DANGER));

        const ready = report ? !!(choice || comment.Text().trim()) : Object.keys(questionAnswersOf(row)).length > 0;
        const foot = [];
        // The server refuses to dismiss a record whose outcome may still arrive.
        if (row.status !== "unconfirmed") {
            foot.push(ui.button({
                key: "decision-dismiss",
                text: confirming ? "Confirm dismiss" : "Dismiss",
                variant: confirming ? "neutral" : "ghost-muted",
                size: "small",
                disabled: busy,
                onPress: view.Handler(() => {
                    if (!confirming) {
                        confirming = true;
                        changed.Fire();
                        return;
                    }
                    task.spawn(() => act(row, "dismiss", {}, "Prompt dismissed"));
                }),
            }));
        }
        if (action === "answer" && row.status !== "deferred") {
            foot.push(ui.button({ key: "decision-defer", text: "Defer", variant: "ghost-muted", size: "small", disabled: busy, onPress: view.Handler(() => task.spawn(() => act(row, "defer", {}))) }));
        }
        foot.push(ui.spacer());
        foot.push(ui.button({ key: "decision-open", text: "Open session", variant: "ghost-muted", size: "small", onPress: view.Handler(() => openInSession(row)) }));
        if (action !== "open") {
            foot.push(ui.button({
                key: "decision-send",
                text: report ? "Send to agent" : "Send answer",
                variant: "primary",
                size: "small",
                disabled: busy || !ready,
                loading: busy,
                onPress: view.Handler(() => (report ? sendOutcome(row) : sendAnswers(row))),
            }));
        }
        return ui.col({ key: "decisions-card", w: "full", h: "full" }, [
            ui.row(SEARCH, [
                ui.button({ key: "decision-back", text: "\u2190 Back", variant: "ghost", size: "small", onPress: view.Handler(closeCard) }),
                ui.text(row.title, TITLE),
            ]),
            ui.divider({ color: "border-weak" }),
            ui.col(BODY, body),
            ui.divider({ color: "border-weak" }),
            ui.row(FOOT, foot),
        ]);
    }

    // Every keystroke moves an editor's version; the memo must see it.
    function typed() {
        return [filter, comment, ...fields, note].map((editor) => editor.Version()).join(".");
    }

    function toggle() {
        if (Dialog.IsOpen(DIALOG)) {
            closeCard();
            Dialog.Close();
            return;
        }
        closeCard();
        expanded = {};
        filter.SetText("");
        Dialog.Open(DIALOG);
        refresh();
        filter.Focus();
    }

    ctx.AddDialog({
        id: DIALOG,
        title: "Decisions",
        size: "large",
        onDismiss: closeCard,
        render: (view) =>
            view.Memo("decisions", changed.Version() + ":" + typed() + ":" + Theme.Current().id + ":" + Theme.IsDark(), () => {
                const row = cardRow();
                return row ? cardPage(view, row) : listPage(view);
            }),
    });

    ctx.AddCommand({
        id: "decisions",
        title: "Show decisions",
        description: "Everything waiting on your decision, across sessions",
        keywords: "decisions prompts questions procedures settle waiting inbox",
        group: "View",
        run: toggle,
    });

    // A native session-header button beside the inbox's, hidden while a dialog is open.
    ctx.AddSlot({
        id: "decisions-trigger",
        at: "session.header",
        order: 21,
        render: (view) => {
            if (Dialog.AnyOpen()) return null;
            const count = countOf(rows);
            const hours = hideOldHours();
            const dim = allCountedOld(rows, Date.now(), hours);
            const mode = count === 0 ? "gray" : dim ? "dim" : "bright";
            return view.Memo("decisions-header", count + ":" + mode + ":" + hours + ":" + Theme.Current().id + ":" + Theme.IsDark(), () => {
                const icon = dim
                    ? { size: 16, color: "accent", opacity: DIM_OPACITY }
                    : { size: 16, color: count > 0 ? "accent" : "icon-weak" };
                const children = [ui.icon("checklist", icon)];
                if (count > 0) {
                    children.push(ui.metric({ value: count, text: String(count), tabular: true, size: 13, weight: "regular", lineHeight: 20, color: "text-faint" }));
                }
                return ui.row({}, [
                    ui.row({
                        key: "decisions-trigger",
                        role: "button",
                        h: 28,
                        px: 6,
                        gap: 6,
                        align: "center",
                        radius: 6,
                        hover: "surface-hover",
                        press: "surface-press",
                        hoverTransition: "instant",
                        label: count === 1 ? "1 decision waiting" : count + " decisions waiting",
                        help: "Decisions",
                        onPress: view.Handler(toggle),
                    }, children),
                ]);
            });
        },
    });

    Server.OnEvent("rpc.prompt.changed").Connect((event) => {
        const data = event && event.data && typeof event.data === "object" ? event.data : {};
        const payload = data.properties && typeof data.properties === "object" ? Object.assign({}, data, data.properties) : data;
        if (payload.topic === "settings") {
            refresh();
            return;
        }
        refreshSoon();
    });
    Server.OnEvent("rpc.settle.opened", { server: "*" }).Connect(refreshSoon);
    for (const name of ["session.deleted", "session.archived", "session.unarchived"]) {
        Server.OnEvent(name).Connect(refreshSoon);
    }
    Server.Connected.Connect((connected) => {
        if (connected) refresh();
    });
    filter.Changed.Connect(() => changed.Fire());
    comment.Changed.Connect(() => changed.Fire());
    note.Changed.Connect(() => changed.Fire());
    for (const field of fields) field.Changed.Connect(() => changed.Fire());
    if (ctx && ctx.Disposing && typeof ctx.Disposing.Connect === "function") {
        ctx.Disposing.Connect(dispose);
    }
    task.defer(refresh);

    return { refresh, dispose };
}

module.exports = { register, rowsOf, countOf, matches, actionOf, retryUnavailable, isOld, allCountedOld };
