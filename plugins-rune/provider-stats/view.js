// UI tree builders for the Provider Stats side panel: header and range buttons, hero
// TTFT/TPS cards, two column charts, last turn and session grids, by-model table, states.

const ui = require("@opencode/ui");
const stats = require("./stats");

const DASH = stats.DASH;

const ROOT = Object.freeze({ w: "full", h: "full", gap: 16, scrollY: true });
const TOP = Object.freeze({ w: "full", gap: 2 });
const HEADER = Object.freeze({ w: "full", gap: 8, align: "center", wrap: true });
const HEADER_TITLE = Object.freeze({ gap: 6, align: "center", grow: 1, minW: 0 });
const TITLE = Object.freeze({ size: 15, weight: "semibold", wrap: true });
const SUBTITLE = Object.freeze({ size: 11, color: "text-weak", truncate: true });
const ICON = Object.freeze({ size: 16, color: "icon-base" });
const RANGE_ROW = Object.freeze({ gap: 4, align: "center", wrap: true });
const RANGE_LABEL = Object.freeze({ size: 11, color: "text-weak" });
const HERO_ROW = Object.freeze({ w: "full", gap: 8, align: "stretch" });
const CARD = Object.freeze({
    grow: 1,
    minW: 0,
    gap: 4,
    pad: 10,
    radius: 8,
    fill: "surface-1",
    border: "border-weak",
});
const CARD_LABEL = Object.freeze({ size: 11, weight: "medium", color: "text-weak" });
const CARD_CAPTION = Object.freeze({ size: 11, color: "text-weak", truncate: true });
const HERO_VALUE = Object.freeze({ size: 20, weight: "semibold", color: "text-strong" });
const HERO_MISSING = Object.freeze({ size: 20, weight: "semibold", color: "text-weaker", tabular: true });
const SECTION = Object.freeze({ w: "full", gap: 6 });
const SECTION_TITLE = Object.freeze({ size: 12, weight: "medium", color: "text-weak" });
const CHART_HEAD = Object.freeze({ w: "full", gap: 8, align: "center" });
const CHART_TITLE = Object.freeze({ size: 12, weight: "medium", color: "text-weak", grow: 1, minW: 0 });
const CHART_MAX = Object.freeze({ size: 11, color: "text-weak", tabular: true });
const CHART_ROW = Object.freeze({ w: "full", h: 64, gap: 2, align: "end" });
const CHART_BASE = Object.freeze({ w: "full", h: 1, fill: "surface-4" });
const CHART_AXIS = Object.freeze({ w: "full", gap: 8, align: "center", justify: "between" });
const CHART_AXIS_LABEL = Object.freeze({ size: 11, color: "text-weak" });
const CHART_NOTE = Object.freeze({ size: 11, color: "text-weaker" });
const BAR_COL = Object.freeze({ h: 64, justify: "end", grow: 1, minW: 0 });
const BAR = Object.freeze({ w: "full", radius: 1 });
const STAT_COLUMNS = Object.freeze({ w: "full", gap: 24, align: "start" });
const STAT_COLUMN = Object.freeze({ gap: 6, grow: 1, minW: 0 });
const STAT_GRID_1 = Object.freeze({ w: "full", cols: 1, gap: 6 });
const PAIR = Object.freeze({ w: "full", gap: 8, align: "center", justify: "between" });
const PAIR_LABEL = Object.freeze({ size: 12, color: "text-weak" });
const PAIR_VALUE = Object.freeze({ size: 12, color: "text-base", tabular: true });
const PAIR_MISSING = Object.freeze({ size: 12, color: "text-weaker", tabular: true });
const TABLE_ROW = Object.freeze({ w: "full", gap: 8, align: "center" });
const TABLE_HEAD = Object.freeze({ size: 11, color: "text-weak" });
const TABLE_CELL = Object.freeze({ size: 12, color: "text-base", tabular: true });
const TABLE_CELL_MISSING = Object.freeze({ size: 12, color: "text-weak", tabular: true });
const TABLE_MODEL = Object.freeze({ size: 12, color: "text-base", grow: 1, minW: 0, truncate: true });
const FOOTER = Object.freeze({ w: "full", gap: 8, align: "center", wrap: true });
const FOOTER_TEXT = Object.freeze({ size: 11, color: "text-weak", grow: 1, minW: 0 });
const EMPTY = Object.freeze({ w: "full", gap: 8, align: "center", pad: 20 });
const EMPTY_TEXT = Object.freeze({ size: 13, color: "text-weak", wrap: true });
const ERROR_TEXT = Object.freeze({ size: 12, color: "status-danger", wrap: true });
const ERROR_ROW = Object.freeze({ w: "full", gap: 8, pad: 8 });
const ERROR_ACTIONS = Object.freeze({ w: "full", gap: 8, align: "center", justify: "start" });

