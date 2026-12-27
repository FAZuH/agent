// Run with: node --test plugins-rune/provider-stats/stats.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const stats = require("./stats");

function user(created, id) {
    return { id: id || "u" + created, type: "user", time: { created } };
}

function assistant(created, opts) {
    const o = opts || {};
    const time = { created };
    if (o.firstToken !== undefined) time.firstToken = o.firstToken;
    if (o.streamed !== undefined) time.streamed = o.streamed;
    if (o.completed !== undefined) time.completed = o.completed;
    const message = {
        id: o.id || "a" + created,
        type: o.type || "assistant",
        time,
        cost: o.cost !== undefined ? o.cost : 0.01,
    };
    if (o.model !== undefined) message.model = o.model;
    else message.model = { id: "claude-x", providerID: "anthropic", variant: "high" };
    if (o.tokens !== undefined) message.tokens = o.tokens;
    else message.tokens = { input: 100, output: 200, reasoning: 50, cache: { read: 1000, write: 100 } };
    return message;
}

test("TTFT uses the first step with firstToken and skips steps without it", () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: undefined, streamed: 1300, completed: 1400 }),
        assistant(1500, { firstToken: 1800, streamed: 2300, completed: 2400 }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.latest.ttft, 300);
});

test("TTFT uses the first step's firstToken when the first step has one", () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1400, streamed: 2000, completed: 2100 }),
        assistant(2200, { firstToken: 2500, streamed: 3000, completed: 3100 }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.latest.ttft, 300);
});

test("TTFT is null when no step has firstToken and clamps a negative window to zero", () => {
    const none = stats.analyze([user(1000), assistant(1100, { streamed: 2000, completed: 2100 })], 30);
    assert.equal(none.latest.ttft, null);

    const early = stats.analyze([user(1000), assistant(1100, { firstToken: 900, streamed: 2000, completed: 2100 })], 30);
    assert.equal(early.latest.ttft, 0);
});

test("TPS ports tokens_per_second: output + reasoning over streamed - firstToken, summed before dividing", () => {
    const messages = [
        user(1000),
        assistant(1100, {
            firstToken: 1200,
            streamed: 1700,
            completed: 1800,
            tokens: { input: 10, output: 80, reasoning: 20, cache: { read: 0, write: 0 } },
        }),
        assistant(2000, {
            firstToken: 2100,
            streamed: 3600,
            completed: 3700,
            tokens: { input: 10, output: 500, reasoning: 100, cache: { read: 0, write: 0 } },
        }),
    ];
    const analysis = stats.analyze(messages, 30);
    // (100 + 600) tokens / (0.5 + 1.5) s = 350, not the mean of 200 and 400.
    assert.equal(analysis.latest.tps, 350);
});

test("TPS uses created when firstToken is missing", () => {
    const messages = [
        user(1000),
        assistant(1100, {
            firstToken: undefined,
            streamed: 2100,
            completed: 2200,
            tokens: { input: 10, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.latest.tps, 100);
});

test("TPS is null when a step lacks streamed (running step)", () => {
    const running = stats.analyze(
        [user(1000), assistant(1100, { firstToken: 1200, completed: undefined })],
        30
    );
    assert.equal(running.latest.tps, null);
    assert.equal(running.latest.running, true);

    const mixed = stats.analyze(
        [
            user(1000),
            assistant(1100, { firstToken: 1200, streamed: 1700, completed: 1800 }),
            assistant(2000, { firstToken: 2100, completed: undefined }),
        ],
        30
    );
    assert.equal(mixed.latest.tps, null);
});

test("TPS is null for a zero window and for zero output", () => {
    const zeroWindow = stats.analyze(
        [user(1000), assistant(1100, { firstToken: 1200, streamed: 1200, completed: 1300 })],
        30
    );
    assert.equal(zeroWindow.latest.tps, null);

    const backwards = stats.analyze(
        [user(1000), assistant(1100, { firstToken: 1500, streamed: 1200, completed: 1300 })],
        30
    );
    assert.equal(backwards.latest.tps, null);

    const zeroOutput = stats.analyze(
        [
            user(1000),
            assistant(1100, {
                firstToken: 1200,
                streamed: 2200,
                completed: 2300,
                tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            }),
        ],
        30
    );
    assert.equal(zeroOutput.latest.tps, null);
});

test("compaction messages are excluded from turns and sums", () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1200, streamed: 2200, completed: 2300 }),
        assistant(2400, {
            id: "compaction-1",
            type: "compaction",
            firstToken: 2500,
            streamed: 3500,
            completed: 3600,
            tokens: { input: 999, output: 999, reasoning: 999, cache: { read: 999, write: 999 } },
            cost: 9,
        }),
        user(4000),
        assistant(4100, { firstToken: 4200, streamed: 5200, completed: 5300 }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.turns.length, 2);
    assert.equal(analysis.latest.steps, 1);
    assert.equal(analysis.session.output, 400);
    assert.equal(analysis.session.cost, 0.02);
});

