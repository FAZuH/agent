// UI tree builders for the Provider Stats side panel: header, session chart groups,
// median by model, last turn and whole session grids, and states. The Machine page lives
// in machine-view.js.

const ui = require("@opencode/ui");
const stats = require("./stats");

const DASH = stats.DASH;

const ROOT = Object.freeze({ w: "full", h: "full", gap: 16, scrollY: true });
const RULE = Object.freeze({ w: "full", h: 1, fill: "surface-4" });
const HEADER = Object.freeze({ w: "full", gap: 8 });
const HEADER_ROW = Object.freeze({ w: "full", gap: 8, align: "center" });
const PAGE_ROW = Object.freeze({ gap: 4, align: "center", grow: 1, minW: 0 });
const WINDOW_ROW = Object.freeze({ gap: 4, align: "center", grow: 1, minW: 0 });
const HEADING = Object.freeze({ size: 13, weight: "semibold", color: "text-strong" });
const BODY = Object.freeze({ size: 12, color: "text-base" });
const BODY_WEAK = Object.freeze({ size: 12, color: "text-weak" });
const BODY_TABULAR = Object.freeze({ size: 12, color: "text-base", tabular: true });
const BODY_WEAK_TABULAR = Object.freeze({ size: 12, color: "text-weak", tabular: true });
const BODY_WARNING = Object.freeze({ size: 12, color: "status-warning" });
const DETAIL = Object.freeze({ size: 11, color: "text-weak" });
const DETAIL_TABULAR = Object.freeze({ size: 11, color: "text-weak", tabular: true });
const DETAIL_WARNING = Object.freeze({ size: 11, color: "status-warning" });
const LEAD = Object.freeze({ size: 20, weight: "semibold", color: "text-strong", tabular: true });
const LEAD_MISSING = Object.freeze({ size: 20, weight: "semibold", color: "text-weaker", tabular: true });
const MEDIUM = Object.freeze({ size: 15, weight: "semibold", color: "text-strong", tabular: true });
const MEDIUM_MISSING = Object.freeze({ size: 15, weight: "semibold", color: "text-weaker", tabular: true });
const MODEL_COL = Object.freeze({ w: "full", gap: 2 });
const MODEL_DETAIL_ROW = Object.freeze({ w: "full", gap: 8, align: "center" });
const RECENT = Object.freeze({ w: "full", gap: 12 });
const RECENT_HEAD = Object.freeze({ w: "full", gap: 8, align: "center" });
const RANGE_ROW = Object.freeze({ gap: 4, align: "center" });
const SECTION = Object.freeze({ w: "full", gap: 8 });
const WIDE_SECTION = Object.freeze({ w: "full", gap: 12 });
const CHART_HEAD = Object.freeze({ w: "full", h: 16, gap: 8, align: "center" });
const ROW1 = Object.freeze({ w: "full", h: 16, gap: 8, align: "center" });
const ROW2 = Object.freeze({ w: "full", h: 26, gap: 8, align: "end" });
const CHART_ROW = Object.freeze({ w: "full", h: stats.CHART_ROW_H, gap: 0, align: "end" });
const CHART_BASE = Object.freeze({ w: "full", h: 1, fill: "surface-4" });
const CHART_AXIS = Object.freeze({ w: "full", gap: 8, align: "center", justify: "between" });
const BAR_COL = Object.freeze({ h: stats.CHART_ROW_H, gap: 0, align: "end", grow: 1, minW: 0 });
const BAR = Object.freeze({ grow: 1, minW: 0, radius: 1 });
const SLOT = Object.freeze({ w: stats.SLOT_W, h: stats.CHART_ROW_H });
const DIVIDER = Object.freeze({ w: stats.SLOT_W, h: stats.CHART_ROW_H, fill: "text-weak" });
const NAME_ROW = Object.freeze({ w: "full", h: stats.NAME_STRIP_H, gap: 0, align: "center" });
const NAME_CELL = Object.freeze({ h: stats.NAME_STRIP_H, align: "center" });
const NAME_TEXT = Object.freeze({ size: 11, color: "text-weak", truncate: true });
const MODEL_LIST = Object.freeze({ w: "full", gap: 12 });
const MODEL_LINE = Object.freeze({ w: "full", gap: 8, align: "center" });
const MODEL_NAME = Object.freeze({ size: 12, color: "text-base", grow: 1, minW: 0, truncate: true });
const MODEL_HEADING = Object.freeze({ size: 12, color: "text-weak" });
const STAT_COLUMNS = Object.freeze({ w: "full", gap: 16, align: "start" });
const STAT_COLUMN = Object.freeze({ gap: 6, grow: 1, minW: 0 });
const PAIR = Object.freeze({ w: "full", gap: 8, align: "center", justify: "between" });
const PAIR_LABEL = Object.freeze({ size: 12, color: "text-weak" });
const PAIR_VALUE = Object.freeze({ size: 12, color: "text-base", tabular: true });
const PAIR_MISSING = Object.freeze({ size: 12, color: "text-weaker", tabular: true });
const EMPTY = Object.freeze({ w: "full", gap: 8, align: "center", pad: 20 });
const EMPTY_TEXT = Object.freeze({ size: 13, color: "text-weak", wrap: true });
const ERROR_TEXT = Object.freeze({ size: 12, color: "status-danger", wrap: true });