const TTFT_W = 64;
const TPS_W = 56;
const TURNS_W = 40;

function heroValue(key, raw, formatted) {
    if (raw === null) return ui.text(DASH, HERO_MISSING, { key: key + "-value" });
    return ui.metric({ key: key + "-value", value: raw, text: formatted, ...HERO_VALUE });
}

function heroCard(key, label, raw, formatted, caption) {
    return ui.col(CARD, { key }, [
        ui.text(label, CARD_LABEL, { key: "label" }),
        heroValue(key, raw, formatted),
        ui.text(caption, CARD_CAPTION, { key: "caption" }),
    ]);
}

function rangeButton(v, env, value, current) {
    const pressed = value === current;
    return ui.button({
        key: "ps-range-" + value,
        text: String(value),
        variant: pressed ? "neutral" : "ghost-muted",
        size: "small",
        pressed,
        help: value + " turns",
        onPress: v.Handler(() => env.onRange(value)),
    });
}

function renderHeader(v, env, range, showRange) {
    const children = [
        ui.row(HEADER_TITLE, { key: "ps-title" }, [
            ui.icon("window-analytics", ICON),
            ui.text("Provider Stats", TITLE),
        ]),
    ];
    if (showRange) {
        const buttons = stats.RANGES.map((value) => rangeButton(v, env, value, range));
        buttons.push(ui.text("turns", RANGE_LABEL, { key: "ps-range-label" }));
        children.push(ui.row(RANGE_ROW, { key: "ps-range" }, buttons));
    }
    return ui.row(HEADER, { key: "ps-header" }, children);
}

function topBlock(v, env, range, showRange, subtitle) {
    const children = [renderHeader(v, env, range, showRange)];
    if (subtitle) children.push(ui.text(subtitle, SUBTITLE, { key: "ps-subtitle" }));
    return ui.col(TOP, { key: "ps-top" }, children);
}

function modelSubtitle(latest, session) {
    const model = latest && latest.model ? latest.model : null;
    if (model) {
        const parts = [];
        if (model.providerID) parts.push(model.providerID);
        if (model.id) parts.push(model.id);
        let label = parts.join(" \u00b7 ");
        if (model.variant) label += " (" + model.variant + ")";
        return label;
    }
    if (session) {
        const parts = [];
        if (session.providerId) parts.push(session.providerId);
        if (session.modelId) parts.push(session.modelId);
        let label = parts.join(" \u00b7 ");
        if (session.variant) label += " (" + session.variant + ")";
        return label;
    }
    return "";
}

