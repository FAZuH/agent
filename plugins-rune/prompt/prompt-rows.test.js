// Run with: node --test plugins-rune/prompt/prompt-rows.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const rows = require("./prompt-rows");

function prompt(id, at, extra) {
    return Object.assign({ id: id, at: at, prompts: { questions: [{ title: "Q" }], procedures: [] } }, extra || {});
}

function deck(id, status, created) {
    return { id: id, title: "Deck " + id, status: status, sessionID: "ses_1", created: created };
}

test("kindOfEntry maps prompts by content and decks to settle", () => {
    assert.equal(rows.kindOfEntry({ prompt: prompt("p1", 1) }), "question");
    assert.equal(rows.kindOfEntry({ prompt: prompt("p2", 1, { prompts: { questions: [], procedures: [{ steps: [] }] } }) }), "procedure");
    assert.equal(rows.kindOfEntry({ prompt: prompt("p3", 1, { prompts: { questions: [{}], procedures: [{ steps: [] }] } }) }), "mixed");
    assert.equal(rows.kindOfEntry({ deck: deck("dk_1", "open") }), "settle");
});

test("tabOfEntry maps deck lifecycle like prompt lifecycle", () => {
    assert.equal(rows.tabOfEntry({ deck: deck("dk_1", "open") }), "pending");
    assert.equal(rows.tabOfEntry({ deck: deck("dk_2", "sent") }), "answered");
    assert.equal(rows.tabOfEntry({ deck: deck("dk_3", "dismissed") }), "dismissed");
    assert.equal(rows.tabOfEntry({ prompt: prompt("p1", 1) }), "pending");
    assert.equal(rows.tabOfEntry({ prompt: prompt("p2", 1, { answeredAt: 5 }) }), "answered");
    assert.equal(rows.tabOfEntry({ prompt: prompt("p3", 1, { dismissedAt: 5 }) }), "dismissed");
});

test("matchesKindFilter accepts the settle kind", () => {
    const row = { deck: deck("dk_1", "open") };
    assert.equal(rows.matchesKindFilter(row, "all"), true);
    assert.equal(rows.matchesKindFilter(row, "settle"), true);
    assert.equal(rows.matchesKindFilter(row, "question"), false);
    assert.equal(rows.matchesKindFilter({ prompt: prompt("p1", 1) }, "question"), true);
});

test("mergeRows sorts newest first, loaded deck created standing in for at", () => {
    const entries = { dk_new: { created: 300 } };
    const prompts = [prompt("p_old", 100), prompt("p_new", 200)];
    const decks = [deck("dk_new", "open"), deck("dk_unloaded", "open")];
    const merged = rows.mergeRows(prompts, decks, entries);
    const ids = merged.map((row) => (row.deck ? row.deck.id : row.prompt.id));
    assert.deepEqual(ids, ["dk_new", "p_new", "p_old", "dk_unloaded"]);
});

test("mergeRows keeps server order for decks without timestamps", () => {
    const decks = [deck("dk_a", "open"), deck("dk_b", "open")];
    const merged = rows.mergeRows([], decks, {});
    assert.deepEqual(merged.map((row) => row.deck.id), ["dk_a", "dk_b"]);
});

test("emptyTextOf names settle decks", () => {
    assert.equal(rows.emptyTextOf("settle", "Pending"), "No settle decks in Pending.");
    assert.equal(rows.emptyTextOf("question", "Pending"), "No question prompts in Pending.");
    assert.equal(rows.emptyTextOf("all", "Pending"), "No prompts in Pending.");
});

test("kindLabel and deckStatusLabel name the settle kind", () => {
    assert.equal(rows.kindLabel("settle"), "Settle");
    assert.equal(rows.deckStatusLabel(deck("dk_1", "open")), "Pending");
    assert.equal(rows.deckStatusLabel(deck("dk_1", "sent")), "Answered");
    assert.equal(rows.deckStatusLabel(deck("dk_1", "dismissed")), "Dismissed");
});

function group(sessionID, prompts) {
    return { sessionID: sessionID, prompts: prompts || [] };
}

test("sortSessionGroups keeps this session's deck group first over a newer sub-session pending prompt", () => {
    const decks = [{ id: "dk_1", status: "open", sessionID: "ses_1" }];
    const own = group("ses_1", []);
    const sub = group("ses_2", [prompt("p_sub", 999)]);
    const sorted = rows.sortSessionGroups([sub, own], "ses_1", decks);
    assert.equal(sorted[0].sessionID, "ses_1");
});

test("sortSessionGroups keeps this session first with only sent decks, so they stay in Responses", () => {
    const decks = [{ id: "dk_1", status: "sent", sessionID: "ses_1" }];
    const sorted = rows.sortSessionGroups([group("ses_2", [prompt("p_sub", 999)]), group("ses_1", [])], "ses_1", decks);
    assert.equal(sorted[0].sessionID, "ses_1");
});

