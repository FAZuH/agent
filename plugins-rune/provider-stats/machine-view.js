// UI tree builders for the Provider Stats Machine page: header and window buttons, 2x2
// summary cards, output-tokens bar chart, by-model table, top sessions, and states.

const ui = require("@opencode/ui");
const stats = require("./stats");
const view = require("./view");

const DASH = stats.DASH;

function renderMachineCards(analysis, window) {
    const caption = "last " + stats.windowLabel(window);
    const totals = analysis.totals;
    return [
        ui.row(view.HERO_ROW, { key: "ps-m-cards-1" }, [
            view.heroCard("ps-m-cost", "Cost", totals.cost, stats.formatCost(totals.cost), caption),
            view.heroCard("ps-m-output", "Output", totals.output, stats.formatTokens(totals.output), caption),
        ]),
        ui.row(view.HERO_ROW, { key: "ps-m-cards-2" }, [
            view.heroCard(
                "ps-m-ttft",
                "Median TTFT",
                totals.ttft,
                totals.ttft === null ? DASH : stats.formatDuration(totals.ttft),
                caption
            ),
            view.heroCard(
                "ps-m-tps",
                "Median TPS",
                totals.tps,
                totals.tps === null ? DASH : stats.formatTps(totals.tps) + " tok/s",
                caption
            ),
        ]),
    ];
}

function renderMachineByModel(byModel, tight) {
    if (byModel.length === 0) return null;
    const headCells = [
        ui.text("Model", view.TABLE_HEAD, { key: "model", grow: 1, minW: 0 }),
        ui.text("TTFT", view.TABLE_HEAD, { key: "ttft", w: view.TTFT_W, textAlign: "end" }),
        ui.text("TPS", view.TABLE_HEAD, { key: "tps", w: view.TPS_W, textAlign: "end" }),
    ];
    if (!tight) {
        headCells.push(ui.text("Turns", view.TABLE_HEAD, { key: "turns", w: view.TURNS_W, textAlign: "end" }));
    }
    headCells.push(ui.text("Cost", view.TABLE_HEAD, { key: "cost", w: view.COST_W, textAlign: "end" }));
    const head = ui.row(view.TABLE_ROW, { key: "m-model-head" }, headCells);
    const rows = byModel.map((group) => {
        const cells = [
            ui.text(group.label, view.TABLE_MODEL),
            group.ttft === null
                ? ui.text(DASH, view.TABLE_CELL_MISSING, { w: view.TTFT_W, textAlign: "end" })
                : ui.text(stats.formatDuration(group.ttft), view.TABLE_CELL, {
                      w: view.TTFT_W,
                      textAlign: "end",
                  }),
            group.tps === null
                ? ui.text(DASH, view.TABLE_CELL_MISSING, { w: view.TPS_W, textAlign: "end" })
                : ui.text(stats.formatTps(group.tps), view.TABLE_CELL, { w: view.TPS_W, textAlign: "end" }),
        ];
        if (!tight) {
            cells.push(ui.text(String(group.turns), view.TABLE_CELL, { w: view.TURNS_W, textAlign: "end" }));
        }
        cells.push(ui.text(stats.formatCost(group.cost), view.TABLE_CELL, { w: view.COST_W, textAlign: "end" }));
        return ui.row(view.TABLE_ROW, { key: "m-model-" + group.key }, cells);
    });
    return ui.col(view.SECTION, { key: "ps-m-models" }, [
        ui.text("By model", view.SECTION_TITLE, { key: "title" }),
        head,
    ].concat(rows));
}

function renderTopSessions(sessions, tight, v, env) {
    if (sessions.length === 0) return null;
    const headCells = [ui.text("Session", view.TABLE_HEAD, { key: "session", grow: 1, minW: 0 })];
    if (!tight) {
        headCells.push(ui.text("Turns", view.TABLE_HEAD, { key: "turns", w: view.TURNS_W, textAlign: "end" }));
    }
    headCells.push(ui.text("Cost", view.TABLE_HEAD, { key: "cost", w: view.COST_W, textAlign: "end" }));
    const head = ui.row(view.TABLE_ROW, { key: "m-session-head" }, headCells);
    const rows = sessions.map((session) => {
        const cells = [ui.text(session.title || session.id, view.TABLE_MODEL)];
        if (!tight) {
            cells.push(ui.text(String(session.turns), view.TABLE_CELL, { w: view.TURNS_W, textAlign: "end" }));
        }
        cells.push(ui.text(stats.formatCost(session.cost), view.TABLE_CELL, { w: view.COST_W, textAlign: "end" }));
        return ui.row(
            view.SESSION_ROW,
            {
                key: "m-session-" + session.key,
                onPress: v.Handler(() => env.onOpenSession(session.serverId, session.id)),
            },
            cells
        );
    });
    return ui.col(view.SECTION, { key: "ps-m-sessions" }, [
        ui.text("Top sessions", view.SECTION_TITLE, { key: "title" }),
        head,
    ].concat(rows));
}

