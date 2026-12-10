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

module.exports = { kindOf, kindLabel, statusOf, statusLabel, tabOf, tabOfDeck, deckStatusLabel, kindOfEntry, tabOfEntry, matchesKindFilter, emptyTextOf, rowAt, mergeRows };
