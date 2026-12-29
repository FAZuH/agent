// UI tree builders for the Provider Stats Machine page: header and window buttons, cost
// summary with three numbers, output chart, cost by model with share bars, top sessions,
// and states.

const ui = require("@opencode/ui");
const stats = require("./stats");
const view = require("./view");

const DASH = stats.DASH;

function renderProgress(machine, innerWidth) {
    const total = machine.total;
    const done = machine.done;
    const width = done > 0 ? Math.max(2, Math.round((innerWidth * done) / total)) : 0;
    return ui.col({ key: "ps-m-progress", w: "full", gap: 4 }, [
        ui.box({ key: "track", w: "full", h: 3, fill: "surface-2" }, [
            ui.box({ key: "fill", w: width, h: 3, fill: "accent" }),
        ]),
        ui.text(
            "Read " + done + " of " + total + " sessions. Totals are still rising.",
            view.DETAIL_TABULAR,
            { key: "text", wrap: true }
        ),
    ]);
}

function renderMachineCost(analysis, window, machine, loading) {
    const totals = analysis.totals;
    const label = (loading ? "Cost so far, last " : "Cost, last ") + stats.windowLabel(window);
    const detailParts = [totals.turns + (totals.turns === 1 ? " turn" : " turns")];
    if (!loading) {
        if (machine && machine.capped && machine.totalInWindow > 0) {
            detailParts.push("newest " + machine.total + " of " + machine.totalInWindow + " sessions");
        } else {
            const count = machine && typeof machine.totalInWindow === "number" ? machine.totalInWindow : 0;
            detailParts.push(count + (count === 1 ? " session" : " sessions"));
        }
    }
    const children = [
        ui.text(label, view.BODY_WEAK, { key: "label" }),
        ui.metric({
            key: "value",
            value: totals.cost,
            text: stats.formatCost(totals.cost),
            ...view.LEAD,
        }),
        ui.text(detailParts.join(" \u00b7 "), view.DETAIL_TABULAR, { key: "detail" }),
    ];
    if (machine && machine.failed > 0) {
        children.push(
            ui.text(
                machine.failed === 1
                    ? "1 session couldn't be loaded and is not counted."
                    : machine.failed + " sessions couldn't be loaded and are not counted.",
                view.DETAIL_WARNING,
                { key: "ps-m-failed", wrap: true }
            )
        );
    }
    return ui.col({ key: "ps-m-cost", w: "full", gap: 2 }, children);
}

function numberCell(key, label, raw, format) {
    const missing = raw === null || raw === undefined;
    return ui.col({ key, gap: 2, grow: 1, minW: 0 }, [
        ui.text(label, view.BODY_WEAK, { key: "label" }),
        missing
            ? ui.text(DASH, view.MEDIUM_MISSING, { key: "value" })
            : ui.text(format(raw), view.MEDIUM, { key: "value" }),
    ]);
}

function renderMachineNumbers(totals) {
    return ui.row({ key: "ps-m-numbers", w: "full", gap: 8, align: "start" }, [
        numberCell("ps-m-output", "Output", totals.output, (value) => stats.formatTokens(value)),
        numberCell("ps-m-first-token", "First token", totals.ttft, (value) => stats.formatDuration(value)),
        numberCell("ps-m-speed", "Speed", totals.tps, (value) => stats.formatTps(value) + " tok/s"),
    ]);
}

function renderMachineByModel(byModel, totalsCost, innerWidth) {
    if (byModel.length === 0) return null;
    const labels = view.modelLabels(byModel);
    const hasBars = totalsCost > 0;
    const rows = byModel.map((group, index) => {
        const children = [
            ui.row(view.MODEL_LINE, { key: "line" }, [
                ui.text(labels[index], view.MODEL_NAME, { key: "name" }),
                ui.text(stats.formatCost(group.cost), view.BODY_TABULAR, { key: "cost" }),
            ]),
        ];
        if (hasBars) {
            const width = group.cost > 0 ? Math.max(2, Math.round((innerWidth * group.cost) / totalsCost)) : 0;
            children.push(
                ui.box({ key: "track", w: "full", h: 3, fill: "surface-2" }, [
                    ui.box({ key: "share", w: width, h: 3, fill: "accent" }),
                ])
            );
        }
        const detail = view.modelDetail([
            group.ttft !== null ? stats.formatDuration(group.ttft) + " first token" : null,
            group.tps !== null ? stats.formatTps(group.tps) + " tok/s" : null,
            group.turns + (group.turns === 1 ? " turn" : " turns"),
        ]);
        if (detail) children.push(ui.text(detail, view.DETAIL_TABULAR, { key: "detail" }));
        return ui.col({ key: "m-model-" + group.key, w: "full", gap: 4 }, children);
    });
    return ui.col(view.MODEL_LIST, { key: "ps-m-models" }, [
        ui.text(hasBars ? "Cost by model" : "By model", view.HEADING, { key: "title" }),
    ].concat(rows));
}

