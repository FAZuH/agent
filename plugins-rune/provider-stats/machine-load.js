// Bounded machine-wide loader for the Provider Stats Machine page: lists sessions across
// servers, keeps the newest 50 inside the window, reads up to 300 messages per session in
// 4-message pages with concurrency 4, and caches turn metrics by serverId|id and session version.

const stats = require("./stats");

const PAGE_LIMIT = 4;
const MAX_MESSAGES = 300;
const MAX_PAGES = MAX_MESSAGES / PAGE_LIMIT;
const MAX_SESSIONS = 50;
const CACHE_LIMIT = 50;
const CONCURRENCY = 4;
const MIN_RELOAD_MS = 60 * 1000;

function errorText(response) {
    const status = response && typeof response.status === "number" ? response.status : 0;
    if (status > 0) return "Couldn't load sessions \u00b7 HTTP " + status;
    const raw =
        response && response.error
            ? String(response.error)
            : response && response.message
              ? String(response.message)
              : "";
    const match = raw.match(/http status: (\d{3})/);
    return match ? "Couldn't load sessions \u00b7 HTTP " + match[1] : "Couldn't load sessions";
}

function rawCreated(raw) {
    const time = raw && raw.time && typeof raw.time === "object" ? raw.time : raw;
    const created = time ? time.created : null;
    return typeof created === "number" && Number.isFinite(created) ? created : null;
}

function oldestCreated(data) {
    let oldest = null;
    for (const raw of data) {
        const created = rawCreated(raw);
        if (created !== null && (oldest === null || created < oldest)) oldest = created;
    }
    return oldest;
}

function appendNormalized(rawData, seen, orderRef, out) {
    for (const raw of Array.isArray(rawData) ? rawData : []) {
        if (!raw || typeof raw !== "object") continue;
        const id = typeof raw.id === "string" ? raw.id : "";
        if (id) {
            if (seen.has(id)) continue;
            seen.add(id);
        }
        const message = stats.normalizeMessage(raw);
        if (message) out.push({ message, order: orderRef.next++ });
    }
}

function sortNormalized(entries) {
    entries.sort((a, b) => {
        const ca = a.message.created === null ? Infinity : a.message.created;
        const cb = b.message.created === null ? Infinity : b.message.created;
        if (ca !== cb) return ca - cb;
        return a.order - b.order;
    });
    return entries.map((item) => item.message);
}

function listSessions(Sessions) {
    if (!Sessions || typeof Sessions.List !== "function") return [];
    const attempts = [{ server: "*" }, {}, undefined];
    let lastError = null;
    for (const options of attempts) {
        try {
            const result = options === undefined ? Sessions.List() : Sessions.List(options);
            if (Array.isArray(result)) return result;
        } catch (error) {
            lastError = error;
        }
    }
    if (lastError) throw lastError;
    return [];
}

function dedupeSessions(list) {
    const seen = new Set();
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
        if (!raw || typeof raw !== "object") continue;
        const id = typeof raw.id === "string" ? raw.id : "";
        if (!id) continue;
        const serverId =
            typeof raw.serverId === "string" && raw.serverId.length > 0 ? raw.serverId : "local";
        const key = serverId + "|" + id;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(Object.assign({}, raw, { serverId, key }));
    }
    return out;
}

function updatedOf(session) {
    return session && typeof session.updated === "number" && Number.isFinite(session.updated) ? session.updated : null;
}

function sessionVersion(session) {
    if (session && typeof session.messagesVersion === "number" && Number.isFinite(session.messagesVersion)) {
        return session.messagesVersion;
    }
    if (session && typeof session.version === "number" && Number.isFinite(session.version)) {
        return session.version;
    }
    return null;
}

async function runPool(items, limit, worker, isStale) {
    let next = 0;
    const workers = [];
    const count = Math.min(limit, items.length);
    for (let i = 0; i < count; i += 1) {
        workers.push(
            (async () => {
                while (true) {
                    if (isStale()) return;
                    const index = next;
                    next += 1;
                    if (index >= items.length) return;
                    await worker(items[index], index);
                }
            })()
        );
    }
    await Promise.all(workers);
}

