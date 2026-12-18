# Context Watch

Settings page for the Context Watch server plugin. It appears in Settings as
**Context Watch** and the command `Context Watch settings` opens it.

The page reads the current settings with `getSettings` and writes each change
through `setSetting`, scoped to the routed session's directory. With no routed
session the controls are disabled.

- **General**: `sidebar` (show Context Watch in the TUI sidebar) and
  `verbose` (log every context warning).
- **Compaction**:
  - `compactModel`, a dropdown of the enabled models from the Rune `Models`
    service, labelled `Provider · Model`. The default **Same as session model**
    stores `null` (no override); a model selection stores
    `{ providerID, id }`, keeping an existing `variant` when the same model is
    selected. A configured model missing from the catalog stays as a fallback
    option, and the list refreshes when the model catalog changes.
  - `idleCompactMinutes`, a number (default `5`) that compacts an idle session
    after this many minutes; `0` disables idle auto-compaction. It accepts
    non-negative numbers and rejects blank or negative values.
  - `idleCompactByModel`, per-model overrides in minutes keyed by
    `providerID/id`. Each row pairs a model dropdown with a minutes field; `0`
    disables idle compaction for that model and a model missing from the map
    falls back to `idleCompactMinutes`. Rows can be added or removed, a stored
    key missing from the catalog stays as a fallback option, and Save sends the
    whole map as one `setSetting`. An empty model, duplicate model, or
    blank/negative minutes blocks Save with an inline or section error.
- **Thresholds**: `warnPercent`, `warnTokens`, `windowTokens`,
  `rearmPercent`, and `rearmTokens`. Blank `warnPercent`, `warnTokens`,
  or `windowTokens` stores `null` (disabled band or model window); rearm
  fields require positive numbers.
- **Message**: the warning template, with `{usage}`, `{percent}`,
  `{tokens}`, and `{window}` placeholders.

`compactModel` applies only to the manual `compact_context` flow; host
threshold auto-compaction keeps the session's normal model. Idle
auto-compaction compacts an idle session without sending a continue message.
Switches and the compact model dropdown save immediately. `idleCompactMinutes`
and `idleCompactByModel` save with the Save button, which sends only the fields
that changed.