function renderTopSessions(sessions, v, env) {
    if (sessions.length === 0) return null;
    const rows = sessions.map((session) => {
        const hoverKey = "session:" + session.key;
        const rowProps = {
            key: "m-session-" + session.key,
            w: "full",
            gap: 0,
            pad: 6,
            radius: 6,
            role: "button",
            onPress: v.Handler(() => env.onOpenSession(session.serverId, session.id)),
            onHover: v.Handler((event) => env.onHover(hoverKey, !!(event && event.entered))),
        };
        if (env.hover === hoverKey) rowProps.fill = "surface-2";
        return ui.col(rowProps, [
            ui.row(view.MODEL_LINE, { key: "line" }, [
                ui.text(session.title || session.id, view.MODEL_NAME, { key: "title" }),
                ui.text(stats.formatCost(session.cost), view.BODY_TABULAR, { key: "cost" }),
            ]),
            ui.text(
                session.turns + (session.turns === 1 ? " turn" : " turns"),
                view.DETAIL_TABULAR,
                { key: "turns" }
            ),
        ]);
    });
    return ui.col({ key: "ps-m-sessions", w: "full", gap: 4 }, [
        ui.text("Top sessions by cost", view.HEADING, { key: "title" }),
    ].concat(rows));
}

function render(env, v, options) {
    const width = typeof options.width === "number" ? options.width : 320;
    const tight = width < 420;
    const mobile = options.placement === "mobile";
    const rootProps = { key: "ps-root", pad: tight ? 8 : 12 };
    const innerWidth = Math.max(0, width - (tight ? 16 : 24));
    const machine = env.machine || {};
    const window = env.window;
    const analysis = env.machineAnalysis || null;
    const loading = !!machine.loading;
    const hasActivity = !!(analysis && analysis.hasActivity);
    const error = machine.error || null;

    const headerExtra = [];
    const windowChildren = [
        ui.row(
            view.WINDOW_ROW,
            { key: "ps-m-window-buttons" },
            stats.WINDOWS.map((value) => view.windowButton(v, env, value, env.window))
        ),
    ];
    const showUpdated = !loading && !error && machine.loadedAt > 0;
    if (showUpdated) {
        const clock = typeof env.clock === "function" ? env.clock(machine.loadedAt) : "";
        windowChildren.push(ui.text(clock ? "Updated " + clock : "Updated", view.DETAIL, { key: "ps-m-updated" }));
    }
    headerExtra.push(ui.row(view.HEADER_ROW, { key: "ps-m-window" }, windowChildren));
    if (loading && machine.total > 0 && hasActivity) {
        headerExtra.push(renderProgress(machine, innerWidth));
    }
    const top = view.headerCol(
        v,
        env,
        "machine",
        { mobile, showRefresh: !error, loading, key: "ps-m-top" },
        headerExtra
    );

    const children = [top];
    if (error) {
        children.push(
            ui.col(view.EMPTY, { key: "ps-m-error" }, [
                ui.text(error, view.ERROR_TEXT, { key: "text" }),
                ui.button({
                    key: "ps-m-retry",
                    text: "Retry",
                    variant: "neutral",
                    size: "small",
                    onPress: v.Handler(() => env.onRetry()),
                }),
            ])
        );
        return ui.col(view.ROOT, rootProps, children);
    }
    if (!hasActivity) {
        if (loading) {
            children.push(
                ui.col(view.EMPTY, { key: "ps-m-loading-empty" }, [
                    ui.loader({ key: "loader", size: 20 }),
                    ui.text("Reading sessions\u2026", view.EMPTY_TEXT, { key: "text" }),
                ])
            );
        } else {
            const emptyChildren = [
                ui.text("No activity in the last " + stats.windowLabel(window) + ".", view.EMPTY_TEXT, {
                    key: "text",
                }),
            ];
            if (machine.failed > 0) {
                emptyChildren.push(
                    ui.text(
                        machine.failed === 1
                            ? "1 session couldn't be loaded and is not counted."
                            : machine.failed + " sessions couldn't be loaded and are not counted.",
                        view.DETAIL_WARNING,
                        { key: "ps-m-failed", wrap: true }
                    )
                );
            }
            children.push(ui.col(view.EMPTY, { key: "ps-m-empty" }, emptyChildren));
        }
        return ui.col(view.ROOT, rootProps, children);
    }

    children.push(ui.box(view.RULE, { key: "ps-rule-1" }));
    children.push(
        ui.col(view.WIDE_SECTION, { key: "ps-m-summary" }, [
            renderMachineCost(analysis, window, machine, loading),
            renderMachineNumbers(analysis.totals),
            ui.text("First token and speed are medians.", view.DETAIL, { key: "ps-m-note" }),
        ])
    );
    const chart = stats.bucketChart(analysis.buckets, innerWidth);
    children.push(view.renderMachineChart(chart, window, env, v));
    const byModel = renderMachineByModel(analysis.byModel, analysis.totals.cost, innerWidth);
    if (byModel) {
        children.push(ui.box(view.RULE, { key: "ps-rule-2" }));
        children.push(byModel);
    }
    const topSessions = renderTopSessions(analysis.topSessions, v, env);
    if (topSessions) {
        children.push(ui.box(view.RULE, { key: "ps-rule-3" }));
        children.push(topSessions);
    }
    return ui.col(view.ROOT, rootProps, children);
}

module.exports = { render };
