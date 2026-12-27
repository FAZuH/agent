// Pure stats for the Provider Stats panel: message normalization, turn grouping,
// TTFT/TPS/duration/cache-hit formulas, medians, per-model rollup and formatting.

const DASH = "\u2013";
const RANGES = [10, 30, 100];
const WINDOWS = ["24h", "7d", "30d"];
const DEFAULT_WINDOW = "7d";
const CHART_HEIGHT = 64;
const CHART_ROW_H = 72;
const NAME_STRIP_H = 14;
const NAME_MIN_W = 40;
const MAX_BAR_W = 48;
const SLOT_W = 1;
const COL_PAD = SLOT_W * 2;
const MAX_COL_W = MAX_BAR_W + COL_PAD;
const MIN_BAR_W = 4;
const CAP_BARS_BELOW = 10;
const TOP_SESSIONS = 8;
const NICE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function finiteOrNull(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegative(value) {
    const n = finiteOrNull(value);
    return n !== null && n >= 0 ? n : 0;
}

function text(value) {
    return typeof value === "string" ? value : "";
}

function normalizeModel(raw) {
    if (!raw || typeof raw !== "object") return null;
    const nested = raw.model && typeof raw.model === "object" ? raw.model : null;
    const modelString = typeof raw.model === "string" ? raw.model : "";
    const providerID = text((nested && nested.providerID) || raw.providerID);
    const id = text((nested && nested.id) || raw.modelID || modelString);
    const variant = text((nested && nested.variant) || raw.variant);
    if (providerID.length === 0 && id.length === 0) return null;
    return { providerID, id, variant };
}

function normalizeTokens(raw) {
    const tokens = raw && typeof raw === "object" ? raw : {};
    const cache = tokens.cache && typeof tokens.cache === "object" ? tokens.cache : {};
    return {
        input: nonNegative(tokens.input),
        output: nonNegative(tokens.output),
        reasoning: nonNegative(tokens.reasoning),
        cacheRead: nonNegative(cache.read !== undefined ? cache.read : tokens.cacheRead),
        cacheWrite: nonNegative(cache.write !== undefined ? cache.write : tokens.cacheWrite),
    };
}

function normalizeMessage(raw) {
    if (!raw || typeof raw !== "object") return null;
    const time = raw.time && typeof raw.time === "object" ? raw.time : raw;
    return {
        id: text(raw.id),
        type: text(raw.type),
        created: finiteOrNull(time.created),
        firstToken: finiteOrNull(time.firstToken),
        streamed: finiteOrNull(time.streamed),
        completed: finiteOrNull(time.completed),
        model: normalizeModel(raw),
        tokens: normalizeTokens(raw.tokens),
        cost: nonNegative(raw.cost),
    };
}

function normalizeMessages(rawMessages) {
    const list = Array.isArray(rawMessages) ? rawMessages : [];
    const out = [];
    for (let i = 0; i < list.length; i += 1) {
        const message = normalizeMessage(list[i]);
        if (message) out.push({ message, order: i });
    }
    out.sort((a, b) => {
        const ca = a.message.created === null ? Infinity : a.message.created;
        const cb = b.message.created === null ? Infinity : b.message.created;
        if (ca !== cb) return ca - cb;
        return a.order - b.order;
    });
    return out.map((item) => item.message);
}

function buildTurns(messages) {
    const turns = [];
    let current = null;
    for (const message of messages) {
        if (message.type === "user") {
            current = { userCreated: message.created, steps: [] };
            turns.push(current);
            continue;
        }
        if (message.type !== "assistant") continue;
        // Assistant steps before the first loaded user message belong to a turn cut by the
        // page boundary; drop them rather than guess its start.
        if (!current) continue;
        current.steps.push(message);
    }
    return turns.filter((turn) => turn.steps.length > 0);
}

function countTurns(rawMessages) {
    return buildTurns(normalizeMessages(rawMessages)).length;
}

function turnTtft(turn) {
    for (const step of turn.steps) {
        if (step.firstToken !== null && step.created !== null) {
            return Math.max(0, step.firstToken - step.created);
        }
    }
    return null;
}

// Port of Rune's `tokens_per_second` (crates/opencode-kit/src/model/turn.rs): tokens are
// output + reasoning; each step counts from firstToken (else created) to streamed; a step
// without streamed makes the whole turn None; tokens and time are summed before dividing.
function turnTps(turn) {
    let steps = 0;
    let output = 0;
    let total = 0;
    for (const step of turn.steps) {
        steps += 1;
        if (step.streamed === null) return null;
        const start = step.firstToken !== null ? step.firstToken : step.created;
        if (start === null) return null;
        total += Math.max(0, step.streamed - start);
        output += step.tokens.output + step.tokens.reasoning;
    }
    if (steps === 0 || output === 0 || total <= 0) return null;
    return output / (total / 1000);
}

function firstCreated(turn) {
    let first = null;
    for (const step of turn.steps) {
        if (step.created !== null && (first === null || step.created < first)) first = step.created;
    }
    return first;
}

function turnDuration(turn) {
    const first = turn.userCreated !== null ? turn.userCreated : firstCreated(turn);
    if (first === null) return null;
    let last = null;
    for (const step of turn.steps) {
        if (step.completed !== null && (last === null || step.completed > last)) last = step.completed;
    }
    if (last === null) return null;
    return Math.max(0, last - first);
}

function turnTokens(turn) {
    const totals = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
    for (const step of turn.steps) {
        totals.input += step.tokens.input;
        totals.output += step.tokens.output;
        totals.reasoning += step.tokens.reasoning;
        totals.cacheRead += step.tokens.cacheRead;
        totals.cacheWrite += step.tokens.cacheWrite;
    }
    return totals;
}

function turnCost(turn) {
    let cost = 0;
    for (const step of turn.steps) cost += step.cost;
    return cost;
}

function turnModel(turn) {
    for (const step of turn.steps) {
        if (step.firstToken !== null && step.created !== null) {
            if (step.model) return step.model;
            break;
        }
    }
    for (const step of turn.steps) {
        if (step.model) return step.model;
    }
    return null;
}

function modelKey(model) {
    return model ? model.providerID + "/" + model.id : "";
}

function modelLabel(model) {
    if (!model) return "";
    return model.id || model.providerID;
}

function shortModelName(model) {
    const label = modelLabel(model);
    if (!label) return "";
    let name = label;
    if (name.startsWith("claude-")) name = name.slice("claude-".length);
    name = name.replace(/-\d{8}$/, "").replace(/-\d{4}-\d{2}-\d{2}$/, "");
    return name || label;
}

function modelRuns(turns) {
    const list = Array.isArray(turns) ? turns : [];
    const runs = [];
    const keys = new Set();
    let current = null;
    for (let i = 0; i < list.length; i += 1) {
        const turn = list[i];
        const model = turn && turn.model ? turn.model : null;
        const key = model ? modelKey(model) : null;
        if (key !== null) keys.add(key);
        if (!current) {
            current = { key: key || "", label: model ? shortModelName(model) : "", start: i, length: 1 };
            runs.push(current);
            continue;
        }
        if (key === null || key === current.key) {
            current.length += 1;
            continue;
        }
        current = { key, label: shortModelName(model), start: i, length: 1 };
        runs.push(current);
    }
    return { runs, show: keys.size > 1 };
}

function median(values) {
    const list = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
    if (list.length === 0) return null;
    const mid = Math.floor(list.length / 2);
    if (list.length % 2 === 1) return list[mid];
    return (list[mid - 1] + list[mid]) / 2;
}

function cacheHit(totals) {
    const denom = totals.input + totals.cacheRead + totals.cacheWrite;
    if (denom <= 0) return null;
    return totals.cacheRead / denom;
}

function metricsFor(turns) {
    return turns.map((turn, index) => {
        const lastStep = turn.steps[turn.steps.length - 1];
        const created = turn.userCreated !== null ? turn.userCreated : firstCreated(turn);
        return {
            index,
            userCreated: turn.userCreated,
            created,
            steps: turn.steps.length,
            ttft: turnTtft(turn),
            tps: turnTps(turn),
            noStreamed: turn.steps.some((step) => step.streamed === null),
            duration: turnDuration(turn),
            tokens: turnTokens(turn),
            cost: turnCost(turn),
            model: turnModel(turn),
            running: lastStep ? lastStep.completed === null : false,
        };
    });
}

function turnMetrics(rawMessages) {
    return metricsFor(buildTurns(normalizeMessages(rawMessages)));
}

function analyze(rawMessages, range) {
    const messages = normalizeMessages(rawMessages);
    const turns = buildTurns(messages);
    const metrics = metricsFor(turns);
    const limit = typeof range === "number" && range > 0 ? Math.floor(range) : 30;
    const rangeTurns = metrics.slice(-limit);
    const latest = metrics.length > 0 ? metrics[metrics.length - 1] : null;
    const sessionTotals = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
    let sessionCost = 0;
    for (const turn of metrics) {
        sessionTotals.input += turn.tokens.input;
        sessionTotals.output += turn.tokens.output;
        sessionTotals.reasoning += turn.tokens.reasoning;
        sessionTotals.cacheRead += turn.tokens.cacheRead;
        sessionTotals.cacheWrite += turn.tokens.cacheWrite;
        sessionCost += turn.cost;
    }
    const byModelMap = new Map();
    for (const turn of rangeTurns) {
        if (!turn.model) continue;
        const key = modelKey(turn.model);
        let group = byModelMap.get(key);
        if (!group) {
            group = {
                key,
                providerID: turn.model.providerID,
                id: turn.model.id,
                label: modelLabel(turn.model),
                turns: 0,
                ttftValues: [],
                tpsValues: [],
            };
            byModelMap.set(key, group);
        }
        group.turns += 1;
        if (turn.ttft !== null) group.ttftValues.push(turn.ttft);
        if (turn.tps !== null) group.tpsValues.push(turn.tps);
    }
    const byModel = Array.from(byModelMap.values())
        .map((group) => ({
            key: group.key,
            providerID: group.providerID,
            id: group.id,
            label: group.label,
            turns: group.turns,
            ttft: median(group.ttftValues),
            tps: median(group.tpsValues),
        }))
        .sort((a, b) => b.turns - a.turns || a.label.localeCompare(b.label));
    return {
        messages,
        turns: metrics,
        rangeTurns,
        latest,
        medians: {
            ttft: median(rangeTurns.map((turn) => turn.ttft)),
            tps: median(rangeTurns.map((turn) => turn.tps)),
        },
        session: {
            turns: metrics.length,
            cost: sessionCost,
            cacheHit: cacheHit(sessionTotals),
            output: sessionTotals.output,
            input: sessionTotals.input,
            reasoning: sessionTotals.reasoning,
            cacheRead: sessionTotals.cacheRead,
            cacheWrite: sessionTotals.cacheWrite,
        },
        byModel,
        hasSteps: metrics.length > 0,
    };
}

function niceTop(max) {
    if (!(max > 0)) return 1;
    const exponent = Math.floor(Math.log10(max));
    const base = Math.pow(10, exponent);
    for (const multiple of NICE_STEPS) {
        const value = multiple * base;
        if (value >= max - 1e-9 * base) return Number(value.toPrecision(12));
    }
    return 10 * base;
}

function layoutChart(points, innerWidth, total, capBars) {
    const available = Math.max(0, typeof innerWidth === "number" && innerWidth > 0 ? innerWidth : 320);
    const maxBars = Math.max(1, Math.floor(available / (MIN_BAR_W + COL_PAD)));
    const count = Math.max(1, Math.min(points.length, maxBars));
    const visible = points.slice(-count);
    const valid = visible.filter((point) => point.value !== null).map((point) => point.value);
    const top = valid.length > 0 ? niceTop(Math.max(...valid)) : 1;
    const capped = capBars !== false && count < CAP_BARS_BELOW;
    const totalCount = typeof total === "number" ? total : points.length;
    return {
        points: visible,
        top,
        count,
        total: totalCount,
        truncated: totalCount > count,
        validCount: valid.length,
        capped,
        barMaxW: capped ? MAX_BAR_W : null,
        maxColW: capped ? MAX_COL_W : null,
        colW: capped ? Math.min(MAX_COL_W, available / count) : available / count,
    };
}

function chart(rangeTurns, range, innerWidth, pick) {
    const limit = Math.max(1, Math.min(range, rangeTurns.length));
    const selected = rangeTurns.slice(-limit);
    const points = selected.map((turn) => {
        const value = pick(turn);
        return { turn, value: typeof value === "number" && Number.isFinite(value) ? value : null };
    });
    return layoutChart(points, innerWidth, rangeTurns.length);
}

function bucketChart(buckets, innerWidth) {
    const list = Array.isArray(buckets) ? buckets : [];
    const points = list.map((bucket) => ({
        turn: bucket,
        value: typeof bucket.output === "number" && Number.isFinite(bucket.output) ? bucket.output : null,
    }));
    return layoutChart(points, innerWidth, list.length, false);
}

function windowName(window) {
    return WINDOWS.includes(window) ? window : DEFAULT_WINDOW;
}

function windowLabel(window) {
    const w = windowName(window);
    if (w === "24h") return "24 hours";
    if (w === "30d") return "30 days";
    return "7 days";
}

function bucketLabel(start, kind) {
    const d = new Date(start);
    if (kind === "hour") return String(d.getHours()).padStart(2, "0") + ":00";
    if (kind === "day7") return WEEKDAYS[d.getDay()];
    return MONTHS[d.getMonth()] + " " + d.getDate();
}

function machineWindow(window, now) {
    const w = windowName(window);
    const current = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
    const base = new Date(current);
    const y = base.getFullYear();
    const m = base.getMonth();
    const d = base.getDate();
    const buckets = [];
    if (w === "24h") {
        const h = base.getHours();
        for (let i = 0; i < 24; i += 1) {
            const start = new Date(y, m, d, h - (23 - i), 0, 0, 0).getTime();
            const end = new Date(y, m, d, h - (23 - i) + 1, 0, 0, 0).getTime();
            buckets.push({ index: i, start, end, label: bucketLabel(start, "hour") });
        }
    } else {
        const count = w === "30d" ? 30 : 7;
        for (let i = 0; i < count; i += 1) {
            const start = new Date(y, m, d - (count - 1 - i), 0, 0, 0, 0).getTime();
            const end = new Date(y, m, d - (count - 1 - i) + 1, 0, 0, 0, 0).getTime();
            buckets.push({ index: i, start, end, label: bucketLabel(start, w === "7d" ? "day7" : "day30") });
        }
    }
    return {
        window: w,
        start: buckets[0].start,
        end: buckets[buckets.length - 1].end,
        unit: w === "24h" ? "hour" : "day",
        buckets,
    };
}

function machineStats(loaded, window, now) {
    const current = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
    const win = machineWindow(window, current);
    const list = Array.isArray(loaded) ? loaded : [];
    const totals = { cost: 0, output: 0, ttft: null, tps: null, turns: 0 };
    const ttftValues = [];
    const tpsValues = [];
    const byModelMap = new Map();
    const sessionMap = new Map();
    const buckets = win.buckets.map((bucket) => ({
        index: bucket.index,
        start: bucket.start,
        end: bucket.end,
        label: bucket.label,
        output: 0,
    }));
    for (const item of list) {
        if (!item || !item.session) continue;
        const session = item.session;
        const turns = Array.isArray(item.turns) ? item.turns : [];
        let sessionCost = 0;
        let sessionTurns = 0;
        for (const turn of turns) {
            if (!turn || typeof turn.created !== "number" || !Number.isFinite(turn.created)) continue;
            if (turn.created < win.start || turn.created > current) continue;
            sessionTurns += 1;
            totals.turns += 1;
            totals.cost += turn.cost;
            totals.output += turn.tokens.output;
            sessionCost += turn.cost;
            if (turn.ttft !== null) ttftValues.push(turn.ttft);
            if (turn.tps !== null) tpsValues.push(turn.tps);
            if (turn.model) {
                const key = modelKey(turn.model);
                let group = byModelMap.get(key);
                if (!group) {
                    group = {
                        key,
                        providerID: turn.model.providerID,
                        id: turn.model.id,
                        label: modelLabel(turn.model),
                        turns: 0,
                        ttftValues: [],
                        tpsValues: [],
                        cost: 0,
                    };
                    byModelMap.set(key, group);
                }
                group.turns += 1;
                group.cost += turn.cost;
                if (turn.ttft !== null) group.ttftValues.push(turn.ttft);
                if (turn.tps !== null) group.tpsValues.push(turn.tps);
            }
            for (const bucket of buckets) {
                if (turn.created >= bucket.start && turn.created < bucket.end) {
                    bucket.output += turn.tokens.output;
                    break;
                }
            }
        }
        if (sessionTurns > 0) {
            const key = session.key || (session.serverId || "local") + "|" + session.id;
            sessionMap.set(key, {
                key,
                serverId: session.serverId || "local",
                id: session.id,
                title: session.title || session.id,
                turns: sessionTurns,
                cost: sessionCost,
            });
        }
    }
    totals.ttft = median(ttftValues);
    totals.tps = median(tpsValues);
    const byModel = Array.from(byModelMap.values())
        .map((group) => ({
            key: group.key,
            providerID: group.providerID,
            id: group.id,
            label: group.label,
            turns: group.turns,
            ttft: median(group.ttftValues),
            tps: median(group.tpsValues),
            cost: group.cost,
        }))
        .sort((a, b) => b.cost - a.cost || b.turns - a.turns || a.label.localeCompare(b.label));
    const topSessions = Array.from(sessionMap.values())
        .sort((a, b) => b.cost - a.cost || b.turns - a.turns || a.title.localeCompare(b.title))
        .slice(0, TOP_SESSIONS);
    return {
        window: win.window,
        windowStart: win.start,
        windowEnd: win.end,
        totals,
        byModel,
        topSessions,
        buckets,
        hasActivity: totals.turns > 0,
    };
}

function barHeight(value, top) {
    if (typeof value !== "number" || !Number.isFinite(value) || !(top > 0)) return 2;
    return Math.max(2, Math.round((value / top) * CHART_HEIGHT));
}

function formatDuration(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms)) return DASH;
    const value = Math.max(0, ms);
    const rounded = Math.round(value);
    if (rounded < 1000) return rounded + " ms";
    const seconds = value / 1000;
    if (seconds < 10) {
        const fixed = seconds.toFixed(2);
        if (Number(fixed) < 10) return fixed + " s";
    }
    if (seconds < 60) {
        const fixed = seconds.toFixed(1);
        if (Number(fixed) < 60) return fixed + " s";
    }
    const total = Math.round(seconds);
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return minutes + "m " + String(rest).padStart(2, "0") + "s";
}

