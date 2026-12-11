/**
 * Shared rules for the dispatch plugin.
 *
 * The server half marks the background subagent with a metadata marker: a
 * dispatch stays bound to the session that asked (parentID). The marker is
 * the only link between a parent and its dispatches, same as branch's
 * markers are the only link between a parent and its forks.
 */

export const DISPATCH_KEY = "dispatch"