test("assistant steps before the first user message are dropped", () => {
    const messages = [
        assistant(500, { firstToken: 600, streamed: 1600, completed: 1700 }),
        user(2000),
        assistant(2100, { firstToken: 2200, streamed: 3200, completed: 3300 }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.turns.length, 1);
    assert.equal(analysis.latest.ttft, 100);
});

test("multi-model grouping uses the TTFT step's model, else the first step, and merges variants", () => {
    const messages = [
        user(1000),
        assistant(1100, {
            firstToken: 1200,
            streamed: 2200,
            completed: 2300,
            model: { id: "claude-x", providerID: "anthropic", variant: "high" },
        }),
        assistant(2400, {
            firstToken: 2500,
            streamed: 3500,
            completed: 3600,
            model: { id: "claude-x", providerID: "anthropic", variant: "low" },
        }),
        user(4000),
        assistant(4100, {
            streamed: 5200,
            completed: 5300,
            model: { id: "gpt-y", providerID: "openai" },
        }),
        assistant(5400, {
            firstToken: 5500,
            streamed: 6500,
            completed: 6600,
            model: { id: "gpt-y", providerID: "openai" },
        }),
        user(7000),
        assistant(7100, {
            streamed: 8200,
            completed: 8300,
            model: { id: "gpt-y", providerID: "openai" },
        }),
        assistant(8400, {
            streamed: 9400,
            completed: 9500,
            model: null,
        }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.byModel.length, 2);
    assert.equal(analysis.byModel[0].label, "gpt-y");
    assert.equal(analysis.byModel[0].turns, 2);
    assert.equal(analysis.byModel[1].label, "claude-x");
    assert.equal(analysis.byModel[1].turns, 1);
    assert.equal(analysis.byModel[1].ttft, 100);
});

test("turn model follows the TTFT step, not a later step with a model", () => {
    const messages = [
        user(1000),
        assistant(1100, {
            firstToken: undefined,
            streamed: 2000,
            completed: 2100,
            model: { id: "gpt-y", providerID: "openai" },
        }),
        assistant(2200, {
            firstToken: 2300,
            streamed: 3000,
            completed: 3100,
            model: null,
        }),
        assistant(3200, {
            firstToken: 3300,
            streamed: 4000,
            completed: 4100,
            model: { id: "claude-x", providerID: "anthropic" },
        }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.latest.model.id, "gpt-y");
});

test("flat model fields are normalized", () => {
    const message = assistant(1100, {
        model: undefined,
        firstToken: 1200,
        streamed: 2200,
        completed: 2300,
    });
    delete message.model;
    message.modelID = "gpt-y";
    message.providerID = "openai";
    message.variant = "low";
    const analysis = stats.analyze([user(1000), message], 30);
    assert.deepEqual(analysis.latest.model, { providerID: "openai", id: "gpt-y", variant: "low" });
});

test("cache hit is cache.read over input + cache.read + cache.write", () => {
    const messages = [
        user(1000),
        assistant(1100, {
            firstToken: 1200,
            streamed: 2200,
            completed: 2300,
            tokens: { input: 100, output: 200, reasoning: 50, cache: { read: 800, write: 100 } },
        }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.session.cacheHit, 0.8);
    assert.equal(stats.formatCacheHit(analysis.session.cacheHit), "80%");

    const empty = stats.analyze(
        [
            user(1000),
            assistant(1100, {
                firstToken: 1200,
                streamed: 2200,
                completed: 2300,
                tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            }),
        ],
        30
    );
    assert.equal(empty.session.cacheHit, null);
});

test("duration is last completed minus first created", () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1200, streamed: 2200, completed: 3000 }),
        assistant(4000, { firstToken: 4100, streamed: 5000, completed: 5000 }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.latest.duration, 4000);

    const running = stats.analyze([user(1000), assistant(1100, { firstToken: 1200 })], 30);
    assert.equal(running.latest.duration, null);
});

test("medians average the middle two for even counts", () => {
    assert.equal(stats.median([4, 1, 3, 2]), 2.5);
    assert.equal(stats.median([3, 1, 2]), 2);
    assert.equal(stats.median([]), null);
    assert.equal(stats.median([null, undefined, NaN]), null);
});

test("range applies to charts, medians and by model while session sums use all loaded messages", () => {
    const messages = [];
    for (let i = 0; i < 40; i += 1) {
        const base = 1000 + i * 10000;
        messages.push(user(base));
        messages.push(
            assistant(base + 100, {
                firstToken: base + 200 + i * 10,
                streamed: base + 1200,
                completed: base + 1300,
                tokens: { input: 10, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
                cost: 0.01,
            })
        );
    }
    const analysis = stats.analyze(messages, 10);
    assert.equal(analysis.turns.length, 40);
    assert.equal(analysis.rangeTurns.length, 10);
    assert.equal(analysis.session.turns, 40);
    assert.equal(analysis.session.output, 4000);
    assert.ok(Math.abs(analysis.session.cost - 0.4) < 1e-9);
    assert.equal(analysis.byModel[0].turns, 10);
});

test("formatting matches the panel rules", () => {
    assert.equal(stats.formatDuration(840), "840 ms");
    assert.equal(stats.formatDuration(1240), "1.24 s");
    assert.equal(stats.formatDuration(18200), "18.2 s");
    assert.equal(stats.formatDuration(59940), "59.9 s");
    assert.equal(stats.formatDuration(59960), "1m 00s");
    assert.equal(stats.formatDuration(119600), "2m 00s");
    assert.equal(stats.formatDuration(125000), "2m 05s");
    assert.equal(stats.formatDuration(null), "\u2013");

    assert.equal(stats.formatTps(7.4), "7.4");
    assert.equal(stats.formatTps(68.4), "68.4");
    assert.equal(stats.formatTps(142), "142");
    assert.equal(stats.formatTps(null), "\u2013");

    assert.equal(stats.formatTokens(999), "999");
    assert.equal(stats.formatTokens(999.4), "999");
    assert.equal(stats.formatTokens(999.6), "1.0k");
    assert.equal(stats.formatTokens(1400), "1.4k");
    assert.equal(stats.formatTokens(9949), "9.9k");
    assert.equal(stats.formatTokens(9950), "10k");
    assert.equal(stats.formatTokens(9999), "10k");
    assert.equal(stats.formatTokens(88000), "88k");
    assert.equal(stats.formatTokens(1200000), "1.2M");

    assert.equal(stats.formatCost(0), "$0.00");
    assert.equal(stats.formatCost(0.004), "<$0.01");
    assert.equal(stats.formatCost(1.42), "$1.42");

    assert.equal(stats.formatCacheHit(0.94), "94%");
    assert.equal(stats.formatCacheHit(null), "\u2013");
});

test("chart narrows the bar count to the width and keeps the newest turns", () => {
    const turns = [];
    for (let i = 0; i < 30; i += 1) turns.push({ index: i, ttft: 1000 + i, tps: 50 });
    const narrow = stats.chart(turns, 30, 176, (turn) => turn.ttft);
    assert.equal(narrow.count, 29);
    assert.equal(narrow.points.length, 29);
    assert.equal(narrow.truncated, true);
    assert.equal(narrow.total, 30);
    assert.equal(narrow.capped, false);
    assert.equal(narrow.barMaxW, null);
    assert.equal(narrow.points[0].turn.index, 1);
    assert.equal(narrow.points[28].turn.index, 29);

    const wide = stats.chart(turns, 30, 576, (turn) => turn.ttft);
    assert.equal(wide.count, 30);
    assert.equal(wide.truncated, false);
    assert.equal(wide.capped, false);
    assert.equal(wide.barMaxW, null);

    const range10 = stats.chart(turns, 10, 576, (turn) => turn.ttft);
    assert.equal(range10.count, 10);
    assert.equal(range10.capped, false);
    assert.equal(range10.points[0].turn.index, 20);

    const range100 = stats.chart(turns, 100, 576, (turn) => turn.ttft);
    assert.equal(range100.count, 30);
    assert.equal(range100.total, 30);
});

test("chart caps bars at 48 px and left-aligns when fewer than 10 turns", () => {
    const turns = [];
    for (let i = 0; i < 5; i += 1) turns.push({ index: i, ttft: 1000 + i, tps: 50 });
    const five = stats.chart(turns, 10, 576, (turn) => turn.ttft);
    assert.equal(five.count, 5);
    assert.equal(five.capped, true);
    assert.equal(five.barMaxW, 48);
    assert.equal(five.points.length, 5);

    const nine = stats.chart(turns.concat(turns.slice(0, 4).map((t, i) => ({ index: 5 + i, ttft: 1000 }))), 10, 576, (turn) => turn.ttft);
    assert.equal(nine.count, 9);
    assert.equal(nine.capped, true);
    assert.equal(nine.barMaxW, 48);

    const ten = stats.chart(
        turns.concat(turns.map((t, i) => ({ index: 5 + i, ttft: 1000 }))),
        10,
        576,
        (turn) => turn.ttft
    );
    assert.equal(ten.count, 10);
    assert.equal(ten.capped, false);
    assert.equal(ten.barMaxW, null);
});

test("chart top uses 1/1.5/2/2.5/3/4/5/6/8/10 times a power of ten and missing values stay null", () => {
    assert.equal(stats.niceTop(3.2), 4);
    assert.equal(stats.niceTop(100), 100);
    assert.equal(stats.niceTop(101), 150);
    assert.equal(stats.niceTop(230), 250);
    assert.equal(stats.niceTop(500), 500);
    assert.equal(stats.niceTop(501), 600);
    assert.equal(stats.niceTop(0.3), 0.3);
    assert.equal(stats.niceTop(1.2), 1.5);
    assert.equal(stats.niceTop(2.1), 2.5);
    assert.equal(stats.niceTop(3.1), 4);
    assert.equal(stats.niceTop(4.1), 5);
    assert.equal(stats.niceTop(5.1), 6);
    assert.equal(stats.niceTop(6.5), 8);
    assert.equal(stats.niceTop(8.5), 10);
    assert.equal(stats.niceTop(0), 1);

    const turns = [
        { index: 0, ttft: null },
        { index: 1, ttft: 10 },
        { index: 2, ttft: 20 },
    ];
    const chart = stats.chart(turns, 30, 576, (turn) => turn.ttft);
    assert.equal(chart.points[0].value, null);
    assert.equal(chart.validCount, 2);
    assert.equal(chart.top, 20);
    assert.equal(stats.barHeight(0, 20), 2);
    assert.equal(stats.barHeight(20, 20), 64);
});

test("latest turn running state keeps TTFT once firstToken is stored", () => {
    const messages = [
        user(1000),
        assistant(1100, { firstToken: 1400, streamed: undefined, completed: undefined }),
    ];
    const analysis = stats.analyze(messages, 30);
    assert.equal(analysis.latest.running, true);
    assert.equal(analysis.latest.ttft, 300);
    assert.equal(analysis.latest.tps, null);
});