function renderChart(title, chart, opts) {
    const headChildren = [ui.text(title, CHART_TITLE, { key: "title" })];
    if (chart.validCount >= 2) headChildren.push(ui.text(opts.maxLabel(chart.top), CHART_MAX, { key: "max" }));
    const head = ui.row(CHART_HEAD, { key: "head" }, headChildren);
    if (chart.validCount < 2) {
        return ui.col(SECTION, { key: opts.key }, [head, ui.text("Chart needs 2 turns", CHART_NOTE, { key: "note" })]);
    }
    const bars = chart.points.map((point, index) => {
        const turn = point.turn;
        const turnNumber = turn.index + 1;
        const model = stats.modelLabel(turn.model);
        const barProps = { key: "bar-" + index, help: "" };
        if (chart.barMaxW !== null) barProps.maxW = chart.barMaxW;
        if (point.value === null) {
            barProps.help = "Turn " + turnNumber + " \u00b7 no data";
            return ui.col(BAR_COL, barProps, [ui.box(BAR, { h: 2, fill: "text-weaker" })]);
        }
        const height = stats.barHeight(point.value, chart.top);
        const warn = opts.warnAbove !== null && chart.validCount >= opts.warnMin && point.value > opts.warnAbove;
        const color = warn ? "status-warning" : opts.color;
        barProps.help =
            "Turn " +
            turnNumber +
            " \u00b7 " +
            opts.format(point.value) +
            opts.unit +
            (warn ? " \u00b7 over 2\u00d7 median" : "") +
            (model ? " \u00b7 " + model : "");
        return ui.col(BAR_COL, barProps, [ui.box(BAR, { h: height, fill: color })]);
    });
    const children = [
        head,
        ui.row(CHART_ROW, { key: "bars", justify: chart.capped ? "start" : "end" }, bars),
        ui.box(CHART_BASE, { key: "base" }),
        ui.row(CHART_AXIS, { key: "axis" }, [
            ui.text(chart.count + (chart.count === 1 ? " turn ago" : " turns ago"), CHART_AXIS_LABEL, { key: "start" }),
            ui.text("latest", CHART_AXIS_LABEL, { key: "latest" }),
        ]),
    ];
    if (chart.truncated) {
        children.push(ui.text("latest " + chart.count + " of " + chart.total, CHART_NOTE, { key: "note" }));
    }
    return ui.col(SECTION, { key: opts.key }, children);
}

function statGrid(pairs, tight) {
    const cells = pairs.map(([label, value], index) =>
        ui.row(PAIR, { key: "stat-" + index }, [
            ui.text(label, PAIR_LABEL),
            value === null ? ui.text(DASH, PAIR_MISSING) : ui.text(value, PAIR_VALUE),
        ])
    );
    if (tight) return ui.col(STAT_GRID_1, { key: "stats" }, cells);
    const left = [];
    const right = [];
    for (let i = 0; i < cells.length; i += 1) {
        if (i % 2 === 0) left.push(cells[i]);
        else right.push(cells[i]);
    }
    return ui.row(STAT_COLUMNS, { key: "stats" }, [
        ui.col(STAT_COLUMN, { key: "left" }, left),
        ui.col(STAT_COLUMN, { key: "right" }, right),
    ]);
}

function renderByModel(byModel, range) {
    if (byModel.length < 2) return null;
    const head = ui.row(TABLE_ROW, { key: "table-head" }, [
        ui.text("Model", TABLE_HEAD, { key: "model", grow: 1, minW: 0 }),
        ui.text("TTFT", TABLE_HEAD, { key: "ttft", w: TTFT_W, textAlign: "end" }),
        ui.text("TPS", TABLE_HEAD, { key: "tps", w: TPS_W, textAlign: "end" }),
        ui.text("Turns", TABLE_HEAD, { key: "turns", w: TURNS_W, textAlign: "end" }),
    ]);
    const rows = byModel.map((group) =>
        ui.row(TABLE_ROW, { key: "model-" + group.key }, [
            ui.text(group.label, TABLE_MODEL),
            group.ttft === null
                ? ui.text(DASH, TABLE_CELL_MISSING, { w: TTFT_W, textAlign: "end" })
                : ui.text(stats.formatDuration(group.ttft), TABLE_CELL, { w: TTFT_W, textAlign: "end" }),
            group.tps === null
                ? ui.text(DASH, TABLE_CELL_MISSING, { w: TPS_W, textAlign: "end" })
                : ui.text(stats.formatTps(group.tps), TABLE_CELL, { w: TPS_W, textAlign: "end" }),
            ui.text(String(group.turns), TABLE_CELL, { w: TURNS_W, textAlign: "end" }),
        ])
    );
    return ui.col(SECTION, { key: "ps-models" }, [
        ui.text("By model \u00b7 median, last " + range, SECTION_TITLE, { key: "title" }),
        head,
    ].concat(rows));
}

