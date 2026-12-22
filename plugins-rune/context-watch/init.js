// Context Watch settings: a native Settings page for the Context Watch server plugin's
// thresholds, sidebar visibility, verbose logging, compact model, and warning message.
// The server plugin owns storage and validation; this page reads and writes it over RPC.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const PAGE_ID = "fazuh-context-watch";
const PANEL_ID = "idle";
const PROVIDER_POPULAR_ORDER = [
    "opencode-go",
    "opencode",
    "google-ai-plan",
    "openai",
    "anthropic",
    "claude-agent",
    "github-copilot",
    "google",
    "openrouter",
    "vercel",
];

function errorText(error) {
    if (error && error.message) return String(error.message);
    return String(error || "Request failed");
}

function settingOn(settings, key) {
    if (settings && settings[key] !== undefined) return settings[key] === true;
    return key !== "verbose" && key !== "idleCompactSubagents" && key !== "compactSubagents";
}

function editorText(value) {
    return value === null || value === undefined ? "" : String(value);
}

function modelValue(ref) {
    if (!ref || typeof ref !== "object") return "";
    if (typeof ref.providerID !== "string" || typeof ref.id !== "string") return "";
    if (ref.providerID.length === 0 || ref.id.length === 0) return "";
    return JSON.stringify([ref.providerID, ref.id]);
}

function modelRef(value, current) {
    if (value === "" || value === null || value === undefined) return null;
    let pair;
    try {
        pair = JSON.parse(value);
    } catch {
        return undefined;
    }
    if (!Array.isArray(pair) || pair.length !== 2) return undefined;
    if (typeof pair[0] !== "string" || typeof pair[1] !== "string") return undefined;
    if (pair[0].length === 0 || pair[1].length === 0) return undefined;
    const ref = { providerID: pair[0], id: pair[1] };
    if (
        current &&
        typeof current === "object" &&
        current.providerID === ref.providerID &&
        current.id === ref.id &&
        typeof current.variant === "string" &&
        current.variant.length > 0
    ) {
        ref.variant = current.variant;
    }
    return ref;
}

function fieldErrorMessage(field, nonNegative) {
    if (field.auto) return field.title + " must be auto or a number greater than or equal to 0.";
    return field.title + (nonNegative
        ? " must be a number greater than or equal to 0."
        : " must be a positive number.");
}

function parseField(field, raw) {
    const text = raw.trim();
    if (field.nullable && text === "") return { ok: true, value: null };
    const nonNegative = field.nonNegative === true;
    if (field.auto && text === "auto") return { ok: true, value: "auto" };
    if (text === "") return { ok: false, error: fieldErrorMessage(field, nonNegative) };
    const value = Number(text);
    const valid = Number.isFinite(value) && (nonNegative ? value >= 0 : value > 0);
    if (!valid) {
        return { ok: false, error: fieldErrorMessage(field, nonNegative) };
    }
    return { ok: true, value: value };
}

function idleByModelMap(settings) {
    const map = settings ? settings.idleCompactByModel : null;
    if (!map || typeof map !== "object" || Array.isArray(map)) return {};
    const out = {};
    for (const key of Object.keys(map)) {
        const value = map[key];
        if (key.length === 0) continue;
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
        out[key] = value;
    }
    return out;
}

function idleMapsEqual(a, b) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
        if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false;
    }
    return true;
}

function fieldChanged(field, value, settings) {
    const current = settings ? settings[field.key] : undefined;
    if (value === null) return current !== null && current !== undefined;
    return current !== value;
}

function countdownText(ms) {
    const total = Math.ceil(ms / 1000);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = String(total % 60).padStart(2, "0");
    if (hours === 0) return minutes + ":" + seconds;
    return hours + ":" + String(minutes).padStart(2, "0") + ":" + seconds;
}

function finiteNumber(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function tokenText(value) {
    return Math.round(value).toLocaleString("en-US");
}

function shortSessionID(id) {
    if (typeof id !== "string") return "";
    if (id.length <= 16) return id;
    return id.slice(0, 12) + "\u2026";
}

function clockText(ms) {
    const date = new Date(ms);
    const pad = (value) => String(value).padStart(2, "0");
    return pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds());
}

function stateLabel(state) {
    if (state === "idle") return "Idle";
    if (state === "busy") return "Busy";
    if (state === "retry") return "Retry";
    if (state === "compacting") return "Compacting";
    return "Unknown";
}

function modelText(ref) {
    if (!ref || typeof ref !== "object") return "";
    if (typeof ref.providerID !== "string" || typeof ref.id !== "string") return "";
    if (ref.providerID.length === 0 || ref.id.length === 0) return "";
    const base = ref.providerID + "/" + ref.id;
    if (typeof ref.variant === "string" && ref.variant.length > 0) return base + " (" + ref.variant + ")";
    return base;
}

function contextPercent(context) {
    if (!context || typeof context !== "object") return null;
    const percent = finiteNumber(context.percent);
    if (percent !== null) return Math.max(0, Math.min(100, percent));
    const tokens = finiteNumber(context.tokens);
    const window = finiteNumber(context.window);
    if (tokens !== null && window !== null && window > 0) {
        return Math.max(0, Math.min(100, (tokens / window) * 100));
    }
    return null;
}

function normalizeIdle(raw, receivedAt) {
    const source = raw && typeof raw === "object" ? raw : {};
    const idle = Object.assign({}, source, { armed: source.armed === true });
    const minTokens = finiteNumber(source.minTokens);
    idle.minTokens = minTokens !== null ? minTokens : 0;
    if (idle.armed) {
        const remaining = finiteNumber(source.remainingMs);
        const deadline = finiteNumber(source.deadline);
        if (remaining !== null) idle._endsAt = receivedAt + Math.max(0, remaining);
        else if (deadline !== null && deadline > 0) idle._endsAt = deadline;
    }
    return idle;
}

function normalizeSubagent(raw, receivedAt) {
    if (!raw || typeof raw !== "object" || typeof raw.sessionID !== "string" || raw.sessionID.length === 0) {
        return null;
    }
    const sub = Object.assign({}, raw);
    const started = finiteNumber(raw.startedAt);
    const elapsed = finiteNumber(raw.elapsedMs);
    if (started !== null) sub._startedAt = started;
    else if (elapsed !== null) sub._startedAt = receivedAt - Math.max(0, elapsed);
    sub.idle = normalizeIdle(raw.idle, receivedAt);
    return sub;
}

function normalizeCompaction(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return Object.assign({}, source, {
        active: source.active === true,
        attemptPending: source.attemptPending === true,
    });
}

function normalizeSession(raw, receivedAt) {
    if (!raw || typeof raw !== "object" || typeof raw.sessionID !== "string" || raw.sessionID.length === 0) {
        return null;
    }
    const context = raw.context && typeof raw.context === "object" ? Object.assign({}, raw.context) : {};
    const subagents = Array.isArray(raw.subagents)
        ? raw.subagents.map((sub) => normalizeSubagent(sub, receivedAt)).filter(Boolean)
        : [];
    return Object.assign({}, raw, {
        sessionID: raw.sessionID,
        isSubagent: raw.isSubagent === true,
        state: typeof raw.state === "string" && raw.state.length > 0 ? raw.state : "unknown",
        context,
        compaction: normalizeCompaction(raw.compaction),
        idle: normalizeIdle(raw.idle, receivedAt),
        subagents,
        _receivedAt: receivedAt,
    });
}

function idleRemaining(idle, now) {
    if (!idle || idle.armed !== true) return null;
    if (typeof idle._endsAt === "number" && idle._endsAt > 0) return Math.max(0, idle._endsAt - now);
    const remaining = finiteNumber(idle.remainingMs);
    if (remaining !== null) return Math.max(0, remaining);
    const deadline = finiteNumber(idle.deadline);
    if (deadline !== null && deadline > 0) return Math.max(0, deadline - now);
    return null;
}

function subagentElapsed(sub, now) {
    if (!sub || typeof sub !== "object") return null;
    const started = finiteNumber(sub._startedAt);
    if (started !== null) return Math.max(0, now - started);
    const startedAt = finiteNumber(sub.startedAt);
    if (startedAt !== null) return Math.max(0, now - startedAt);
    const elapsed = finiteNumber(sub.elapsedMs);
    if (elapsed === null) return null;
    const receivedAt = finiteNumber(sub._receivedAt);
    return Math.max(0, elapsed + (receivedAt !== null ? Math.max(0, now - receivedAt) : 0));
}

function elapsedSince(startedAt, now) {
    const started = finiteNumber(startedAt);
    return started === null ? null : Math.max(0, now - started);
}

function idleInfoScore(idle) {
    if (!idle || typeof idle !== "object") return 0;
    let score = 0;
    if (idle.armed === true) score += 16;
    if (finiteNumber(idle.minTokens) !== null && idle.minTokens > 0) score += 1;
    if (typeof idle._endsAt === "number" && idle._endsAt > 0) score += 4;
    if (finiteNumber(idle.remainingMs) !== null) score += 2;
    if (finiteNumber(idle.deadline) !== null && idle.deadline > 0) score += 1;
    if (finiteNumber(idle.minutes) !== null) score += 1;
    if (finiteNumber(idle.armedAt) !== null) score += 1;
    if (finiteNumber(idle.lastRequestAt) !== null) score += 1;
    return score;
}