function formatTps(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return DASH;
    const v = Math.max(0, value);
    if (v < 100) {
        const fixed = v.toFixed(1);
        if (Number(fixed) < 100) return fixed;
    }
    return String(Math.round(v));
}

function formatTokens(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return DASH;
    const v = Math.max(0, value);
    if (v < 1000) {
        const rounded = Math.round(v);
        if (rounded < 1000) return String(rounded);
    }
    if (v < 10000) {
        const k = Math.round(v / 100) / 10;
        if (k < 10) return k.toFixed(1) + "k";
        return "10k";
    }
    if (v < 999500) return Math.round(v / 1000) + "k";
    return (v / 1000000).toFixed(1) + "M";
}

function formatCost(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return DASH;
    const v = Math.max(0, value);
    if (v === 0) return "$0.00";
    if (v < 0.01) return "<$0.01";
    return "$" + v.toFixed(2);
}

function formatCacheHit(ratio) {
    if (typeof ratio !== "number" || !Number.isFinite(ratio)) return DASH;
    const clamped = Math.max(0, Math.min(1, ratio));
    return Math.round(clamped * 100) + "%";
}

module.exports = {
    DASH,
    RANGES,
    WINDOWS,
    DEFAULT_WINDOW,
    CHART_HEIGHT,
    CHART_ROW_H,
    NAME_STRIP_H,
    NAME_MIN_W,
    MAX_BAR_W,
    SLOT_W,
    COL_PAD,
    MAX_COL_W,
    TOP_SESSIONS,
    normalizeModel,
    normalizeTokens,
    normalizeMessage,
    normalizeMessages,
    buildTurns,
    countTurns,
    turnTtft,
    turnTps,
    turnDuration,
    turnTokens,
    turnCost,
    turnModel,
    modelKey,
    modelLabel,
    shortModelName,
    modelRuns,
    median,
    cacheHit,
    analyze,
    turnMetrics,
    niceTop,
    chart,
    bucketChart,
    windowName,
    windowLabel,
    machineWindow,
    machineStats,
    barHeight,
    formatDuration,
    formatTps,
    formatTokens,
    formatCost,
    formatCacheHit,
};