function renderFooter(v, env, entry, hasData) {
    const parts = [];
    if (entry && entry.loadedAt) {
        const clock = typeof env.clock === "function" ? env.clock(entry.loadedAt) : "";
        parts.push(clock ? "Updated " + clock : "Updated");
    }
    if (entry && entry.truncated) parts.push("Latest " + entry.loadedCount + " messages");
    if (entry && entry.error && hasData) parts.push("Could not refresh");
    return ui.row(FOOTER, { key: "ps-footer" }, [
        ui.text(parts.join(" \u00b7 "), FOOTER_TEXT, { key: "text" }),
        ui.button({
            key: "ps-refresh",
            text: "Refresh",
            variant: "ghost-muted",
            size: "small",
            loading: !!(entry && entry.loading),
            disabled: !!(entry && entry.loading),
            onPress: v.Handler(() => env.onRefresh()),
        }),
    ]);
}

function render(env, v, props) {
    const options = props || {};
    const sid = typeof options.sessionId === "string" ? options.sessionId : "";
    const width = typeof options.width === "number" ? options.width : 320;
    const tight = width < 420;
    const range = env.range;
    const entry = env.entry;
    const session = env.session;
    const busy = !!(session && session.busy);
    const rootProps = { key: "ps-root", pad: tight ? 8 : 12 };

    if (!sid) {
        return ui.col(ROOT, rootProps, [
            topBlock(v, env, range, false, ""),
            ui.col(EMPTY, { key: "ps-empty" }, [
                ui.text("Open a session to see provider stats.", EMPTY_TEXT, { key: "text" }),
            ]),
        ]);
    }

    const hasData = !!(entry && entry.loadedAt > 0);
    if (!hasData) {
        if (entry && entry.error) {
            return ui.col(ROOT, rootProps, [
                topBlock(v, env, range, false, ""),
                ui.col(ERROR_ROW, { key: "ps-error" }, [
                    ui.text(entry.error, ERROR_TEXT, { key: "text" }),
                    ui.row(ERROR_ACTIONS, { key: "ps-error-actions" }, [
                        ui.button({
                            key: "ps-retry",
                            text: "Retry",
                            variant: "neutral",
                            size: "small",
                            onPress: v.Handler(() => env.onRetry()),
                        }),
                    ]),
                ]),
            ]);
        }
        return ui.col(ROOT, rootProps, [
            topBlock(v, env, range, true, ""),
            ui.col(EMPTY, { key: "ps-loading" }, [
                ui.loader({ key: "loader", size: 20 }),
                ui.text("Loading stats\u2026", EMPTY_TEXT, { key: "text" }),
            ]),
        ]);
    }

    const analysis = stats.analyze(entry.messages, range);
    if (!analysis.hasSteps) {
        return ui.col(ROOT, rootProps, [
            topBlock(v, env, range, false, ""),
            ui.col(EMPTY, { key: "ps-empty" }, [
                ui.text("No responses yet.", EMPTY_TEXT, { key: "text" }),
            ]),
            renderFooter(v, env, entry, true),
        ]);
    }

    const latest = analysis.latest;
    const running = busy || !!(latest && latest.running);
    const ttftRaw = latest ? latest.ttft : null;
    const tpsRaw = latest ? latest.tps : null;
    const ttftMedian = analysis.medians.ttft;
    const tpsMedian = analysis.medians.tps;
    const ttftCaption = running
        ? ttftMedian !== null
            ? "running \u00b7 median " + stats.formatDuration(ttftMedian)
            : "running"
        : ttftRaw === null
          ? "last turn \u00b7 no first-token time"
          : "last turn \u00b7 median " + (ttftMedian !== null ? stats.formatDuration(ttftMedian) : DASH);
    const tpsCaption = running
        ? tpsMedian !== null
            ? "running \u00b7 median " + stats.formatTps(tpsMedian)
            : "running"
        : tpsRaw === null
          ? "last turn \u00b7 no streamed time"
          : "last turn \u00b7 median " + (tpsMedian !== null ? stats.formatTps(tpsMedian) : DASH);

    const subtitle = modelSubtitle(latest, session);
    const hero = ui.row(HERO_ROW, { key: "ps-hero" }, [
        heroCard(
            "ps-ttft",
            "TTFT",
            ttftRaw,
            ttftRaw === null ? DASH : stats.formatDuration(ttftRaw),
            ttftCaption
        ),
        heroCard(
            "ps-tps",
            "TPS",
            tpsRaw,
            tpsRaw === null ? DASH : stats.formatTps(tpsRaw) + " tok/s",
            tpsCaption
        ),
    ]);

    const innerWidth = Math.max(0, width - (tight ? 16 : 24));
    const ttftChart = stats.chart(analysis.rangeTurns, range, innerWidth, (turn) => turn.ttft);
    const tpsChart = stats.chart(analysis.rangeTurns, range, innerWidth, (turn) => turn.tps);
    const ttftSection = renderChart("TTFT per turn", ttftChart, {
        key: "ps-ttft-chart",
        format: stats.formatDuration,
        unit: "",
        color: "accent",
        warnAbove: analysis.medians.ttft !== null ? analysis.medians.ttft * 2 : null,
        warnMin: 5,
        maxLabel: (top) => "max " + stats.formatDuration(top),
    });
    const tpsSection = renderChart("TPS per turn", tpsChart, {
        key: "ps-tps-chart",
        format: stats.formatTps,
        unit: " tok/s",
        color: "accent",
        warnAbove: null,
        warnMin: 5,
        maxLabel: (top) => "max " + stats.formatTps(top) + " tok/s",
    });

    const lastTurn = ui.col(SECTION, { key: "ps-last-turn" }, [
        ui.text("Last turn", SECTION_TITLE, { key: "title" }),
        statGrid(
            [
                ["Duration", latest.duration === null ? null : stats.formatDuration(latest.duration)],
                ["Steps", String(latest.steps)],
                ["Input", stats.formatTokens(latest.tokens.input)],
                ["Output", stats.formatTokens(latest.tokens.output)],
                ["Reasoning", stats.formatTokens(latest.tokens.reasoning)],
                ["Cache read", stats.formatTokens(latest.tokens.cacheRead)],
            ],
            tight
        ),
    ]);

    const sessionSection = ui.col(SECTION, { key: "ps-session" }, [
        ui.text(entry.truncated ? "Loaded" : "Session", SECTION_TITLE, { key: "title" }),
        statGrid(
            [
                ["Turns", String(analysis.session.turns)],
                ["Cost", stats.formatCost(analysis.session.cost)],
                [
                    "Cache hit",
                    analysis.session.cacheHit === null ? null : stats.formatCacheHit(analysis.session.cacheHit),
                ],
                ["Output", stats.formatTokens(analysis.session.output)],
            ],
            tight
        ),
    ]);

    const byModel = renderByModel(analysis.byModel, range);
    const children = [topBlock(v, env, range, true, subtitle), hero, ttftSection, tpsSection, lastTurn, sessionSection];
    if (byModel) children.push(byModel);
    children.push(renderFooter(v, env, entry, true));
    return ui.col(ROOT, rootProps, children);
}

module.exports = { render };
