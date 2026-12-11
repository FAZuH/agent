// The deck-load cache rules: where a deck's RPC runs, when a deck is worth loading,
// which error the deck view shows, and when a cached failure is dropped. Pure, so the
// retry behavior is testable without the panel (settle-load.test.js); init.js applies it.

// The place a settle RPC runs: an explicit directory or server (the opened event
// carries both) wins over what the session list knows about the session.
function placeFor(session, directory, server) {
    return {
        directory: directory || (session ? session.directory : "") || "",
        server: server || (session ? session.serverId : undefined),
    };
}

// A deck loads once: a loaded entry, an in-flight load or a stored error skips it
// unless the caller forces a retry.
function shouldLoad(settle, deckID, force) {
    if (!deckID) return false;
    if (force) return true;
    return !settle.entries[deckID] && !settle.loadingDecks[deckID] && !settle.errors[deckID];
}

// The error the deck view shows: the deck's own failure first, then the list's. A
// loaded deck never hides behind the list's error.
function visibleError(settle, deckID) {
    if (settle.errors[deckID]) return settle.errors[deckID];
    if (settle.entries[deckID]) return null;
    return settle.error || null;
}

// An explicit open retries a deck that failed before: its cached error is dropped,
// so the deck is not stuck on an old failure until the Retry button.
function onOpen(settle, deckID) {
    if (deckID && !settle.entries[deckID]) delete settle.errors[deckID];
}

// The list is authoritative that these decks exist: their earlier load failures are
// stale, so a later refresh can load them again.
function onListed(settle, decks) {
    const present = {};
    for (const deck of decks || []) present[deck.id] = true;
    for (const id of Object.keys(settle.errors)) {
        if (present[id]) delete settle.errors[id];
    }
}

module.exports = { placeFor, shouldLoad, visibleError, onOpen, onListed };
