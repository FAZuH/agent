// Run with: node --test plugins-rune/prompt/settle.test.js
// The Rune settle deck's note writer, result text and trailing note field.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const ui = new Proxy({}, { get: (_built, name) => (...args) => ({ kind: String(name), args }) });
const originalLoad = Module._load;
Module._load = function (request) {
    if (request === "@opencode/ui") return ui;
    return originalLoad.apply(this, arguments);
};
let view;
try {
    view = require("./settle-view.js");
} finally {
    Module._load = originalLoad;
}
const run = require("./settle-run");
const format = require("./settle-format");

const deck = {
    id: "dk_1",
    title: "Look",
    axes: [{ id: "look", title: "Look" }],
    decisions: [
        {
            id: "d1",
            axis: "look",
            question: "Which?",
            options: [
                { id: "a", title: "A", blocks: [] },
                { id: "b", title: "B", blocks: [] },
            ],
        },
    ],
};

function nodes(tree, out = []) {
    if (Array.isArray(tree)) {
        for (const item of tree) nodes(item, out);
    } else if (tree && typeof tree === "object") {
        if (tree.kind !== undefined) {
            out.push(tree);
            nodes(tree.args, out);
        } else {
            for (const value of Object.values(tree)) nodes(value, out);
        }
    }
    return out;
}

const nodeProps = (node) => (node.args || []).find((arg) => arg && typeof arg === "object" && !Array.isArray(arg) && arg.key !== undefined) || (node.args && node.args[0]) || {};
const byKey = (tree, key) => nodes(tree).map(nodeProps).find((props) => props && props.key === key);

test("the note writer keeps notes apart and result and answer text include them", () => {
    let state = run.start(deck);
    state = run.note(state, "d1", "  keep this  ");
    assert.equal(state.notes.d1, "  keep this  ");
    state = run.pick(deck, state, "left");
    const result = run.result(deck, state);
    assert.equal(result.outcomes[0].note, "keep this");
    assert.ok(format.answerText(deck, "dk_1", result).includes("  Note: keep this"));
});

test("an old deck state without notes does not throw and accepts a new note", () => {
    const old = { queue: ["d1"], runs: { d1: { left: 0, right: 1, next: 2, picks: [], skips: 0 } } };
    const picked = run.pick(deck, old, "left");
    assert.doesNotThrow(() => run.result(deck, picked));
    assert.deepEqual(run.result(deck, picked).outcomes[0].note, undefined);
    const noted = run.note(old, "d1", "after");
    assert.deepEqual(noted.notes, { d1: "after" });
});

function env(extra) {
    let picked = null;
    const editor = { Text: () => "", Version: () => 1 };
    const current = { decision: deck.decisions[0], run: run.current(deck, run.start(deck)).run };
    return Object.assign(
        {
            view: { Handler: (handler) => handler },
            entry: { deck, status: "open" },
            error: null,
            empty: false,
            done: false,
            now: current,
            narrow: false,
            percent: 0,
            position: 1,
            total: 1,
            count: 0,
            canSnooze: false,
            canUndo: false,
            attachedNow: false,
            decks: [],
            noteEditor: editor,
            noteDisabled: false,
            embed: () => ({ available: false }),
            choose: (side) => {
                picked = side;
            },
            snooze: () => {},
            discard: () => {},
            undo: () => {},
            reopen: () => {},
            copy: () => {},
            close: () => {},
            retry: () => {},
            selectDeck: () => {},
            picked: () => picked,
        },
        extra || {}
    );
}

test("the deck decision renders a trailing optional note field", () => {
    const rendered = env();
    const tree = view.render({ Handler: (handler) => handler }, rendered);
    const field = byKey(tree, "settle-note");
    assert.ok(field, "the note field is rendered");
    assert.equal(field.multiline, true);
    assert.equal(field.label, "Extra note");
    assert.equal(field.placeholder, "Extra note (optional)…");
    assert.equal(field.disabled, false);
    const keys = nodes(tree).map((node) => nodeProps(node).key).filter((key) => typeof key === "string" && (key === "card-left" || key === "card-right" || key === "settle-note"));
    assert.deepEqual(keys, ["card-left", "card-right", "settle-note"]);
    const left = byKey(tree, "card-left");
    left.onPress();
    assert.equal(rendered.picked(), "left", "an empty note does not block choosing an option");
});

test("a dismissed deck disables its note field", () => {
    const ridden = env({ noteDisabled: true });
    const tree = view.render({ Handler: (handler) => handler }, ridden);
    assert.equal(byKey(tree, "settle-note").disabled, true);
});

test("an image block passes a visible fallback for when the image cannot load", () => {
    const withImage = Object.assign({}, deck, {
        decisions: [Object.assign({}, deck.decisions[0], {
            options: [
                { id: "a", title: "A", blocks: [{ type: "image", src: "https://example.com/x.png", alt: "Chart" }] },
                { id: "b", title: "B", blocks: [] },
            ],
        })],
    });
    const current = run.current(withImage, run.start(withImage));
    const tree = view.render(
        { Handler: (handler) => handler },
        env({ entry: { deck: withImage, status: "open" }, now: current })
    );
    const image = nodes(tree).find((node) => node.kind === "image");
    assert.ok(image, "the image block renders an image");
    const fallback = image.args[1];
    assert.ok(fallback, "the image has a fallback child");
    assert.equal(fallback.kind, "box");
    const text = nodes(fallback).find((node) => node.kind === "text");
    assert.ok(text, "the fallback shows text");
    assert.match(String(text.args[0]), /Image unavailable/);
    assert.match(String(text.args[0]), /Chart/);
});