function peakOf(points) {
    let peak = null;
    for (const point of points) {
        if (point.value !== null && (peak === null || point.value > peak)) peak = point.value;
    }
    return peak;
}

function modelDetail(parts) {
    return parts.filter((part) => typeof part === "string" && part.length > 0).join(" \u00b7 ");
}

function modelLabels(groups) {
    const counts = new Map();
    for (const group of groups) {
        const label = group && typeof group.label === "string" ? group.label : "";
        counts.set(label, (counts.get(label) || 0) + 1);
    }
    return groups.map((group) => {
        const label = group && typeof group.label === "string" ? group.label : "";
        if ((counts.get(label) || 0) < 2) return label;
        const providerID = (group && group.providerID) || "";
        const id = (group && group.id) || "";
        if (providerID && id) return providerID + "/" + id;
        return id || providerID || label;
    });
}

function formatFirstToken(value) {
    return value === null || value === undefined ? DASH : stats.formatDuration(value);
}

function formatSpeed(value) {
    return value === null || value === undefined ? DASH : stats.formatTps(value) + " tok/s";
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

function pageButton(v, env, value, label, current) {
    const pressed = value === current;
    return ui.button({
        key: "ps-page-" + value,
        text: label,
        variant: pressed ? "neutral" : "ghost-muted",
        size: "small",
        pressed,
        onPress: v.Handler(() => env.onPage(value)),
    });
}

function windowButton(v, env, value, current) {
    const pressed = value === current;
    return ui.button({
        key: "ps-window-" + value,
        text: value,
        variant: pressed ? "neutral" : "ghost-muted",
        size: "small",
        pressed,
        onPress: v.Handler(() => env.onWindow(value)),
    });
}

function refreshButton(v, env, loading) {
    return ui.button({
        key: "ps-refresh",
        text: "Refresh",
        variant: "ghost-muted",
        size: "small",
        loading: !!loading,
        disabled: !!loading,
        onPress: v.Handler(() => env.onRefresh()),
    });
}

function renderHeaderRow(v, env, page, showRefresh, loading) {
    const children = [
        ui.row(PAGE_ROW, { key: "ps-page" }, [
            pageButton(v, env, "session", "Session", page),
            pageButton(v, env, "machine", "Machine", page),
        ]),
    ];
    if (showRefresh) children.push(refreshButton(v, env, loading));
    return ui.row(HEADER_ROW, { key: "ps-header" }, children);
}

function headerCol(v, env, page, opts, extra) {
    const options = opts || {};
    const children = [];
    if (options.mobile) children.push(ui.text("Provider Stats", HEADING, { key: "ps-title" }));
    children.push(renderHeaderRow(v, env, page, options.showRefresh, options.loading));
    if (extra) for (const child of extra) children.push(child);
    return ui.col(HEADER, { key: options.key || "ps-top" }, children);
}

function modelInfo(latest, session) {
    const model = latest && latest.model ? latest.model : null;
    if (model) {
        return { providerID: model.providerID || "", id: model.id || "", variant: model.variant || "" };
    }
    if (session) {
        return { providerID: session.providerId || "", id: session.modelId || "", variant: session.variant || "" };
    }
    return { providerID: "", id: "", variant: "" };
}

function sessionModelCol(latest, session, entry, env) {
    const info = modelInfo(latest, session);
    const children = [];
    const heading = info.id || info.providerID;
    if (heading) children.push(ui.text(heading, HEADING, { key: "ps-model-id", truncate: true }));
    const detail = [];
    const parts = info.id ? [info.providerID, info.variant] : [info.variant];
    const providerVariant = parts.filter((part) => part.length > 0).join(" \u00b7 ");
    if (providerVariant) {
        detail.push(ui.text(providerVariant, DETAIL, { key: "ps-model-provider", grow: 1, minW: 0, truncate: true }));
    } else {
        detail.push(ui.box({ key: "ps-model-spacer", grow: 1 }));
    }
    if (entry && entry.loadedAt) {
        const clock = typeof env.clock === "function" ? env.clock(entry.loadedAt) : "";
        detail.push(ui.text(clock ? "Updated " + clock : "Updated", DETAIL, { key: "ps-updated" }));
    }
    children.push(ui.row(MODEL_DETAIL_ROW, { key: "ps-model-detail" }, detail));
    return ui.col(MODEL_COL, { key: "ps-model" }, children);
}

function buildBars(chart, opts, env, v, runs) {
    const dividerStarts = new Set();
    if (runs && runs.show) {
        for (const run of runs.runs) {
            if (run.start > 0) dividerStarts.add(run.start);
        }
    }
    return chart.points.map((point, index) => {
        const hoverKey = opts.hoverKey(point);
        const hovered = env.hover === hoverKey;
        const columnProps = {
            ...BAR_COL,
            key: "bar-" + index,
            label: opts.columnLabel ? opts.columnLabel(point) : "Turn " + (point.turn.index + 1),
            onHover: v.Handler((event) => env.onHover(hoverKey, !!(event && event.entered))),
            onPress: v.Handler(() => env.onPin(hoverKey)),
        };
        if (chart.maxColW !== null) columnProps.maxW = chart.maxColW;
        if (hovered) columnProps.fill = "surface-2";
        const leftSlot = dividerStarts.has(index)
            ? ui.box(DIVIDER, { key: "slot-l" })
            : ui.box(SLOT, { key: "slot-l" });
        const rightSlot = ui.box(SLOT, { key: "slot-r" });
        const barProps = { key: "bar" };
        if (chart.barMaxW !== null) barProps.maxW = chart.barMaxW;
        let bar;
        if (point.value === null) {
            bar = ui.box(BAR, { ...barProps, h: 2, fill: "text-weaker" });
        } else {
            const height = stats.barHeight(point.value, chart.top);
            const warn =
                opts.warnAbove !== null &&
                opts.warnAbove !== undefined &&
                chart.validCount >= opts.warnMin &&
                point.value > opts.warnAbove;
            const color = warn ? "status-warning" : opts.color;
            bar = ui.box(BAR, { ...barProps, h: height, fill: color });
        }
        return ui.row(columnProps, [leftSlot, bar, rightSlot]);
    });
}

function chartFooter(chart, runs) {
    const children = [];
    if (runs && runs.show) {
        const cells = runs.runs.map((run, index) => {
            const width = run.length * chart.colW;
            const props = { ...NAME_CELL, key: "run-" + index, w: width };
            if (width < stats.NAME_MIN_W || !run.label) return ui.box(props);
            return ui.box(props, [ui.text(run.label, NAME_TEXT)]);
        });
        children.push(ui.row(NAME_ROW, { key: "names", justify: "start" }, cells));
    }
    children.push(
        ui.row(CHART_AXIS, { key: "axis" }, [
            ui.text(chart.count + (chart.count === 1 ? " turn ago" : " turns ago"), DETAIL, { key: "start" }),
            ui.text("latest", DETAIL, { key: "latest" }),
        ])
    );
    if (chart.truncated) {
        children.push(ui.text("latest " + chart.count + " of " + chart.total, DETAIL, { key: "note" }));
    }
    return children;
}

function renderSessionChart(baseLabel, chart, opts, env, v) {
    const drawn = chart.validCount >= 2;
    let hoveredPoint = null;
    if (env.hover) {
        for (const point of chart.points) {
            if (opts.hoverKey(point) === env.hover) {
                hoveredPoint = point;
                break;
            }
        }
    }
    const row1Children = [];
    let row1Right = null;
    if (hoveredPoint) {
        const turn = hoveredPoint.turn;
        const model = stats.modelLabel(turn.model);
        const label = "Turn " + (turn.index + 1) + (model ? " \u00b7 " + model : "");
        row1Children.push(ui.text(label, BODY_WEAK, { key: "label", grow: 1, minW: 0, truncate: true }));
        const status = opts.hoverStatus(hoveredPoint, chart);
        if (status) {
            row1Right = ui.text(status.text, status.warn ? BODY_WARNING : BODY_WEAK, { key: "status" });
        }
    } else {
        const label = baseLabel + ", " + (opts.running ? "running turn" : "last turn");
        row1Children.push(ui.text(label, BODY_WEAK, { key: "label", grow: 1, minW: 0, truncate: true }));
        if (drawn) {
            row1Right = ui.text("median " + opts.formatValue(opts.median), BODY_WEAK_TABULAR, { key: "median" });
        }
    }
    if (row1Right) row1Children.push(row1Right);
    const row1 = ui.row(ROW1, { key: "head" }, row1Children);

    const raw = hoveredPoint ? hoveredPoint.value : opts.latestRaw;
    const text = raw === null || raw === undefined ? DASH : opts.formatValue(raw);
    let valueNode;
    if (hoveredPoint) {
        valueNode = ui.text(text, raw === null ? LEAD_MISSING : LEAD, { key: "value", grow: 1, minW: 0 });
    } else if (raw === null || raw === undefined) {
        valueNode = ui.text(DASH, LEAD_MISSING, { key: "value", grow: 1, minW: 0 });
    } else {
        valueNode = ui.metric({ key: "value", value: raw, text, ...LEAD, grow: 1, minW: 0 });
    }
    const row2Children = [valueNode];
    if (drawn) {
        const peak = peakOf(chart.points);
        row2Children.push(ui.text("peak " + opts.formatValue(peak), DETAIL_TABULAR, { key: "peak" }));
    }
    const row2 = ui.row(ROW2, { key: "value-row" }, row2Children);

    const children = [row1, row2];
    if (drawn) {
        children.push(
            ui.row(
                CHART_ROW,
                { key: "bars", justify: chart.capped ? "start" : "end" },
                buildBars(chart, opts, env, v, opts.runs || { runs: [], show: false })
            )
        );
        children.push(ui.box(CHART_BASE, { key: "base" }));
        if (opts.footer) for (const node of opts.footer) children.push(node);
    } else if (opts.showNote) {
        children.push(ui.text("Chart starts after 2 turns.", DETAIL, { key: "note" }));
    }
    return ui.col({ key: opts.key, w: "full", gap: 2 }, children);
}

function renderMedianByModel(byModel) {
    if (byModel.length < 2) return null;
    const labels = modelLabels(byModel);
    const rows = byModel.map((group, index) => {
        const children = [
            ui.row(MODEL_LINE, { key: "line" }, [
                ui.text(labels[index], MODEL_NAME, { key: "name" }),
                ui.text(group.turns + (group.turns === 1 ? " turn" : " turns"), BODY_TABULAR, {
                    key: "turns",
                }),
            ]),
        ];
        const detail = modelDetail([
            group.ttft !== null ? stats.formatDuration(group.ttft) + " first token" : null,
            group.tps !== null ? stats.formatTps(group.tps) + " tok/s" : null,
        ]);
        if (detail) children.push(ui.text(detail, DETAIL_TABULAR, { key: "detail" }));
        return ui.col({ key: "model-" + group.key, w: "full", gap: 0 }, children);
    });
    return ui.col({ key: "ps-median-models", w: "full", gap: 8 }, [
        ui.text("Median by model", MODEL_HEADING, { key: "title" }),
    ].concat(rows));
}

function statGrid(pairs) {
    const cells = pairs.map(([label, value], index) =>
        ui.row(PAIR, { key: "stat-" + index }, [
            ui.text(label, PAIR_LABEL),
            value === null ? ui.text(DASH, PAIR_MISSING) : ui.text(value, PAIR_VALUE),
        ])
    );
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

function renderMachineChart(chart, window, env, v) {
    const title = window === "24h" ? "Output per hour" : "Output per day";
    const hoverKey = (point) => "bucket:" + point.turn.index;
    let hoveredPoint = null;
    if (env.hover) {
        for (const point of chart.points) {
            if (hoverKey(point) === env.hover) {
                hoveredPoint = point;
                break;
            }
        }
    }
    const readout = (point) =>
        point.turn.label + " \u00b7 " + stats.formatTokens(point.value === null ? 0 : point.value) + " tokens";
    const heading = hoveredPoint ? readout(hoveredPoint) : title;
    const peak = peakOf(chart.points);
    const headChildren = [
        ui.text(heading, HEADING, { key: "title", grow: 1, minW: 0, truncate: true }),
    ];
    if (peak !== null) {
        headChildren.push(ui.text("peak " + stats.formatTokens(peak), DETAIL_TABULAR, { key: "peak" }));
    }
    const head = ui.row(CHART_HEAD, { key: "head" }, headChildren);
    const opts = {
        hoverKey,
        color: "accent",
        warnAbove: null,
        warnMin: 5,
        columnLabel: (point) => readout(point),
    };
    const children = [
        head,
        ui.row(
            CHART_ROW,
            { key: "bars", justify: chart.capped ? "start" : "end" },
            buildBars(chart, opts, env, v, { runs: [], show: false })
        ),
        ui.box(CHART_BASE, { key: "base" }),
        ui.row(CHART_AXIS, { key: "axis" }, [
            ui.text(chart.points.length > 0 ? chart.points[0].turn.label : "", DETAIL, { key: "start" }),
            ui.text("now", DETAIL, { key: "latest" }),
        ]),
    ];
    if (chart.truncated) {
        children.push(ui.text("latest " + chart.count + " of " + chart.total, DETAIL, { key: "note" }));
    }
    return ui.col({ key: "ps-m-chart", w: "full", gap: 2 }, children);
}

function render(env, v, props) {
    const options = props || {};
    const page = env.page === "machine" ? "machine" : "session";
    if (page === "machine") return require("./machine-view").render(env, v, options);
    const sid = typeof options.sessionId === "string" ? options.sessionId : "";
    const width = typeof options.width === "number" ? options.width : 320;
    const tight = width < 420;
    const mobile = options.placement === "mobile";
    const range = env.range;
    const entry = env.entry;
    const session = env.session;
    const rootProps = { key: "ps-root", pad: tight ? 8 : 12 };

    if (!sid) {
        return ui.col(ROOT, rootProps, [
            headerCol(v, env, "session", { mobile, showRefresh: false, key: "ps-top" }),
            ui.col(EMPTY, { key: "ps-empty" }, [
                ui.text("Open a session to see its stats.", EMPTY_TEXT, { key: "text" }),
            ]),
        ]);
    }

    const hasData = !!(entry && entry.loadedAt > 0);
    if (!hasData) {
        if (entry && entry.error) {
            return ui.col(ROOT, rootProps, [
                headerCol(v, env, "session", { mobile, showRefresh: false, key: "ps-top" }),
                ui.col(EMPTY, { key: "ps-error" }, [
                    ui.text(entry.error, ERROR_TEXT, { key: "text" }),
                    ui.button({
                        key: "ps-retry",
                        text: "Retry",
                        variant: "neutral",
                        size: "small",
                        onPress: v.Handler(() => env.onRetry()),
                    }),
                ]),
            ]);
        }
        return ui.col(ROOT, rootProps, [
            headerCol(v, env, "session", { mobile, showRefresh: false, key: "ps-top" }),
            ui.col(EMPTY, { key: "ps-loading" }, [
                ui.loader({ key: "loader", size: 20 }),
                ui.text("Loading stats\u2026", EMPTY_TEXT, { key: "text" }),
            ]),
        ]);
    }

    const analysis = env.analysis || stats.analyze(entry.messages, range);
    if (!analysis.hasSteps) {
        return ui.col(ROOT, rootProps, [
            headerCol(v, env, "session", {
                mobile,
                showRefresh: true,
                loading: !!(entry && entry.loading),
                key: "ps-top",
            }),
            ui.col(EMPTY, { key: "ps-empty" }, [
                ui.text("No responses yet. Stats appear after the first one.", EMPTY_TEXT, { key: "text" }),
            ]),
        ]);
    }

    const latest = analysis.latest;
    const running = !!(latest && latest.running);
    const ttftRaw = latest ? latest.ttft : null;
    const tpsRaw = latest ? latest.tps : null;
    const ttftMedian = analysis.medians.ttft;
    const tpsMedian = analysis.medians.tps;
    const innerWidth = Math.max(0, width - (tight ? 16 : 24));
    const ttftChart = stats.chart(analysis.rangeTurns, range, innerWidth, (turn) => turn.ttft);
    const tpsChart = stats.chart(analysis.rangeTurns, range, innerWidth, (turn) => turn.tps);
    const ttftDrawn = ttftChart.validCount >= 2;
    const tpsDrawn = tpsChart.validCount >= 2;
    const runs = stats.modelRuns(ttftChart.points.map((point) => point.turn));
    const footer = chartFooter(ttftChart, runs);
    const lastDrawn = tpsDrawn ? "ps-tps-chart" : ttftDrawn ? "ps-ttft-chart" : null;

    const ttftSection = renderSessionChart(
        "First token",
        ttftChart,
        {
            key: "ps-ttft-chart",
            color: "accent",
            running,
            latestRaw: ttftRaw,
            median: ttftMedian,
            formatValue: formatFirstToken,
            warnAbove: ttftMedian !== null ? ttftMedian * 2 : null,
            warnMin: 5,
            hoverKey: (point) => "turn:" + point.turn.index,
            hoverStatus: (point, chart) => {
                if (point.value === null) return { text: "no first-token time", warn: false };
                const warn =
                    ttftMedian !== null && chart.validCount >= 5 && point.value > ttftMedian * 2;
                if (warn) return { text: "over 2\u00d7 median", warn: true };
                return null;
            },
            runs,
            showNote: !ttftDrawn && tpsDrawn,
            footer: lastDrawn === "ps-ttft-chart" ? footer : null,
        },
        env,
        v
    );
    const tpsSection = renderSessionChart(
        "Speed",
        tpsChart,
        {
            key: "ps-tps-chart",
            color: "accent",
            running,
            latestRaw: tpsRaw,
            median: tpsMedian,
            formatValue: formatSpeed,
            warnAbove: null,
            warnMin: 5,
            hoverKey: (point) => "turn:" + point.turn.index,
            hoverStatus: (point) => {
                if (point.value === null) {
                    return { text: point.turn.noStreamed ? "no streamed time" : "no speed", warn: false };
                }
                return null;
            },
            runs,
            showNote: !tpsDrawn && ttftDrawn,
            footer: lastDrawn === "ps-tps-chart" ? footer : null,
        },
        env,
        v
    );

    const recentChildren = [
        ui.row(RECENT_HEAD, { key: "ps-recent-head" }, [
            ui.text("Recent turns", HEADING, { key: "title", grow: 1, minW: 0, truncate: true }),
            ui.row(
                RANGE_ROW,
                { key: "ps-range" },
                stats.RANGES.map((value) => rangeButton(v, env, value, range))
            ),
        ]),
        ttftSection,
        tpsSection,
    ];
    if (!ttftDrawn && !tpsDrawn) {
        recentChildren.push(ui.text("Charts start after 2 turns.", DETAIL, { key: "ps-charts-note" }));
    }
    const medianByModel = renderMedianByModel(analysis.byModel);
    if (medianByModel) recentChildren.push(medianByModel);
    const recent = ui.col(RECENT, { key: "ps-recent" }, recentChildren);

    const lastTurn = ui.col(SECTION, { key: "ps-last-turn" }, [
        ui.text("Last turn", HEADING, { key: "title" }),
        statGrid([
            ["Duration", latest.duration === null ? null : stats.formatDuration(latest.duration)],
            ["Steps", String(latest.steps)],
            ["Input", stats.formatTokens(latest.tokens.input)],
            ["Output", stats.formatTokens(latest.tokens.output)],
            ["Reasoning", stats.formatTokens(latest.tokens.reasoning)],
            ["Cache read", stats.formatTokens(latest.tokens.cacheRead)],
        ]),
    ]);

    const sessionChildren = [
        ui.text(entry.truncated ? "Loaded turns" : "Whole session", HEADING, { key: "title" }),
    ];
    if (entry.truncated) {
        sessionChildren.push(ui.text("Latest " + entry.loadedCount + " messages", DETAIL, { key: "note" }));
    }
    sessionChildren.push(
        statGrid([
            ["Turns", String(analysis.session.turns)],
            ["Cost", stats.formatCost(analysis.session.cost)],
            [
                "Cache hit",
                analysis.session.cacheHit === null ? null : stats.formatCacheHit(analysis.session.cacheHit),
            ],
            ["Output", stats.formatTokens(analysis.session.output)],
        ])
    );
    const sessionSection = ui.col(SECTION, { key: "ps-session" }, sessionChildren);

    const topExtra = [sessionModelCol(latest, session, entry, env)];
    if (entry.error) {
        topExtra.push(
            ui.text("Couldn't refresh. Showing the last loaded numbers.", DETAIL_WARNING, {
                key: "ps-refresh-error",
                wrap: true,
            })
        );
    }
    const top = headerCol(
        v,
        env,
        "session",
        { mobile, showRefresh: true, loading: !!(entry && entry.loading), key: "ps-top" },
        topExtra
    );

    return ui.col(ROOT, rootProps, [
        top,
        ui.box(RULE, { key: "ps-rule-1" }),
        recent,
        ui.box(RULE, { key: "ps-rule-2" }),
        lastTurn,
        ui.box(RULE, { key: "ps-rule-3" }),
        sessionSection,
    ]);
}

module.exports = {
    render,
    renderHeaderRow,
    headerCol,
    refreshButton,
    windowButton,
    renderMachineChart,
    modelLabels,
    modelDetail,
    peakOf,
    formatFirstToken,
    formatSpeed,
    DASH,
    ROOT,
    RULE,
    HEADER,
    HEADER_ROW,
    WIDE_SECTION,
    WINDOW_ROW,
    HEADING,
    BODY,
    BODY_WEAK,
    BODY_TABULAR,
    BODY_WEAK_TABULAR,
    BODY_WARNING,
    DETAIL,
    DETAIL_TABULAR,
    DETAIL_WARNING,
    LEAD,
    LEAD_MISSING,
    MEDIUM,
    MEDIUM_MISSING,
    MODEL_LIST,
    MODEL_LINE,
    MODEL_NAME,
    EMPTY,
    EMPTY_TEXT,
    ERROR_TEXT,
};
