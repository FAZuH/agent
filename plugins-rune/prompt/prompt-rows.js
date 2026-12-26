// The record rules for the panel's lists: how a prompt record or a settle deck names its
// kind, status and tab, and how the two merge into one list. Pure, so the mapping is
// testable without the panel (prompt-rows.test.js); init.js requires it. The prompt rules
// mirror the record rules the v2 plugin owns (shared.ts): the Rune panel reads the same
// records and must name them the same way.

function kindOf(item) {
    const hasQuestions = ((item.prompts && item.prompts.questions) || []).length > 0;
    const hasProcedures = ((item.prompts && item.prompts.procedures) || []).length > 0;
    if (hasQuestions && hasProcedures) return "mixed";
    if (hasProcedures) return "procedure";
    return "question";
}

function kindLabel(kind) {
    if (kind === "procedure") return "Procedure";
    if (kind === "settle") return "Settle";
    if (kind === "mixed") return "Question + procedure (legacy)";
    return "Question";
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
    return "Pending";
}

// Both a question answer and a procedure outcome land in Responses.
function tabOf(item) {
    const status = statusOf(item);
    if (status === "answered" || status === "reported") return "answered";
    if (status === "dismissed") return "dismissed";
    return "pending";
}

// A deck's tab follows the same lifecycle: waiting decks are pending, sent decks are
// answered, dismissed decks are dismissed.
function tabOfDeck(deck) {
    if (deck.status === "dismissed") return "dismissed";
    if (deck.status === "sent") return "answered";
    return "pending";
}

function deckStatusLabel(deck) {
    if (deck.status === "dismissed") return "Dismissed";
    if (deck.status === "sent") return "Answered";
    return "Pending";
}

// One list row: { prompt } for a prompt record, { deck } for a settle deck.
function kindOfEntry(row) {
    return row.deck ? "settle" : kindOf(row.prompt);
}

function tabOfEntry(row) {
    return row.deck ? tabOfDeck(row.deck) : tabOf(row.prompt);
}

function matchesKindFilter(row, filter) {
    return filter === "all" || kindOfEntry(row) === filter;
}

function emptyTextOf(kind, tabLabel) {
    if (kind === "question") return "No question prompts in " + tabLabel + ".";
    if (kind === "procedure") return "No procedure prompts in " + tabLabel + ".";
    if (kind === "settle") return "No settle decks in " + tabLabel + ".";
    return "No prompts in " + tabLabel + ".";
}

// Newest first across both kinds. Prompts carry .at; the deck list response carries no
// timestamp, so a loaded entry's created stands in and an unloaded deck sorts as 0,
// keeping the server's created-descending order within the deck group (the sort is stable).
function rowAt(row, entries) {
    if (row.deck) {
        const entry = entries ? entries[row.deck.id] : undefined;
        return (entry && entry.created) || row.deck.created || 0;
    }
    return row.prompt.at || 0;
}

function mergeRows(prompts, decks, entries) {
    const rows = (prompts || []).map((prompt) => ({ prompt: prompt }));
    for (const deck of decks || []) rows.push({ deck: deck });
    rows.sort((a, b) => rowAt(b, entries) - rowAt(a, entries));
    return rows;
}

// Session-switcher order. This session's own group comes first whenever decks exist:
// decks only ever load for this session, so letting another group win the default
// selection would hide every deck (groupDecks follows the selected group). Otherwise
// groups with anything pending first, then the newest last prompt first.
function sortSessionGroups(list, sid, decks) {
    const allDecks = decks || [];
    const pendingOf = (item) =>
        item.prompts.some((prompt) => tabOf(prompt) === "pending") ||
        allDecks.some((deck) => deck.sessionID === item.sessionID && tabOfDeck(deck) === "pending")
            ? 1
            : 0;
    const ownFirst = (item) => (item.sessionID === sid && allDecks.length > 0 ? 1 : 0);
    const lastAt = (item) => ((item.prompts[item.prompts.length - 1] || {}).at || 0);
    return (list || []).slice().sort((a, b) => ownFirst(b) - ownFirst(a) || pendingOf(b) - pendingOf(a) || lastAt(b) - lastAt(a));
}

// The waiting decks a bulk dismiss targets: decks are a settle kind, so only the all and
// settle filters include them; a question or procedure filter never dismisses a deck.
function dismissAllDeckTargets(decks, filter) {
    if (filter !== "all" && filter !== "settle") return [];
    return (decks || []).filter((deck) => tabOfDeck(deck) === "pending");
}

// What the server's dismissAll takes: it skips a record whose outcome is unconfirmed.
function dismissAllPrompts(prompts) {
    return (prompts || []).filter((item) => tabOf(item) === "pending" && statusOf(item) !== "unconfirmed");
}

// Whether the panel shows Dismiss all on the Pending tab: pending prompts always show it
// (their bulk dismiss is family-wide, whatever the kind filter hides), and waiting decks
// show it on their own when the filter would target them, so a decks-only Pending is not
// left without the button.
function showDismissAll(pendingPrompts, decks, filter) {
    return pendingPrompts > 0 || dismissAllDeckTargets(decks, filter).length > 0;
}

// A creation emit from the prompt RPC: the server flags a newly created
// record with created: true; an update to an existing record carries no flag.
function isNewPromptEvent(event) {
    return !!event && event.created === true && event.topic !== "settings" && !!event.sessionID;
}

// Shipped defaults for the boolean and numeric settings the panel reads.
const SETTING_DEFAULTS = Object.freeze({
    openOnNewPrompt: false,
    narrowNoAutoOpen: true,
    discordWebhookEnabled: true,
    autoDismissDays: 7,
    hideOldHours: 24,
});

// A setting as the switch shows it: the stored value, else the shipped
// default (everything on except open-on-new-prompt).
function settingOn(settings, key) {
    if (settings && settings[key] !== undefined) return settings[key] === true;
    return SETTING_DEFAULTS[key] !== false;
}

// A numeric setting: a stored finite number >= 0, else the shipped default.
function settingNumber(settings, key) {
    const value = settings ? settings[key] : undefined;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
    return SETTING_DEFAULTS[key];
}

module.exports = { kindOf, kindLabel, statusOf, statusLabel, tabOf, tabOfDeck, deckStatusLabel, kindOfEntry, tabOfEntry, matchesKindFilter, emptyTextOf, rowAt, mergeRows, sortSessionGroups, dismissAllDeckTargets, dismissAllPrompts, showDismissAll, isNewPromptEvent, settingOn, settingNumber, SETTING_DEFAULTS };
