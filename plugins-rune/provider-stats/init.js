// Provider Stats: a side panel for the routed session's TTFT, tokens per second, tokens,
// cost and cache, with per-turn history charts and a per-model rollup. Reads the session's
// messages through the server API, caches per server and session, and refreshes on session
// events. The range (10/30/100 turns) is kept in the plugin's `range` store.

const plugin = require("@opencode/plugin");
const stats = require("./stats");
const view = require("./view");

const PANEL_ID = "stats";
const DEFAULT_RANGE = 30;
const PAGE_LIMIT = 100;
const MAX_PAGES = 5;
const MAX_RANGE = stats.RANGES[stats.RANGES.length - 1];
const CACHE_LIMIT = 8;
const DEBOUNCE_SECONDS = 0.5;
const MIN_INTERVAL_MS = 1000;
const RUNNING_POLL_SECONDS = 3;

function errorText(response) {
    const status = response && typeof response.status === "number" ? response.status : 0;
    if (status > 0) return "Couldn't load stats \u00b7 HTTP " + status;
    const raw = response && response.error ? String(response.error) : "";
    const match = raw.match(/http status: (\d{3})/);
    return match ? "Couldn't load stats \u00b7 HTTP " + match[1] : "Couldn't load stats";
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Store = ctx.GetService("Store");
    const Layout = ctx.GetService("Layout");
    const I18n = ctx.GetService("I18n");
    const changed = ctx.CreateSignal();
    const rangeStore = Store && typeof Store.Value === "function" ? Store.Value("range", DEFAULT_RANGE) : null;
    const cache = new Map();
    let currentView = null;
    let lastViewKey = "";
    let eventScheduled = false;
    let pollToken = 0;
    let pollKey = null;

    function currentRange() {
        const raw = rangeStore ? rangeStore.Get() : DEFAULT_RANGE;
        return stats.RANGES.includes(raw) ? raw : DEFAULT_RANGE;
    }

    function setRange(value) {
        if (!stats.RANGES.includes(value)) return;
        if (rangeStore && rangeStore.Get() !== value) rangeStore.Set(value);
        changed.Fire();
    }

    function cacheKey(serverId, sid) {
        return (serverId || "local") + "|" + sid;
    }

    function entryFor(sid, serverId) {
        const key = cacheKey(serverId, sid);
        let entry = cache.get(key);
        if (entry) {
            cache.delete(key);
            cache.set(key, entry);
            return entry;
        }
        entry = {
            key,
            sessionId: sid,
            serverId: serverId || "local",
            messages: [],
            loadedAt: 0,
            loadedCount: 0,
            truncated: false,
            loading: false,
            pending: false,
            pendingForce: false,
            error: null,
            generation: 0,
            version: 0,
            lastRequestAt: 0,
            retryTimer: false,
            retryToken: 0,
        };
        cache.set(key, entry);
        while (cache.size > CACHE_LIMIT) {
            const oldestKey = cache.keys().next().value;
            const oldest = cache.get(oldestKey);
            if (oldest) {
                oldest.retryToken += 1;
                oldest.retryTimer = false;
            }
            cache.delete(oldestKey);
        }
        return entry;
    }

    function mergeRaw(pages) {
        const seen = new Set();
        const out = [];
        for (const page of pages) {
            for (const raw of Array.isArray(page) ? page : []) {
                if (!raw || typeof raw !== "object") continue;
                const id = typeof raw.id === "string" ? raw.id : "";
                if (id) {
                    if (seen.has(id)) continue;
                    seen.add(id);
                }
                out.push(raw);
            }
        }
        return out;
    }

    async function fetchPage(sid, serverId, cursor) {
        const base = "/api/session/" + Server.EncodeUri(sid) + "/message?limit=" + PAGE_LIMIT;
        const path = cursor ? base + "&cursor=" + Server.EncodeUri(cursor) : base + "&order=desc";
        const options = serverId ? { server: serverId } : undefined;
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

    async function loadFull(sid, serverId) {
        const pages = [];
        let cursor = null;
        let truncated = false;
        for (let i = 0; i < MAX_PAGES; i += 1) {
            const page = await fetchPage(sid, serverId, cursor);
            if (!page.ok) return page;
            pages.push(page.data);
            cursor = page.cursor;
            if (!cursor) break;
            if (stats.countTurns(mergeRaw(pages)) >= MAX_RANGE) {
                truncated = true;
                break;
            }
        }
        if (cursor && !truncated) truncated = true;
        const messages = stats.normalizeMessages(mergeRaw(pages));
        return { ok: true, messages, truncated, loadedCount: messages.length };
    }

    function rawId(raw) {
        return raw && typeof raw.id === "string" ? raw.id : "";
    }

    function rawCreated(raw) {
        const time = raw && raw.time && typeof raw.time === "object" ? raw.time : raw;
        const created = time ? time.created : null;
        return typeof created === "number" && Number.isFinite(created) ? created : null;
    }

    function pageBoundary(pageData) {
        let id = "";
        let created = null;
        for (const raw of pageData) {
            const messageId = rawId(raw);
            if (messageId && (id === "" || messageId < id)) id = messageId;
            const messageCreated = rawCreated(raw);
            if (messageCreated !== null && (created === null || messageCreated < created)) created = messageCreated;
        }
        return { id, created };
    }

    function newerThanBoundary(message, boundary) {
        if (message.id && boundary.id) return message.id > boundary.id;
        if (message.created !== null && boundary.created !== null) return message.created > boundary.created;
        return false;
    }

    async function loadIncremental(entry, sid, serverId) {
        const page = await fetchPage(sid, serverId, null);
        if (!page.ok) return page;
        if (!page.cursor) {
            const messages = stats.normalizeMessages(page.data);
            return { ok: true, messages, truncated: false, loadedCount: messages.length };
        }
        const pageIds = new Set();
        for (const raw of page.data) {
            const id = rawId(raw);
            if (id) pageIds.add(id);
        }
        const overlaps = entry.messages.some((message) => message.id && pageIds.has(message.id));
        if (entry.messages.length > 0 && !overlaps) {
            return loadFull(sid, serverId);
        }
        const boundary = pageBoundary(page.data);
        const kept = [];
        for (const message of entry.messages) {
            if (message.id && pageIds.has(message.id)) continue;
            if (newerThanBoundary(message, boundary)) continue;
            kept.push(message);
        }
        const messages = stats.normalizeMessages(mergeRaw([page.data, kept]));
        return { ok: true, messages, truncated: entry.truncated, loadedCount: messages.length };
    }

    function scheduleRetry(entry, delayMs) {
        if (entry.retryTimer) return;
        entry.retryTimer = true;
        entry.retryToken += 1;
        const token = entry.retryToken;
        task.delay(Math.max(0, delayMs) / 1000, () => {
            if (entry.retryToken !== token) return;
            entry.retryTimer = false;
            if (cache.get(entry.key) !== entry) return;
            requestLoad(entry, { force: true });
        });
    }

    function requestLoad(entry, options) {
        const opts = options || {};
        if (entry.loading) {
            entry.pending = true;
            if (opts.force) entry.pendingForce = true;
            return;
        }
        const now = Date.now();
        if (!opts.force && entry.lastRequestAt > 0 && now - entry.lastRequestAt < MIN_INTERVAL_MS) {
            scheduleRetry(entry, entry.lastRequestAt + MIN_INTERVAL_MS - now);
            return;
        }
        entry.retryToken += 1;
        entry.retryTimer = false;
        entry.loading = true;
        entry.error = null;
        entry.pending = false;
        entry.pendingForce = false;
        entry.lastRequestAt = now;
        task.spawn(async () => {
            changed.Fire();
            await loadEntry(entry, opts.full === true);
        });
    }

    async function loadEntry(entry, full) {
        entry.generation += 1;
        const generation = entry.generation;
        try {
            const result =
                full || entry.messages.length === 0
                    ? await loadFull(entry.sessionId, entry.serverId)
                    : await loadIncremental(entry, entry.sessionId, entry.serverId);
            if (entry.generation !== generation) return;
            if (!result.ok) {
                entry.error = result.error || "Request failed";
                return;
            }
            entry.messages = result.messages;
            entry.loadedAt = Date.now();
            entry.loadedCount = result.loadedCount;
            entry.truncated = result.truncated;
            entry.error = null;
        } catch (error) {
            if (entry.generation === generation) entry.error = errorText(error);
        } finally {
            if (entry.generation === generation) {
                entry.loading = false;
                entry.version += 1;
                changed.Fire();
                const pending = entry.pending;
                const pendingForce = entry.pendingForce;
                entry.pending = false;
                entry.pendingForce = false;
                if (pending && cache.get(entry.key) === entry) requestLoad(entry, { force: pendingForce });
            }
        }
    }

    function stopPoll() {
        pollToken += 1;
        pollKey = null;
    }

    function panelVisible(sessionId) {
        if (Layout && typeof Layout.PanelState === "function") {
            const state = Layout.PanelState(PANEL_ID, sessionId);
            if (state === "visible") return true;
            if (state === "closed" || state === "listed" || state === "selected") return false;
        }
        return !!(currentView && currentView.active);
    }

    function schedulePoll(entry) {
        if (pollKey === entry.key) return;
        pollToken += 1;
        const token = pollToken;
        pollKey = entry.key;
        task.delay(RUNNING_POLL_SECONDS, () => {
            if (token !== pollToken) return;
            pollKey = null;
            if (!currentView || !currentView.active || !currentView.sessionId) return;
            const routed = Sessions && typeof Sessions.Routed === "function" ? Sessions.Routed() : null;
            if (routed && routed.id && routed.id !== currentView.sessionId) return;
            if (!panelVisible(currentView.sessionId)) return;
            const current = cache.get(cacheKey(currentView.serverId, currentView.sessionId));
            if (!current) return;
            const session = Sessions.Get(currentView.sessionId);
            if (session && session.busy) {
                requestLoad(current, { force: true });
                schedulePoll(current);
            }
        });
    }

    function scheduleEventRefresh() {
        if (eventScheduled) return;
        eventScheduled = true;
        task.delay(DEBOUNCE_SECONDS, () => {
            eventScheduled = false;
            if (!currentView || !currentView.sessionId) return;
            const entry = cache.get(cacheKey(currentView.serverId, currentView.sessionId));
            if (entry) requestLoad(entry, { force: true });
        });
    }

    function eventSessionId(event) {
        const data = event && event.data && typeof event.data === "object" ? event.data : {};
        const payload =
            data.properties && typeof data.properties === "object" ? Object.assign({}, data, data.properties) : data;
        return typeof payload.sessionID === "string" ? payload.sessionID : "";
    }

    function onSessionEvent(event) {
        if (!currentView || !currentView.sessionId) return;
        const sid = eventSessionId(event);
        if (sid && sid !== currentView.sessionId) return;
        if (
            event &&
            typeof event.serverId === "string" &&
            event.serverId.length > 0 &&
            event.serverId !== currentView.serverId
        ) {
            return;
        }
        scheduleEventRefresh();
    }

    for (const prefix of [
        "session.step.ended",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
    ]) {
        if (!Server || typeof Server.OnEvent !== "function") break;
        const signal = Server.OnEvent(prefix, { server: "*" });
        if (signal && typeof signal.Connect === "function") signal.Connect(onSessionEvent);
    }
    if (Server && Server.Connected && typeof Server.Connected.Connect === "function") {
        Server.Connected.Connect((connected) => {
            if (!connected || !currentView || !currentView.sessionId) return;
            const entry = cache.get(cacheKey(currentView.serverId, currentView.sessionId));
            if (entry) requestLoad(entry, { force: true });
        });
    }
    if (rangeStore && rangeStore.Changed && typeof rangeStore.Changed.Connect === "function") {
        rangeStore.Changed.Connect(() => changed.Fire());
    }
    if (Sessions && Sessions.Changed && typeof Sessions.Changed.Connect === "function") {
        Sessions.Changed.Connect(() => changed.Fire());
    }

    function renderPanel(v, props) {
        const options = props || {};
        const sid = typeof options.sessionId === "string" ? options.sessionId : "";
        const session = sid ? Sessions.Get(sid) : null;
        const serverId = session && typeof session.serverId === "string" && session.serverId.length > 0 ? session.serverId : "local";
        const active = options.active !== false;
        currentView = { sessionId: sid, serverId, active };
        const viewKey = sid ? cacheKey(serverId, sid) : "";
        const switched = viewKey !== lastViewKey;
        lastViewKey = viewKey;
        let entry = null;
        if (sid) {
            entry = entryFor(sid, serverId);
            if (!entry.loading && !entry.loadedAt && !entry.error) {
                requestLoad(entry, { full: true });
            } else if (switched && active && entry.loadedAt && !entry.loading) {
                requestLoad(entry, { force: true });
            }
            if (active && session && session.busy) schedulePoll(entry);
            else stopPoll();
        } else {
            stopPoll();
        }
        const range = currentRange();
        const version = [
            changed.Version(),
            rangeStore ? rangeStore.Version() : 0,
            sid,
            serverId,
            active ? "1" : "0",
            options.width !== undefined ? options.width : "",
            options.placement || "",
            entry ? entry.version : 0,
            entry && entry.loading ? "1" : "0",
            entry && entry.error ? entry.error : "",
            entry ? entry.loadedAt : 0,
            entry ? entry.truncated : "",
            session && session.busy ? "1" : "0",
        ].join(":");
        return v.Memo("provider-stats-panel:" + sid, version, () =>
            view.render(
                {
                    range,
                    entry,
                    session,
                    clock: (ms) => (I18n && typeof I18n.Date === "function" ? I18n.Date(ms, "time") : ""),
                    onRange: (value) => setRange(value),
                    onRefresh: () => {
                        if (entry) requestLoad(entry, { force: true });
                    },
                    onRetry: () => {
                        if (entry) requestLoad(entry, { force: true, full: true });
                    },
                },
                v,
                options
            )
        );
    }

    ctx.AddPanel({
        id: PANEL_ID,
        title: "Provider Stats",
        description: "TTFT, tokens per second, tokens, cost and cache by turn",
        icon: "window-analytics",
        pane: "side",
        mobile: { title: "Provider Stats", order: 58, kind: "menu", icon: "window-analytics" },
        onFocus: (props) => {
            if (!props || !props.sessionId) return;
            const session = Sessions.Get(props.sessionId);
            const serverId =
                session && typeof session.serverId === "string" && session.serverId.length > 0
                    ? session.serverId
                    : "local";
            const entry = entryFor(props.sessionId, serverId);
            requestLoad(entry);
            changed.Fire();
        },
        render: (v, props) => renderPanel(v, props),
    });

    ctx.AddCommand({
        id: "open",
        title: "Provider Stats",
        description: "Show TTFT, tokens per second, tokens, cost and cache",
        keywords: "ttft tps tokens cost cache stats provider",
        group: "View",
        run: () => {
            Layout.OpenPanel(PANEL_ID);
        },
    });
});
