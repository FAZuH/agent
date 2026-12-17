# Announce

Settings page for the Announce server plugin. It appears in Settings as
**Announce** and the command `Announce settings` opens it.

The page reads the current settings with `getSettings` and writes changes
through `setSetting`, scoped to the routed session's directory. With no routed
session the controls are disabled.

- **Targeting**: `recentActivityMinutes`, the recent activity window in minutes.
  Non-subagent sessions updated within this many minutes are included in global
  announcements. Default 15; must be a positive integer.

The Save button sends only the changed key. Invalid values are rejected inline
without an RPC call, and a failed load offers Retry.
