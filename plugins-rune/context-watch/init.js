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
const USE_GLOBAL_CHOICE = "__use_global__";
const CUSTOM_CHOICE = "__custom__";
const SESSION_SETTINGS = Object.freeze([
    Object.freeze({ group: "When idle", label: "Compact after", key: "idleCompactMinutes", kind: "minutes" }),
    Object.freeze({ group: "When idle", label: "Minimum context", key: "idleCompactMinTokens", kind: "tokens" }),
    Object.freeze({ group: "When idle", label: "Compact idle subagents", key: "idleCompactSubagents", kind: "boolean" }),
    Object.freeze({ group: "As it fills up", label: "Warn and compact", key: "thresholdCompact", kind: "boolean" }),
    Object.freeze({ group: "As it fills up", label: "Include subagents", key: "compactSubagents", kind: "boolean" }),
    Object.freeze({ group: "As it fills up", label: "Warn at tokens", key: "warnTokens", kind: "tokensNullable" }),
    Object.freeze({ group: "As it fills up", label: "Warn at percent", key: "warnPercent", kind: "percentNullable" }),
    Object.freeze({ group: "Both", label: "Compact model", key: "compactModel", kind: "model" }),
]);
const SESSION_SETTING_GROUPS = Object.freeze(["When idle", "As it fills up", "Both"]);
const SESSION_SETTING_BY_KEY = Object.freeze(
    SESSION_SETTINGS.reduce((acc, setting) => {
        acc[setting.key] = setting;
        return acc;
    }, {})
);
const GLOBAL_SETTING_LABELS = Object.freeze({
    sidebar: "Sidebar",
    verbose: "Verbose logging",
    thresholdCompact: "Warn and compact",
    idleCompactMinutes: "Compact after (minutes)",
    idleCompactMinTokens: "Minimum context",
    idleCompactSubagents: "Compact idle subagents",
    compactModel: "Compact model",
    idleCompactByModel: "Idle Compact by model",
    warnPercent: "Warn percent",
    warnTokens: "Warn tokens",
    windowTokens: "Compact at tokens",
    rearmPercent: "Rearm percent",
    rearmTokens: "Rearm tokens",
    compactSubagents: "Include subagents",
    message: "Message",
});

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

function parseCustomSetting(setting, raw) {
    const text = String(raw === undefined || raw === null ? "" : raw).trim();
    if (setting.kind === "minutes") {
        const value = Number(text);
        if (text === "" || !Number.isFinite(value) || value < 0) {
            return { ok: false, error: "Enter 0 or more minutes. The setting has not changed." };
        }
        return { ok: true, value: value };
    }
    if (setting.kind === "tokens") {
        const value = Number(text);
        if (text === "" || !Number.isFinite(value) || value < 0) {
            return { ok: false, error: "Enter 0 or more tokens. The setting has not changed." };
        }
        return { ok: true, value: value };
    }
    if (setting.kind === "tokensNullable") {
        const value = Number(text);
        if (text === "" || !Number.isFinite(value) || value <= 0) {
            return { ok: false, error: "Enter a number greater than 0. The setting has not changed." };
        }
        return { ok: true, value: value };
    }
    if (setting.kind === "percentNullable") {
        const value = Number(text);
        if (text === "" || !Number.isFinite(value) || value <= 0 || value > 100) {
            return { ok: false, error: "Enter a percentage greater than 0 and up to 100. The setting has not changed." };
        }
        return { ok: true, value: value / 100 };
    }
    return { ok: false, error: "Unsupported setting." };
}

function percentLabel(fraction) {
    const percent = Number(fraction) * 100;
    if (!Number.isFinite(percent)) return String(fraction);
    return String(Math.round(percent * 100) / 100) + "%";
}

function customInitialText(setting, value) {
    if (value === null || value === undefined) return "";
    if (setting.kind === "percentNullable") {
        return typeof value === "number" && Number.isFinite(value)
            ? String(Math.round(value * 10000) / 100)
            : "";
    }
    if (setting.kind === "minutes" || setting.kind === "tokens" || setting.kind === "tokensNullable") {
        return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
    }
    return "";
}

function customFieldLabel(setting) {
    if (setting.kind === "minutes") return "Minutes";
    if (setting.kind === "percentNullable") return "Percent";
    return "Tokens";
}

function customFieldPlaceholder(setting) {
    if (setting.kind === "minutes") return "15";
    if (setting.kind === "percentNullable") return "77";
    return "200000";
}

function otherValueText(value) {
    if (value === null || value === undefined) return "Off";
    if (typeof value === "boolean") return value ? "On" : "Off";
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
}

function valuesEqual(a, b) {
    if (a === b) return true;
    if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
    return false;
}