function mergeIdle(a, b) {
    if (!a) return b;
    if (!b) return a;
    const scoreA = idleInfoScore(a);
    const scoreB = idleInfoScore(b);
    if (scoreB > scoreA) return b;
    if (scoreB < scoreA) return a;
    if (a.armed && b.armed) {
        const lastA = finiteNumber(a.lastRequestAt);
        const lastB = finiteNumber(b.lastRequestAt);
        if (lastA !== null && lastB !== null && lastB > lastA) return b;
    }
    return a;
}

function contextInfoScore(context) {
    if (!context || typeof context !== "object") return 0;
    let score = 0;
    if (finiteNumber(context.tokens) !== null) score += 4;
    if (finiteNumber(context.window) !== null) score += 2;
    if (finiteNumber(context.percent) !== null) score += 2;
    if (finiteNumber(context.warnPercent) !== null) score += 1;
    if (finiteNumber(context.warnTokens) !== null) score += 1;
    if (context.over === true) score += 1;
    else if (typeof context.over === "boolean") score += 0.5;
    if (finiteNumber(context.lastStepAt) !== null) score += 1;
    return score;
}

function mergeContext(a, b) {
    const base = a && typeof a === "object" ? a : {};
    const next = b && typeof b === "object" ? b : {};
    const winner = contextInfoScore(next) > contextInfoScore(base) ? next : base;
    const other = winner === next ? base : next;
    const out = Object.assign({}, winner);
    for (const key of Object.keys(other)) {
        if (out[key] === undefined || out[key] === null) out[key] = other[key];
    }
    return out;
}

function compactionInfoScore(compaction) {
    if (!compaction || typeof compaction !== "object") return 0;
    let score = 0;
    if (compaction.active === true) score += 8;
    if (compaction.attemptPending === true) score += 4;
    if (compaction.pendingModel && typeof compaction.pendingModel === "object") score += 2;
    if (finiteNumber(compaction.startedAt) !== null) score += 1;
    if (typeof compaction.reason === "string" && compaction.reason.length > 0) score += 1;
    return score;
}

function mergeCompaction(a, b) {
    if (!a) return b;
    if (!b) return a;
    const winner = compactionInfoScore(b) > compactionInfoScore(a) ? b : a;
    const other = winner === b ? a : b;
    const out = Object.assign({}, winner, {
        active: winner.active === true || other.active === true,
        attemptPending: winner.attemptPending === true || other.attemptPending === true,
    });
    for (const key of ["startedAt", "reason", "pendingModel"]) {
        if ((out[key] === undefined || out[key] === null) && other[key] !== undefined && other[key] !== null) {
            out[key] = other[key];
        }
    }
    return out;
}

function mergeSubagent(a, b) {
    if (!a) return b;
    if (!b) return a;
    const out = Object.assign({}, a);
    if (!out.title && b.title) out.title = b.title;
    if (!out.agent && b.agent) out.agent = b.agent;
    const started =
        finiteNumber(a._startedAt) ??
        finiteNumber(a.startedAt) ??
        finiteNumber(b._startedAt) ??
        finiteNumber(b.startedAt);
    if (started !== null) out._startedAt = started;
    if (finiteNumber(out.elapsedMs) === null && finiteNumber(b.elapsedMs) !== null) out.elapsedMs = b.elapsedMs;
    out.idle = mergeIdle(a.idle, b.idle);
    if (!out._receivedAt && b._receivedAt) out._receivedAt = b._receivedAt;
    return out;
}

function mergeSubagentList(a, b) {
    const out = [];
    const index = new Map();
    for (const item of Array.isArray(a) ? a : []) {
        if (!item || typeof item.sessionID !== "string" || item.sessionID.length === 0) continue;
        index.set(item.sessionID, out.length);
        out.push(item);
    }
    for (const item of Array.isArray(b) ? b : []) {
        if (!item || typeof item.sessionID !== "string" || item.sessionID.length === 0) continue;
        if (index.has(item.sessionID)) {
            const at = index.get(item.sessionID);
            out[at] = mergeSubagent(out[at], item);
        } else {
            index.set(item.sessionID, out.length);
            out.push(item);
        }
    }
    return out;
}

function mergeSession(a, b) {
    if (!a) return b;
    if (!b) return a;
    const out = Object.assign({}, a);
    if (!out.title && b.title) out.title = b.title;
    if (!out.directory && b.directory) out.directory = b.directory;
    if (!out.parentID && b.parentID) out.parentID = b.parentID;
    if (!out.agent && b.agent) out.agent = b.agent;
    if (!out.model && b.model) out.model = b.model;
    if (!out.outcome && b.outcome) out.outcome = b.outcome;
    if (out.isSubagent !== true && b.isSubagent === true) out.isSubagent = true;
    if (!out.state || out.state === "unknown") out.state = b.state || "unknown";
    else if (b.state === "compacting" && out.state !== "compacting") out.state = "compacting";
    out.context = mergeContext(a.context, b.context);
    out.compaction = mergeCompaction(a.compaction, b.compaction);
    out.idle = mergeIdle(a.idle, b.idle);
    out.subagents = mergeSubagentList(a.subagents, b.subagents);
    if (!out._receivedAt && b._receivedAt) out._receivedAt = b._receivedAt;
    return out;
}

function entryWithSummary(entry, summary) {
    if (!entry || !summary) return entry;
    const out = Object.assign({}, entry);
    if (!out.title && summary.title) out.title = summary.title;
    if (!out.agent && summary.agent) out.agent = summary.agent;
    out.idle = mergeIdle(out.idle, summary.idle);
    out._summary = summary;
    return out;
}

function enrichEntry(entry, listed) {
    if (!entry || !listed) return entry;
    const out = Object.assign({}, entry);
    if (!out.title && typeof listed.title === "string" && listed.title.trim().length > 0) out.title = listed.title;
    if (!out.directory && typeof listed.directory === "string" && listed.directory.length > 0) {
        out.directory = listed.directory;
    }
    if (!out.parentID && typeof listed.parentId === "string" && listed.parentId.length > 0) {
        out.parentID = listed.parentId;
    }
    if (!out.agent && typeof listed.agent === "string" && listed.agent.length > 0) out.agent = listed.agent;
    if (
        !out.model &&
        typeof listed.providerId === "string" &&
        listed.providerId.length > 0 &&
        typeof listed.modelId === "string" &&
        listed.modelId.length > 0
    ) {
        out.model = { providerID: listed.providerId, id: listed.modelId };
        if (typeof listed.variant === "string" && listed.variant.length > 0) out.model.variant = listed.variant;
    }
    if (out.isSubagent !== true && typeof out.parentID === "string" && out.parentID.length > 0) out.isSubagent = true;
    return out;
}

function isSessionActive(entry) {
    if (!entry || typeof entry !== "object") return false;
    if (entry.idle && entry.idle.armed === true) return true;
    const compaction = entry.compaction;
    if (compaction && (compaction.active === true || compaction.attemptPending === true || compaction.pendingModel)) {
        return true;
    }
    if (Array.isArray(entry.subagents) && entry.subagents.length > 0) return true;
    if (entry.context && entry.context.over === true) return true;
    return entry.state === "compacting";
}

