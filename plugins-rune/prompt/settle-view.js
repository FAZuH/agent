// The settle deck inside the Prompts panel: the question over two option cards, the actions
// under them, and a done view once every decision has an answer. Blocks render as they read:
// Markdown text, highlighted code, images, and HTML mockups in an isolated embed when the host
// has one.

const ui = require("@opencode/ui");

const BAR = Object.freeze({ w: "full", h: 3, fill: "surface-3", clip: true });
const BAR_FILL = Object.freeze({ h: 3, fill: "accent", radius: 2 });
const PAGE = Object.freeze({ w: "full", h: "full", gap: 0 });
const BODY = Object.freeze({ w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, pad: 14, gap: 12 });
const HEAD = Object.freeze({ w: "full", gap: 4 });
const QUESTION_ROW = Object.freeze({ w: "full", gap: 10, align: "start" });
const QUESTION = Object.freeze({ size: 15, weight: "semibold", lineHeight: 21, color: "text-strong", wrap: true, grow: 1, shrink: true, minW: 0, dir: "auto" });
const POSITION = Object.freeze({ size: 11, color: "text-muted", tabular: true, noWrap: true, pt: 5 });
const CONTEXT = Object.freeze({ size: 12, color: "text-weak" });
const PAIR = Object.freeze({ w: "full", gap: 10, align: "stretch" });
// The waiting decks when there is more than one: a row of pills above the question.
const DECKS = Object.freeze({ w: "full", gap: 4, wrap: true });
const CARD = Object.freeze({
    direction: "col",
    w: "full",
    grow: 1,
    shrink: true,
    minW: 0,
    gap: 8,
    pad: 12,
    radius: 8,
    fill: "surface-1",
    border: "border-weak",
    role: "button",
    hoverTransition: "instant",
});
const CARD_ON = Object.freeze({
    direction: "col",
    w: "full",
    grow: 1,
    shrink: true,
    minW: 0,
    gap: 8,
    pad: 12,
    radius: 8,
    fill: "surface-2",
    border: "border-strong",
    role: "button",
    hoverTransition: "instant",
});
const CARD_HEAD = Object.freeze({ w: "full", gap: 8, align: "center" });
const TITLE = Object.freeze({ size: 13, weight: "semibold", lineHeight: 18, color: "text-chrome", wrap: true, grow: 1, shrink: true, minW: 0, dir: "auto" });
const FOOT = Object.freeze({ w: "full", px: 10, pt: 12, pb: 2, gap: 4, align: "center", wrap: true });
const EMPTY = Object.freeze({ w: "full", h: "full", center: true, gap: 8, pad: 20 });
const EMPTY_TITLE = Object.freeze({ size: 14, weight: "semibold", color: "text-strong" });
const EMPTY_TEXT = Object.freeze({ size: 12, color: "text-weak", wrap: true });

function imageFallback(item, text) {
    return ui.box({
        w: item.width || "full",
        h: item.height,
        minH: 80,
        maxH: 260,
        center: true,
        fill: "surface-2",
        radius: 4,
    }, [
        ui.text(text, { size: 12, color: "text-weak", wrap: true }),
    ]);
}

function block(env, item) {
    switch (item.type) {
        case "text":
            return ui.markdown({ source: item.text, size: 13, w: "full" });
        case "code":
            return ui.code({ content: item.code, language: item.language, wrap: true, maxLines: 18, w: "full" });
        case "image":
            return ui.image({
                src: item.src,
                label: item.alt,
                w: item.width || "full",
                h: item.height,
                maxH: 260,
                fit: "contain",
                radius: 4,
                placeholder: "surface-2",
            }, imageFallback(item, item.alt ? "Image unavailable: " + item.alt : "Image unavailable"));
        case "html": {
            const preview = env.embed(item.html);
            if (preview.image) {
                return ui.image({
                    image: preview.image,
                    w: "full",
                    h: item.height || 220,
                    fit: "contain",
                    radius: 4,
                    placeholder: "surface-2",
                    label: "Preview",
                }, imageFallback({ height: item.height || 220 }, "Preview unavailable"));
            }
            if (preview.captureFailed && preview.id && preview.state && preview.state.status !== "loading") {
                return ui.embed({ embed: preview.id, h: item.height || 220, w: "full", radius: 4, label: "Preview" });
            }
            if (preview.error || !preview.available) {
                return ui.markdown({ source: "```html\n" + item.html + "\n```", size: 12, w: "full" });
            }
            return ui.box({ w: "full", h: item.height || 220, radius: 4, fill: "surface-2", center: true }, [
                ui.text("Loading preview\u2026", { size: 12, color: "text-weak" }),
            ]);
        }
    }
    return null;
}

