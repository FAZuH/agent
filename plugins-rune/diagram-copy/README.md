# Diagram Copy

Three rows in a message's context menu (shown only when the message holds a
```` ```mermaid ```` fence):

- **Copy diagram as PNG** renders through OpenCode's own renderer — the
  prebuilt `mermaid_snap` example binary from the pinned Rune checkout — so
  the PNG matches how the app draws the diagram (layout, fonts, theme). The
  PNG lands on the Wayland clipboard via `wl-copy`.
- **Copy diagram code** puts the raw mermaid source on the clipboard through
  the host's `System.CopyText`.
- **Save diagram as PNG** renders the same PNG and hands it to the native
  Save-As dialog (`Workspace.SaveFileAsAsync`), so you pick where it lands.

## The renderer binary

The plugin runs `~/.local/bin/mermaid-snap` (path derived in `init.js` from the Downloads folder it saves the source to).
It is a build artifact, not committed anywhere. Rebuild it on a fresh machine
with:

```sh
# Pinned Rune rev: match `rune` in ~/Projects/opencode/opencode-rune/Cargo.toml
# (c48ab3926e9bd93f8ed19b64aca6011b57124dd2 at time of writing). The checkout
# hash segment changes per rev; find it with:
#   ls -d ~/.cargo/git/checkouts/rune-*/*/
CHECKOUT=$HOME/.cargo/git/checkouts/rune-c9b805e9ed8a3730/c48ab39
TOOLCHAIN_BIN=$HOME/.rustup/toolchains/1.99.1-x86_64-unknown-linux-gnu/bin

cd "$CHECKOUT"
PATH="$TOOLCHAIN_BIN:$PATH" CARGO_TARGET_DIR=$HOME/Projects/opencode/opencode-rune/target \
  cargo build -p rune-kit --features "mermaid rune/tooling" --example mermaid_snap --release --locked

mkdir -p ~/.local/bin
cp $HOME/Projects/opencode/opencode-rune/target/release/examples/mermaid_snap ~/.local/bin/mermaid-snap
chmod +x ~/.local/bin/mermaid-snap
```

Notes:

- `rune/tooling` is required in release builds: without it the binary parses
  no `--snap` flag and just opens a live window that never exits. Debug
  builds always include tooling; release needs the namespaced feature above.
- The first build may fetch crates online (e.g. `dioxus-devtools` was missing
  from the offline cache). `--offline` fails until the cache is warm.
- `--snap` still needs a display connection to exist (Wayland/X11 env set,
  as in the desktop session); it renders offscreen and exits. Add `--settle`
  after `--snap <png>` if a capture ever looks unsettled.
- The binary must stay at the rev `opencode-rune` pins; bump both together.
- `~/.local/share/opencode-diagram/` is chezmoi-managed dotfiles state, so
  the binary lives in `~/.local/bin/` instead of there.

Manual smoke:

```sh
MERMAID=/path/to/diagram.mmd ~/.local/bin/mermaid-snap --snap /tmp/out.png --size 712x900 --scale 2
MERMAID_LIGHT=1 MERMAID=/path/to/diagram.mmd ~/.local/bin/mermaid-snap --snap /tmp/out.png --size 712x900 --scale 2
```

`MERMAID` is a file path. `MERMAID_LIGHT` switches by presence alone — set it
for light, omit it entirely for dark.