function entryNeedsTick(entry, now) {
    if (!entry || typeof entry !== "object") return false;
    if (entry.idle && entry.idle.armed === true) {
        const remaining = idleRemaining(entry.idle, now);
        if (remaining !== null && remaining > 0) return true;
    }
    if (entry.compaction && entry.compaction.active === true && finiteNumber(entry.compaction.startedAt) !== null) {
        return true;
    }
    if (Array.isArray(entry.subagents)) {
        for (const sub of entry.subagents) {
            if (!sub) continue;
            if (subagentElapsed(sub, now) !== null) return true;
            if (sub.idle && sub.idle.armed === true) {
                const remaining = idleRemaining(sub.idle, now);
                if (remaining !== null && remaining > 0) return true;
            }
        }
    }
    return false;
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Models = ctx.GetService("Models");
    const Menu = ctx.GetService("Menu");
    const Layout = ctx.GetService("Layout");
    const changed = ctx.CreateSignal();
    if (Models && Models.Changed && typeof Models.Changed.Connect === "function") {
        Models.Changed.Connect(() => changed.Fire());
    }
    const idleCompactMinutesEditor = ctx.CreateEditor();
    const idleCompactMinTokensEditor = ctx.CreateEditor();
    const warnPercentEditor = ctx.CreateEditor();
    const warnTokensEditor = ctx.CreateEditor();
    const windowTokensEditor = ctx.CreateEditor();
    const rearmPercentEditor = ctx.CreateEditor();
    const rearmTokensEditor = ctx.CreateEditor();
    const messageEditor = ctx.CreateEditor();

    const numericFields = [
        {
            key: "warnPercent",
            title: "Warn percent",
            note: "Context window fraction that warns; blank disables",
            placeholder: "0.77",
            nullable: true,
            editor: warnPercentEditor,
        },
        {
            key: "warnTokens",
            title: "Warn tokens",
            note: "Token count that warns; blank disables",
            placeholder: "150000",
            nullable: true,
            editor: warnTokensEditor,
        },
        {
            key: "windowTokens",
            title: "Window tokens",
            note: "Override context window; blank uses default",
            placeholder: "Model default",
            nullable: true,
            editor: windowTokensEditor,
        },
        {
            key: "rearmPercent",
            title: "Rearm percent",
            note: "Percentage rise before warning again",
            placeholder: "5",
            nullable: false,
            editor: rearmPercentEditor,
        },
        {
            key: "rearmTokens",
            title: "Rearm tokens",
            note: "Token rise before warning again",
            placeholder: "5000",
            nullable: false,
            editor: rearmTokensEditor,
        },
    ];
    const idleCompactToggleSetting = {
        id: "idleCompact",
        key: "idleCompactMinutes",
        title: "Idle auto-compaction",
        note: "Compact idle sessions after the timeout",
    };
    const idleCompactMinutesField = {
        key: "idleCompactMinutes",
        title: "Idle compact minutes",
        note: "Minutes, or auto to follow the cache lifetime; 0 disables",
        placeholder: "auto",
        nullable: false,
        nonNegative: true,
        auto: true,
        editor: idleCompactMinutesEditor,
    };
    const idleCompactMinTokensField = {
        key: "idleCompactMinTokens",
        title: "Idle compact min tokens",
        note: "Minimum context tokens that arm idle compaction; default 200000",
        placeholder: "200000",
        nullable: false,
        nonNegative: true,
        editor: idleCompactMinTokensEditor,
    };
    const idleRowMinutesField = {
        title: "Minutes",
        nonNegative: true,
    };
    const idleCompactSubagentsSetting = {
        key: "idleCompactSubagents",
        title: "Compact idle subagents",
        note: "Allow idle compaction on subagents",
    };
    const compactSubagentsSetting = {
        key: "compactSubagents",
        title: "Compact subagents at threshold",
        note: "Allow threshold warnings and compaction on subagents",
    };
    const numberFields = [idleCompactMinutesField, idleCompactMinTokensField].concat(numericFields);
    const messageField = {
        key: "message",
        title: "Message",
        note: "Warning template",
        placeholder: "Warning text using {usage}, {percent}, {tokens}, {window}",
        editor: messageEditor,
    };

    const states = {};
    let settingsLoadKey = null;
    let editorsKey = null;
    let nextIdleRowId = 1;

    function stateKeyOf(sid, directory) {
        return sid + "\n" + directory;
    }

    function catalogEntries() {
        if (!Models || typeof Models.List !== "function") return [];
        try {
            const entries = Models.List();
            return Array.isArray(entries) ? entries : [];
        } catch {
            // Keep the raw ids when the catalog cannot be listed.
            return [];
        }
    }

    function modelLookupInfo(providerID, modelID) {
        let provider = providerID;
        let model = modelID;
        if (Models && typeof Models.Get === "function") {
            try {
                const info = Models.Get(providerID, modelID);
                if (info && typeof info.providerName === "string" && info.providerName.length > 0) {
                    provider = info.providerName;
                }
                if (info && typeof info.modelName === "string" && info.modelName.length > 0) {
                    model = info.modelName;
                }
            } catch {
                // Keep the raw ids when the catalog cannot name the model.
            }
        }
        return { provider: provider, model: model };
    }

    function modelDisplayLabel(providerID, modelID) {
        for (const entry of catalogEntries()) {
            if (!entry || typeof entry.providerId !== "string" || typeof entry.modelId !== "string") continue;
            if (entry.providerId === providerID && entry.modelId === modelID) {
                const provider = entry.providerName || entry.providerId;
                const model = entry.name || entry.modelId;
                return provider + " · " + model;
            }
        }
        const info = modelLookupInfo(providerID, modelID);
        return info.provider + " · " + info.model;
    }

    function idleModelKey(entry) {
        if (!entry || typeof entry.providerId !== "string" || typeof entry.modelId !== "string") return "";
        if (entry.providerId.length === 0 || entry.modelId.length === 0) return "";
        return entry.providerId + "/" + entry.modelId;
    }

    function splitModelKey(key) {
        if (typeof key !== "string" || key.length === 0) return null;
        const slash = key.indexOf("/");
        if (slash <= 0 || slash === key.length - 1) return null;
        return { providerID: key.slice(0, slash), modelID: key.slice(slash + 1) };
    }

    function providerRank(providerID) {
        const index = PROVIDER_POPULAR_ORDER.indexOf(providerID);
        return index >= 0 ? index : PROVIDER_POPULAR_ORDER.length;
    }

    function buildModelGroups(current, idOf) {
        const groups = new Map();
        function ensureGroup(providerID, providerName) {
            let group = groups.get(providerID);
            if (!group) {
                group = { providerID: providerID, providerName: providerName || providerID, models: new Map() };
                groups.set(providerID, group);
            } else if (providerName && group.providerName === group.providerID) {
                group.providerName = providerName;
            }
            return group;
        }
        function addModel(providerID, modelID, providerName, modelName) {
            if (typeof providerID !== "string" || typeof modelID !== "string") return;
            if (providerID.length === 0 || modelID.length === 0) return;
            const group = ensureGroup(providerID, providerName);
            if (providerName && group.providerName === group.providerID) {
                group.providerName = providerName;
            }
            if (!group.models.has(modelID)) {
                group.models.set(modelID, {
                    modelID: modelID,
                    name: modelName && modelName.length > 0 ? modelName : modelID,
                });
            }
        }
        for (const entry of catalogEntries()) {
            if (!entry || typeof entry.providerId !== "string" || typeof entry.modelId !== "string") continue;
            if (entry.providerId.length === 0 || entry.modelId.length === 0) continue;
            addModel(entry.providerId, entry.modelId, entry.providerName || entry.providerId, entry.name || entry.modelId);
        }
        if (
            current &&
            typeof current.providerID === "string" &&
            typeof current.modelID === "string" &&
            current.providerID.length > 0 &&
            current.modelID.length > 0
        ) {
            const group = groups.get(current.providerID);
            if (!group || !group.models.has(current.modelID)) {
                const info = modelLookupInfo(current.providerID, current.modelID);
                addModel(current.providerID, current.modelID, info.provider, info.model);
            }
        }
        const currentValue =
            current &&
            typeof current.providerID === "string" &&
            typeof current.modelID === "string" &&
            current.providerID.length > 0 &&
            current.modelID.length > 0
                ? idOf(current.providerID, current.modelID)
                : "";
        return Array.from(groups.values())
            .sort(
                (a, b) =>
                    providerRank(a.providerID) - providerRank(b.providerID) ||
                    a.providerName.localeCompare(b.providerName) ||
                    a.providerID.localeCompare(b.providerID)
            )
            .map((group) => ({
                id: "prov:" + group.providerID,
                title: group.providerName,
                children: Array.from(group.models.values())
                    .sort((a, b) => a.name.localeCompare(b.name) || a.modelID.localeCompare(b.modelID))
                    .map((model) => {
                        const value = idOf(group.providerID, model.modelID);
                        return { id: value, title: model.name, checked: value === currentValue };
                    }),
            }));
    }

    function settingsState(key) {
        if (!states[key]) {
            states[key] = {
                settings: null,
                loading: false,
                busy: false,
                error: null,
                fieldErrors: {},
                idleRows: null,
                idleErrors: null,
                generation: 0,
            };
        }
        return states[key];
    }

    function rebuildIdleDraft(s, settings) {
        const map = idleByModelMap(settings);
        s.idleRows = Object.keys(map).map((model) => {
            const editor = ctx.CreateEditor();
            editor.SetText(editorText(map[model]));
            const row = { id: nextIdleRowId, model: model, editor: editor };
            nextIdleRowId += 1;
            return row;
        });
        s.idleErrors = null;
    }

    function idleDraftVersion(s) {
        if (!s || !s.idleRows) return "";
        return s.idleRows
            .map((row) => row.id + ":" + row.model + ":" + row.editor.Version())
            .join("|");
    }

    function populateEditors(settings) {
        for (const field of numberFields) field.editor.SetText(editorText(settings[field.key]));
        messageEditor.SetText(editorText(settings.message));
    }

    function editorVersions() {
        return numberFields.map((field) => field.editor.Version()).concat([messageEditor.Version()]).join(",");
    }

    async function rpc(method, input, directory) {
        const path = "/api/rpc/context-watch/" + method + "?location%5Bdirectory%5D=" + Server.EncodeUri(directory);
        const response = await Server.RequestAsync("POST", path, { input });
        if (!response || !response.ok) {
            return [null, response ? response.error || response.text || "Request failed" : "Server unavailable"];
        }
        const result = response.json;
        if (!result || typeof result !== "object") return [null, "Invalid server response"];
        const output = result.output || (result.data && typeof result.data === "object" ? result.data.output : null);
        if (!output || typeof output !== "object") return [null, "Invalid RPC response"];
        return [output, null];
    }

    async function load(key, sid, directory) {
        const s = settingsState(key);
        s.generation += 1;
        const generation = s.generation;
        s.loading = true;
        s.error = null;
        changed.Fire();
        try {
            const [settings, err] = await rpc("getSettings", {}, directory);
            if (s.generation !== generation) return;
            if (err || !settings) {
                s.error = err || "Failed to load settings";
                return;
            }
            s.settings = settings;
            s.fieldErrors = {};
            if (editorsKey === key) rebuildIdleDraft(s, settings);
        } catch (error) {
            if (s.generation === generation) s.error = errorText(error);
        } finally {
            if (s.generation === generation) {
                s.loading = false;
                changed.Fire();
            }
        }
    }

    function refresh(key, sid, directory) {
        task.spawn(() => load(key, sid, directory));
    }

    async function writeSetting(key, sid, directory, settingKey, value) {
        const s = settingsState(key);
        if (!s.settings || s.busy) return false;
        s.busy = true;
        s.error = null;
        changed.Fire();
        try {
            const [result, err] = await rpc("setSetting", { key: settingKey, value: value }, directory);
            if (err || !result || !result.ok) {
                s.error = err || (result && result.error) || "Save failed";
                return false;
            }
            s.settings[settingKey] = value;
            return true;
        } catch (error) {
            s.error = errorText(error);
            return false;
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    function collectIdleByModel(s) {
        const rows = s.idleRows || [];
        const rowErrors = {};
        const section = [];
        const map = {};
        const seen = new Set();
        for (const row of rows) {
            const errors = {};
            const model = typeof row.model === "string" ? row.model : "";
            const parsed = parseField(idleRowMinutesField, row.editor.Text());
            if (model.length === 0) {
                errors.model = "Choose a model.";
            } else if (seen.has(model)) {
                section.push("Duplicate model: " + model + ".");
            } else {
                seen.add(model);
                if (parsed.ok) map[model] = parsed.value;
            }
            if (!parsed.ok) errors.minutes = parsed.error;
            if (Object.keys(errors).length > 0) rowErrors[row.id] = errors;
        }
        const hasErrors = Object.keys(rowErrors).length > 0 || section.length > 0;
        return { map: map, rowErrors: rowErrors, section: section, hasErrors: hasErrors };
    }

    function collectChanges(s) {
        const changes = [];
        const errors = {};
        for (const field of numberFields) {
            const parsed = parseField(field, field.editor.Text());
            if (!parsed.ok) {
                errors[field.key] = parsed.error;
                continue;
            }
            if (fieldChanged(field, parsed.value, s.settings)) changes.push({ key: field.key, value: parsed.value });
        }
        const idle = collectIdleByModel(s);
        const idleErrors = idle.hasErrors ? { rows: idle.rowErrors, section: idle.section } : null;
        if (!idle.hasErrors && !idleMapsEqual(idle.map, idleByModelMap(s.settings))) {
            changes.push({ key: "idleCompactByModel", value: idle.map });
        }
        const message = messageEditor.Text();
        if (message.trim().length === 0) errors.message = "Message must be a non-empty string.";
        else if (message !== editorText(s.settings.message)) changes.push({ key: "message", value: message });
        return { changes: changes, errors: errors, idleErrors: idleErrors };
    }

    async function saveFields(key, sid, directory) {
        const s = settingsState(key);
        if (!s.settings || s.busy) return;
        const checked = collectChanges(s);
        if (Object.keys(checked.errors).length > 0 || checked.idleErrors) {
            s.fieldErrors = checked.errors;
            s.idleErrors = checked.idleErrors;
            s.error = null;
            changed.Fire();
            return;
        }
        s.fieldErrors = {};
        s.idleErrors = null;
        s.error = null;
        if (checked.changes.length === 0) {
            changed.Fire();
            return;
        }
        s.busy = true;
        changed.Fire();
        try {
            for (const change of checked.changes) {
                const [result, err] = await rpc("setSetting", { key: change.key, value: change.value }, directory);
                if (err || !result || !result.ok) {
                    s.error = err || (result && result.error) || "Save failed";
                    return;
                }
                s.settings[change.key] = change.value;
            }
        } catch (error) {
            s.error = errorText(error);
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    function renderSettings(v) {
        const routed = Sessions.Routed();
        const sid = routed ? routed.id : null;
        const directory = routed ? routed.directory : null;
        const key = sid ? stateKeyOf(sid, directory) : null;
        const s = key ? settingsState(key) : null;
        if (s && !s.settings && !s.loading) {
            if (settingsLoadKey !== key) {
                settingsLoadKey = key;
                refresh(key, sid, directory);
            }
        }
        if (s && s.settings && editorsKey !== key) {
            populateEditors(s.settings);
            rebuildIdleDraft(s, s.settings);
            editorsKey = key;
        } else if (s && s.settings && !s.idleRows) {
            rebuildIdleDraft(s, s.settings);
        }
        const version =
            (key || "") +
            ":" +
            changed.Version() +
            ":" +
            editorVersions() +
            ":" +
            idleDraftVersion(s) +
            ":" +
            (s && s.settings ? "loaded" : "unloaded") +
            ":" +
            (s && s.loading ? "loading" : "");
        return v.Memo("context-watch-settings", version, () => {
            const disabled = !s || !s.settings || s.busy;
            const compactModel = s && s.settings ? s.settings.compactModel : null;
            const modelMenuTrigger = (anchorKey, label, items, triggerLabel, onPick) => {
                const triggerDisabled = disabled || !Menu || typeof Menu.OpenAsync !== "function";
                return ui.row(
                    {
                        key: anchorKey,
                        role: "button",
                        label: label,
                        h: 24,
                        py: 4,
                        pl: 8,
                        pr: 4,
                        gap: 4,
                        radius: 4,
                        align: "center",
                        hover: "surface-hover",
                        press: "surface-press",
                        hoverTransition: "instant",
                        shrink: true,
                        minW: 0,
                        menuTrigger: true,
                        disabled: triggerDisabled,
                        onPress: async () => {
                            if (disabled || !Menu || typeof Menu.OpenAsync !== "function") return;
                            let picked;
                            try {
                                picked = await Menu.OpenAsync({
                                    anchorKey: anchorKey,
                                    label: label,
                                    align: "end",
                                    minWidth: 240,
                                    items: typeof items === "function" ? items() : items,
                                });
                            } catch (error) {
                                if (s) {
                                    s.error = errorText(error);
                                    changed.Fire();
                                }
                                return;
                            }
                            onPick(picked);
                        },
                    },
                    [
                        ui.text(triggerLabel, {
                            size: 13,
                            weight: "medium",
                            lineHeight: 16,
                            color: "text-chrome",
                            truncate: true,
                            shrink: true,
                            minW: 0,
                        }),
                        ui.icon("select-chevron", { size: 16, color: "icon-weak" }),
                    ]
                );
            };
            const compactValue = modelValue(compactModel);
            const compactCurrent =
                compactValue && compactModel && typeof compactModel === "object"
                    ? { providerID: compactModel.providerID, modelID: compactModel.id }
                    : null;
            const compactItems = () =>
                [{ id: "", title: "Same as session model", checked: compactValue === "" }].concat(
                    buildModelGroups(compactCurrent, (providerID, modelID) =>
                        modelValue({ providerID: providerID, id: modelID })
                    )
                );
            const compactTriggerLabel =
                compactValue === "" ? "Same as session model" : modelDisplayLabel(compactModel.providerID, compactModel.id);
            const compactRow = () =>
                ui.settingsRow(
                    {
                        id: "context-watch-setting-compactModel",
                        title: "Compact model",
                        description: "Model for manual compaction",
                    },
                    ui.col({ w: 220, shrink: false }, [
                        ui.row({ w: "full", justify: "end" }, [
                            modelMenuTrigger(
                                "context-watch-compact-model",
                                "Compact model",
                                compactItems,
                                compactTriggerLabel,
                                (picked) => {
                                    if (picked === null || picked === undefined) return;
                                    if (picked === compactValue) return;
                                    if (picked === "") {
                                        task.spawn(() => writeSetting(key, sid, directory, "compactModel", null));
                                        return;
                                    }
                                    const next = modelRef(picked, compactModel);
                                    if (next === undefined) return;
                                    task.spawn(() => writeSetting(key, sid, directory, "compactModel", next));
                                }
                            ),
                        ]),
                    ])
                );
            const switchRow = (setting) =>
                ui.settingsRow(
                    {
                        id: "context-watch-setting-" + (setting.id || setting.key),
                        title: setting.title,
                        description: setting.note,
                    },
                    ui.switch({
                        checked: setting.checked ? setting.checked() : settingOn(s && s.settings, setting.key),
                        disabled: disabled,
                        label: setting.title,
                        onChange:
                            setting.onChange ||
                            ((event) => {
                                task.spawn(() => writeSetting(key, sid, directory, setting.key, event.checked));
                            }),
                    })
                );
            const idleCompactOn = () => {
                const value = s && s.settings ? s.settings.idleCompactMinutes : undefined;
                return value === "auto" || (typeof value === "number" && value > 0);
            };
            const idleCompactSwitchRow = () =>
                switchRow({
                    id: idleCompactToggleSetting.id,
                    key: idleCompactToggleSetting.key,
                    title: idleCompactToggleSetting.title,
                    note: idleCompactToggleSetting.note,
                    checked: idleCompactOn,
                    onChange: (event) => {
                        if (event.checked && idleCompactOn()) return;
                        const value = event.checked ? "auto" : 0;
                        task.spawn(async () => {
                            const saved = await writeSetting(
                                key,
                                sid,
                                directory,
                                idleCompactToggleSetting.key,
                                value
                            );
                            if (saved) idleCompactMinutesEditor.SetText(String(value));
                        });
                    },
                });
            const fieldRow = (field) => {
                const error = s && s.fieldErrors ? s.fieldErrors[field.key] : null;
                const control = [
                    ui.field({
                        label: field.title,
                        editor: field.editor,
                        w: "full",
                        placeholder: field.placeholder,
                        disabled: disabled,
                        invalid: !!error,
                        onSubmit: () => task.spawn(() => saveFields(key, sid, directory)),
                    }),
                ];
                if (error) control.push(ui.text(error, { size: 12, color: "status-danger", wrap: true }));
                return ui.settingsRow(
                    { id: "context-watch-setting-" + field.key, title: field.title, description: field.note },
                    ui.col({ w: 220, gap: 4, shrink: false }, control)
                );
            };
            const idleEditable = () => !!s && !!s.settings && !s.busy;
            const idleByModelBlock = () => {
                const rows = s && s.idleRows ? s.idleRows : [];
                const rowErrors = (s && s.idleErrors && s.idleErrors.rows) || {};
                const sectionErrors = (s && s.idleErrors && s.idleErrors.section) || [];
                const rowNodes = rows.map((row) => {
                    const errors = rowErrors[row.id] || {};
                    const modelError = errors.model || null;
                    const minutesError = errors.minutes || null;
                    const parsed = splitModelKey(row.model);
                    const rowItems = () =>
                        buildModelGroups(
                            parsed ? { providerID: parsed.providerID, modelID: parsed.modelID } : null,
                            (providerID, modelID) => idleModelKey({ providerId: providerID, modelId: modelID })
                        );
                    const rowTriggerLabel =
                        row.model.length === 0
                            ? "Choose model"
                            : parsed
                              ? modelDisplayLabel(parsed.providerID, parsed.modelID)
                              : row.model;
                    const modelColumn = [
                        ui.row({ w: "full", justify: "end" }, [
                            modelMenuTrigger(
                                "context-watch-idle-model-" + row.id,
                                "Idle compact model",
                                rowItems,
                                rowTriggerLabel,
                                (picked) => {
                                    if (!idleEditable()) return;
                                    if (picked === null || picked === undefined || picked === "") return;
                                    if (row.model === picked) return;
                                    row.model = picked;
                                    s.idleErrors = null;
                                    changed.Fire();
                                }
                            ),
                        ]),
                    ];
                    if (modelError) {
                        modelColumn.push(ui.text(modelError, { size: 12, color: "status-danger", wrap: true }));
                    }
                    const minutesColumn = [
                        ui.field({
                            label: "Minutes",
                            editor: row.editor,
                            w: "full",
                            placeholder: "5",
                            disabled: disabled,
                            invalid: !!minutesError,
                            onSubmit: () => task.spawn(() => saveFields(key, sid, directory)),
                        }),
                    ];
                    if (minutesError) {
                        minutesColumn.push(ui.text(minutesError, { size: 12, color: "status-danger", wrap: true }));
                    }
                    const rowChildren = [
                        ui.row({ gap: 8, wrap: true, align: "center" }, [
                            ui.col({ w: 220, gap: 4, shrink: false }, modelColumn),
                            ui.col({ w: 220, gap: 4, shrink: false }, minutesColumn),
                            ui.button({
                                text: "Remove",
                                variant: "ghost-muted",
                                size: "small",
                                disabled: disabled,
                                onPress: () => {
                                    if (!idleEditable() || !s.idleRows) return;
                                    const index = s.idleRows.indexOf(row);
                                    if (index >= 0) s.idleRows.splice(index, 1);
                                    s.idleErrors = null;
                                    changed.Fire();
                                },
                            }),
                        ]),
                    ];
                    return ui.col({ key: "context-watch-idle-row-" + row.id, w: "full", gap: 4 }, rowChildren);
                });
                const sectionErrorNodes = sectionErrors.map((message) =>
                    ui.text(message, { size: 12, color: "status-danger", wrap: true })
                );
                const controls = rowNodes.concat(
                    [
                        ui.button({
                            text: "Add",
                            variant: "ghost-muted",
                            size: "small",
                            disabled: disabled,
                            onPress: () => {
                                if (!idleEditable()) return;
                                if (!s.idleRows) s.idleRows = [];
                                const editor = ctx.CreateEditor();
                                const row = { id: nextIdleRowId, model: "", editor: editor };
                                nextIdleRowId += 1;
                                s.idleRows.push(row);
                                s.idleErrors = null;
                                changed.Fire();
                            },
                        }),
                    ],
                    sectionErrorNodes
                );
                return ui.col(
                    { key: "setting-context-watch-setting-idleCompactByModel", w: "full", gap: 8, py: 20 },
                    [
                        ui.text("Idle compact by model", { size: 13, weight: "semibold", wrap: true }),
                        ui.text("Per-model idle minutes; 0 disables a model", {
                            size: 13,
                            weight: "regular",
                            lineHeight: 20,
                            color: "text-muted",
                            wrap: true,
                        }),
                    ].concat(controls)
                );
            };
            const children = [];
            if (!s) {
                children.push(ui.text("Open a session to change Context Watch settings.", { size: 12, color: "text-weak", wrap: true }));
            } else if (!s.settings && s.error) {
                children.push(ui.text(s.error, { size: 12, color: "status-danger", wrap: true }));
                children.push(
                    ui.button({
                        text: "Retry",
                        variant: "ghost-muted",
                        size: "small",
                        onPress: () => {
                            settingsLoadKey = key;
                            refresh(key, sid, directory);
                        },
                    })
                );
            }
            if (s && s.settings && s.error) {
                children.push(ui.text(s.error, { size: 12, color: "status-danger", wrap: true }));
            }
            children.push(
                ui.settingsList({ title: "General", w: "full" }, [
                    switchRow({ key: "sidebar", title: "Sidebar", note: "Show Context Watch in the sidebar" }),
                    switchRow({ key: "verbose", title: "Verbose logging", note: "Log every context warning" }),
                ])
            );
            children.push(
                ui.settingsList({ title: "Compaction", w: "full" }, [
                    compactRow(),
                    idleCompactSwitchRow(),
                    fieldRow(idleCompactMinutesField),
                    fieldRow(idleCompactMinTokensField),
                    switchRow(idleCompactSubagentsSetting),
                    idleByModelBlock(),
                ])
            );
            children.push(
                ui.settingsList(
                    { title: "Thresholds", w: "full" },
                    numericFields.map(fieldRow).concat([switchRow(compactSubagentsSetting)])
                )
            );
            const messageError = s && s.fieldErrors ? s.fieldErrors.message : null;
            const messageBlock = [
                ui.text(messageField.title, { size: 13, weight: "semibold", wrap: true }),
                ui.text(messageField.note, { size: 13, color: "text-weak", wrap: true }),
                ui.field({
                    label: messageField.title,
                    editor: messageField.editor,
                    w: "full",
                    multiline: true,
                    minH: 96,
                    minW: 0,
                    placeholder: messageField.placeholder,
                    disabled: disabled,
                    invalid: !!messageError,
                    onSubmit: () => task.spawn(() => saveFields(key, sid, directory)),
                }),
            ];
            if (messageError) messageBlock.push(ui.text(messageError, { size: 12, color: "status-danger", wrap: true }));
            children.push(
                ui.settingsList({ title: "Message", w: "full" }, [
                    ui.col({ key: "setting-context-watch-setting-message", w: "full", gap: 8, py: 20 }, messageBlock),
                ])
            );
            children.push(
                ui.row({ gap: 8, wrap: true }, [
                    ui.button({
                        text: "Save",
                        variant: "neutral",
                        size: "small",
                        disabled: disabled,
                        loading: s ? s.busy : false,
                        onPress: () => task.spawn(() => saveFields(key, sid, directory)),
                    }),
                ])
            );
            return ui.col({ w: "full", gap: 16 }, children);
        });
    }

    // Auto Compact panel: Session reads one snapshot and shows the routed
    // session, Global fans out by directory and shows every active session.
    const sessionPages = {};
    const globalPage = { sessions: [], loaded: false, loading: false, error: null, generation: 0 };
    let panelPage = "session";
    let currentView = null;
    let eventRefreshScheduled = false;
    let ticker = null;

    function sessionPageFor(directory) {
        const key = directory || "";
        if (!sessionPages[key]) {
            sessionPages[key] = {
                directory: key,
                sessions: [],
                loaded: false,
                loading: false,
                error: null,
                generation: 0,
            };
        }
        return sessionPages[key];
    }

    function applySnapshotSessions(rawSessions, receivedAt, target) {
        for (const raw of Array.isArray(rawSessions) ? rawSessions : []) {
            const entry = normalizeSession(raw, receivedAt);
            if (!entry) continue;
            const existing = target.get(entry.sessionID);
            target.set(entry.sessionID, existing ? mergeSession(existing, entry) : entry);
        }
    }

    async function loadSessionSnapshot(page) {
        page.generation += 1;
        const generation = page.generation;
        page.loading = true;
        page.error = null;
        changed.Fire();
        try {
            const [result, err] = await rpc("snapshot", {}, page.directory);
            if (page.generation !== generation) return;
            if (err || !result || result.ok === false) {
                page.error = err || (result && result.error) || "Snapshot failed";
                page.sessions = [];
                page.loaded = false;
                return;
            }
            const receivedAt = Date.now();
            const map = new Map();
            applySnapshotSessions(result.sessions, receivedAt, map);
            page.sessions = Array.from(map.values());
            page.loaded = true;
        } catch (error) {
            if (page.generation === generation) {
                page.error = errorText(error);
                page.sessions = [];
                page.loaded = false;
            }
        } finally {
            if (page.generation === generation) {
                page.loading = false;
                changed.Fire();
            }
        }
    }

    function targetServerKey() {
        const routed = Sessions && typeof Sessions.Routed === "function" ? Sessions.Routed() : null;
        if (routed && typeof routed.serverId === "string" && routed.serverId.length > 0) return routed.serverId;
        if (Server && typeof Server.IsLocal === "function") {
            try {
                if (Server.IsLocal()) return "local";
            } catch {
                // fall back to every listed session
            }
        }
        return null;
    }

    function listServerSessions() {
        if (!Sessions || typeof Sessions.List !== "function") return [];
        let list = null;
        for (const options of [{}, undefined, { server: "*" }]) {
            try {
                const result = options === undefined ? Sessions.List() : Sessions.List(options);
                if (Array.isArray(result)) {
                    list = result;
                    break;
                }
                if (result && Array.isArray(result.items)) {
                    list = result.items;
                    break;
                }
            } catch {
                // try the next list shape
            }
        }
        if (!Array.isArray(list)) return [];
        const sessions = list.filter((item) => item && typeof item === "object" && typeof item.id === "string");
        const target = targetServerKey();
        if (!target) return sessions;
        return sessions.filter(
            (item) => typeof item.serverId !== "string" || item.serverId.length === 0 || item.serverId === target
        );
    }

    async function loadGlobalPage() {
        const g = globalPage;
        g.generation += 1;
        const generation = g.generation;
        g.loading = true;
        g.error = null;
        changed.Fire();
        try {
            const listed = listServerSessions();
            const routed = Sessions && typeof Sessions.Routed === "function" ? Sessions.Routed() : null;
            const directories = [];
            const addDirectory = (directory) => {
                if (typeof directory !== "string" || directory.length === 0) return;
                if (!directories.includes(directory)) directories.push(directory);
            };
            addDirectory(routed && routed.directory);
            for (const session of listed) addDirectory(session.directory);
            if (directories.length === 0) directories.push("");
            const results = await Promise.all(
                directories.map(async (directory) => {
                    try {
                        const [result, err] = await rpc("snapshot", {}, directory);
                        return { result, err, receivedAt: Date.now() };
                    } catch (error) {
                        return { result: null, err: errorText(error), receivedAt: Date.now() };
                    }
                })
            );
            if (g.generation !== generation) return;
            const merged = new Map();
            let succeeded = 0;
            let firstError = null;
            for (const item of results) {
                if (item.err || !item.result || item.result.ok === false) {
                    const message = item.err || (item.result && item.result.error) || "Snapshot failed";
                    if (!firstError) firstError = message;
                    continue;
                }
                succeeded += 1;
                applySnapshotSessions(item.result.sessions, item.receivedAt, merged);
            }
            if (succeeded === 0) {
                g.error = firstError || "Snapshot failed";
                g.sessions = [];
                g.loaded = false;
                return;
            }
            const listedByID = new Map(listed.map((session) => [session.id, session]));
            const order = new Map(listed.map((session, index) => [session.id, index]));
            const sessions = Array.from(merged.values()).map((entry) => {
                const listedSession = listedByID.get(entry.sessionID);
                return listedSession ? enrichEntry(entry, listedSession) : entry;
            });
            sessions.sort((a, b) => {
                const indexA = order.has(a.sessionID) ? order.get(a.sessionID) : Infinity;
                const indexB = order.has(b.sessionID) ? order.get(b.sessionID) : Infinity;
                if (indexA !== indexB) return indexA - indexB;
                return a.sessionID.localeCompare(b.sessionID);
            });
            g.sessions = sessions;
            g.loaded = true;
        } catch (error) {
            if (g.generation === generation) {
                g.error = errorText(error);
                g.sessions = [];
                g.loaded = false;
            }
        } finally {
            if (g.generation === generation) {
                g.loading = false;
                changed.Fire();
            }
        }
    }

    function refreshCurrentPage() {
        if (!currentView) return;
        if (currentView.page === "global") {
            if (globalPage.loaded || globalPage.loading) task.spawn(() => loadGlobalPage());
            return;
        }
        if (currentView.page === "session" && currentView.sessionId) {
            const page = sessionPageFor(currentView.directory);
            if (page.loaded || page.loading) task.spawn(() => loadSessionSnapshot(page));
        }
    }

    function scheduleEventRefresh() {
        if (eventRefreshScheduled) return;
        eventRefreshScheduled = true;
        task.spawn(async () => {
            eventRefreshScheduled = false;
            refreshCurrentPage();
        });
    }

    for (const name of ["activityChanged", "idleChanged", "changed", "settingsChanged"]) {
        if (!Server || typeof Server.OnEvent !== "function") break;
        const signal = Server.OnEvent("rpc.context-watch." + name);
        if (signal && typeof signal.Connect === "function") signal.Connect(() => scheduleEventRefresh());
    }

    function tick() {
        if (ticker !== null) return;
        ticker = true;
        task.delay(1, () => {
            ticker = null;
            changed.Fire();
        });
    }

    function renderIdentity(entry, options) {
        const opts = options || {};
        const title = entry.title || shortSessionID(entry.sessionID) || "Session";
        const meta = [];
        if (typeof entry.state === "string" && entry.state.length > 0 && entry.state !== "unknown") {
            meta.push(stateLabel(entry.state));
        }
        if (entry.isSubagent) meta.push("Subagent");
        if (typeof entry.agent === "string" && entry.agent.length > 0) meta.push(entry.agent);
        const model = modelText(entry.model);
        if (model) meta.push(model);
        if (entry.outcome) meta.push(entry.outcome);
        if (opts.showDirectory && entry.directory) meta.push(entry.directory);
        if (opts.summary) {
            const elapsed = subagentElapsed(opts.summary, opts.now);
            if (elapsed !== null) meta.push("running " + countdownText(elapsed));
        }
        return ui.col({ w: "full", gap: 2 }, [
            ui.text(title, { size: opts.size || 13, weight: "semibold", wrap: true, w: "full" }),
            ui.text(meta.join(" \u00b7 "), { size: 12, color: "text-weak", wrap: true }),
        ]);
    }

    function warnThresholdText(context) {
        const parts = [];
        const warnTokens = finiteNumber(context.warnTokens);
        if (warnTokens !== null) parts.push(tokenText(warnTokens) + " tokens");
        const warnPercent = finiteNumber(context.warnPercent);
        if (warnPercent !== null) {
            const pct = warnPercent <= 1 ? warnPercent * 100 : warnPercent;
            parts.push(Math.round(pct) + "%");
        }
        if (parts.length === 0) return "Warn band disabled";
        return "Warn at " + parts.join(" or ");
    }

    function renderContextSection(entry) {
        const context = entry.context || {};
        const percent = contextPercent(context);
        const tokens = finiteNumber(context.tokens);
        const window = finiteNumber(context.window);
        const stats = [];
        if (percent !== null) stats.push(Math.round(percent) + "%");
        if (tokens !== null && window !== null) stats.push(tokenText(tokens) + " / " + tokenText(window) + " tokens");
        else if (tokens !== null) stats.push(tokenText(tokens) + " tokens");
        else if (window !== null) stats.push(tokenText(window) + " token window");
        const main = stats.length > 0 ? stats.join(" \u00b7 ") : "No context sample yet";
        const lines = [
            ui.text("Context", { size: 12, weight: "semibold" }),
        ];
        const detail = [
            ui.text(main, { size: 13, weight: "medium", wrap: true }),
            ui.text(warnThresholdText(context), { size: 12, color: "text-weak", wrap: true }),
        ];
        if (context.over === true) {
            detail.push(ui.text("Over warn band", { size: 12, weight: "medium", color: "status-warning", wrap: true }));
        } else if (percent !== null || tokens !== null) {
            detail.push(ui.text("Within warn band", { size: 12, color: "text-weak", wrap: true }));
        } else {
            detail.push(ui.text("No warn band reading yet", { size: 12, color: "text-weak", wrap: true }));
        }
        const lastStepAt = finiteNumber(context.lastStepAt);
        if (lastStepAt !== null) {
            detail.push(ui.text("Last step " + clockText(lastStepAt), { size: 12, color: "text-weak", wrap: true }));
        }
        const content = [];
        if (percent !== null || tokens !== null) {
            content.push(
                ui.progressCircle({
                    key: "cw-context-ring:" + entry.sessionID,
                    percentage: percent === null ? 0 : Math.max(0, Math.min(100, percent)),
                    size: 36,
                    track: "surface-4",
                    progress: context.over === true ? "status-warning" : "accent",
                })
            );
        }
        content.push(ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, detail));
        lines.push(ui.row({ w: "full", gap: 10, align: "center", wrap: true }, content));
        return ui.col({ key: "cw-context:" + entry.sessionID, w: "full", gap: 4 }, lines);
    }

    function renderCompactionSection(entry, now) {
        const compaction = entry.compaction || { active: false, attemptPending: false };
        const active = compaction.active === true || entry.state === "compacting";
        const children = [ui.text("Compaction", { size: 12, weight: "semibold" })];
        if (active) {
            const row = [
                ui.loader({ key: "cw-compaction-loader:" + entry.sessionID, size: 14 }),
                ui.text("Compacting now", { size: 13, weight: "semibold" }),
            ];
            const elapsed = elapsedSince(compaction.startedAt, now);
            if (elapsed !== null) {
                row.push(ui.text("elapsed " + countdownText(elapsed), { size: 12, color: "text-weak", tabular: true }));
            }
            children.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, row));
            if (typeof compaction.reason === "string" && compaction.reason.length > 0) {
                children.push(ui.text("Reason: " + compaction.reason, { size: 12, color: "text-weak", wrap: true }));
            }
        } else {
            children.push(ui.text("Not compacting", { size: 12, color: "text-weak", wrap: true }));
        }
        if (compaction.attemptPending === true) {
            children.push(ui.text("Compaction starting", { size: 12, weight: "medium", wrap: true }));
        }
        if (compaction.pendingModel && typeof compaction.pendingModel === "object") {
            const compactModel = modelText(compaction.pendingModel.compact);
            const originalModel = modelText(compaction.pendingModel.original);
            if (compactModel || originalModel) {
                let line = "Pending model override: " + (compactModel || originalModel);
                if (compactModel && originalModel) line += " (from " + originalModel + ")";
                children.push(ui.text(line, { size: 12, color: "text-weak", wrap: true }));
            }
        }
        return ui.col({ key: "cw-compaction:" + entry.sessionID, w: "full", gap: 4 }, children);
    }

    function idleMetaText(idle) {
        const parts = [];
        const deadline = finiteNumber(idle.deadline);
        if (deadline !== null && deadline > 0) parts.push("Deadline " + clockText(deadline));
        const armedAt = finiteNumber(idle.armedAt);
        if (armedAt !== null && armedAt > 0) parts.push("Armed " + clockText(armedAt));
        const lastRequestAt = finiteNumber(idle.lastRequestAt);
        if (lastRequestAt !== null && lastRequestAt > 0) parts.push("Last request " + clockText(lastRequestAt));
        return parts.join(" \u00b7 ");
    }

    function renderIdleSection(entry, now) {
        const idle = entry.idle || { armed: false, minTokens: 0 };
        const floor = finiteNumber(idle.minTokens) ?? 0;
        const floorText = tokenText(floor) + " tokens";
        const tokens = finiteNumber(entry.context && entry.context.tokens);
        const floorLine =
            tokens !== null ? "Context " + tokenText(tokens) + " / " + floorText + " floor" : "Floor " + floorText;
        const children = [ui.text("Auto Compact", { size: 12, weight: "semibold" })];
        if (idle.armed === true) {
            const remaining = idleRemaining(idle, now);
            if (remaining === null) {
                children.push(ui.text("Armed", { size: 15, weight: "semibold" }));
            } else if (remaining <= 0) {
                children.push(ui.text("Compaction due", { size: 15, weight: "semibold" }));
            } else {
                children.push(
                    ui.text(countdownText(remaining), {
                        size: 32,
                        weight: "semibold",
                        tabular: true,
                        lineHeight: 40,
                    })
                );
            }
            const minutes = finiteNumber(idle.minutes);
            children.push(
                ui.text(minutes !== null ? "Until Auto Compact, " + minutes + " min timeout" : "Until Auto Compact", {
                    size: 12,
                    color: "text-weak",
                    wrap: true,
                })
            );
            children.push(ui.text(floorLine, { size: 12, color: "text-weak", wrap: true }));
            const meta = idleMetaText(idle);
            if (meta.length > 0) children.push(ui.text(meta, { size: 12, color: "text-weak", wrap: true }));
        } else {
            children.push(ui.text("No Auto Compact timer", { size: 13, weight: "semibold", wrap: true }));
            const floorK = Math.round(floor / 1000) + "k";
            children.push(
                ui.text(
                    "Starts when a turn ends above " +
                        floorK +
                        " tokens while Auto Compact is on; skipped while compacting, busy, or below the floor.",
                    { size: 12, color: "text-weak", wrap: true }
                )
            );
            children.push(ui.text(floorLine, { size: 12, color: "text-weak", wrap: true }));
        }
        return ui.col({ key: "cw-idle:" + entry.sessionID, w: "full", gap: 4 }, children);
    }

    function renderSubagentSummary(sub, now, prefix) {
        const title = sub.title || shortSessionID(sub.sessionID) || "Subagent";
        const meta = [];
        if (sub.agent) meta.push(sub.agent);
        const elapsed = subagentElapsed(sub, now);
        if (elapsed !== null) meta.push("elapsed " + countdownText(elapsed));
        else meta.push("running");
        const children = [
            ui.text(title, { size: 13, weight: "semibold", wrap: true }),
            ui.text(meta.join(" \u00b7 "), { size: 12, color: "text-weak", wrap: true }),
        ];
        if (sub.idle && sub.idle.armed === true) {
            const remaining = idleRemaining(sub.idle, now);
            const idleRow = [];
            if (remaining === null) {
                idleRow.push(ui.text("Idle timer armed", { size: 13, weight: "semibold" }));
            } else if (remaining <= 0) {
                idleRow.push(ui.text("Auto Compact due", { size: 13, weight: "semibold" }));
            } else {
                idleRow.push(ui.text(countdownText(remaining), { size: 15, weight: "semibold", tabular: true }));
                const minutes = finiteNumber(sub.idle.minutes);
                idleRow.push(
                    ui.text("until Auto Compact" + (minutes !== null ? ", " + minutes + " min" : ""), {
                        size: 12,
                        color: "text-weak",
                    })
                );
            }
            children.push(ui.row({ gap: 6, align: "center", wrap: true }, idleRow));
        }
        return ui.col({ key: "cw-subagent:" + (prefix || "") + sub.sessionID, w: "full", gap: 2 }, children);
    }

    function buildGlobalView(allEntries, active) {
        const activeById = new Map(active.map((entry) => [entry.sessionID, entry]));
        const allById = new Map(allEntries.map((entry) => [entry.sessionID, entry]));
        const parentOf = new Map();
        for (const entry of active) {
            let parentID = null;
            let cursor = typeof entry.parentID === "string" ? entry.parentID : null;
            const seen = new Set([entry.sessionID]);
            while (cursor && !seen.has(cursor)) {
                if (activeById.has(cursor)) {
                    parentID = cursor;
                    break;
                }
                seen.add(cursor);
                const parent = allById.get(cursor);
                cursor = parent && typeof parent.parentID === "string" ? parent.parentID : null;
            }
            if (!parentID) {
                const owner = active.find(
                    (candidate) =>
                        candidate.sessionID !== entry.sessionID &&
                        Array.isArray(candidate.subagents) &&
                        candidate.subagents.some((sub) => sub && sub.sessionID === entry.sessionID)
                );
                if (owner) parentID = owner.sessionID;
            }
            if (parentID === entry.sessionID) parentID = null;
            parentOf.set(entry.sessionID, parentID);
        }
        const childrenByParent = new Map();
        const roots = [];
        for (const entry of active) {
            const parentID = parentOf.get(entry.sessionID);
            if (parentID && activeById.has(parentID)) {
                let children = childrenByParent.get(parentID);
                if (!children) {
                    children = [];
                    childrenByParent.set(parentID, children);
                }
                children.push(entry);
            } else {
                roots.push(entry);
            }
        }
        if (roots.length === 0 && active.length > 0) {
            const first = active[0];
            parentOf.set(first.sessionID, null);
            roots.push(first);
            childrenByParent.clear();
            for (const entry of active) {
                if (entry === first) continue;
                const parentID = parentOf.get(entry.sessionID);
                if (parentID && activeById.has(parentID)) {
                    let children = childrenByParent.get(parentID);
                    if (!children) {
                        children = [];
                        childrenByParent.set(parentID, children);
                    }
                    children.push(entry);
                }
            }
        }
        return { activeById, parentOf, childrenByParent, roots };
    }

    function renderGlobalCard(entry, view, now, visited, options) {
        const opts = options || {};
        const nextVisited = new Set(visited);
        nextVisited.add(entry.sessionID);
        return ui.col(
            {
                key: "cw-global-card:" + entry.sessionID,
                w: "full",
                gap: 8,
                px: 12,
                py: 10,
                radius: 8,
                fill: opts.nested ? "surface-2" : "surface-1",
                border: "border-weak",
            },
            [
                renderIdentity(entry, {
                    showDirectory: true,
                    summary: entry._summary,
                    now: now,
                    size: 14,
                }),
                renderContextSection(entry),
                renderCompactionSection(entry, now),
                renderIdleSection(entry, now),
                renderSubagentsSection(entry, view, now, nextVisited),
            ]
        );
    }

    function renderSubagentsSection(entry, view, now, visited) {
        const children = [ui.text("Subagents", { size: 12, weight: "semibold" })];
        const items = [];
        const seen = new Set();
        const subagents = Array.isArray(entry.subagents) ? entry.subagents : [];
        if (view) {
            for (const sub of subagents) {
                if (!sub || typeof sub.sessionID !== "string" || seen.has(sub.sessionID)) continue;
                seen.add(sub.sessionID);
                const full = view.activeById.get(sub.sessionID);
                if (full) {
                    if (view.parentOf.get(full.sessionID) !== entry.sessionID) continue;
                    if (visited.has(full.sessionID)) continue;
                    items.push(renderGlobalCard(entryWithSummary(full, sub), view, now, visited, { nested: true }));
                } else {
                    items.push(renderSubagentSummary(sub, now, entry.sessionID + ":"));
                }
            }
            for (const child of view.childrenByParent.get(entry.sessionID) || []) {
                if (!child || seen.has(child.sessionID)) continue;
                seen.add(child.sessionID);
                if (visited.has(child.sessionID)) continue;
                items.push(renderGlobalCard(child, view, now, visited, { nested: true }));
            }
        } else {
            for (const sub of subagents) {
                if (!sub || typeof sub.sessionID !== "string" || seen.has(sub.sessionID)) continue;
                seen.add(sub.sessionID);
                items.push(renderSubagentSummary(sub, now, entry.sessionID + ":"));
            }
        }
        if (items.length === 0) {
            items.push(ui.text("No running subagents", { size: 12, color: "text-weak", wrap: true }));
        }
        return ui.col({ key: "cw-subagents:" + entry.sessionID, w: "full", gap: 6 }, children.concat(items));
    }

    function renderSessionBody(entry, now) {
        return ui.col({ w: "full", gap: 12 }, [
            renderIdentity(entry, { size: 15 }),
            renderContextSection(entry),
            renderCompactionSection(entry, now),
            renderIdleSection(entry, now),
            renderSubagentsSection(entry, null, now, new Set()),
        ]);
    }

    function renderSessionContent(sid, page, entry, now) {
        if (!sid) {
            return [ui.text("Open a session to see Auto Compact.", { size: 12, color: "text-weak", wrap: true })];
        }
        if (page && page.error) {
            return [
                ui.text("No data", { size: 15, weight: "semibold", wrap: true }),
                ui.text(page.error, { size: 12, color: "status-danger", wrap: true }),
            ];
        }
        if (!page || !page.loaded) {
            return [ui.text("Loading Auto Compact\u2026", { size: 12, color: "text-weak", wrap: true })];
        }
        if (!entry) {
            return [
                ui.text("No snapshot for this session yet", { size: 13, weight: "semibold", wrap: true }),
                ui.text("Auto Compact reports this session after a context step.", {
                    size: 12,
                    color: "text-weak",
                    wrap: true,
                }),
            ];
        }
        const children = [renderSessionBody(entry, now)];
        if (page.loading) children.push(ui.text("Refreshing\u2026", { size: 12, color: "text-weak", wrap: true }));
        return children;
    }

    function renderGlobalContent(activeEntries, now) {
        if (globalPage.error) {
            return [
                ui.text("No data", { size: 15, weight: "semibold", wrap: true }),
                ui.text(globalPage.error, { size: 12, color: "status-danger", wrap: true }),
            ];
        }
        if (!globalPage.loaded) {
            return [ui.text("Loading Auto Compact\u2026", { size: 12, color: "text-weak", wrap: true })];
        }
        const children = [];
        if (globalPage.loading) {
            children.push(ui.text("Refreshing\u2026", { size: 12, color: "text-weak", wrap: true }));
        }
        if (activeEntries.length === 0) {
            children.push(ui.text("No active timers on this server", { size: 13, weight: "semibold", wrap: true }));
            children.push(
                ui.text(
                    "Auto Compact lists sessions with an idle timer, active compaction, running subagents, or context over the warn band.",
                    { size: 12, color: "text-weak", wrap: true }
                )
            );
            return children;
        }
        const view = buildGlobalView(globalPage.sessions, activeEntries);
        const cards = view.roots.map((entry) => renderGlobalCard(entry, view, now, new Set(), {}));
        children.push(ui.col({ key: "cw-global-list", w: "full", gap: 10 }, cards));
        return children;
    }

    function pageButton(page, label) {
        return ui.button({
            key: "cw-page-" + page,
            text: label,
            variant: panelPage === page ? "neutral" : "ghost-muted",
            size: "small",
            pressed: panelPage === page,
            onPress: () => {
                if (panelPage === page) return;
                panelPage = page;
                changed.Fire();
            },
        });
    }

    function renderAutoCompact(v, props) {
        const options = props || {};
        const sid = options.sessionId || null;
        const directory = typeof options.directory === "string" ? options.directory : "";
        const active = options.active !== false;
        currentView = { page: panelPage, sessionId: sid, directory };
        const now = Date.now();
        let sessionPage = null;
        let entry = null;
        let activeEntries = [];
        let needsTick = false;
        if (panelPage === "session") {
            if (sid) {
                sessionPage = sessionPageFor(directory);
                if (!sessionPage.loaded && !sessionPage.loading && !sessionPage.error) {
                    task.spawn(() => loadSessionSnapshot(sessionPage));
                }
                if (sessionPage.loaded) {
                    entry = sessionPage.sessions.find((item) => item.sessionID === sid) || null;
                    needsTick = entryNeedsTick(entry, now);
                }
            }
        } else {
            if (!globalPage.loaded && !globalPage.loading && !globalPage.error) {
                task.spawn(() => loadGlobalPage());
            }
            if (globalPage.loaded) {
                activeEntries = globalPage.sessions.filter(isSessionActive);
                needsTick = activeEntries.some((item) => entryNeedsTick(item, now));
            }
        }
        if (active && needsTick) tick();
        const sessionVersion = sessionPage
            ? [
                  sessionPage.loaded ? "1" : "0",
                  sessionPage.loading ? "1" : "0",
                  sessionPage.error || "",
                  sessionPage.sessions.length,
              ].join("|")
            : "";
        const globalVersion = [
            globalPage.loaded ? "1" : "0",
            globalPage.loading ? "1" : "0",
            globalPage.error || "",
            globalPage.sessions.length,
        ].join("|");
        const version = [
            changed.Version(),
            panelPage,
            sid || "",
            directory,
            active ? "active" : "hidden",
            options.width !== undefined ? options.width : "",
            options.placement || "",
            Math.floor(now / 1000),
            sessionVersion,
            globalVersion,
        ].join(":");
        return v.Memo("context-watch-panel:" + (sid || "") + ":" + panelPage, version, () => {
            const tight = options.placement === "mobile" || (typeof options.width === "number" && options.width < 420);
            const header = ui.row({ key: "cw-header", w: "full", gap: 8, align: "center", wrap: true }, [
                ui.row({ gap: 6, align: "center", grow: 1, minW: 0 }, [
                    ui.icon("outline-eye", { size: 16, color: "text-base" }),
                    ui.text("Auto Compact", { size: 15, weight: "semibold", wrap: true }),
                ]),
                ui.row({ gap: 4, align: "center", wrap: true }, [
                    pageButton("session", "Session"),
                    pageButton("global", "Global"),
                ]),
            ]);
            const body =
                panelPage === "global"
                    ? renderGlobalContent(activeEntries, now)
                    : renderSessionContent(sid, sessionPage, entry, now);
            const loadingNow = panelPage === "global" ? globalPage.loading : !!(sessionPage && sessionPage.loading);
            const canRefresh = panelPage === "global" || !!sid;
            const footer = ui.row({ key: "cw-actions", w: "full", gap: 8, wrap: true }, [
                ui.button({
                    key: "cw-refresh",
                    text: "Refresh",
                    variant: "ghost-muted",
                    size: "small",
                    disabled: loadingNow || !canRefresh,
                    onPress: () => {
                        if (panelPage === "global") {
                            task.spawn(() => loadGlobalPage());
                        } else if (sid) {
                            task.spawn(() => loadSessionSnapshot(sessionPageFor(directory)));
                        }
                    },
                }),
                ui.button({
                    key: "cw-settings",
                    text: "Settings",
                    variant: "ghost-muted",
                    size: "small",
                    onPress: () => Layout.OpenSettings(PAGE_ID),
                }),
            ]);
            return ui.col(
                {
                    key: "cw-panel",
                    w: "full",
                    h: "full",
                    pad: tight ? 12 : 16,
                    gap: 12,
                    scrollY: true,
                },
                [header].concat(body, [footer])
            );
        });
    }

    ctx.AddPanel({
        id: PANEL_ID,
        title: "Auto Compact",
        icon: "outline-eye",
        pane: "side",
        mobile: { title: "Auto Compact", order: 60, kind: "menu", icon: "outline-eye" },
        onFocus: (props) => {
            if (!props) return;
            if (panelPage === "global") {
                if (!globalPage.loaded && !globalPage.loading && !globalPage.error) {
                    task.spawn(() => loadGlobalPage());
                }
            } else if (props.sessionId) {
                const page = sessionPageFor(props.directory || "");
                if (!page.loaded && !page.loading && !page.error) {
                    task.spawn(() => loadSessionSnapshot(page));
                }
            }
            changed.Fire();
        },
        render: (v, props) => renderAutoCompact(v, props),
    });

    ctx.AddCommand({
        id: "countdown",
        title: "Context Watch countdown",
        group: "View",
        run: () => {
            panelPage = "session";
            changed.Fire();
            Layout.OpenPanel(PANEL_ID);
        },
    });

    ctx.AddCommand({
        id: "global",
        title: "Context Watch global timers",
        group: "View",
        run: () => {
            panelPage = "global";
            changed.Fire();
            Layout.OpenPanel(PANEL_ID);
        },
    });

    ctx.AddCommand({
        id: "settings",
        title: "Context Watch settings",
        group: "View",
        run: () => Layout.OpenSettings(PAGE_ID),
    });

    ctx.AddSettingsPage({
        id: PAGE_ID,
        icon: "outline-eye",
        title: "Context Watch",
        description: "Thresholds, sidebar, logging, compaction, and message",
        entries: [
            { id: "context-watch-setting-sidebar", title: "Sidebar" },
            { id: "context-watch-setting-verbose", title: "Verbose logging" },
            { id: "context-watch-setting-compactModel", title: "Compact model" },
            { id: "context-watch-setting-idleCompact", title: "Idle auto-compaction" },
            { id: "context-watch-setting-idleCompactMinutes", title: "Idle compact minutes" },
            { id: "context-watch-setting-idleCompactMinTokens", title: "Idle compact min tokens" },
            { id: "context-watch-setting-idleCompactSubagents", title: "Compact idle subagents" },
            { id: "context-watch-setting-idleCompactByModel", title: "Idle compact by model" },
            { id: "context-watch-setting-warnPercent", title: "Warn percent" },
            { id: "context-watch-setting-warnTokens", title: "Warn tokens" },
            { id: "context-watch-setting-windowTokens", title: "Window tokens" },
            { id: "context-watch-setting-rearmPercent", title: "Rearm percent" },
            { id: "context-watch-setting-rearmTokens", title: "Rearm tokens" },
            { id: "context-watch-setting-compactSubagents", title: "Compact subagents at threshold" },
            { id: "context-watch-setting-message", title: "Message" },
        ],
        render: (v) => renderSettings(v),
    });
});