test("sortSessionGroups without decks keeps pending groups first, newest last prompt first", () => {
    const sorted = rows.sortSessionGroups(
        [group("ses_1", [prompt("p_old", 100)]), group("ses_2", [prompt("p_new", 200)]), group("ses_3", [prompt("p_done", 300, { answeredAt: 5 })])],
        "ses_1",
        []
    );
    assert.deepEqual(sorted.map((item) => item.sessionID), ["ses_2", "ses_1", "ses_3"]);
});

test("dismissAllDeckTargets returns waiting decks under the all and settle filters", () => {
    const decks = [deck("dk_wait", "open"), deck("dk_sent", "sent"), deck("dk_gone", "dismissed")];
    assert.deepEqual(rows.dismissAllDeckTargets(decks, "all").map((item) => item.id), ["dk_wait"]);
    assert.deepEqual(rows.dismissAllDeckTargets(decks, "settle").map((item) => item.id), ["dk_wait"]);
});

test("dismissAllDeckTargets returns nothing under the question and procedure filters", () => {
    const decks = [deck("dk_wait", "open")];
    assert.deepEqual(rows.dismissAllDeckTargets(decks, "question"), []);
    assert.deepEqual(rows.dismissAllDeckTargets(decks, "procedure"), []);
});

test("showDismissAll is true for decks-only pending under all and settle", () => {
    const decks = [deck("dk_wait", "open")];
    assert.equal(rows.showDismissAll(0, decks, "all"), true);
    assert.equal(rows.showDismissAll(0, decks, "settle"), true);
});

test("showDismissAll keeps prompts-only pending visible under any filter", () => {
    assert.equal(rows.showDismissAll(2, [], "all"), true);
    assert.equal(rows.showDismissAll(2, [], "question"), true);
    assert.equal(rows.showDismissAll(2, [], "settle"), true);
});

test("showDismissAll is false when nothing it would dismiss is pending", () => {
    assert.equal(rows.showDismissAll(0, [], "all"), false);
    assert.equal(rows.showDismissAll(0, [deck("dk_sent", "sent")], "all"), false);
    assert.equal(rows.showDismissAll(0, [deck("dk_wait", "open")], "question"), false);
});

test("isNewPromptEvent only matches a flagged prompt creation", () => {
    assert.equal(rows.isNewPromptEvent({ topic: "prompt", created: true, sessionID: "ses_1" }), true);
    assert.equal(rows.isNewPromptEvent({ topic: "prompt", sessionID: "ses_1" }), false);
    assert.equal(rows.isNewPromptEvent({ topic: "settings", created: true, sessionID: "ses_1" }), false);
    assert.equal(rows.isNewPromptEvent({ topic: "prompt", created: true }), false);
    assert.equal(rows.isNewPromptEvent(null), false);
});

test("settingOn falls back to each boolean key shipped default", () => {
    assert.equal(rows.settingOn({}, "openOnNewPrompt"), false);
    assert.equal(rows.settingOn({ openOnNewPrompt: true }, "openOnNewPrompt"), true);
    assert.equal(rows.settingOn({}, "narrowNoAutoOpen"), true);
    assert.equal(rows.settingOn({ narrowNoAutoOpen: false }, "narrowNoAutoOpen"), false);
    assert.equal(rows.settingOn(null, "discordWebhookEnabled"), true);
    assert.equal(rows.settingOn({}, "discordWebhookEnabled"), true);
    assert.equal(rows.settingOn({ discordWebhookEnabled: true }, "discordWebhookEnabled"), true);
    assert.equal(rows.settingOn({ discordWebhookEnabled: false }, "discordWebhookEnabled"), false);
    assert.deepEqual(Object.keys(rows.SETTING_DEFAULTS).sort(), [
        "autoDismissDays",
        "discordWebhookEnabled",
        "hideOldHours",
        "narrowNoAutoOpen",
        "openOnNewPrompt",
    ]);
});

test("settingNumber reads finite non-negative numbers with shipped defaults", () => {
    assert.equal(rows.settingNumber(null, "autoDismissDays"), 7);
    assert.equal(rows.settingNumber(undefined, "hideOldHours"), 24);
    assert.equal(rows.settingNumber({}, "autoDismissDays"), 7);
    assert.equal(rows.settingNumber({ autoDismissDays: 0 }, "autoDismissDays"), 0);
    assert.equal(rows.settingNumber({ autoDismissDays: 2.5 }, "autoDismissDays"), 2.5);
    assert.equal(rows.settingNumber({ hideOldHours: 0 }, "hideOldHours"), 0);
    assert.equal(rows.settingNumber({ hideOldHours: -1 }, "hideOldHours"), 24);
    assert.equal(rows.settingNumber({ hideOldHours: "12" }, "hideOldHours"), 24);
    assert.equal(rows.settingNumber({ hideOldHours: Number.POSITIVE_INFINITY }, "hideOldHours"), 24);
});