function card(env, option, side, active) {
    const kids = [
        ui.row(CARD_HEAD, [
            ui.text(option.title, TITLE),
            option.tag ? ui.pill({ text: option.tag }) : null,
        ].filter(Boolean)),
    ];
    for (const item of option.blocks) {
        const node = block(env, item);
        if (node) {
            kids.push(node);
        }
    }
    return ui.frame(active ? CARD_ON : CARD, {
        key: "card-" + side,
        label: "Keep " + option.title,
        onPress: env.view.Handler(() => env.choose(side)),
    }, kids);
}

function action(env, label, run, disabled) {
    return ui.button({
        text: label,
        variant: "ghost-muted",
        size: "small",
        disabled,
        onPress: env.view.Handler(run),
    });
}

function decide(env) {
    const now = env.now;
    const decision = now.decision;
    const run = now.run;
    const pair = env.narrow
        ? ui.col(Object.assign({}, PAIR, { direction: "col" }), [
            card(env, decision.options[run.left], "left", false),
            card(env, decision.options[run.right], "right", false),
        ])
        : ui.row(PAIR, [
            card(env, decision.options[run.left], "left", false),
            card(env, decision.options[run.right], "right", false),
        ]);
    // The keys the frame takes; letters are not among the names the host hands over, so the
    // arrows pick and the buttons carry the rest.
    return ui.frame({
        w: "full",
        grow: 1,
        shrink: true,
        minH: 0,
        direction: "col",
        keys: ["ArrowLeft", "ArrowRight", "Escape"],
        onKey: env.view.Handler((event) => {
            if (event.keyName === "ArrowLeft") {
                env.choose("left");
            } else if (event.keyName === "ArrowRight") {
                env.choose("right");
            } else if (event.keyName === "Escape") {
                env.close();
            }
        }),
    }, [
        ui.box(BAR, [ui.box(Object.assign({}, BAR_FILL, { w: /** @type {UiSize} */ (env.percent + "%") }))]),
        ui.col(BODY, [
            env.decks && env.decks.length > 1
                ? ui.row(DECKS, env.decks.map((deck) =>
                    ui.pill({
                        text: deck.title,
                        pressed: deck.active,
                        onPress: env.view.Handler(() => env.selectDeck(deck.id)),
                    })))
                : null,
            ui.col(HEAD, [
                ui.row(QUESTION_ROW, [
                    ui.text(decision.question, QUESTION),
                    ui.text(env.position + "/" + env.total, POSITION),
                ]),
                decision.context ? ui.markdown({ source: decision.context, size: 12, w: "full" }) : null,
            ].filter(Boolean)),
            pair,
            env.noteEditor
                ? ui.field({
                    key: "settle-note",
                    editor: env.noteEditor,
                    multiline: true,
                    w: "full",
                    minH: 56,
                    placeholder: "Extra note (optional)\u2026",
                    label: "Extra note",
                    disabled: env.noteDisabled === true,
                })
                : null,
        ]),
        ui.divider(),
        ui.row(FOOT, [
            action(env, "Keep top \u2190", () => env.choose("left")),
            action(env, "Keep bottom \u2192", () => env.choose("right")),
            ui.spacer(),
            action(env, "Snooze", env.snooze, env.canSnooze === false),
            action(env, "Discard", env.discard),
            action(env, "Undo", env.undo, env.canUndo === false),
            action(env, "Copy", env.copy),
        ]),
    ]);
}

function done(env) {
    return ui.col(EMPTY, [
        ui.icon("circle-check", { size: 28, color: "status-success" }),
        ui.text(env.count + " decisions answered", EMPTY_TITLE),
        ui.text(env.attachedNow ? "The answers are in the composer: add anything else, then send." : "No composer was open, so the answers are on the clipboard.", EMPTY_TEXT),
        env.canUndo
            ? ui.button({ text: "Change last pick", variant: "ghost-muted", size: "small", onPress: env.view.Handler(env.reopen) })
            : null,
    ].filter(Boolean));
}

function render(view, env) {
    env.view = view;
    if (env.error) {
        return ui.col(EMPTY, [
            ui.text("Couldn't load this deck.", EMPTY_TITLE),
            ui.text(env.error, EMPTY_TEXT),
            ui.button({ text: "Retry", variant: "ghost-muted", size: "small", onPress: view.Handler(env.retry) }),
        ]);
    }
    if (env.empty) {
        return ui.col(EMPTY, [
            ui.icon("inbox", { size: 28, color: "icon-weaker" }),
            ui.text("Nothing to settle in this session", EMPTY_TITLE),
            ui.text("An agent's settle tool opens a deck here, and /settle reopens one that is waiting.", EMPTY_TEXT),
        ]);
    }
    if (!env.entry) {
        return ui.col({ w: "full", h: "full", center: true }, [ui.loader({ size: 24 })]);
    }
    if (env.done) {
        return done(env);
    }
    return decide(env);
}

module.exports = { render };