function createMachineLoader(deps) {
    const Sessions = deps.Sessions;
    const Server = deps.Server;
    const onUpdate = typeof deps.onUpdate === "function" ? deps.onUpdate : () => {};
    const nowFn = typeof deps.now === "function" ? deps.now : () => Date.now();
    const cache = new Map();
    let generation = 0;
    let lastLoadAt = 0;
    const state = {
        loading: false,
        loadedAt: 0,
        error: null,
        failed: 0,
        done: 0,
        total: 0,
        totalInWindow: 0,
        capped: false,
        results: [],
        window: stats.DEFAULT_WINDOW,
        windowStart: 0,
        version: 0,
    };

    function bump() {
        state.version += 1;
        onUpdate();
    }

    async function fetchPage(session, cursor) {
        const base = "/api/session/" + Server.EncodeUri(session.id) + "/message?limit=" + PAGE_LIMIT;
        const path = cursor ? base + "&cursor=" + Server.EncodeUri(cursor) : base + "&order=desc";
        const options = session.serverId ? { server: session.serverId } : undefined;
        const response = await Server.RequestAsync("GET", path, null, options);
        if (!response || !response.ok) {
            return { ok: false, error: errorText(response) };
        }
        const payload = response.json;
        const data = payload && Array.isArray(payload.data) ? payload.data : Array.isArray(payload) ? payload : null;
        if (!data) return { ok: false, error: "Invalid server response" };
        const next = payload && payload.cursor && typeof payload.cursor === "object" ? payload.cursor.next : null;
        return { ok: true, data, cursor: typeof next === "string" && next.length > 0 ? next : null };
    }

    async function fetchSessionTurns(session, windowStart) {
        const seen = new Set();
        const entries = [];
        const orderRef = { next: 0 };
        let cursor = null;
        for (let i = 0; i < MAX_PAGES; i += 1) {
            const page = await fetchPage(session, cursor);
            if (!page.ok) return page;
            const data = page.data;
            const oldest = oldestCreated(data);
            appendNormalized(data, seen, orderRef, entries);
            page.data = null;
            if (oldest !== null && oldest <= windowStart) break;
            cursor = page.cursor;
            if (!cursor) break;
        }
        return { ok: true, turns: stats.turnMetrics(sortNormalized(entries)) };
    }

    function cacheGet(key) {
        const cached = cache.get(key);
        if (!cached) return null;
        cache.delete(key);
        cache.set(key, cached);
        return cached;
    }

    function cacheSet(key, value) {
        if (cache.has(key)) cache.delete(key);
        cache.set(key, value);
        while (cache.size > CACHE_LIMIT) {
            const oldestKey = cache.keys().next().value;
            cache.delete(oldestKey);
        }
    }

    function applySuccess(gen, session, turns) {
        if (gen !== generation) return;
        state.results.push({ session, turns });
        state.done += 1;
        bump();
    }

    function applyFailure(gen) {
        if (gen !== generation) return;
        state.failed += 1;
        state.done += 1;
        bump();
    }

    async function loadSession(gen, session, windowStart) {
        const key = session.key;
        const version = sessionVersion(session);
        const cached = cacheGet(key);
        if (cached && version !== null && cached.version === version && cached.from <= windowStart) {
            applySuccess(gen, session, cached.turns);
            return { ok: true };
        }
        let result;
        try {
            result = await fetchSessionTurns(session, windowStart);
        } catch (error) {
            result = { ok: false, error: errorText(error) };
        }
        if (result.ok && version !== null) {
            cacheSet(key, { version, from: windowStart, turns: result.turns });
        }
        if (gen !== generation) return result;
        if (!result.ok) {
            applyFailure(gen);
            return result;
        }
        applySuccess(gen, session, result.turns);
        return result;
    }

    async function run(gen, win) {
        let sessions;
        try {
            sessions = listSessions(Sessions);
        } catch (error) {
            if (gen !== generation) return;
            state.loading = false;
            state.error = errorText(error);
            bump();
            return;
        }
        if (gen !== generation) return;
        const unique = dedupeSessions(sessions);
        const inWindow = unique.filter((session) => {
            const updated = updatedOf(session);
            return updated !== null && updated >= win.start;
        });
        inWindow.sort((a, b) => (updatedOf(b) || 0) - (updatedOf(a) || 0) || a.key.localeCompare(b.key));
        const selected = inWindow.slice(0, MAX_SESSIONS);
        state.totalInWindow = inWindow.length;
        state.capped = inWindow.length > MAX_SESSIONS;
        state.total = selected.length;
        bump();
        if (selected.length === 0) {
            state.loading = false;
            state.loadedAt = nowFn();
            bump();
            return;
        }
        let failureError = null;
        await runPool(
            selected,
            CONCURRENCY,
            async (session) => {
                if (gen !== generation) return;
                const result = await loadSession(gen, session, win.start);
                if (result && !result.ok && !failureError) failureError = result.error || null;
            },
            () => gen !== generation
        );
        if (gen !== generation) return;
        state.loading = false;
        state.loadedAt = nowFn();
        if (state.failed > 0 && state.results.length === 0) {
            state.error = failureError || "Couldn't load sessions";
        }
        bump();
    }

    function start(window) {
        const w = stats.windowName(window);
        const now = nowFn();
        const win = stats.machineWindow(w, now);
        const gen = ++generation;
        lastLoadAt = now;
        state.window = w;
        state.windowStart = win.start;
        state.loading = true;
        state.error = null;
        state.failed = 0;
        state.done = 0;
        state.total = 0;
        state.totalInWindow = 0;
        state.capped = false;
        state.results = [];
        state.version += 1;
        task.spawn(async () => {
            onUpdate();
            await run(gen, win);
        });
    }

    function open(window) {
        const w = stats.windowName(window);
        if (state.loading && state.window === w) return;
        if (state.window === w && lastLoadAt > 0 && nowFn() - lastLoadAt < MIN_RELOAD_MS) return;
        start(w);
    }

    function load(window) {
        start(window);
    }

    return {
        state,
        open,
        load,
        refresh: load,
    };
}

module.exports = {
    createMachineLoader,
    listSessions,
    dedupeSessions,
    sessionVersion,
    PAGE_LIMIT,
    MAX_MESSAGES,
    MAX_PAGES,
    MAX_SESSIONS,
    CACHE_LIMIT,
    CONCURRENCY,
    MIN_RELOAD_MS,
};
