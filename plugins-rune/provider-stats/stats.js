// Pure stats for the Provider Stats panel: message normalization, turn grouping,
// TTFT/TPS/duration/cache-hit formulas, medians, per-model rollup and formatting.

const DASH = "\u2013";
const RANGES = [10, 30, 100];
const CHART_HEIGHT = 64;
const MAX_BAR_W = 48;
const MIN_BAR_W = 4;
const BAR_GAP = 2;
const CAP_BARS_BELOW = 10;
const NICE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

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

function analyze(rawMessages, range) {
    const messages = normalizeMessages(rawMessages);
    const turns = buildTurns(messages);
    const metrics = turns.map((turn, index) => {
        const lastStep = turn.steps[turn.steps.length - 1];
        return {
            index,
            userCreated: turn.userCreated,
            steps: turn.steps.length,
            ttft: turnTtft(turn),
            tps: turnTps(turn),
            duration: turnDuration(turn),
            tokens: turnTokens(turn),
            cost: turnCost(turn),
            model: turnModel(turn),
            running: lastStep ? lastStep.completed === null : false,
        };
    });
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

function chart(rangeTurns, range, innerWidth, pick) {
    const available = Math.max(0, typeof innerWidth === "number" && innerWidth > 0 ? innerWidth : 320);
    const maxBars = Math.max(1, Math.floor((available + BAR_GAP) / (MIN_BAR_W + BAR_GAP)));
    const count = Math.max(1, Math.min(range, rangeTurns.length, maxBars));
    const visible = rangeTurns.slice(-count);
    const points = visible.map((turn) => {
        const value = pick(turn);
        return { turn, value: typeof value === "number" && Number.isFinite(value) ? value : null };
    });
    const valid = points.filter((point) => point.value !== null).map((point) => point.value);
    const top = valid.length > 0 ? niceTop(Math.max(...valid)) : 1;
    const capped = count < CAP_BARS_BELOW;
    return {
        points,
        top,
        count,
        total: rangeTurns.length,
        truncated: rangeTurns.length > count,
        validCount: valid.length,
        capped,
        barMaxW: capped ? MAX_BAR_W : null,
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
    CHART_HEIGHT,
    MAX_BAR_W,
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
    median,
    cacheHit,
    analyze,
    niceTop,
    chart,
    barHeight,
    formatDuration,
    formatTps,
    formatTokens,
    formatCost,
    formatCacheHit,
};