function renderMachineFooter(v, env, machine) {
    const parts = [];
    if (machine && machine.loadedAt) {
        const clock = typeof env.clock === "function" ? env.clock(machine.loadedAt) : "";
        parts.push(clock ? "Updated " + clock : "Updated");
    }
    return ui.row(view.FOOTER, { key: "ps-m-footer" }, [
        ui.text(parts.join(" \u00b7 "), view.FOOTER_TEXT, { key: "text" }),
        ui.button({
            key: "ps-m-refresh",
            text: "Refresh",
            variant: "ghost-muted",
            size: "small",
            loading: !!(machine && machine.loading),
            disabled: !!(machine && machine.loading),
            onPress: v.Handler(() => env.onRefresh()),
        }),
    ]);
}

function loadingText(machine) {
    if (machine && machine.total > 0) {
        return "Loading " + machine.done + " of " + machine.total + " sessions\u2026";
    }
    return "Loading sessions\u2026";
}

function render(env, v, options) {
    const width = typeof options.width === "number" ? options.width : 320;
    const tight = width < 420;
    const rootProps = { key: "ps-root", pad: tight ? 8 : 12 };
    const machine = env.machine || {};
    const window = env.window;
    const analysis = env.machineAnalysis || null;
    const children = [view.topBlock(v, env, "machine", env.range, false, "", machine)];
    if (machine.error) {
        children.push(
            ui.col(view.ERROR_ROW, { key: "ps-m-error" }, [
                ui.text(machine.error, view.ERROR_TEXT, { key: "text" }),
                ui.row(view.ERROR_ACTIONS, { key: "ps-m-error-actions" }, [
                    ui.button({
                        key: "ps-m-retry",
                        text: "Retry",
                        variant: "neutral",
                        size: "small",
                        onPress: v.Handler(() => env.onRetry()),
                    }),
                ]),
            ])
        );
        return ui.col(view.ROOT, rootProps, children);
    }
    const notes = [];
    if (machine.loading && machine.total > 0 && analysis && analysis.hasActivity) {
        notes.push(ui.text(loadingText(machine), view.NOTE, { key: "ps-m-loading" }));
    }
    if (machine.failed > 0) {
        notes.push(
            ui.text(
                machine.failed + (machine.failed === 1 ? " session" : " sessions") + " could not be loaded",
                view.NOTE,
                { key: "ps-m-failed" }
            )
        );
    }
    if (machine.capped && machine.totalInWindow > 0) {
        notes.push(
            ui.text("50 most recent of " + machine.totalInWindow + " sessions", view.NOTE, { key: "ps-m-capped" })
        );
    }
    if (notes.length > 0) children.push(ui.col(view.SECTION, { key: "ps-m-notes" }, notes));
    if (!analysis || !analysis.hasActivity) {
        if (machine.loading) {
            children.push(
                ui.col(view.EMPTY, { key: "ps-m-loading-empty" }, [
                    ui.loader({ key: "loader", size: 20 }),
                    ui.text(loadingText(machine), view.EMPTY_TEXT, { key: "text" }),
                ])
            );
        } else {
            children.push(
                ui.col(view.EMPTY, { key: "ps-m-empty" }, [
                    ui.text("No activity in the last " + stats.windowLabel(window) + ".", view.EMPTY_TEXT, {
                        key: "text",
                    }),
                ])
            );
        }
        children.push(renderMachineFooter(v, env, machine));
        return ui.col(view.ROOT, rootProps, children);
    }
    const cards = renderMachineCards(analysis, window);
    const innerWidth = Math.max(0, width - (tight ? 16 : 24));
    const chart = stats.bucketChart(analysis.buckets, innerWidth);
    const chartTitle = window === "24h" ? "Output per hour" : "Output per day";
    const bucketReadout = (point) => ({
        text:
            point.turn.label +
            " \u00b7 " +
            stats.formatTokens(point.value === null ? 0 : point.value) +
            " tokens",
        model: "",
    });
    const chartSection = view.renderChart(
        chartTitle,
        chart,
        {
            key: "ps-m-chart",
            color: "accent",
            warnAbove: null,
            warnMin: 5,
            markers: false,
            hoverKey: (point) => "bucket:" + point.turn.index,
            readout: bucketReadout,
            columnLabel: (point) => bucketReadout(point).text,
            maxLabel: (top) => "max " + stats.formatTokens(top),
            axisLeft: chart.points.length > 0 ? chart.points[0].turn.label : "",
            axisRight: "now",
        },
        env,
        v
    );
    const byModel = renderMachineByModel(analysis.byModel, tight);
    const topSessions = renderTopSessions(analysis.topSessions, tight, v, env);
    children.push(cards[0], cards[1], chartSection);
    if (byModel) children.push(byModel);
    if (topSessions) children.push(topSessions);
    children.push(renderMachineFooter(v, env, machine));
    return ui.col(view.ROOT, rootProps, children);
}

module.exports = { render };
