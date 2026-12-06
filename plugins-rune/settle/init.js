// Settle: the deck of open decisions an agent hands over, in a side panel beside the
// session. Two options show at a time; keep one and the next takes its place, so a decision
// with n options takes n - 1 picks. Snooze moves a decision to the end, discard passes it,
// undo steps back. Once every decision is answered the answers are attached to the composer
// as a note, ready to send with anything the user adds.
//
// One tab per session, offered in the side panel's New tab launcher as Settle; a switcher
// inside it moves between the session's waiting decks. It talks to the opencode-settle server
// plugin over its RPC (`settle`): list, get, save and finish. The agent's settle tool creates
// a deck and emits `rpc.settle.opened`.

const plugin = require("@opencode/plugin");
const run = require("./run");
const format = require("./format");
const view = require("./view");

const PANEL = "deck";
// The most embeds kept alive for HTML mockups; the oldest closes past it. The host caps
// embeds per plugin (16), so stay under it.
const EMBED_LIMIT = 12;

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Layout = ctx.GetService("Layout");
    const Toast = ctx.GetService("Toast");
    const Composer = ctx.GetService("Composer");
    const System = ctx.GetService("System");
    const Embeds = ctx.GetService("Embeds");
    const Theme = ctx.GetService("Theme");

    const changed = ctx.CreateSignal();
    // Deck entries, the state being settled, its undo history, load errors, and where each
    // deck lives, by deck id.
    const entries = new Map();
    const states = new Map();
    const histories = new Map();
    const errors = new Map();
    const places = new Map();
    const loaded = new Set();
    const loading = new Set();
    // The composer attachment per deck, so reopening detaches the old one first.
    const attached = new Map();
    // Per session: its waiting decks, the one on show, whether the list was read, and where
    // the session's server lives.
    const boards = new Map();

    function board(sid) {
        let b = boards.get(sid);
        if (!b) {
            b = { waiting: [], active: undefined, loaded: false, loading: false, error: undefined, place: undefined };
            boards.set(sid, b);
        }
        return b;
    }

    function placeOf(sid) {
        const b = board(sid);
        if (!b.place) {
            const session = Sessions.Get(sid) || Sessions.Routed();
            b.place = {
                directory: session ? session.directory : "",
                server: session ? session.serverId : undefined,
            };
        }
        return b.place;
    }

    function refresh() {
        changed.Fire();
    }

    // The RPC's output, whether the server wraps it as `output` or under `data`.
    function output(res) {
        const json = res && res.json;
        if (!json || typeof json !== "object") {
            return null;
        }
        if (json.output !== undefined) {
            return json.output;
        }
        if (json.data && typeof json.data === "object" && json.data.output !== undefined) {
            return json.data.output;
        }
        return json;
    }

    async function rpc(method, input, place) {
        const options = {};
        if (place && place.directory) {
            options.directory = place.directory;
        }
        if (place && place.server) {
            options.server = place.server;
        }
        const res = await Server.RpcAsync("settle", method, input, options);
        if (!res || !res.ok) {
            const why = res ? res.error || res.text || "HTTP " + res.status : "No answer";
            throw new Error(why);
        }
        return output(res);
    }

    // Reads the session's waiting decks and keeps the one on show, then loads its entry.
    function refreshList(sid) {
        const b = board(sid);
        if (!sid || b.loading) {
            return;
        }
        b.loading = true;
        const place = placeOf(sid);
        // A server that never answers leaves the panel spinning: give up after a while and
        // offer Retry.
        task.delay(8, () => {
            if (b.loading) {
                b.loading = false;
                b.loaded = true;
                b.error = b.error || "The server did not answer.";
                refresh();
            }
        });
        task.spawn(async () => {
            try {
                const listed = await rpc("list", { sessionID: sid }, place);
                const decks = listed && Array.isArray(listed.decks) ? listed.decks : [];
                b.waiting = decks.filter((deck) => deck.status !== "sent");
                for (const deck of b.waiting) {
                    places.set(deck.id, place);
                }
                if (!b.active || !b.waiting.some((deck) => deck.id === b.active)) {
                    b.active = b.waiting.length > 0 ? b.waiting[0].id : undefined;
                }
                b.loaded = true;
                b.error = undefined;
                if (b.active) {
                    load(b.active, false);
                }
            } catch (err) {
                b.error = String(err && err.message ? err.message : err);
            } finally {
                b.loading = false;
                refresh();
            }
        });
    }

    function load(deckID, force) {
        if (!deckID || (!force && (loaded.has(deckID) || loading.has(deckID) || errors.has(deckID)))) {
            return;
        }
        const place = places.get(deckID);
        if (!place) {
            return;
        }
        loading.add(deckID);
        task.delay(8, () => {
            if (loading.has(deckID) && !loaded.has(deckID)) {
                loading.delete(deckID);
                errors.set(deckID, errors.get(deckID) || "The server did not answer.");
                refresh();
            }
        });
        task.spawn(async () => {
            try {
                const entry = await rpc("get", { deckID }, place);
                if (!entry || !entry.deck) {
                    throw new Error("No deck with that ID.");
                }
                entries.set(deckID, entry);
                if (!states.has(deckID)) {
                    states.set(deckID, entry.state || run.start(entry.deck));
                }
                errors.delete(deckID);
                loaded.add(deckID);
            } catch (err) {
                errors.set(deckID, String(err && err.message ? err.message : err));
            } finally {
                loading.delete(deckID);
                refresh();
            }
        });
    }

    function persist(deckID, state, finish) {
        const entry = entries.get(deckID);
        const place = places.get(deckID);
        if (!entry || !place) {
            return;
        }
        task.spawn(async () => {
            try {
                await rpc(finish ? "finish" : "save", { deckID, state }, place);
                if (finish) {
                    entries.set(deckID, Object.assign({}, entries.get(deckID), { status: "sent", state }));
                    refresh();
                }
            } catch (err) {
                Toast.Error("Couldn't save the deck", String(err && err.message ? err.message : err));
            }
        });
    }

    // Every decision answered: attach the answers as a note on the composer, or copy them
    // when no composer is open.
    function complete(deckID, state) {
        const entry = entries.get(deckID);
        if (!entry) {
            return;
        }
        const result = run.result(entry.deck, state);
        const text = format.answerText(entry.deck, deckID, result);
        if (Composer.Active()) {
            const old = attached.get(deckID);
            if (old) {
                Composer.DetachAttachment(old);
            }
            const id = Composer.AttachNote({ text: text, title: entry.deck.title, origin: "settle" });
            if (id) {
                attached.set(deckID, id);
            }
            Composer.Focus();
            Toast.Success("Answers attached", "Add anything else in the composer, then send it.");
        } else {
            System.CopyText(text);
            Toast.Info("Answers copied", "No composer is open, so the answers are on the clipboard.");
        }
        entries.set(deckID, Object.assign({}, entries.get(deckID), { status: "sent", state }));
        refresh();
    }

    function remember(deckID, state) {
        const history = histories.get(deckID) || [];
        history.push(state);
        histories.set(deckID, history.slice(-100));
    }

    function choose(deckID, side) {
        const entry = entries.get(deckID);
        const state = states.get(deckID);
        if (!entry || !state || !run.current(entry.deck, state)) {
            return;
        }
        const next = run.pick(entry.deck, state, side);
        if (next === state) {
            return;
        }
        remember(deckID, state);
        states.set(deckID, next);
        refresh();
        const finished = next.queue.length === 0;
        persist(deckID, next, finished);
        if (finished) {
            complete(deckID, next);
        }
    }

    function snooze(deckID) {
        const state = states.get(deckID);
        if (!state || state.queue.length < 2) {
            return;
        }
        const next = run.snooze(state);
        remember(deckID, state);
        states.set(deckID, next);
        refresh();
        persist(deckID, next, false);
    }

    function discard(deckID) {
        const state = states.get(deckID);
        if (!state || state.queue.length === 0) {
            return;
        }
        const next = run.discard(state);
        remember(deckID, state);
        states.set(deckID, next);
        refresh();
        const finished = next.queue.length === 0;
        persist(deckID, next, finished);
        if (finished) {
            complete(deckID, next);
        }
    }

    function undo(deckID) {
        const history = histories.get(deckID) || [];
        const previous = history[history.length - 1];
        if (!previous) {
            return;
        }
        histories.set(deckID, history.slice(0, -1));
        states.set(deckID, previous);
        refresh();
        persist(deckID, previous, false);
    }

    // From the done view: take the answers off the composer and step back into the deck.
    function reopen(deckID) {
        const id = attached.get(deckID);
        if (id) {
            Composer.DetachAttachment(id);
            attached.delete(deckID);
        }
        undo(deckID);
    }

    function copy(deckID) {
        const entry = entries.get(deckID);
        const state = states.get(deckID);
        if (!entry || !state) {
            return;
        }
        const now = run.current(entry.deck, state);
        if (!now) {
            return;
        }
        System.CopyText(format.decisionMarkdown(entry.deck, now.decision));
        Toast.Info("Copied");
    }

    // HTML mockups live in isolated embeds, made once per block and closed oldest first.
    const embeds = new Map();
    const embedOrder = [];
    // Embed id -> the block it draws, while that embed is live.
    const live = new Map();

    function document(html) {
        const color = Theme.Resolve("text-base");
        const background = Theme.Resolve("bg-base");
        const css = "html,body{margin:0;padding:8px;background:" + background + ";color:" + color +
            ";font:13px/18px system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}*{box-sizing:border-box}";
        return "<!doctype html><html><head><meta charset=\"utf-8\"><style>" + css + "</style></head><body>" + html + "</body></html>";
    }

    // Mockups are static, so once the embed is ready its page is captured to an image and the
    // live surface is closed: drawing the live surface showed an unpainted first frame.
    function capture(item) {
        if (!item.id || item.image || item.capturing) {
            return;
        }
        const id = item.id;
        const state = Embeds.State(id);
        if (!state || state.status !== "ready") {
            return;
        }
        item.capturing = true;
        Embeds.CaptureAsync(id)
            .then((image) => {
                item.capturing = false;
                if (image) {
                    item.image = image;
                    item.id = null;
                    live.delete(id);
                    Embeds.Close(id);
                } else if (item.captureTries < 2) {
                    item.captureTries += 1;
                    task.delay(1, () => capture(item));
                } else {
                    item.captureFailed = true;
                }
                refresh();
            })
            .catch(() => {
                item.capturing = false;
                item.captureFailed = true;
                refresh();
            });
    }

    // Creates the embed for one block, retrying a failed creation a couple of times: the
    // first creation in a panel can fail while the browser host is still coming up.
    function make(html, item) {
        if (!Embeds.Available()) {
            return;
        }
        Embeds.CreateAsync({ html: document(html), backgroundColor: "bg-base", width: 560, height: 220 })
            .then((id) => {
                item.id = id;
                item.error = undefined;
                live.set(id, item);
                refresh();
            })
            .catch((err) => {
                item.error = String(err && err.message ? err.message : err);
                item.tries += 1;
                if (item.tries < 3) {
                    task.delay(1, () => {
                        if (!item.id && embeds.get(html) === item) {
                            make(html, item);
                        }
                    });
                } else {
                    refresh();
                }
            });
    }

    // The preview for one HTML block: the captured image once it exists, else the live embed
    // and its state, and whether the host can show embeds at all.
    function embed(html) {
        let item = embeds.get(html);
        if (!item) {
            while (embedOrder.length >= EMBED_LIMIT) {
                const old = embedOrder.shift();
                const stale = embeds.get(old);
                if (stale && stale.id) {
                    live.delete(stale.id);
                    Embeds.Close(stale.id);
                    stale.id = null;
                }
                embeds.delete(old);
            }
            item = { id: null, image: undefined, error: undefined, tries: 0, capturing: false, captureTries: 0, captureFailed: false };
            embeds.set(html, item);
            embedOrder.push(html);
            make(html, item);
        }
        return {
            id: item.id,
            image: item.image,
            error: item.error,
            available: Embeds.Available(),
            state: item.id ? Embeds.State(item.id) : undefined,
            captureFailed: item.captureFailed,
        };
    }

    Embeds.Changed.Connect((id) => {
        const item = live.get(id);
        if (item) {
            capture(item);
        }
        refresh();
    });

    function envFor(sid, v, props) {
        const b = board(sid);
        const deckID = b.active || "";
        const entry = deckID ? entries.get(deckID) : undefined;
        const state = deckID ? states.get(deckID) : undefined;
        const history = histories.get(deckID) || [];
        const now = entry && state ? run.current(entry.deck, state) : undefined;
        const steps = entry && state ? run.steps(entry.deck, state) : { done: 0, total: 0 };
        return {
            entry: entry,
            error: b.error || errors.get(deckID),
            empty: b.loaded && b.waiting.length === 0,
            done: entry !== undefined && state !== undefined && state.queue.length === 0,
            now: now,
            narrow: props.width < 560,
            percent: steps.total === 0 ? 0 : Math.round((steps.done / steps.total) * 100),
            position: entry && state ? run.handled(entry.deck, state) + 1 : 1,
            total: entry ? entry.deck.decisions.length : 0,
            count: entry && state ? run.result(entry.deck, state).outcomes.length : 0,
            canSnooze: state ? state.queue.length >= 2 : false,
            canUndo: history.length > 0,
            attachedNow: attached.has(deckID),
            // The waiting decks as pills, when there is more than one to switch between.
            decks: b.waiting.map((deck) => ({ id: deck.id, title: deck.title, active: deck.id === deckID })),
            selectDeck: (id) => {
                b.active = id;
                load(id, false);
                refresh();
            },
            embed: embed,
            choose: (side) => choose(deckID, side),
            snooze: () => snooze(deckID),
            discard: () => discard(deckID),
            undo: () => undo(deckID),
            reopen: () => reopen(deckID),
            copy: () => copy(deckID),
            close: () => Layout.ClosePanel(PANEL, { sessionId: props.sessionId }),
            retry: () => {
                if (deckID && errors.has(deckID)) {
                    errors.delete(deckID);
                    load(deckID, true);
                } else {
                    b.error = undefined;
                    b.loaded = false;
                    refreshList(sid);
                }
            },
        };
    }

    function titleOf(sid) {
        const b = boards.get(sid);
        if (!b || !b.active) {
            return "Settle";
        }
        const deck = b.waiting.find((item) => item.id === b.active);
        return deck ? deck.title : "Settle";
    }

    ctx.AddPanel({
        id: PANEL,
        title: "Settle",
        icon: "checklist",
        order: 55,
        width: 624,
        mobile: { title: "Settle", order: 54, kind: "menu", icon: "checklist" },
        tabTitle: titleOf,
        onFocus: (props) => refreshList(props.sessionId),
        render: (v, props) => {
            const sid = props.sessionId;
            const b = board(sid);
            // A restored tab does not focus again: read the list the first time it draws.
            // Outside the memo, so a cached subtree can't skip it.
            if (!b.loaded && !b.loading) {
                refreshList(sid);
            }
            const deckID = b.active || "";
            const entry = deckID ? entries.get(deckID) : undefined;
            const state = deckID ? states.get(deckID) : undefined;
            const now = entry && state ? run.current(entry.deck, state) : undefined;
            const version = [
                changed.Version(),
                deckID,
                entry ? "entry" : "-",
                state ? "state" : "-",
                b.waiting.length,
                now ? now.decision.id + ":" + now.run.left + ":" + now.run.right : "done",
                props.width,
                v.dark ? "dark" : "light",
            ].join(":");
            return v.Memo("deck:" + sid, version, () => view.render(v, envFor(sid, v, props)));
        },
    });

    ctx.AddCommand({
        id: "open",
        title: "Settle open questions",
        keywords: "decide choose decisions deck settle",
        slash: { name: "settle" },
        requiresSession: true,
        run: () => {
            const session = Sessions.Routed();
            if (!session) {
                return;
            }
            const b = board(session.id);
            refreshList(session.id);
            if (b.loaded && b.waiting.length === 0) {
                Toast.Info("Nothing to settle in this session");
                return;
            }
            Layout.OpenPanel(PANEL, { sessionId: session.id });
        },
    });

    // The agent opened a deck: show it beside the session it belongs to, or say it's waiting.
    Server.OnEvent("rpc.settle.opened", { server: "*" }).Connect((event) => {
        const data = event.data && typeof event.data === "object" ? event.data : {};
        const payload = data.properties && typeof data.properties === "object" ? Object.assign({}, data, data.properties) : data;
        const deckID = payload.deckID;
        const sid = payload.sessionID;
        if (!deckID || !sid) {
            return;
        }
        const routed = Sessions.Routed();
        const b = board(sid);
        places.set(deckID, placeOf(sid));
        b.active = deckID;
        refreshList(sid);
        load(deckID, false);
        if (routed && routed.id === sid) {
            Layout.OpenPanel(PANEL, { sessionId: sid });
        } else if (payload.title) {
            Toast.Info("Something to settle", payload.title);
        }
        refresh();
    });
});