function overrideCountOf(entry) {
    const count = finiteNumber(entry && entry.overrideCount);
    return count !== null && count > 0 ? Math.floor(count) : 0;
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

function durationWords(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    if (total < 60) return total + " s";
    const minutes = Math.floor(total / 60);
    if (minutes < 60) return minutes + " min";
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest > 0 ? hours + " h " + rest + " min" : hours + " h";
}

function timePhrase(ms, detail) {
    if (detail) return countdownText(ms);
    return durationWords(ms);
}

function finiteNumber(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function tokensShort(value) {
    if (value >= 1000000) {
        const millions = value / 1000000;
        const rounded = Math.round(millions * 10) / 10;
        return (Number.isInteger(rounded) ? String(rounded) : String(rounded)) + "M";
    }
    if (value >= 1000) return Math.round(value / 1000) + "k";
    return String(Math.round(value));
}

function shortSessionID(id) {
    if (typeof id !== "string") return "";
    if (id.length <= 16) return id;
    return id.slice(0, 12) + "\u2026";
}

function stateLabel(state) {
    if (state === "idle") return "Idle";
    if (state === "busy") return "Working";
    if (state === "retry") return "Retry";
    if (state === "compacting") return "Compacting";
    return "";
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
    const tokens = finiteNumber(context.tokens);
    const window = finiteNumber(context.window);
    if (tokens !== null && window !== null && window > 0) {
        return Math.max(0, (tokens / window) * 100);
    }
    return null;
}

function contextTokens(entry) {
    return finiteNumber(entry && entry.context && entry.context.tokens);
}

function contextWindow(entry) {
    return finiteNumber(entry && entry.context && entry.context.window);
}

function contextCompactAt(entry) {
    const compactAt = finiteNumber(entry && entry.context && entry.context.compactAt);
    if (compactAt !== null && compactAt > 0) return compactAt;
    return contextWindow(entry);
}

function amountText(entry, detail) {
    const tokens = contextTokens(entry);
    const window = contextWindow(entry);
    if (tokens === null) return "No token count yet";
    if (window === null) return tokensShort(tokens) + " tokens, window size unknown";
    const amount = tokensShort(tokens) + " of " + tokensShort(window);
    return detail ? amount + " tokens" : amount;
}

function percentText(percent) {
    return percent === null ? "\u2013" : Math.round(percent) + "%";
}

function isFull(entry) {
    const tokens = contextTokens(entry);
    const compactAt = contextCompactAt(entry);
    return tokens !== null && compactAt !== null && compactAt > 0 && tokens >= compactAt;
}

function isWorkingState(entry) {
    return entry._running === true || entry.state === "busy";
}

function thresholdCompacts(entry) {
    if (entry.thresholdCompact === true) return true;
    if (entry.thresholdCompact === false) return false;
    const context = entry.context || {};
    return finiteNumber(context.warnPercent) !== null || finiteNumber(context.warnTokens) !== null;
}

function willCompact(entry) {
    if (!thresholdCompacts(entry)) return false;
    if (entry.isSubagent === true) return entry.compactSubagents === true;
    return true;
}

function fullNotCompacting(entry) {
    return isFull(entry) && !isCompacting(entry) && !isCompactionPending(entry);
}

function entryAttentionSelf(entry) {
    if (isFailed(entry)) return true;
    if (fullNotCompacting(entry)) return true;
    if (isWorkingState(entry) && entry.context && entry.context.over === true) return true;
    return false;
}

function warningInfo(context) {
    const ctx = context && typeof context === "object" ? context : {};
    const warnTokens = finiteNumber(ctx.warnTokens);
    const warnPercent = finiteNumber(ctx.warnPercent);
    const window = finiteNumber(ctx.window);
    const candidates = [];
    if (warnTokens !== null && warnTokens > 0) candidates.push({ kind: "tokens", value: warnTokens });
    if (warnPercent !== null && warnPercent > 0 && window !== null && window > 0) {
        candidates.push({ kind: "tokens", value: warnPercent * window });
    }
    if (candidates.length > 0) {
        return candidates.reduce((best, item) => (item.value < best.value ? item : best));
    }
    if (warnPercent !== null && warnPercent > 0) return { kind: "percent", value: warnPercent };
    return null;
}

function warningLabel(context) {
    const info = warningInfo(context);
    if (!info) return null;
    return info.kind === "tokens" ? tokensShort(info.value) + "-token" : percentLabel(info.value);
}

function lastReplyAt(entry) {
    if (!entry || typeof entry !== "object") return null;
    const values = [
        entry.context && entry.context.lastStepAt,
        entry.idle && entry.idle.lastRequestAt,
        entry.idle && entry.idle.armedAt,
    ];
    let latest = null;
    for (const value of values) {
        const number = finiteNumber(value);
        if (number !== null && number > 0 && (latest === null || number > latest)) latest = number;
    }
    return latest;
}

function lastReplyText(entry, now) {
    const at = lastReplyAt(entry);
    if (at === null) return "no reply yet";
    const elapsed = Math.max(0, now - at);
    if (elapsed < 60000) return "last reply " + Math.max(0, Math.round(elapsed / 1000)) + " s ago";
    return "last reply " + Math.floor(elapsed / 60000) + " min ago";
}

function cutTitle(title, max) {
    if (title.length <= max) return title;
    const head = title.slice(0, max - 26);
    const tail = title.slice(-24);
    const space = head.lastIndexOf(" ");
    const cutHead = space > 0 ? head.slice(0, space) : head;
    const tailSpace = tail.indexOf(" ");
    const cutTail = tailSpace >= 0 ? tail.slice(tailSpace + 1) : tail;
    return cutHead + " \u2026 " + cutTail;
}

function ownSettingsText(count) {
    return "Own settings (" + count + ")";
}

function entryNextSentences(entry, now, options) {
    const detail = !!(options && options.detail);
    const context = entry.context || {};
    const tokens = finiteNumber(context.tokens);
    const compactAt = contextCompactAt(entry);
    const over = context.over === true;
    const idle = entry.idle || {};
    const armed = idle.armed === true;
    const remaining = armed ? idleRemaining(idle, now) : null;
    const running = entry._summary ? subagentElapsed(entry._summary, now) : null;
    const isSub = entry.isSubagent === true;
    const working = isWorkingState(entry);
    const compacting = isCompacting(entry);
    const starting = !compacting && isCompactionPending(entry);
    const failed = isFailed(entry);
    const retry = entry.state === "retry" && !failed;
    const sentences = [];
    if (failed) return ["The last turn failed."];
    if (compacting) {
        const elapsed = elapsedSince(entry.compaction && entry.compaction.startedAt, now);
        if (elapsed !== null) sentences.push("Compacting now, " + timePhrase(elapsed, detail) + " so far.");
        else sentences.push("Compacting now.");
        return sentences;
    }
    if (starting) return ["Compact is starting."];
    if (retry) return ["Retrying after an error."];
    if (tokens === null && working && !(isSub && running !== null)) {
        return ["The count appears after the first reply."];
    }
    if (isFull(entry)) {
        if (working) {
            sentences.push(willCompact(entry) ? "Full. Compacts at the next step boundary." : "Full.");
        } else if (armed) {
            if (remaining !== null && remaining <= 0) sentences.push("Full. Compacts any moment now.");
            else {
                sentences.push(
                    "Full. Compacts in " +
                        timePhrase(remaining === null ? 0 : remaining, detail) +
                        " unless you use it."
                );
            }
        } else {
            sentences.push("Full, and no compact is scheduled.");
        }
        if (running !== null) sentences.push("Running for " + timePhrase(running, detail) + ".");
        return sentences;
    }
    if (working && over) {
        const label = warningLabel(context);
        sentences.push("Past its " + (label || "warning") + " warning.");
        if (isSub && running !== null) {
            sentences.push("Running for " + timePhrase(running, detail) + ".");
            if (armed) sentences.push(timerSentence(remaining, detail));
            return sentences;
        }
        if (compactAt !== null && willCompact(entry)) {
            sentences.push("Compacts at " + tokensShort(compactAt) + " tokens.");
        }
        return sentences;
    }
    if (working) {
        if (isSub && running !== null) {
            sentences.push("Running for " + timePhrase(running, detail) + ".");
            if (armed) sentences.push(timerSentence(remaining, detail));
            return sentences;
        }
        if (tokens !== null) {
            const info = warningInfo(context);
            if (info === null) sentences.push("Warnings are off.");
            else if (info.kind === "tokens") sentences.push("Next: a warning at " + tokensShort(info.value) + " tokens.");
            else sentences.push("Next: a warning at " + percentLabel(info.value) + ".");
        }
        if (running !== null) sentences.push("Running for " + timePhrase(running, detail) + ".");
        return sentences;
    }
    if (armed) {
        sentences.push(timerSentence(remaining, detail));
        if (running !== null) sentences.push("Running for " + timePhrase(running, detail) + ".");
        return sentences;
    }
    sentences.push(idleSentence(entry));
    if (running !== null) sentences.push("Running for " + timePhrase(running, detail) + ".");
    return sentences;
}

function timerSentence(remaining, detail) {
    if (remaining === null) return "Compacts unless you use it.";
    if (remaining <= 0) return "Compacts any moment now.";
    return "Compacts in " + timePhrase(remaining, detail) + " unless you use it.";
}

function idleSentence(entry) {
    const idle = entry.idle || {};
    const tokens = contextTokens(entry);
    const reason = typeof idle.reason === "string" ? idle.reason : "";
    if (reason === "Idle Compact is off") return "Won't compact while idle (turned off).";
    if (reason === "Off for subagents") return "Won't compact while idle (off for subagents).";
    if (reason.startsWith("Below the ")) {
        let floor = finiteNumber(idle.minTokens);
        if (floor === null || floor <= 0) {
            const match = /^Below the (\d+)([kKmM]?) minimum/.exec(reason);
            if (match) {
                const base = Number(match[1]);
                const unit = match[2].toLowerCase();
                floor = unit === "k" ? base * 1000 : unit === "m" ? base * 1000000 : base;
            }
        }
        return floor !== null && floor > 0
            ? "Won't compact under " + tokensShort(floor) + " tokens."
            : "Won't compact under the minimum.";
    }
    if (reason === "No timer. The next turn can start one.") return "The next turn can start a timer.";
    if (reason.length > 0) return reason;
    const floor = finiteNumber(idle.minTokens) ?? 0;
    if (tokens !== null && tokens < floor) return "Won't compact under " + tokensShort(floor) + " tokens.";
    return "The next turn can start a timer.";
}

function detailSentences(entry, now) {
    const sentences = entryNextSentences(entry, now, { detail: true }).slice();
    const context = entry.context || {};
    const tokens = finiteNumber(context.tokens);
    const compactAt = contextCompactAt(entry);
    const over = context.over === true;
    const working = isWorkingState(entry);
    const full = isFull(entry);
    const failed = isFailed(entry);
    const compacting = isCompacting(entry);
    const starting = isCompactionPending(entry);
    const retry = entry.state === "retry" && !failed;
    if (compacting) return [];
    if (failed || starting || retry) return sentences;
    const warning = warningLabel(context);
    if (over && warning && !full && !working) {
        sentences.unshift("Past its " + warning + " warning.");
    }
    if (working && !full && compactAt !== null && tokens !== null && willCompact(entry)) {
        const line = "Compacts at " + tokensShort(compactAt) + " tokens.";
        if (!sentences.includes(line)) sentences.push(line);
    }
    return sentences;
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
        overrideCount: overrideCountOf(raw),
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
    if (
        out.idle &&
        out.idle.armed !== true &&
        b.idle &&
        typeof b.idle.reason === "string" &&
        b.idle.reason.length > 0
    ) {
        out.idle = Object.assign({}, out.idle, { reason: b.idle.reason });
    }
    out.overrideCount = overrideCountOf(b);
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
    if (typeof listed.status === "string") out.status = listed.status;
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

function isCompacting(entry) {
    return entry.state === "compacting" || (!!entry.compaction && entry.compaction.active === true);
}

function isCompactionPending(entry) {
    const compaction = entry.compaction;
    return !!compaction && (compaction.attemptPending === true || !!compaction.pendingModel);
}

// Running now, compacting, or about to compact. Context-threshold information
// (fill, over warn band) is shown for these only.
function isAgentActive(entry) {
    if (entry._running === true || entry.state === "busy" || entry.state === "retry") return true;
    return isCompacting(entry) || isCompactionPending(entry);
}

function isFailed(entry) {
    return entry.outcome === "failed" || entry.status === "error";
}

function entryNeedsTick(entry, now) {
    if (!entry || typeof entry !== "object") return false;
    if (entry._summary && subagentElapsed(entry._summary, now) !== null) return true;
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

function parentIDOf(entry) {
    return typeof entry.parentID === "string" && entry.parentID.length > 0 ? entry.parentID : null;
}

// Every session and running subagent by id, in the order the sessions came in.
// A parent's subagent list is what marks a child as running; a child with no
// snapshot entry of its own gets one from that summary.
function globalNodes(sessions) {
    const nodes = new Map(sessions.map((entry) => [entry.sessionID, entry]));
    for (const parent of sessions) {
        for (const sub of parent.subagents || []) {
            if (sub.sessionID === parent.sessionID) continue;
            const own = nodes.get(sub.sessionID);
            const entry = own
                ? entryWithSummary(own, sub)
                : {
                      sessionID: sub.sessionID,
                      title: sub.title,
                      agent: sub.agent,
                      state: "unknown",
                      context: {},
                      compaction: normalizeCompaction(),
                      idle: sub.idle,
                      subagents: [],
                      _summary: sub,
                  };
            nodes.set(
                sub.sessionID,
                Object.assign({}, entry, {
                    isSubagent: true,
                    parentID: parentIDOf(entry) || parent.sessionID,
                    _running: true,
                })
            );
        }
    }
    return nodes;
}

function startedAtOf(entry) {
    const summary = entry._summary;
    return (summary && finiteNumber(summary._startedAt)) ?? Number.MAX_SAFE_INTEGER;
}

function titleOf(entry) {
    if (entry && typeof entry.title === "string" && entry.title.trim().length > 0) return entry.title;
    return shortSessionID(entry && entry.sessionID) || "Session";
}

function isListedEntry(entry) {
    if (isFailed(entry)) return true;
    if (isAgentActive(entry)) return true;
    if (entry.idle && entry.idle.armed === true) return true;
    if (contextTokens(entry) !== null) return true;
    if (!entry.isSubagent && overrideCountOf(entry) > 0) return true;
    return false;
}

function attentionPriority(row) {
    const entry = row.entry;
    if (isFailed(entry)) return 0;
    if (isFull(entry)) return 1;
    if (isWorkingState(entry) && entry.context && entry.context.over === true) return 2;
    if (row.attentionSub) return 3;
    return 4;
}

function percentSortValue(entry) {
    const percent = contextPercent(entry.context);
    return percent === null ? -Infinity : percent;
}

function deadlineOf(entry) {
    const idle = entry.idle || {};
    return finiteNumber(idle.deadline) ?? finiteNumber(idle._endsAt) ?? Number.MAX_SAFE_INTEGER;
}

// The All sessions list in its four named groups. Every active session, armed
// idle timer, failed session, session with a token count, or top-level session
// with own settings is listed. Running subagents fold under their listed parent;
// one with no listed parent gets its own row.
function buildGlobalList(sessions, now, resolveGates) {
    const nodes = globalNodes(sessions);
    if (typeof resolveGates === "function") {
        for (const [id, entry] of nodes) nodes.set(id, resolveGates(entry));
    }
    const position = new Map();
    let index = 0;
    for (const entry of nodes.values()) {
        index += 1;
        position.set(entry.sessionID, index);
    }
    const listed = new Set();
    for (const entry of nodes.values()) {
        if (entry._running) continue;
        if (isListedEntry(entry)) listed.add(entry.sessionID);
    }
    const rows = [];
    const byID = new Map();
    const makeRow = (entry, standaloneSubagent) => {
        const row = {
            entry,
            id: entry.sessionID,
            isSubagent: entry.isSubagent === true,
            standaloneSubagent: standaloneSubagent === true,
            subagents: [],
            attentionSub: false,
            duplicate: false,
            suffix: "",
            group: null,
            attention: false,
            position: position.get(entry.sessionID) || 0,
        };
        rows.push(row);
        byID.set(row.id, row);
        return row;
    };
    for (const entry of nodes.values()) {
        if (!listed.has(entry.sessionID)) continue;
        makeRow(entry, entry.isSubagent === true);
    }
    const closestListedAncestor = (entry) => {
        const seen = new Set([entry.sessionID]);
        let cursor = parentIDOf(entry);
        while (cursor && nodes.has(cursor)) {
            if (seen.has(cursor)) break;
            seen.add(cursor);
            if (byID.has(cursor)) return cursor;
            cursor = parentIDOf(nodes.get(cursor));
        }
        return null;
    };
    for (const entry of nodes.values()) {
        if (!entry._running) continue;
        const hostID = closestListedAncestor(entry);
        if (hostID) {
            const host = byID.get(hostID);
            if (host) host.subagents.push(entry);
            continue;
        }
        if (!byID.has(entry.sessionID)) makeRow(entry, entry.isSubagent === true);
    }
    const folders = folderLabels(rows.map((row) => row.entry.directory));
    const duplicateCounts = new Map();
    for (const row of rows) {
        const key =
            titleOf(row.entry) +
            "\u0000" +
            (folders.get(row.entry.directory) || "") +
            "\u0000" +
            (row.entry.agent || "");
        duplicateCounts.set(key, (duplicateCounts.get(key) || 0) + 1);
    }
    for (const row of rows) {
        const key =
            titleOf(row.entry) +
            "\u0000" +
            (folders.get(row.entry.directory) || "") +
            "\u0000" +
            (row.entry.agent || "");
        if ((duplicateCounts.get(key) || 0) > 1) {
            row.duplicate = true;
            const id = row.entry.sessionID || "";
            row.suffix = " (ID \u2026" + id.slice(-4) + ")";
        }
        row.subagents.sort(
            (a, b) =>
                startedAtOf(a) - startedAtOf(b) ||
                (position.get(a.sessionID) || 0) - (position.get(b.sessionID) || 0)
        );
        row.attentionSub = row.subagents.some((sub) => entryAttentionSelf(sub));
        row.attention = row.attentionSub || entryAttentionSelf(row.entry);
        if (row.attention) row.group = "attention";
        else if (row.entry.idle && row.entry.idle.armed === true) row.group = "soon";
        else if (isAgentActive(row.entry)) row.group = "work";
        else row.group = "idle";
    }
    const byPosition = (a, b) => a.position - b.position || a.id.localeCompare(b.id);
    const groups = {
        attention: rows.filter((row) => row.group === "attention"),
        soon: rows.filter((row) => row.group === "soon"),
        work: rows.filter((row) => row.group === "work"),
        idle: rows.filter((row) => row.group === "idle"),
    };
    groups.attention.sort(
        (a, b) =>
            attentionPriority(a) - attentionPriority(b) ||
            percentSortValue(b.entry) - percentSortValue(a.entry) ||
            byPosition(a, b)
    );
    groups.soon.sort((a, b) => deadlineOf(a.entry) - deadlineOf(b.entry) || byPosition(a, b));
    groups.work.sort(
        (a, b) => percentSortValue(b.entry) - percentSortValue(a.entry) || byPosition(a, b)
    );
    groups.idle.sort((a, b) => {
        const ownA = overrideCountOf(a.entry);
        const ownB = overrideCountOf(b.entry);
        if ((ownA > 0) !== (ownB > 0)) return ownA > 0 ? -1 : 1;
        const replyA = lastReplyAt(a.entry) ?? -Infinity;
        const replyB = lastReplyAt(b.entry) ?? -Infinity;
        if (replyA !== replyB) return replyB - replyA;
        return byPosition(a, b);
    });
    return { nodes, rows, byID, folders, groups };
}

function pathParts(directory) {
    return typeof directory === "string" ? directory.split(/[\\/]+/).filter(Boolean) : [];
}

// Directory -> its last path part, or `parent/name` when two of them share it.
function folderLabels(directories) {
    const byName = new Map();
    for (const directory of new Set(directories)) {
        const parts = pathParts(directory);
        if (parts.length === 0) continue;
        const name = parts[parts.length - 1];
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(directory);
    }
    const labels = new Map();
    for (const [name, shared] of byName) {
        for (const directory of shared) {
            labels.set(directory, shared.length > 1 ? pathParts(directory).slice(-2).join("/") : name);
        }
    }
    return labels;
}

// Styles shared by every Global row, frozen so the host decodes each once.
const ROW = Object.freeze({
    role: "button",
    w: "full",
    gap: 8,
    pad: 8,
    align: "start",
    hover: "surface-hover",
    press: "surface-press",
    hoverTransition: "instant",
    focusable: true,
    shrink: false,
});
const ROW_TITLE = Object.freeze({
    size: 13,
    weight: "medium",
    wrap: true,
    maxLines: 2,
    truncate: true,
    grow: 1,
    shrink: true,
    minW: 0,
});
const SUBAGENT_ROW_TITLE = Object.freeze(Object.assign({}, ROW_TITLE, { weight: "regular" }));
const FILL_CELL = Object.freeze({ w: 60, gap: 6, align: "center", shrink: false });
const FILL_PERCENT = Object.freeze({ size: 12, weight: "semibold", tabular: true, noWrap: true });
const FACT_TEXT = Object.freeze({
    size: 12,
    color: "text-weak",
    noWrap: true,
    truncate: true,
    shrink: true,
    minW: 0,
});
const OWN_TEXT = Object.freeze({ size: 12, color: "accent", noWrap: true, shrink: false });
const SENTENCE_TEXT = Object.freeze({ size: 12, wrap: true });
const DETAIL_SENTENCE = Object.freeze({ size: 12, color: "text-weak", wrap: true });
const NEXT_COLUMN = Object.freeze({ w: 280, shrink: false });
const CARD = Object.freeze({ w: "full", fill: "surface-2", border: "border-weak", radius: 6, gap: 0 });
const CARD_INSET = Object.freeze({
    w: "full",
    fill: "surface-3",
    radius: 6,
    gap: 0,
});
const CARD_INSET_WRAP = Object.freeze({
    w: "full",
    gap: 0,
    pl: 16,
    pr: 8,
    mt: 4,
    mb: 2,
});
const GROUP_HEADING = Object.freeze({ size: 13, weight: "semibold", noWrap: true });
const GROUP_ORDER = Object.freeze({ size: 12, color: "text-weak", noWrap: true });
const WEAK_NOTE = Object.freeze({ size: 12, color: "text-weak", wrap: true });
const CARD_ROW = Object.freeze({ w: "full", gap: 4, px: 8, py: 6 });

function withDividers(nodes, prefix) {
    const out = [];
    nodes.forEach((node, index) => {
        if (index > 0) out.push(ui.divider({ key: (prefix || "cw-div") + ":" + index }));
        out.push(node);
    });
    return out;
}

function factsRow(pieces, style) {
    const rowProps = { wrap: true, gap: 0, align: "center" };
    if (!style || (style.grow === undefined && style.w === undefined)) rowProps.w = "full";
    const nodes = pieces.map((piece, index) => {
        const item = typeof piece === "string" ? { text: piece } : piece;
        const base = item.own === true ? OWN_TEXT : FACT_TEXT;
        const overrides = { pr: index < pieces.length - 1 ? 12 : 0 };
        if (item.color) overrides.color = item.color;
        if (item.key) overrides.key = item.key;
        return ui.text(item.text, base, overrides);
    });
    return ui.row(Object.assign(rowProps, style || {}), nodes);
}

function sentenceRow(sentences, color, style) {
    const nodes = sentences.map((sentence, index) =>
        ui.text(
            sentence,
            SENTENCE_TEXT,
            { color: color || "text-weak", pr: index < sentences.length - 1 ? 4 : 0 }
        )
    );
    return ui.row(Object.assign({ w: "full", wrap: true, gap: 0, align: "start" }, style || {}), nodes);
}

function settingsCard(title, rows, key) {
    const name = key || title;
    return ui.col({ key: "cw-settings-group:" + name, w: "full", gap: 6, mt: 8 }, [
        ui.text(title, { size: 12, color: "text-weak", wrap: true, px: 8 }),
        ui.col(CARD, { key: "cw-settings-card:" + name }, withDividers(rows, "cw-settings-div:" + name)),
    ]);
}

function globalSettingLabel(key) {
    return Object.prototype.hasOwnProperty.call(GLOBAL_SETTING_LABELS, key) ? GLOBAL_SETTING_LABELS[key] : key;
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Models = ctx.GetService("Models");
    const Menu = ctx.GetService("Menu");
    const Layout = ctx.GetService("Layout");
    const Tabs = ctx.GetService("Tabs");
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
            title: "Compact at tokens",
            note: "Auto-compaction threshold; blank uses the model context window",
            placeholder: "Model window",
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
        title: "Idle Compact",
        note: "Compact idle sessions after the timeout",
    };
    const idleCompactMinutesField = {
        key: "idleCompactMinutes",
        title: "Compact after (minutes)",
        note: "Minutes, or auto to follow the cache lifetime; 0 disables",
        placeholder: "auto",
        nullable: false,
        nonNegative: true,
        auto: true,
        editor: idleCompactMinutesEditor,
    };
    const idleCompactMinTokensField = {
        key: "idleCompactMinTokens",
        title: "Minimum context",
        note: "Minimum context tokens that arm Idle Compact; default 200000",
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
        note: "Allow Idle Compact on subagents",
    };
    const compactSubagentsSetting = {
        key: "compactSubagents",
        title: "Include subagents",
        note: "Allow threshold warnings and compaction on subagents",
    };
    const thresholdCompactSetting = {
        key: "thresholdCompact",
        title: "Warn and compact",
        note: "Warn at the threshold and allow compact_context",
    };
    const numberFields = [idleCompactMinutesField, idleCompactMinTokensField].concat(numericFields);
    const messageField = {
        key: "message",
        title: "Message",
        note: "Warning template",
        placeholder: "Warning text using {usage}, {percent}, {tokens}, {window}, {compactAt}",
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

    function modelMenuTrigger(spec) {
        const disabled = spec.disabled === true;
        const triggerDisabled = disabled || !Menu || typeof Menu.OpenAsync !== "function";
        return ui.row(
            {
                key: spec.anchorKey,
                role: "button",
                label: spec.label,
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
                    if (triggerDisabled) return;
                    let picked;
                    try {
                        picked = await Menu.OpenAsync({
                            anchorKey: spec.anchorKey,
                            label: spec.label,
                            align: "end",
                            minWidth: 240,
                            items: typeof spec.items === "function" ? spec.items() : spec.items,
                        });
                    } catch (error) {
                        if (typeof spec.onError === "function") spec.onError(error);
                        return;
                    }
                    if (typeof spec.onPick === "function") spec.onPick(picked);
                },
            },
            [
                ui.text(spec.triggerLabel, {
                    size: spec.size || 13,
                    weight: spec.weight || "medium",
                    lineHeight: 16,
                    color: spec.color || "text-chrome",
                    truncate: true,
                    shrink: true,
                    minW: 0,
                }),
                ui.icon("select-chevron", { size: 16, color: "icon-weak" }),
            ]
        );
    }

    let sidebarEnabled = true;
    let sidebarLoaded = false;
    let sidebarLoading = false;

    function setSidebarEnabled(value) {
        const next = typeof value === "boolean" ? value : true;
        const changedValue = sidebarLoaded ? sidebarEnabled !== next : next !== true;
        sidebarLoaded = true;
        sidebarEnabled = next;
        if (changedValue) changed.Fire();
    }

    function requestSidebarSetting() {
        if (sidebarLoaded || sidebarLoading) return;
        sidebarLoading = true;
        const routed = Sessions && typeof Sessions.Routed === "function" ? Sessions.Routed() : null;
        const directory = routed && typeof routed.directory === "string" ? routed.directory : "";
        task.spawn(async () => {
            try {
                const [settings, err] = await rpc("getSettings", {}, directory);
                if (!err && settings) {
                    fallbackGlobalSettings = settings;
                    setSidebarEnabled(settings.sidebar);
                }
            } catch {
                // A missing server setting leaves the panel available.
            } finally {
                // One attempt per window: enabled() runs every render, so a
                // failed read must not refetch, and the settings page applies
                // the setting when it loads.
                sidebarLoaded = true;
                sidebarLoading = false;
            }
        });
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
            setSidebarEnabled(settings.sidebar);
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
            if (settingKey === "sidebar") setSidebarEnabled(value);
            refreshCachedSessionSettings();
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
            refreshCachedSessionSettings();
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
            const settingsMenuTrigger = (anchorKey, label, items, triggerLabel, onPick) =>
                modelMenuTrigger({
                    anchorKey: anchorKey,
                    label: label,
                    items: items,
                    triggerLabel: triggerLabel,
                    disabled: disabled,
                    onPick: onPick,
                    onError: (error) => {
                        if (s) {
                            s.error = errorText(error);
                            changed.Fire();
                        }
                    },
                });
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
                        description: "Model used for compacting",
                    },
                    ui.col({ w: 220, shrink: false }, [
                        ui.row({ w: "full", justify: "end" }, [
                            settingsMenuTrigger(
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
                        ui.row({ w: "full", justify: "start" }, [
                            settingsMenuTrigger(
                                "context-watch-idle-model-" + row.id,
                                "Model for Idle Compact minutes",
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
                    const removeColumn = [
                        ui.button({
                            text: "Remove",
                            variant: "neutral",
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
                    ];
                    const rowChildren = [
                        ui.row({ w: "full", gap: 8, wrap: true, align: "center", justify: "end" }, [
                            ui.col({ gap: 4, grow: 1, minW: 220 }, modelColumn),
                            ui.col({ w: 220, gap: 4, shrink: false }, minutesColumn),
                            ui.col({ w: 88, gap: 4, shrink: false, align: "end" }, removeColumn),
                        ]),
                    ];
                    return ui.col({ key: "context-watch-idle-row-" + row.id, w: "full", gap: 4 }, rowChildren);
                });
                const sectionErrorNodes = sectionErrors.map((message) =>
                    ui.text(message, { size: 12, color: "status-danger", wrap: true })
                );
                const controls = rowNodes.concat(
                    [
                        ui.row({ key: "context-watch-idle-add", w: "full", gap: 8, wrap: true, justify: "end", align: "center" }, [
                            ui.button({
                                text: "Add",
                                variant: "neutral",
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
                        ]),
                    ],
                    sectionErrorNodes
                );
                return ui.col(
                    { key: "setting-context-watch-setting-idleCompactByModel", w: "full", gap: 8, py: 20 },
                    [
                        ui.text("Idle Compact by model", { size: 13, weight: "semibold", wrap: true }),
                        ui.text("Per-model Idle Compact minutes; 0 disables a model", {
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
                    switchRow(thresholdCompactSetting),
                    idleCompactSwitchRow(),
                    compactRow(),
                    fieldRow(idleCompactMinutesField),
                    fieldRow(idleCompactMinTokensField),
                    switchRow(idleCompactSubagentsSetting),
                    idleByModelBlock(),
                ])
            );
            children.push(
                ui.settingsList(
                    { title: "As it fills up", w: "full" },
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

    // Idle Compact panel: Session reads one snapshot and shows the routed
    // session, Global fans out to loaded locations and lists one row per session
    // and running subagent. Pressing a row shows its detail in place.
    const EVENT_REFRESH_SETTLE_SECONDS = 0.25;
    const GLOBAL_REFRESH_MIN_MS = 5000;
    const SESSION_REFRESH_MIN_MS = 1000;
    const SNAPSHOT_CONCURRENCY = 6;
    const sessionPages = {};
    const globalPage = {
        sessions: [],
        failed: 0,
        loaded: false,
        loading: false,
        error: null,
        generation: 0,
        loadedAt: 0,
        pending: false,
        pendingForce: false,
        retryTimer: false,
        retryToken: 0,
    };
    let panelPage = "session";
    // The All sessions row whose detail is shown, and why opening it last failed.
    let detailID = null;
    let detailDirectory = "";
    let openError = null;
    let currentView = null;
    let eventRefreshScheduled = false;
    let ticker = null;
    const expandedGroups = new Set();
    const subagentFold = {};
    let panelStateVersion = 0;

    const sessionSettingsStates = {};
    let fallbackGlobalSettings = null;
    let fallbackGlobalLoading = false;
    let fallbackGlobalAttempted = false;

    function requestFallbackGlobalSettings() {
        if (fallbackGlobalSettings || fallbackGlobalLoading || fallbackGlobalAttempted) return;
        fallbackGlobalAttempted = true;
        fallbackGlobalLoading = true;
        const routed = Sessions && typeof Sessions.Routed === "function" ? Sessions.Routed() : null;
        const directory = routed && typeof routed.directory === "string" ? routed.directory : "";
        task.spawn(async () => {
            try {
                const [settings, err] = await rpc("getSettings", {}, directory);
                if (!err && settings && typeof settings === "object") {
                    fallbackGlobalSettings = settings;
                    setSidebarEnabled(settings.sidebar);
                }
            } catch {
                // Without settings the snapshot warning bands remain the fallback.
            } finally {
                fallbackGlobalLoading = false;
                changed.Fire();
            }
        });
    }

    function effectiveGateEntry(entry) {
        if (!entry || typeof entry !== "object") return entry;
        if (typeof entry.thresholdCompact === "boolean" && typeof entry.compactSubagents === "boolean") return entry;
        const sid = typeof entry.sessionID === "string" ? entry.sessionID : "";
        const parentID = typeof entry.parentID === "string" ? entry.parentID : "";
        const ids = entry.isSubagent === true && parentID ? [parentID, sid] : [sid];
        let data = null;
        for (const id of ids) {
            const st = sessionSettingsStates[id];
            if (st && st.data) {
                const hasOverrides = Object.keys(st.data.overrides || {}).length > 0;
                if (!data || hasOverrides) data = st.data;
            }
        }
        if ((entry.overrideCount || 0) > 0) {
            for (const id of ids) {
                if (!id) continue;
                const st = sessionSettingsFor(id);
                if (!st.loaded && !st.loading && !st.error) requestSessionSettings(id, entry.directory || "");
            }
        }
        if (!data) {
            if (!fallbackGlobalSettings && !fallbackGlobalAttempted) requestFallbackGlobalSettings();
            if (fallbackGlobalSettings) data = { global: fallbackGlobalSettings, overrides: {} };
        }
        if (!data) return entry;
        const glob = data.global && typeof data.global === "object" ? data.global : {};
        const ov = data.overrides && typeof data.overrides === "object" ? data.overrides : {};
        const pick = (key) => (Object.prototype.hasOwnProperty.call(ov, key) ? ov[key] : glob[key]);
        const out = Object.assign({}, entry);
        if (typeof out.thresholdCompact !== "boolean") {
            const v = pick("thresholdCompact");
            if (typeof v === "boolean") out.thresholdCompact = v;
        }
        if (typeof out.compactSubagents !== "boolean") {
            const v = pick("compactSubagents");
            if (typeof v === "boolean") out.compactSubagents = v;
        }
        return out;
    }

    function sessionSettingsFor(sid) {
        if (!sessionSettingsStates[sid]) {
            sessionSettingsStates[sid] = {
                data: null,
                loading: false,
                loaded: false,
                error: null,
                busy: false,
                actionError: null,
                rowErrors: {},
                showAll: false,
                custom: {},
                generation: 0,
                directory: "",
            };
        }
        return sessionSettingsStates[sid];
    }

    function normalizeSessionSettingsResult(result, sid) {
        const overrides =
            result.overrides && typeof result.overrides === "object" && !Array.isArray(result.overrides)
                ? Object.assign({}, result.overrides)
                : {};
        const global =
            result.global && typeof result.global === "object" && !Array.isArray(result.global)
                ? Object.assign({}, result.global)
                : {};
        return {
            sessionID: typeof result.sessionID === "string" && result.sessionID.length > 0 ? result.sessionID : sid,
            ownerSessionID:
                typeof result.ownerSessionID === "string" && result.ownerSessionID.length > 0
                    ? result.ownerSessionID
                    : sid,
            ownerTitle: typeof result.ownerTitle === "string" ? result.ownerTitle : "",
            isSubagent: result.isSubagent === true,
            overrides: overrides,
            overrideCount:
                typeof result.overrideCount === "number" && Number.isFinite(result.overrideCount)
                    ? result.overrideCount
                    : Object.keys(overrides).length,
            global: global,
        };
    }

    function requestSessionSettings(sid, directory, options) {
        const opts = options || {};
        const s = sessionSettingsFor(sid);
        s.directory = directory;
        s.loading = true;
        s.error = null;
        if (opts.clearData) {
            s.data = null;
            s.loaded = false;
        }
        s.generation += 1;
        const generation = s.generation;
        task.spawn(async () => {
            changed.Fire();
            try {
                const [result, err] = await rpc("getSessionSettings", { sessionID: sid }, directory);
                if (s.generation !== generation) return;
                if (err || !result || result.ok === false) {
                    s.error = err || (result && result.error) || "Failed to load settings";
                    return;
                }
                s.data = normalizeSessionSettingsResult(result, sid);
                s.loaded = true;
                s.rowErrors = {};
                s.actionError = null;
            } catch (error) {
                if (s.generation === generation) s.error = errorText(error);
            } finally {
                if (s.generation === generation) {
                    s.loading = false;
                    changed.Fire();
                }
            }
        });
    }

    function refreshCachedSessionSettings() {
        for (const sid of Object.keys(sessionSettingsStates)) {
            const s = sessionSettingsStates[sid];
            if (!s.data) continue;
            requestSessionSettings(sid, s.directory || "");
        }
    }

    function pruneSessionSettings(sessionID) {
        if (!sessionID) return;
        for (const key of Object.keys(sessionSettingsStates)) {
            const s = sessionSettingsStates[key];
            if (key === sessionID || (s.data && s.data.ownerSessionID === sessionID)) {
                delete sessionSettingsStates[key];
            }
        }
    }

    function applyOverridesChangedEvent(sessionID, overrides, count) {
        let touched = false;
        for (const key of Object.keys(sessionSettingsStates)) {
            const s = sessionSettingsStates[key];
            if (!s.data) continue;
            const matches =
                key === sessionID || (s.data.isSubagent && s.data.ownerSessionID === sessionID);
            if (!matches) continue;
            s.data.overrides =
                overrides && typeof overrides === "object" && !Array.isArray(overrides)
                    ? Object.assign({}, overrides)
                    : {};
            s.data.overrideCount =
                typeof count === "number" && Number.isFinite(count)
                    ? count
                    : Object.keys(s.data.overrides).length;
            s.rowErrors = {};
            touched = true;
        }
        if (touched) changed.Fire();
    }

    async function saveSessionOverride(sid, directory, key, value) {
        const s = sessionSettingsFor(sid);
        if (!s.data || s.busy) return;
        s.busy = true;
        s.actionError = null;
        const errors = Object.assign({}, s.rowErrors);
        delete errors[key];
        s.rowErrors = errors;
        changed.Fire();
        try {
            const [result, err] = await rpc("setSessionOverride", { sessionID: sid, key: key, value: value }, directory);
            if (err || !result || result.ok === false) {
                s.rowErrors = Object.assign({}, s.rowErrors, {
                    [key]: err || (result && result.error) || "Save failed",
                });
                return;
            }
            const overrides = Object.assign({}, s.data.overrides);
            overrides[key] = value;
            s.data.overrides = overrides;
            s.data.overrideCount = Object.keys(overrides).length;
            delete s.custom[key];
        } catch (error) {
            s.rowErrors = Object.assign({}, s.rowErrors, { [key]: errorText(error) });
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    async function resetSessionOverride(sid, directory, key) {
        const s = sessionSettingsFor(sid);
        if (!s.data || s.busy) return;
        s.busy = true;
        s.actionError = null;
        const errors = Object.assign({}, s.rowErrors);
        delete errors[key];
        s.rowErrors = errors;
        changed.Fire();
        try {
            const [result, err] = await rpc("resetSessionOverride", { sessionID: sid, key: key }, directory);
            if (err || !result || result.ok === false) {
                s.rowErrors = Object.assign({}, s.rowErrors, {
                    [key]: err || (result && result.error) || "Reset failed",
                });
                return;
            }
            const overrides = Object.assign({}, s.data.overrides);
            delete overrides[key];
            s.data.overrides = overrides;
            s.data.overrideCount = Object.keys(overrides).length;
            if (s.data.overrideCount === 0) s.showAll = false;
            delete s.custom[key];
        } catch (error) {
            s.rowErrors = Object.assign({}, s.rowErrors, { [key]: errorText(error) });
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    async function resetSessionAllOverrides(sid, directory) {
        const s = sessionSettingsFor(sid);
        if (!s.data || s.busy) return;
        s.busy = true;
        s.actionError = null;
        changed.Fire();
        try {
            const [result, err] = await rpc("resetSessionAllOverrides", { sessionID: sid }, directory);
            if (err || !result || result.ok === false) {
                s.actionError = err || (result && result.error) || "Reset failed";
                return;
            }
            s.data.overrides = {};
            s.data.overrideCount = 0;
            s.showAll = false;
            s.rowErrors = {};
            s.custom = {};
        } catch (error) {
            s.actionError = errorText(error);
        } finally {
            s.busy = false;
            changed.Fire();
        }
    }

    function sessionSettingsVersion(s) {
        if (!s) return "";
        const custom = Object.keys(s.custom || {})
            .sort()
            .map((key) => key + ":" + s.custom[key].editor.Version() + ":" + (s.custom[key].error || ""))
            .join(",");
        return [
            s.loaded ? "1" : "0",
            s.loading ? "1" : "0",
            s.busy ? "1" : "0",
            s.error || "",
            s.actionError || "",
            s.showAll ? "1" : "0",
            s.data ? s.data.overrideCount : "",
            s.data ? Object.keys(s.data.overrides).sort().join(",") : "",
            custom,
        ].join("|");
    }

    function settingValueText(setting, value) {
        if (setting.kind === "minutes") {
            if (value === "auto") return "Auto";
            if (typeof value === "number") return value <= 0 ? "Off" : String(value) + " min";
            return String(value === undefined ? "" : value);
        }
        if (setting.kind === "boolean") return value === true ? "On" : "Off";
        if (setting.kind === "tokens" || setting.kind === "tokensNullable") {
            if (value === null || value === undefined) return "Off";
            return tokensShort(Number(value));
        }
        if (setting.kind === "percentNullable") {
            if (value === null || value === undefined) return "Off";
            return percentLabel(value);
        }
        if (setting.kind === "model") {
            if (value === null || value === undefined) return "Session model";
            if (
                typeof value === "object" &&
                typeof value.providerID === "string" &&
                typeof value.id === "string"
            ) {
                const label = modelDisplayLabel(value.providerID, value.id);
                return typeof value.variant === "string" && value.variant.length > 0
                    ? label + " (" + value.variant + ")"
                    : label;
            }
            return String(value);
        }
        return String(value);
    }

    function showParentSession(parentID) {
        if (!parentID) return;
        if (panelPage === "global" && detailID !== null) {
            const parentEntry = globalNodes(globalPage.sessions).get(parentID);
            detailID = parentID;
            detailDirectory = parentEntry && typeof parentEntry.directory === "string" ? parentEntry.directory : detailDirectory;
            openError = null;
            changed.Fire();
            return;
        }
        openSession(parentID);
    }

    function renderCustomRow(def, sid, directory, s, custom, globalLabel) {
        const disabled = s.busy;
        const fieldLabel = customFieldLabel(def);
        const submit = () => {
            if (s.busy) return;
            const parsed = parseCustomSetting(def, custom.editor.Text());
            if (!parsed.ok) {
                custom.error = parsed.error;
                changed.Fire();
                return;
            }
            custom.error = null;
            task.spawn(() => saveSessionOverride(sid, directory, def.key, parsed.value));
        };
        const children = [
            ui.col({ key: "cw-custom-row:" + def.key, w: "full", gap: 4 }, [
                factsRow([{ text: fieldLabel }, { text: "Global: " + globalLabel }], {
                    key: "cw-custom-label:" + def.key,
                }),
                ui.row(
                    { key: "cw-custom-field-row:" + def.key, w: "full", gap: 8, align: "center", wrap: true },
                    [
                        ui.col({ grow: 1, shrink: true, minW: 120 }, [
                            ui.field({
                                key: "cw-custom-field:" + def.key,
                                label: fieldLabel,
                                editor: custom.editor,
                                w: "full",
                                placeholder: customFieldPlaceholder(def),
                                disabled: disabled,
                                invalid: !!custom.error,
                                onSubmit: submit,
                            }),
                        ]),
                        ui.button({
                            key: "cw-custom-set:" + def.key,
                            text: "Set",
                            variant: "neutral",
                            size: "small",
                            disabled: disabled,
                            onPress: submit,
                        }),
                        ui.button({
                            key: "cw-custom-cancel:" + def.key,
                            text: "Cancel",
                            variant: "ghost-muted",
                            size: "small",
                            disabled: disabled,
                            onPress: () => {
                                delete s.custom[def.key];
                                changed.Fire();
                            },
                        }),
                    ]
                ),
            ]),
        ];
        if (custom.error) {
            children.push(
                ui.text(custom.error, {
                    key: "cw-custom-error:" + def.key,
                    size: 12,
                    color: "status-danger",
                    wrap: true,
                })
            );
        }
        return ui.col({ key: "cw-custom:" + def.key, w: "full", gap: 4 }, children);
    }

    function renderSettingRow(def, sid, directory, s, data) {
        const overrides = data.overrides || {};
        const overridden = Object.prototype.hasOwnProperty.call(overrides, def.key);
        const globalValue = data.global ? data.global[def.key] : undefined;
        const globalLabel = settingValueText(def, globalValue);
        const displayValue = overridden ? settingValueText(def, overrides[def.key]) : "Global: " + globalLabel;
        const disabled = s.busy;
        const anchorKey = "cw-pick:" + sid + ":" + def.key;
        const items = () => {
            const current = overridden ? overrides[def.key] : undefined;
            const list = [
                {
                    id: USE_GLOBAL_CHOICE,
                    title: "Use global (" + globalLabel + ")",
                    checked: !overridden,
                },
            ];
            if (def.kind === "minutes") {
                list.push({ id: "auto", title: "Auto", checked: overridden && current === "auto" });
                list.push({ id: "0", title: "Off", checked: overridden && current === 0 });
                list.push({ id: CUSTOM_CHOICE, title: "Custom\u2026" });
            } else if (def.kind === "tokens") {
                list.push({ id: CUSTOM_CHOICE, title: "Custom\u2026" });
            } else if (def.kind === "boolean") {
                list.push({ id: "true", title: "On", checked: overridden && current === true });
                list.push({ id: "false", title: "Off", checked: overridden && current === false });
            } else if (def.kind === "tokensNullable" || def.kind === "percentNullable") {
                list.push({ id: "null", title: "Off", checked: overridden && current === null });
                list.push({ id: CUSTOM_CHOICE, title: "Custom\u2026" });
            } else if (def.kind === "model") {
                const currentModel =
                    overridden &&
                    current &&
                    typeof current === "object" &&
                    typeof current.providerID === "string" &&
                    typeof current.id === "string"
                        ? { providerID: current.providerID, modelID: current.id }
                        : null;
                list.push({ id: "null", title: "Same as session model", checked: overridden && current === null });
                const groups = buildModelGroups(currentModel, (providerID, modelID) =>
                    modelValue({ providerID: providerID, id: modelID })
                );
                for (const group of groups) list.push(group);
            }
            return list;
        };
        const handlePick = (picked) => {
            if (picked === null || picked === undefined) return;
            if (s.busy) return;
            if (picked === USE_GLOBAL_CHOICE) {
                task.spawn(() => resetSessionOverride(sid, directory, def.key));
                return;
            }
            if (picked === CUSTOM_CHOICE) {
                if (!s.custom[def.key]) {
                    const source = overridden ? overrides[def.key] : globalValue;
                    const editor = ctx.CreateEditor();
                    editor.SetText(customInitialText(def, source));
                    s.custom[def.key] = { editor: editor, error: null };
                }
                changed.Fire();
                return;
            }
            let value;
            if (def.kind === "minutes") {
                if (picked === "auto") value = "auto";
                else if (picked === "0") value = 0;
                else return;
            } else if (def.kind === "boolean") {
                if (picked === "true") value = true;
                else if (picked === "false") value = false;
                else return;
            } else if (def.kind === "tokensNullable" || def.kind === "percentNullable") {
                if (picked === "null") value = null;
                else return;
            } else if (def.kind === "model") {
                if (picked === "null") {
                    value = null;
                } else {
                    const currentModel = overridden ? overrides[def.key] : null;
                    const next = modelRef(picked, currentModel);
                    if (next === undefined) return;
                    value = next;
                }
            } else {
                return;
            }
            if (overridden && valuesEqual(overrides[def.key], value)) return;
            task.spawn(() => saveSessionOverride(sid, directory, def.key, value));
        };
        const trigger = modelMenuTrigger({
            anchorKey: anchorKey,
            label: def.label,
            items: items,
            triggerLabel: displayValue,
            color: overridden ? "text-base" : "text-weak",
            weight: overridden ? "medium" : "regular",
            disabled: disabled,
            onPick: handlePick,
            onError: (error) => {
                s.rowErrors = Object.assign({}, s.rowErrors, { [def.key]: errorText(error) });
                changed.Fire();
            },
        });
        const children = [
            ui.row({ key: "cw-pick-row:" + def.key, w: "full", gap: 8, align: "center", wrap: true }, [
                ui.text(def.label, { size: 13, noWrap: true, shrink: false, grow: 1 }),
                trigger,
            ]),
        ];
        if (overridden) {
            children.push(
                ui.row({ key: "cw-override-line:" + def.key, w: "full", gap: 8, align: "center", wrap: true }, [
                    factsRow(
                        [{ text: "Own setting", own: true }, { text: "Global: " + globalLabel }],
                        { key: "cw-override-pieces:" + def.key, grow: 1, shrink: true, minW: 0 }
                    ),
                    ui.button({
                        key: "cw-reset:" + def.key,
                        text: "Reset",
                        variant: "ghost-muted",
                        size: "small",
                        disabled: disabled,
                        onPress: () => task.spawn(() => resetSessionOverride(sid, directory, def.key)),
                    }),
                ])
            );
        }
        const custom = s.custom ? s.custom[def.key] : null;
        if (custom && def.kind !== "boolean" && def.kind !== "model") {
            children.push(renderCustomRow(def, sid, directory, s, custom, globalLabel));
        }
        const error = s.rowErrors ? s.rowErrors[def.key] : null;
        if (error) {
            children.push(
                ui.text(error, { key: "cw-setting-error:" + def.key, size: 12, color: "status-danger", wrap: true })
            );
        }
        return ui.col(Object.assign({}, CARD_ROW, { key: "cw-setting:" + def.key }), children);
    }

    function renderOtherRow(key, value, sid, directory, s) {
        const children = [
            ui.row({ key: "cw-other-row:" + key, w: "full", gap: 8, align: "center", wrap: true }, [
                ui.text(globalSettingLabel(key), {
                    size: 13,
                    noWrap: true,
                    shrink: false,
                    grow: 1,
                }),
                ui.text(otherValueText(value), { size: 13, wrap: true }),
                ui.button({
                    key: "cw-reset-other:" + key,
                    text: "Reset",
                    variant: "ghost-muted",
                    size: "small",
                    disabled: s.busy,
                    onPress: () => task.spawn(() => resetSessionOverride(sid, directory, key)),
                }),
            ]),
        ];
        const error = s.rowErrors ? s.rowErrors[key] : null;
        if (error) {
            children.push(
                ui.text(error, { key: "cw-other-error:" + key, size: 12, color: "status-danger", wrap: true })
            );
        }
        return ui.col(Object.assign({}, CARD_ROW, { key: "cw-setting-other:" + key }), children);
    }

    function renderSessionSettings(sid, directory) {
        if (!sid) return null;
        const s = sessionSettingsFor(sid);
        if (directory && s.directory && s.directory !== directory) {
            s.directory = directory;
            s.data = null;
            s.loaded = false;
            s.loading = false;
            s.error = null;
            s.rowErrors = {};
            s.custom = {};
        }
        if (!s.loaded && !s.loading && !s.error) requestSessionSettings(sid, directory);
        const header = (buttons) =>
            ui.row({ key: "cw-settings-header", w: "full", gap: 8, align: "center", wrap: true, px: 8 }, [
                ui.text("Settings for this session", {
                    size: 13,
                    weight: "semibold",
                    wrap: true,
                    grow: 1,
                    shrink: true,
                    minW: 0,
                }),
            ].concat(buttons || []));
        const errorBlock = () =>
            ui.col({ key: "cw-session-settings", w: "full", gap: 6 }, [
                header([]),
                ui.text(s.error, { key: "cw-settings-error", size: 12, color: "status-danger", wrap: true, px: 8 }),
                ui.row({ key: "cw-settings-retry-row", w: "full", px: 8 }, [
                    ui.button({
                        key: "cw-settings-retry",
                        text: "Retry",
                        variant: "neutral",
                        size: "small",
                        onPress: () => {
                            s.error = null;
                            requestSessionSettings(sid, directory, { clearData: true });
                            changed.Fire();
                        },
                    }),
                ]),
            ]);
        if (s.error) return errorBlock();
        if (!s.data) {
            return ui.col({ key: "cw-session-settings", w: "full", gap: 6 }, [
                header([]),
                ui.text("Loading settings\u2026", {
                    key: "cw-settings-loading",
                    size: 12,
                    color: "text-weak",
                    wrap: true,
                    px: 8,
                }),
            ]);
        }
        const data = s.data;
        if (data.isSubagent) {
            const title = data.ownerTitle || "Parent session";
            const count = data.overrideCount;
            const line =
                count === 0
                    ? "\u201c" + title + "\u201d has no own settings."
                    : count === 1
                      ? "\u201c" + title + "\u201d has 1 own setting. It applies here too."
                      : "\u201c" + title + "\u201d has " + count + " own settings. They apply here too.";
            const parentID = data.ownerSessionID;
            return ui.col({ key: "cw-session-settings", w: "full", gap: 6, px: 8 }, [
                ui.text("Settings from the parent session", { size: 13, weight: "semibold", wrap: true }),
                ui.text(line, { size: 12, color: "text-weak", wrap: true }),
                ui.row({ key: "cw-show-parent-row", w: "full", gap: 8, wrap: true }, [
                    ui.button({
                        key: "cw-show-parent",
                        text: "Show parent",
                        variant: "neutral",
                        size: "small",
                        disabled: !parentID,
                        onPress: () => showParentSession(parentID),
                    }),
                ]),
            ]);
        }
        const overrides = data.overrides || {};
        const hasOverride = (key) => Object.prototype.hasOwnProperty.call(overrides, key);
        const unknownKeys = Object.keys(overrides).filter((key) => !SESSION_SETTING_BY_KEY[key]);
        const showAll = s.showAll === true;
        const count = data.overrideCount;
        const disabled = s.busy;
        const headerButtons = [];
        if (count > 0) {
            headerButtons.push(
                ui.button({
                    key: "cw-reset-all",
                    text: "Reset all",
                    variant: "ghost-muted",
                    size: "small",
                    disabled: disabled,
                    onPress: () => task.spawn(() => resetSessionAllOverrides(sid, directory)),
                })
            );
        } else if (!showAll) {
            headerButtons.push(
                ui.button({
                    key: "cw-change",
                    text: "Change",
                    variant: "ghost-muted",
                    size: "small",
                    disabled: disabled,
                    onPress: () => {
                        s.showAll = true;
                        changed.Fire();
                    },
                })
            );
        }
        const children = [header(headerButtons)];
        if (s.actionError) {
            children.push(
                ui.text(s.actionError, { size: 12, color: "status-danger", wrap: true, px: 8 })
            );
        }
        if (count === 0 && !showAll) {
            children.push(
                ui.text("Uses global settings.", {
                    key: "cw-settings-uses-global",
                    size: 12,
                    color: "text-weak",
                    wrap: true,
                    px: 8,
                })
            );
            return ui.col({ key: "cw-session-settings", w: "full", gap: 6 }, children);
        }
        if (count > 0) {
            const countLine =
                count === 1
                    ? "1 own setting. It applies to this session and its subagents."
                    : count + " own settings. They apply to this session and its subagents.";
            children.push(
                ui.text(countLine, { key: "cw-settings-count", size: 12, color: "text-weak", wrap: true, px: 8 })
            );
        }
        for (const group of SESSION_SETTING_GROUPS) {
            const defs = SESSION_SETTINGS.filter((setting) => setting.group === group);
            const visible = showAll ? defs : defs.filter((setting) => hasOverride(setting.key));
            if (visible.length === 0) continue;
            children.push(
                settingsCard(
                    group,
                    visible.map((def) => renderSettingRow(def, sid, directory, s, data)),
                    group
                )
            );
        }
        if (unknownKeys.length > 0) {
            children.push(
                settingsCard(
                    "Other",
                    unknownKeys.map((key) => renderOtherRow(key, overrides[key], sid, directory, s)),
                    "Other"
                )
            );
        }
        children.push(
            ui.row({ key: "cw-show-row", w: "full", gap: 8, wrap: true }, [
                ui.button({
                    key: showAll ? "cw-show-less" : "cw-show-all",
                    text: showAll ? "Show less" : "Show all settings",
                    variant: "ghost-muted",
                    size: "small",
                    disabled: disabled,
                    onPress: () => {
                        s.showAll = !showAll;
                        changed.Fire();
                    },
                }),
            ])
        );
        return ui.col({ key: "cw-session-settings", w: "full", gap: 6 }, children);
    }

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
                loadedAt: 0,
                pending: false,
                pendingForce: false,
                retryTimer: false,
                retryToken: 0,
            };
        }
        return sessionPages[key];
    }

    async function mapWithConcurrency(items, limit, worker) {
        const results = new Array(items.length);
        let next = 0;
        const run = async () => {
            while (true) {
                const index = next;
                next += 1;
                if (index >= items.length) return;
                results[index] = await worker(items[index]);
            }
        };
        const workers = [];
        for (let i = 0; i < Math.min(limit, items.length); i++) workers.push(run());
        await Promise.all(workers);
        return results;
    }

    async function loadedLocations() {
        if (!Server || typeof Server.RequestAsync !== "function") return null;
        try {
            const response = await Server.RequestAsync("GET", "local:/api/debug/location");
            if (!response || !response.ok) return null;
            const payload = response.json;
            const list = Array.isArray(payload)
                ? payload
                : payload && Array.isArray(payload.locations)
                  ? payload.locations
                  : null;
            if (!list) return null;
            const directories = [];
            for (const item of list) {
                const directory = item && typeof item === "object" ? item.directory : item;
                if (typeof directory === "string" && directory.length > 0 && !directories.includes(directory)) {
                    directories.push(directory);
                }
            }
            return directories;
        } catch {
            return null;
        }
    }

    function applySnapshotSessions(rawSessions, receivedAt, target) {
        for (const raw of Array.isArray(rawSessions) ? rawSessions : []) {
            const entry = normalizeSession(raw, receivedAt);
            if (!entry) continue;
            const existing = target.get(entry.sessionID);
            target.set(entry.sessionID, existing ? mergeSession(existing, entry) : entry);
        }
    }

    function scheduleSessionRetry(page, delayMs) {
        if (page.retryTimer) return;
        page.retryTimer = true;
        page.retryToken += 1;
        const token = page.retryToken;
        task.delay(Math.max(0, delayMs) / 1000, () => {
            if (page.retryToken !== token) return;
            page.retryTimer = false;
            requestSessionSnapshot(page, { force: true });
        });
    }

    function requestSessionSnapshot(page, options) {
        const opts = options || {};
        if (page.loading) {
            page.pending = true;
            if (opts.force) page.pendingForce = true;
            return;
        }
        const now = Date.now();
        if (!opts.force && page.loaded && page.loadedAt > 0 && now - page.loadedAt < SESSION_REFRESH_MIN_MS) {
            scheduleSessionRetry(page, page.loadedAt + SESSION_REFRESH_MIN_MS - now);
            return;
        }
        page.retryToken += 1;
        page.retryTimer = false;
        page.loading = true;
        page.error = null;
        page.pending = false;
        page.pendingForce = false;
        task.spawn(async () => {
            changed.Fire();
            await loadSessionSnapshot(page);
        });
    }

    async function loadSessionSnapshot(page) {
        page.generation += 1;
        const generation = page.generation;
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
                page.loadedAt = Date.now();
                changed.Fire();
                const pending = page.pending;
                const pendingForce = page.pendingForce;
                page.pending = false;
                page.pendingForce = false;
                if (pending && page.loaded) requestSessionSnapshot(page, { force: pendingForce });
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

    function scheduleGlobalRetry(delayMs) {
        if (globalPage.retryTimer) return;
        globalPage.retryTimer = true;
        globalPage.retryToken += 1;
        const token = globalPage.retryToken;
        task.delay(Math.max(0, delayMs) / 1000, () => {
            if (globalPage.retryToken !== token) return;
            globalPage.retryTimer = false;
            requestGlobalLoad({ force: true });
        });
    }

    function requestGlobalLoad(options) {
        const opts = options || {};
        if (globalPage.loading) {
            globalPage.pending = true;
            if (opts.force) globalPage.pendingForce = true;
            return;
        }
        const now = Date.now();
        if (!opts.force && globalPage.loaded && globalPage.loadedAt > 0 && now - globalPage.loadedAt < GLOBAL_REFRESH_MIN_MS) {
            scheduleGlobalRetry(globalPage.loadedAt + GLOBAL_REFRESH_MIN_MS - now);
            return;
        }
        globalPage.retryToken += 1;
        globalPage.retryTimer = false;
        globalPage.loading = true;
        globalPage.error = null;
        globalPage.pending = false;
        globalPage.pendingForce = false;
        task.spawn(async () => {
            changed.Fire();
            await loadGlobalPage();
        });
    }

    async function loadGlobalPage() {
        const g = globalPage;
        g.generation += 1;
        const generation = g.generation;
        try {
            const listed = listServerSessions();
            const routed = Sessions && typeof Sessions.Routed === "function" ? Sessions.Routed() : null;
            const loaded = await loadedLocations();
            const directories = [];
            const addDirectory = (directory) => {
                if (typeof directory !== "string" || directory.length === 0) return;
                if (!directories.includes(directory)) directories.push(directory);
            };
            addDirectory(routed && routed.directory);
            if (loaded) {
                const allowed = new Set(loaded);
                for (const session of listed) {
                    if (allowed.has(session.directory)) addDirectory(session.directory);
                }
            }
            if (directories.length === 0) directories.push("");
            const results = await mapWithConcurrency(directories, SNAPSHOT_CONCURRENCY, async (directory) => {
                try {
                    const [result, err] = await rpc("snapshot", {}, directory);
                    return { result, err, receivedAt: Date.now() };
                } catch (error) {
                    return { result: null, err: errorText(error), receivedAt: Date.now() };
                }
            });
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
            g.failed = results.length - succeeded;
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
                g.loadedAt = Date.now();
                changed.Fire();
                const pending = g.pending;
                const pendingForce = g.pendingForce;
                g.pending = false;
                g.pendingForce = false;
                if (pending && g.loaded) requestGlobalLoad({ force: pendingForce });
            }
        }
    }

    function refreshCurrentPage() {
        if (!currentView) return;
        if (currentView.page === "global") {
            if (globalPage.loaded || globalPage.loading) requestGlobalLoad();
            return;
        }
        if (currentView.page === "session" && currentView.sessionId) {
            const page = sessionPageFor(currentView.directory);
            if (page.loaded || page.loading) requestSessionSnapshot(page);
        }
    }

    function scheduleEventRefresh() {
        if (eventRefreshScheduled) return;
        eventRefreshScheduled = true;
        task.delay(EVENT_REFRESH_SETTLE_SECONDS, () => {
            eventRefreshScheduled = false;
            refreshCurrentPage();
        });
    }

    for (const name of ["activityChanged", "idleChanged", "changed", "settingsChanged", "overridesChanged"]) {
        if (!Server || typeof Server.OnEvent !== "function") break;
        const signal = Server.OnEvent("rpc.context-watch." + name);
        if (signal && typeof signal.Connect === "function") {
            signal.Connect((event) => {
                if (name === "settingsChanged") {
                    if (event && event.data && event.data.settings) {
                        setSidebarEnabled(event.data.settings.sidebar);
                    }
                    refreshCachedSessionSettings();
                }
                if (name === "overridesChanged" && event && event.data) {
                    applyOverridesChangedEvent(event.data.sessionID, event.data.overrides, event.data.count);
                }
                if (
                    name === "activityChanged" &&
                    event &&
                    event.data &&
                    event.data.kind === "session.deleted"
                ) {
                    pruneSessionSettings(event.data.sessionID);
                }
                scheduleEventRefresh();
            });
        }
    }

    function tick() {
        if (ticker !== null) return;
        ticker = true;
        task.delay(1, () => {
            ticker = null;
            changed.Fire();
        });
    }

    function toneColor(tone) {
        if (tone === "bad") return "status-danger";
        if (tone === "warn") return "status-warning";
        return "accent";
    }

    function rowTone(entry, attention) {
        if (!attention) return null;
        if (isFailed(entry)) return "bad";
        if (isFull(entry)) return "bad";
        if (isWorkingState(entry) && entry.context && entry.context.over === true) return "warn";
        return null;
    }

    function detailTone(entry) {
        if (!entryAttentionSelf(entry)) return null;
        if (isFull(entry)) return "bad";
        if (isWorkingState(entry) && entry.context && entry.context.over === true) return "warn";
        return null;
    }

    function rowFillNodes(entry) {
        if (isCompacting(entry) || isCompactionPending(entry)) {
            return [ui.loader({ key: "cw-row-loader:" + entry.sessionID, size: 14 })];
        }
        if (isFailed(entry)) {
            return [ui.icon("circle-x", { key: "cw-row-fail:" + entry.sessionID, size: 16, color: "status-danger" })];
        }
        const percent = contextPercent(entry.context);
        const tone = rowTone(entry, entryAttentionSelf(entry) || false);
        return [
            ui.progressCircle({
                key: "cw-row-ring:" + entry.sessionID,
                percentage: percent === null ? 0 : Math.min(100, Math.max(0, percent)),
                appearance: "indicator",
                size: 16,
                track: "surface-4",
                progress: tone ? toneColor(tone) : "accent",
            }),
        ];
    }

    function detailFillNodes(entry, tone) {
        if (isFailed(entry)) {
            return [
                ui.icon("circle-x", {
                    key: "cw-context-fail:" + entry.sessionID,
                    size: 20,
                    color: "status-danger",
                }),
            ];
        }
        if (isCompacting(entry) || isCompactionPending(entry)) {
            return [ui.loader({ key: "cw-context-loader:" + entry.sessionID, size: 14 })];
        }
        const percent = contextPercent(entry.context);
        return [
            ui.progressCircle({
                key: "cw-context-ring:" + entry.sessionID,
                percentage: percent === null ? 0 : Math.min(100, Math.max(0, percent)),
                appearance: "indicator",
                size: 36,
                track: "surface-4",
                progress: tone ? toneColor(tone) : "accent",
            }),
        ];
    }

    function openRowDetail(entry) {
        detailID = entry.sessionID;
        detailDirectory = typeof entry.directory === "string" ? entry.directory : "";
        openError = null;
        if (panelPage === "session") panelPage = "global";
        changed.Fire();
    }

    function renderRow(row, ctx) {
        const entry = row.entry;
        const options = ctx || {};
        const now = options.now || Date.now();
        const wide = options.wide === true;
        const folders = options.folders || new Map();
        const showProject =
            options.showProject !== undefined ? options.showProject === true : row.standaloneSubagent === true;
        const rawTitle = titleOf(entry);
        const suffix = row.duplicate ? row.suffix || "" : "";
        let titleText = cutTitle(rawTitle, (wide ? 110 : 64) - suffix.length) + suffix;
        const project = folders.get(entry.directory) || "";
        const pieces = [];
        if (row.isSubagent) {
            pieces.push({ text: "Subagent" });
            if (showProject && project) pieces.push({ text: project });
            if (entry.agent) pieces.push({ text: entry.agent });
            pieces.push({ text: amountText(entry, false) });
            if (row.duplicate) pieces.push({ text: lastReplyText(entry, now) });
        } else {
            pieces.push({ text: amountText(entry, false) });
            if (project) pieces.push({ text: project });
            if (entry.agent) pieces.push({ text: entry.agent });
            if (row.duplicate) pieces.push({ text: lastReplyText(entry, now) });
            const own = overrideCountOf(entry);
            if (own > 0) pieces.push({ text: ownSettingsText(own), own: true });
        }
        const attention = row.attention === true || (row.attention === undefined && entryAttentionSelf(entry));
        const tone = rowTone(entry, attention);
        const sentences = row.attentionSub
            ? ["A subagent needs attention."]
            : entryNextSentences(entry, now, { detail: false });
        const nextColor = attention ? (tone === "bad" ? "status-danger" : "status-warning") : "text-weak";
        const percent = contextPercent(entry.context);
        const percentColor = isFailed(entry) ? "text-base" : tone ? toneColor(tone) : "text-base";
        const fillCell = ui.row(FILL_CELL, { key: "cw-row-fill:" + entry.sessionID }, rowFillNodes(entry).concat([
            ui.text(percentText(percent), FILL_PERCENT, {
                key: "cw-row-pct:" + entry.sessionID,
                color: percentColor,
            }),
        ]));
        const titleNode = ui.text(titleText, row.nested ? SUBAGENT_ROW_TITLE : ROW_TITLE, {
            key: "cw-row-title:" + entry.sessionID,
        });
        const facts = factsRow(pieces, { key: "cw-row-facts:" + entry.sessionID });
        const next = sentenceRow(sentences, nextColor, wide ? { w: 280, shrink: false } : { w: "full" });
        const contentChildren = [titleNode, facts];
        if (!wide) contentChildren.push(next);
        const content = ui.col(
            { key: "cw-row-content:" + entry.sessionID, grow: 1, shrink: true, minW: 0, gap: 2 },
            contentChildren
        );
        const tip = [rawTitle];
        const tipProject = row.isSubagent ? (showProject ? entry.directory || "" : "") : entry.directory || "";
        if (tipProject) tip.push(tipProject);
        tip.push(amountText(entry, false));
        const own = overrideCountOf(entry);
        const label = rawTitle + (own > 0 && !row.isSubagent ? " \u00b7 " + ownSettingsText(own) : "");
        const rowProps = {
            key: "cw-row:" + entry.sessionID,
            label: label,
            help: tip.join(" \u00b7 "),
            onPress: () => openRowDetail(entry),
        };
        if (row.nested) rowProps.pr = 0;
        const children = [fillCell, content];
        if (wide) children.push(next);
        return ui.row(ROW, rowProps, children);
    }

    function renderRowItem(row, ctx) {
        const rowNode = renderRow(row, ctx);
        if (!row.subagents || row.subagents.length === 0) return rowNode;
        const id = row.id;
        const hasAttention = row.attentionSub === true;
        const open = Object.prototype.hasOwnProperty.call(subagentFold, id) ? subagentFold[id] === true : hasAttention;
        const count = row.subagents.length;
        const children = [
            rowNode,
            ui.row({ key: "cw-fold-row:" + id, w: "full", pl: 68 }, [
                ui.button({
                    key: "cw-fold:" + id,
                    text: (open ? "Hide " : "Show ") + count + " running subagent" + (count === 1 ? "" : "s"),
                    variant: "ghost-muted",
                    size: "small",
                    onPress: () => {
                        subagentFold[id] = !open;
                        panelStateVersion += 1;
                        changed.Fire();
                    },
                }),
            ]),
        ];
        if (open) {
            const subRows = row.subagents.map((sub) => {
                const subRow = {
                    entry: sub,
                    id: sub.sessionID,
                    isSubagent: true,
                    standaloneSubagent: false,
                    subagents: [],
                    attentionSub: false,
                    duplicate: false,
                    suffix: "",
                    group: null,
                    attention: entryAttentionSelf(sub),
                    nested: true,
                };
                return renderRow(subRow, Object.assign({}, ctx, { showProject: false }));
            });
            children.push(
                ui.col(CARD_INSET_WRAP, { key: "cw-subagent-wrap:" + id }, [
                    ui.col(CARD_INSET, { key: "cw-subagent-inset:" + id }, withDividers(subRows, "cw-subagent-div:" + id)),
                ])
            );
        }
        return ui.col({ key: "cw-item:" + id, w: "full", gap: 0, pb: 6 }, children);
    }

    function renderIdentity(entry, now, opts) {
        const options = opts || {};
        const folders = options.folders || folderLabels(entry.directory ? [entry.directory] : []);
        let title = titleOf(entry);
        if (options.duplicate) title += options.suffix || "";
        const pieces = [];
        const state = stateLabel(entry.state);
        if (state) pieces.push({ text: state });
        if (entry.isSubagent) pieces.push({ text: "Subagent" });
        else if (entry.directory) {
            const project = folders.get(entry.directory) || "";
            if (project) pieces.push({ text: project });
        }
        if (typeof entry.agent === "string" && entry.agent.length > 0) pieces.push({ text: entry.agent });
        const model = modelText(entry.model);
        if (model) pieces.push({ text: model });
        const children = [
            ui.text(title, { key: "cw-identity-title", size: 15, weight: "semibold", wrap: true, w: "full" }),
        ];
        if (pieces.length > 0) {
            children.push(factsRow(pieces, { key: "cw-identity-facts" }));
        }
        return ui.col({ key: "cw-identity", w: "full", gap: 2, px: 8 }, children);
    }

    function renderStatusSection(entry, now) {
        const tone = detailTone(entry);
        const percent = contextPercent(entry.context);
        const amount = amountText(entry, true);
        const headline = percent === null ? amount : Math.round(percent) + "% \u00b7 " + amount;
        const headlineColor = isFailed(entry)
            ? "text-base"
            : tone === "bad"
              ? "status-danger"
              : tone === "warn"
                ? "status-warning"
                : "text-base";
        const sentences = detailSentences(entry, now);
        const detail = [
            ui.text(headline, {
                key: "cw-status-headline:" + entry.sessionID,
                size: 13,
                weight: "medium",
                color: headlineColor,
                wrap: true,
            }),
        ].concat(
            sentences.map((sentence, index) =>
                ui.text(sentence, DETAIL_SENTENCE, {
                    key: "cw-status-sentence:" + entry.sessionID + ":" + index,
                })
            )
        );
        return ui.row(
            { key: "cw-status:" + entry.sessionID, w: "full", px: 8, gap: 8, align: "center", wrap: true },
            detailFillNodes(entry, tone).concat([
                ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, detail),
            ])
        );
    }

    function renderCompactionSection(entry, now) {
        const compaction = entry.compaction || { active: false, attemptPending: false };
        const children = [];
        if (isCompacting(entry)) {
            const row = [
                ui.loader({ key: "cw-compaction-loader:" + entry.sessionID, size: 14 }),
                ui.text("Compacting now", { size: 13, weight: "semibold" }),
            ];
            const elapsed = elapsedSince(compaction.startedAt, now);
            if (elapsed !== null) {
                row.push(
                    ui.text(countdownText(elapsed) + " so far", {
                        size: 12,
                        color: "text-weak",
                        tabular: true,
                    })
                );
            }
            children.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, row));
            if (typeof compaction.reason === "string" && compaction.reason.length > 0) {
                children.push(ui.text("Reason: " + compaction.reason, WEAK_NOTE));
            }
        }
        if (compaction.pendingModel && typeof compaction.pendingModel === "object") {
            const compactModel = modelText(compaction.pendingModel.compact);
            const originalModel = modelText(compaction.pendingModel.original);
            if (compactModel || originalModel) {
                let line;
                if (compactModel && originalModel) {
                    line = "Using " + compactModel + ", then back to " + originalModel + ".";
                } else if (compactModel) {
                    line = "Using " + compactModel + ".";
                } else {
                    line = "Back to " + originalModel + ".";
                }
                children.push(ui.text(line, WEAK_NOTE));
            }
        }
        if (children.length === 0) return null;
        return ui.col({ key: "cw-compaction:" + entry.sessionID, w: "full", gap: 4, px: 8 }, children);
    }

    function renderSubagentsSection(entry, now, opts) {
        const summaries = Array.isArray(entry.subagents) ? entry.subagents : [];
        if (summaries.length === 0) return null;
        const options = opts || {};
        const nodes = options.nodes || globalNodes([entry]);
        const folders = options.folders || new Map();
        const rows = [];
        for (const summary of summaries) {
            const sub = nodes.get(summary.sessionID);
            if (!sub) continue;
            const resolvedSub = effectiveGateEntry(sub);
            rows.push({
                entry: resolvedSub,
                id: sub.sessionID,
                isSubagent: true,
                standaloneSubagent: false,
                subagents: [],
                attentionSub: false,
                duplicate: false,
                suffix: "",
                group: null,
                attention: entryAttentionSelf(sub),
                nested: false,
            });
        }
        if (rows.length === 0) return null;
        const rendered = rows.map((row) =>
            renderRow(row, {
                now,
                tight: options.tight,
                wide: options.wide === true,
                folders,
                showProject: false,
            })
        );
        return ui.col({ key: "cw-subagents:" + entry.sessionID, w: "full", gap: 6 }, [
            ui.text("Running subagents (" + rows.length + ")", {
                key: "cw-subagents-title",
                size: 13,
                weight: "semibold",
                px: 8,
                noWrap: true,
            }),
            ui.col(
                CARD,
                { key: "cw-subagents-card:" + entry.sessionID },
                withDividers(rendered, "cw-subagents-div:" + entry.sessionID)
            ),
        ]);
    }

    function renderSessionBody(entry, now, sid, directory, ctx) {
        const options = ctx || {};
        return ui.col({ key: "cw-session-body", w: "full", gap: 14 }, [
            renderIdentity(entry, now, options),
            renderStatusSection(entry, now),
            renderCompactionSection(entry, now),
            renderSubagentsSection(entry, now, options),
            renderSessionSettings(sid || entry.sessionID, directory || entry.directory || ""),
        ].filter(Boolean));
    }

    function note(text, color) {
        return ui.text(text, { size: 12, color: color || "text-weak", wrap: true, px: 8 });
    }

    function renderSessionContent(sid, page, entry, now, directory, ctx) {
        if (!sid) {
            return [
                ui.col({ key: "cw-no-session", w: "full", gap: 2, px: 8 }, [
                    ui.text("No session open", { size: 15, weight: "semibold", wrap: true }),
                    ui.text("Open a session to see its context and change its settings.", WEAK_NOTE),
                ]),
            ];
        }
        if (page && page.error) {
            return [
                ui.text("No data", { key: "cw-no-data", size: 15, weight: "semibold", wrap: true, px: 8 }),
                note(page.error, "status-danger"),
                renderSessionSettings(sid, directory),
            ];
        }
        if (!page || !page.loaded) return [note("Loading Context Watch\u2026")];
        if (!entry) {
            return [
                ui.col({ key: "cw-no-reading", w: "full", gap: 2, px: 8 }, [
                    ui.text("No context reading yet", { size: 15, weight: "semibold", wrap: true }),
                    ui.text("Context Watch shows this session after its next reply.", WEAK_NOTE),
                ]),
                renderSessionSettings(sid, directory),
            ];
        }
        return [renderSessionBody(effectiveGateEntry(entry), now, sid, directory, ctx)];
    }

    function openSession(sessionID) {
        openError = null;
        const spec = { sessionId: sessionID, focus: true };
        const server = targetServerKey();
        if (server) spec.server = server;
        try {
            if (!Tabs.Open(spec)) openError = "Could not open that session.";
        } catch (error) {
            openError = errorText(error);
        }
        changed.Fire();
    }

    function renderDetail(entry, now, ctx) {
        const sessionID = detailID;
        const directory = entry && typeof entry.directory === "string" ? entry.directory : detailDirectory;
        const children = [
            ui.row({ key: "cw-detail-bar", w: "full", gap: 8, justify: "between", wrap: true }, [
                ui.button({
                    key: "cw-back",
                    text: "\u2190 All sessions",
                    variant: "ghost-muted",
                    size: "small",
                    onPress: () => {
                        detailID = null;
                        detailDirectory = "";
                        changed.Fire();
                    },
                }),
                ui.button({
                    key: "cw-open",
                    text: "Open session",
                    variant: "neutral",
                    size: "small",
                    disabled: !Tabs,
                    onPress: () => openSession(sessionID),
                }),
            ]),
        ];
        if (openError) children.push(note(openError, "status-danger"));
        if (entry) children.push(renderSessionBody(entry, now, sessionID, directory, ctx));
        else {
            children.push(
                ui.text("No context reading for this session.", {
                    key: "cw-detail-missing",
                    size: 12,
                    color: "text-weak",
                    wrap: true,
                    px: 8,
                })
            );
            children.push(renderSessionSettings(sessionID, directory));
        }
        return children;
    }

    function failedFoldersNote() {
        const count = globalPage.failed;
        return ui.row(
            { key: "cw-failed-note", w: "full", px: 8, gap: 8, align: "center", wrap: true },
            [
                ui.icon("warning", { size: 14, color: "text-weak" }),
                ui.text(
                    (count === 1 ? "1 folder" : count + " folders") + " could not be loaded",
                    { size: 12, color: "text-weak", wrap: true }
                ),
            ]
        );
    }

    function renderGlobalContent(list, now, ctx) {
        if (globalPage.error) {
            return [
                note(globalPage.error, "status-danger"),
                ui.row({ key: "cw-retry-row", w: "full", px: 8 }, [
                    ui.button({
                        key: "cw-retry",
                        text: "Retry",
                        variant: "neutral",
                        size: "small",
                        onPress: () => requestGlobalLoad({ force: true }),
                    }),
                ]),
            ];
        }
        if (!globalPage.loaded) return [note("Loading Context Watch\u2026")];
        const options = ctx || {};
        const total = list.rows.length;
        if (total === 0) {
            const nodes = [
                ui.col({ key: "cw-empty-list", w: "full", gap: 2, px: 8 }, [
                    ui.text("No sessions to show", { size: 15, weight: "semibold", wrap: true }),
                    ui.text("A session appears here when it next replies.", WEAK_NOTE),
                ]),
            ];
            if (globalPage.failed > 0) nodes.push(failedFoldersNote());
            return nodes;
        }
        const nodes = [];
        const intro = [
            sentenceRow(
                ["% is how much of the context window is used.", "Sizes are in tokens."],
                "text-weak"
            ),
        ];
        if (list.groups.attention.length === 0) {
            intro.unshift(ui.text("Nothing needs attention", { size: 13, weight: "medium", wrap: true }));
        }
        nodes.push(ui.col({ key: "cw-list-intro", w: "full", gap: 2, px: 8 }, intro));
        const defs = [
            ["attention", "Needs attention", "most urgent first", Infinity],
            ["soon", "Idle, will compact", "soonest first", 5],
            ["work", "Working", "fullest first", 5],
            ["idle", "Idle, nothing scheduled", "own settings first", 3],
        ];
        const rowCtx = {
            now,
            tight: options.tight === true,
            wide: options.wide === true,
            folders: list.folders,
        };
        for (const [key, name, order, cap] of defs) {
            const rows = list.groups[key];
            if (!rows.length) continue;
            const expanded = expandedGroups.has(key);
            const shown = expanded ? rows : rows.slice(0, cap);
            const items = shown.map((row) => renderRowItem(row, rowCtx));
            if (!expanded && rows.length > cap) {
                const remaining = rows.length - cap;
                items.push(
                    ui.row({ key: "cw-more-row:" + key, w: "full", px: 8, py: 4 }, [
                        ui.button({
                            key: "cw-more:" + key,
                            text: "Show " + remaining + " more",
                            variant: "ghost-muted",
                            size: "small",
                            onPress: () => {
                                expandedGroups.add(key);
                                panelStateVersion += 1;
                                changed.Fire();
                            },
                        }),
                    ])
                );
            }
            const heading = ui.row(
                { key: "cw-group-heading:" + key, w: "full", px: 8, gap: 8, align: "center", wrap: true },
                [ui.text(name + " (" + rows.length + ")", GROUP_HEADING, { key: "cw-group-title:" + key })].concat(
                    rows.length > 1
                        ? [ui.text(order, GROUP_ORDER, { key: "cw-group-order:" + key })]
                        : []
                )
            );
            nodes.push(
                ui.col({ key: "cw-group:" + key, w: "full", gap: 6 }, [
                    heading,
                    ui.col(CARD, { key: "cw-group-card:" + key }, withDividers(items, "cw-group-div:" + key)),
                ])
            );
        }
        if (globalPage.failed > 0) nodes.push(failedFoldersNote());
        nodes.push(
            ui.text(
                "Sessions that have not replied since the plugin last loaded are not listed.",
                { key: "cw-missing-note", size: 12, color: "text-weak", wrap: true, px: 8 }
            )
        );
        return nodes;
    }

    function pageButton(page, label) {
        return ui.button({
            key: "cw-page-" + page,
            text: label,
            variant: panelPage === page ? "neutral" : "ghost-muted",
            size: "small",
            pressed: panelPage === page,
            onPress: () => {
                if (panelPage === page && detailID === null) return;
                panelPage = page;
                detailID = null;
                detailDirectory = "";
                changed.Fire();
            },
        });
    }

    function rowNeedsTick(row, now) {
        if (entryNeedsTick(row.entry, now)) return true;
        if (row.duplicate) {
            const at = lastReplyAt(row.entry);
            if (at !== null && now - at < 60000) return true;
        }
        for (const sub of row.subagents || []) {
            if (entryNeedsTick(sub, now)) return true;
        }
        return false;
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
        let list = null;
        let needsTick = false;
        if (panelPage === "session") {
            if (sid) {
                sessionPage = sessionPageFor(directory);
                if (!sessionPage.loaded && !sessionPage.loading && !sessionPage.error) {
                    requestSessionSnapshot(sessionPage);
                }
                if (sessionPage.loaded) {
                    entry = sessionPage.sessions.find((item) => item.sessionID === sid) || null;
                    needsTick = entryNeedsTick(entry, now);
                }
            }
        } else {
            if (!globalPage.loaded && !globalPage.loading && !globalPage.error) {
                requestGlobalLoad();
            }
            if (globalPage.loaded) {
                list = buildGlobalList(globalPage.sessions, now, effectiveGateEntry);
                if (detailID === null) {
                    needsTick = list.rows.some((row) => rowNeedsTick(row, now));
                } else {
                    entry = list.nodes.get(detailID) || null;
                    needsTick = entryNeedsTick(entry, now);
                }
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
        const settingsSid = panelPage === "global" ? detailID : sid;
        const settingsVersion = sessionSettingsVersion(settingsSid ? sessionSettingsFor(settingsSid) : null);
        const version = [
            changed.Version(),
            panelPage,
            sid || "",
            directory,
            active ? "active" : "hidden",
            options.width !== undefined ? options.width : "",
            options.placement || "",
            detailID || "",
            panelStateVersion,
            Math.floor(now / 1000),
            sessionVersion,
            globalVersion,
            settingsVersion,
        ].join(":");
        const detail = panelPage === "global" && detailID !== null;
        return v.Memo("context-watch-panel:" + (sid || "") + ":" + panelPage, version, () => {
            const width = typeof options.width === "number" ? options.width : null;
            const tight = options.placement === "mobile" || (width !== null && width < 420);
            const wide = width !== null && width >= 800;
            const titleRow = ui.row({ gap: 6, align: "center", grow: 1, minW: 0 }, [
                !tight && ui.icon("outline-eye", { size: 16, color: "text-base" }),
                ui.text("Context Watch", { size: 15, weight: "semibold", noWrap: true }),
            ]);
            const header = ui.row({ key: "cw-header", w: "full", gap: 8, align: "center", wrap: true }, [
                titleRow,
                ui.row({ gap: 4, align: "center", wrap: true }, [
                    pageButton("session", "Session"),
                    pageButton("global", "All sessions"),
                ]),
            ]);
            let body;
            if (detail) {
                const row =
                    list && (list.byID.get(detailID) || list.rows.find((item) =>
                        (item.subagents || []).some((sub) => sub.sessionID === detailID)
                    ));
                const isTop = !!row && row.id === detailID;
                const ctx = {
                    tight,
                    wide,
                    folders: list ? list.folders : new Map(),
                    nodes: list ? list.nodes : new Map(),
                    duplicate: isTop && row.duplicate === true,
                    suffix: isTop ? row.suffix || "" : "",
                };
                body = renderDetail(entry, now, ctx);
            } else if (panelPage === "global") {
                body = renderGlobalContent(list, now, { tight, wide });
            } else {
                const nodes = sessionPage ? globalNodes(sessionPage.sessions) : new Map();
                body = renderSessionContent(sid, sessionPage, entry, now, directory, {
                    tight,
                    wide,
                    nodes,
                    folders: folderLabels(sessionPage ? sessionPage.sessions.map((item) => item.directory) : []),
                });
            }
            const loadingNow = panelPage === "global" ? globalPage.loading : !!(sessionPage && sessionPage.loading);
            const canRefresh = panelPage === "global" || !!sid;
            // An All sessions page that failed to load has its own Retry instead.
            const refreshShown = !(panelPage === "global" && globalPage.error);
            const footer = ui.row({ key: "cw-actions", w: "full", gap: 8, wrap: true }, [
                refreshShown && ui.button({
                    key: "cw-refresh",
                    text: "Refresh",
                    variant: "ghost-muted",
                    size: "small",
                    disabled: loadingNow || !canRefresh,
                    onPress: () => {
                        if (panelPage === "global") {
                            requestGlobalLoad({ force: true });
                        } else if (sid) {
                            requestSessionSnapshot(sessionPageFor(directory), { force: true });
                        }
                    },
                }),
                ui.button({
                    key: "cw-settings",
                    text: "Global settings",
                    variant: "ghost-muted",
                    size: "small",
                    onPress: () => Layout.OpenSettings(PAGE_ID),
                }),
            ]);
            return ui.col(
                {
                    key: detail ? "cw-detail" : "cw-panel",
                    w: "full",
                    h: "full",
                    pad: tight ? 8 : 12,
                    gap: 0,
                    scrollY: true,
                },
                [
                    ui.col({ key: "cw-inner", w: "full", maxW: 880, gap: 14 }, [header].concat(body, [footer])),
                ]
            );
        });
    }

    ctx.AddPanel({
        id: PANEL_ID,
        title: "Context Watch",
        icon: "outline-eye",
        pane: "side",
        mobile: { title: "Context Watch", order: 60, kind: "menu", icon: "outline-eye" },
        enabled: () => {
            requestSidebarSetting();
            return sidebarEnabled;
        },
        onFocus: (props) => {
            if (!props) return;
            if (panelPage === "global") {
                if (!globalPage.loaded && !globalPage.loading && !globalPage.error) {
                    requestGlobalLoad();
                }
            } else if (props.sessionId) {
                const page = sessionPageFor(props.directory || "");
                if (!page.loaded && !page.loading && !page.error) {
                    requestSessionSnapshot(page);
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
            detailID = null;
            detailDirectory = "";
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
            detailID = null;
            detailDirectory = "";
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
            { id: "context-watch-setting-thresholdCompact", title: "Warn and compact" },
            { id: "context-watch-setting-idleCompact", title: "Idle Compact" },
            { id: "context-watch-setting-compactModel", title: "Compact model" },
            { id: "context-watch-setting-idleCompactMinutes", title: "Compact after (minutes)" },
            { id: "context-watch-setting-idleCompactMinTokens", title: "Minimum context" },
            { id: "context-watch-setting-idleCompactSubagents", title: "Compact idle subagents" },
            { id: "context-watch-setting-idleCompactByModel", title: "Idle Compact by model" },
            { id: "context-watch-setting-warnPercent", title: "Warn percent" },
            { id: "context-watch-setting-warnTokens", title: "Warn tokens" },
            { id: "context-watch-setting-windowTokens", title: "Compact at tokens" },
            { id: "context-watch-setting-rearmPercent", title: "Rearm percent" },
            { id: "context-watch-setting-rearmTokens", title: "Rearm tokens" },
            { id: "context-watch-setting-compactSubagents", title: "Include subagents" },
            { id: "context-watch-setting-message", title: "Message" },
        ],
        render: (v) => renderSettings(v),
    });
});
