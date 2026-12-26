// The pairwise run: two options on show, the one you keep stays on its side and the next
// option takes the other side, so a decision with n options takes n - 1 picks.
// A decision can be snoozed to the end of the queue or discarded without an answer.

function fresh() {
    return { left: 0, right: 1, next: 2, picks: [], skips: 0 };
}

function find(deck, id) {
    const decision = deck.decisions.find((item) => item.id === id);
    if (!decision) {
        throw new Error("Unknown decision " + id);
    }
    return decision;
}

function start(deck) {
    const runs = {};
    for (const decision of deck.decisions) {
        runs[decision.id] = fresh();
    }
    return { queue: deck.decisions.map((decision) => decision.id), runs, notes: {} };
}

// The decision on show and its run, or nothing once the queue is empty.
function current(deck, state) {
    const id = state.queue[0];
    if (!id) {
        return undefined;
    }
    return { decision: find(deck, id), run: state.runs[id] };
}

function pick(deck, state, side) {
    const now = current(deck, state);
    if (!now) {
        return state;
    }
    const decision = now.decision;
    const run = now.run;
    const winner = run[side];
    const picks = run.picks.concat([{
        left: decision.options[run.left].id,
        right: decision.options[run.right].id,
        chosen: decision.options[winner].id,
    }]);
    if (run.next >= decision.options.length) {
        const runs = Object.assign({}, state.runs);
        runs[decision.id] = Object.assign({}, run, { picks, chosen: winner });
        return Object.assign({}, state, { queue: state.queue.slice(1), runs });
    }
    const loser = side === "left" ? "right" : "left";
    const next = Object.assign({}, run, { picks, next: run.next + 1 });
    next[loser] = run.next;
    const runs = Object.assign({}, state.runs);
    runs[decision.id] = next;
    return Object.assign({}, state, { runs });
}

// Moves the current decision to the end of the queue.
function snooze(state) {
    const id = state.queue[0];
    const rest = state.queue.slice(1);
    if (!id || rest.length === 0) {
        return state;
    }
    const run = state.runs[id];
    const runs = Object.assign({}, state.runs);
    runs[id] = Object.assign({}, run, { skips: run.skips + 1 });
    return Object.assign({}, state, { queue: rest.concat([id]), runs });
}

// Drops the current decision without an answer.
function discard(state) {
    const id = state.queue[0];
    if (!id) {
        return state;
    }
    const runs = Object.assign({}, state.runs);
    runs[id] = Object.assign({}, runs[id], { skipped: true });
    return Object.assign({}, state, { queue: state.queue.slice(1), runs });
}

function reopen(state, id) {
    const queue = [id].concat(state.queue.filter((item) => item !== id));
    const runs = Object.assign({}, state.runs);
    runs[id] = fresh();
    return Object.assign({}, state, { queue, runs });
}

// Stores the free-text note for one decision, apart from its picks.
function note(state, id, text) {
    const notes = Object.assign({}, state.notes);
    notes[id] = text;
    return Object.assign({}, state, { notes });
}

// Picks made out of picks needed, so progress moves with every pick.
// A discarded decision counts as done.
function steps(deck, state) {
    let done = 0;
    let total = 0;
    for (const decision of deck.decisions) {
        const needed = decision.options.length - 1;
        const run = state.runs[decision.id];
        total += needed;
        done += run && (run.skipped || run.chosen !== undefined) ? needed : Math.min(run ? run.picks.length : 0, needed);
    }
    return { done, total };
}

// Decisions picked or discarded.
function handled(deck, state) {
    return deck.decisions.filter((decision) => {
        const run = state.runs[decision.id];
        return run && (run.skipped || run.chosen !== undefined);
    }).length;
}

// What was decided, with the options it was decided over.
function result(deck, state, decidedAt) {
    const outcomes = [];
    for (const decision of deck.decisions) {
        const run = state.runs[decision.id];
        if (!run || run.chosen === undefined) {
            continue;
        }
        const chosen = decision.options[run.chosen];
        const note = state.notes && state.notes[decision.id] ? state.notes[decision.id].trim() : "";
        const text = note;
        const outcome = {
            decision: decision.id,
            axis: decision.axis,
            question: decision.question,
            chosen: { id: chosen.id, title: chosen.title },
            rejected: decision.options.filter((option) => option.id !== chosen.id).map((option) => ({ id: option.id, title: option.title })),
            picks: run.picks,
            skips: run.skips,
        };
        if (chosen.tag) {
            outcome.chosen.tag = chosen.tag;
        }
        if (text) {
            outcome.note = text;
        }
        outcomes.push(outcome);
    }
    return { deck: deck.id, title: deck.title, decidedAt: (decidedAt || new Date()).toISOString(), outcomes };
}

module.exports = { start, current, pick, snooze, discard, reopen, note, steps, handled, result };
