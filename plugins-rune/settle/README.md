# Settle

The [opencode-settle](https://github.com/vimtor/opencode-plugins/tree/main/packages/opencode-settle)
deck for OpenCode (Rune): an agent hands over several open decisions and you settle them in a
side panel, two options at a time.

This folder is only the Rune GUI. The npm plugin `opencode-settle` still provides the server
side: the `settle` tool that writes a deck and the `settle` RPC the panel reads and saves
through. Install it as usual in `~/.config/opencode/opencode.json`.

## Use

The side panel's New tab launcher lists **Settle**, as it lists Prompts and Tasks. `/settle`
opens it too, and so does an agent that settles something, for example "let's settle how the
settings page should look": it calls the `settle` tool, and the deck opens beside the session.

One tab per session shows the deck on show; when several decks wait, a row of pills above the
question switches between them.

| Action | How |
| --- | --- |
| Keep the top option | Click it, or press ← |
| Keep the bottom option | Click it, or press → |
| Snooze the decision | **Snooze** |
| Discard the decision | **Discard** |
| Undo the last step | **Undo** |
| Copy the decision as Markdown | **Copy** |
| Close the panel | Escape |

When the last decision is settled, the answers are attached to the composer as a note.
Add anything you want, then send it.

`/settle` reopens the decks of this session that are still waiting.

## Files

- `init.js`: the panel, the RPC calls and the composer attachment.
- `run.js`: the pairwise run (pick, snooze, discard, undo, progress, result).
- `format.js`: the answer text and the Markdown copy.
- `view.js`: the panel's UI.
