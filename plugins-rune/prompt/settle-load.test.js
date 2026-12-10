// Run with: node --test plugins-rune/prompt/settle-load.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const load = require("./settle-load");

function settle(extra) {
    return Object.assign({ entries: {}, loadingDecks: {}, errors: {}, error: null }, extra || {});
}

test("placeFor prefers the opened event's directory and server over session info", () => {
    const session = { directory: "/repo", serverId: "local" };
    assert.deepEqual(load.placeFor(session, "/deck-dir", "remote:1"), { directory: "/deck-dir", server: "remote:1" });
});

test("placeFor falls back to the session's directory and server", () => {
    const session = { directory: "/repo", serverId: "local" };
    assert.deepEqual(load.placeFor(session, undefined, undefined), { directory: "/repo", server: "local" });
});

test("placeFor without a session keeps the directory and leaves the server open", () => {
    assert.deepEqual(load.placeFor(null, "/deck-dir", undefined), { directory: "/deck-dir", server: undefined });
    assert.deepEqual(load.placeFor(null, undefined, undefined), { directory: "", server: undefined });
});

test("shouldLoad loads an unknown deck once", () => {
    const s = settle();
    assert.equal(load.shouldLoad(s, "dk_1", false), true);
    s.entries.dk_1 = { deck: {} };
    assert.equal(load.shouldLoad(s, "dk_1", false), false);
});

test("shouldLoad skips a deck that is loading or failed", () => {
    const s = settle({ loadingDecks: { dk_1: true }, errors: { dk_2: "No deck with that ID." } });
    assert.equal(load.shouldLoad(s, "dk_1", false), false);
    assert.equal(load.shouldLoad(s, "dk_2", false), false);
    assert.equal(load.shouldLoad(s, "dk_2", true), true);
    assert.equal(load.shouldLoad(s, "", true), false);
});

test("visibleError prefers the deck's own error over the list error", () => {
    const s = settle({ error: "The list failed.", errors: { dk_1: "No deck with that ID." } });
    assert.equal(load.visibleError(s, "dk_1"), "No deck with that ID.");
});

test("visibleError hides the list error once the deck is loaded", () => {
    const s = settle({ error: "The list failed.", entries: { dk_1: { deck: {} } } });
    assert.equal(load.visibleError(s, "dk_1"), null);
    assert.equal(load.visibleError(settle({ error: "The list failed." }), "dk_2"), "The list failed.");
    assert.equal(load.visibleError(settle(), "dk_3"), null);
});

test("onOpen drops a failed deck's error so reopening retries it", () => {
    const s = settle({ errors: { dk_1: "No deck with that ID." } });
    load.onOpen(s, "dk_1");
    assert.equal(s.errors.dk_1, undefined);
});

test("onOpen keeps the error of a deck that already loaded", () => {
    const s = settle({ entries: { dk_1: { deck: {} } }, errors: { dk_1: "old" } });
    load.onOpen(s, "dk_1");
    assert.equal(s.errors.dk_1, "old");
});

test("onListed clears errors for listed decks and keeps the rest", () => {
    const s = settle({ errors: { dk_1: "No deck with that ID.", dk_2: "No deck with that ID." } });
    load.onListed(s, [{ id: "dk_1" }]);
    assert.equal(s.errors.dk_1, undefined);
    assert.equal(s.errors.dk_2, "No deck with that ID.");
});
