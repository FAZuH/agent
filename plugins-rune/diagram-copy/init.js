// Diagram Copy: "Copy diagram as PNG", "Copy diagram code" and "Save diagram as PNG"
// rows in a message's context menu, shown only when the message holds a mermaid fence.
// The PNG renders through OpenCode's own renderer
// (the prebuilt mermaid_snap binary below; rebuild steps in README.md), so the PNG
// matches how the app draws it. The entry the host loads is init.js (plugin.toml sets
// no entry, and the manifest default is init.js).

const plugin = require("@opencode/plugin");

// The prebuilt rune-kit mermaid_snap example from the Rune checkout opencode-rune pins
// (built with rune/tooling so --snap works in release). It draws one fence in a Markdown
// column with the OpenCode theme: MERMAID is the .mmd path, MERMAID_LIGHT by presence
// alone selects light, and --crop diagram frames the picture to the diagram itself.
// Located next to the downloads folder the source is saved in (see snapPathFor below).
function snapPathFor(savedPath) {
    const match = String(savedPath || "").match(/^(.*)\/Downloads\/[^/]+$/);
    return match ? match[1] + "/.local/bin/mermaid-snap" : null;
}
// 712pt wide leaves the app's 680pt Markdown column after the example's 16pt
// padding. The mermaid_snap app draws the diagram at its natural size with no
// fit option, so the height starts at 1800pt and doubles when the diagram fills
// the canvas; --crop diagram trims the empty rest.
const SNAP_WIDTH = 712;
const SNAP_HEIGHT = 1800;
const SNAP_MAX_HEIGHT = 8192;
const SNAP_SCALE = 2;
// wl-copy runs through sh so its PATH is the host's plus the user's npm-global bin.
const TOOL_PATH_PREFIX = 'export PATH="$HOME/.npm-global/bin:$PATH"; ';

function mermaidFences(text) {
    const fences = [];
    const pattern = /```mermaid[^\n]*\n([\s\S]*?)```/gi;
    let match;
    while ((match = pattern.exec(String(text || ""))) !== null) {
        const source = match[1].replace(/\r\n/g, "\n");
        if (source.trim()) fences.push(source.endsWith("\n") ? source : source + "\n");
    }
    return fences;
}

function diagramLabel(source, index) {
    const lines = String(source || "").split("\n");
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) return String(index + 1) + ". " + (trimmed.length > 60 ? trimmed.slice(0, 59) + "\u2026" : trimmed);
    }
    return String(index + 1) + ". Diagram";
}

function shellQuote(value) {
    return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// The runtime has no atob, so decode base64 text to bytes by hand.
function base64Bytes(text) {
    const clean = String(text || "").replace(/\s+/g, "");
    const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
    let buffer = 0;
    let bits = 0;
    let at = 0;
    for (const char of clean) {
        if (char === "=") break;
        const value = BASE64_ALPHABET.indexOf(char);
        if (value < 0) continue;
        buffer = (buffer << 6) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes[at++] = (buffer >> bits) & 0xff;
        }
    }
    return bytes.slice(0, at);
}

module.exports = plugin.defineWindow((ctx) => {
    const Dialog = ctx.GetService("Dialog");
    const Toast = ctx.GetService("Toast");
    const Workspace = ctx.GetService("Workspace");
    const Process = ctx.GetService("Process");
    const System = ctx.GetService("System");
    const Theme = ctx.GetService("Theme");

    function errorText(error) {
        if (error && error.message) return String(error.message);
        return String(error || "Request failed");
    }

    function outputTail(value) {
        const text = String(value || "").trim();
        return text.length > 400 ? text.slice(-400) : text;
    }

    function processFailure(out) {
        if (!out) return "The host returned no result.";
        if (out.timedOut) return "Timed out.";
        const tail = outputTail(out.stderr);
        if (out.error) return tail ? String(out.error) + ": " + tail : String(out.error);
        const code = typeof out.code === "number" ? "exit code " + out.code : "no exit code";
        return tail ? code + ": " + tail : code + ".";
    }

    function exitFailure(exit) {
        if (!exit) return "wl-copy exited without a result.";
        if (exit.timedOut) return "wl-copy timed out.";
        if (exit.error) return String(exit.error);
        if (exit.killed) return "wl-copy was stopped.";
        return "wl-copy exited with code " + exit.code + ".";
    }

    function isDark() {
        try {
            return Theme.IsDark() !== false;
        } catch (error) {
            return true;
        }
    }

    // Height of a PNG in device pixels, from its IHDR chunk (bytes 20-23, big
    // endian), read with od so it needs no workspace access.
    async function pngHeight(pngPath) {
        const read = await Process.RunAsync({
            program: "sh",
            args: ["-c", "od -An -tu1 -j16 -N8 " + shellQuote(pngPath)],
            timeout: 10,
        });
        if (!read || !read.ok) return null;
        const bytes = String(read.stdout || "").trim().split(/\s+/).map(Number);
        if (bytes.length < 8 || bytes.some((n) => !Number.isInteger(n))) return null;
        return ((bytes[4] * 256 + bytes[5]) * 256 + bytes[6]) * 256 + bytes[7];
    }

    // Renders the snap PNG, growing the canvas while the cropped picture still
    // reaches the canvas bottom: the crop trims empty space, so a complete
    // diagram ends well short of the canvas height.
    async function renderSnap(snap, pngPath, env) {
        let height = SNAP_HEIGHT;
        for (;;) {
            const rendered = await Process.RunAsync({
                program: snap,
                args: ["--snap", pngPath, "--crop", "diagram", "--size", SNAP_WIDTH + "x" + height, "--scale", String(SNAP_SCALE)],
                env: env,
                timeout: 60,
            });
            if (!rendered || !rendered.ok || height >= SNAP_MAX_HEIGHT) return rendered;
            const drawn = await pngHeight(pngPath);
            if (drawn == null || drawn < (height - 64) * SNAP_SCALE) return rendered;
            height = Math.min(height * 2, SNAP_MAX_HEIGHT);
        }
    }

    // Renders one mermaid source verbatim (the engine adapts authored fills itself)
    // to a PNG in the downloads folder. Returns the PNG path, or null after
    // showing why the render failed.
    async function renderDiagramPng(source) {
        const stamp = Date.now().toString(36) + "-" + Math.floor(Math.random() * 1000000).toString(36);
        const base = "rune-diagram-" + stamp;
        const savedSource = await Workspace.SaveDownloadAsync(base + ".mmd", source);
        if (!savedSource || savedSource.error || !savedSource.path) {
            Toast.Error("Couldn't render diagram", (savedSource && savedSource.error) || "Saving the diagram source failed.");
            return null;
        }
        const snap = snapPathFor(savedSource.path);
        if (!snap) {
            Toast.Error("Couldn't render diagram", "Couldn't locate the mermaid-snap binary (expected under the home folder next to Downloads). Rebuild it per README.md in this plugin folder.");
            return null;
        }
        const pngPath = /\.mmd$/i.test(savedSource.path) ? savedSource.path.replace(/\.mmd$/i, ".png") : savedSource.path + ".png";
        const env = { MERMAID: savedSource.path };
        if (!isDark()) env.MERMAID_LIGHT = "1";
        const rendered = await renderSnap(snap, pngPath, env);
        if (!rendered || !rendered.ok) {
            let detail = processFailure(rendered);
            if (rendered && rendered.error) detail += " Renderer: " + snap + " (rebuild it per README.md in this plugin folder).";
            Toast.Error("Couldn't render diagram", detail);
            return null;
        }
        return pngPath;
    }

    // Puts the rendered PNG on the Wayland clipboard. wl-copy runs detached so
    // the process serving the selection (its forked child) survives the plugin
    // half going away; a plain run would also wait on pipes the forked child
    // inherits. The exit code says whether the copy started.
    async function copyDiagramPng(source) {
        const pngPath = await renderDiagramPng(source);
        if (!pngPath) return;
        let exited = null;
        const wlCopy = Process.Spawn({
            program: "sh",
            args: ["-c", TOOL_PATH_PREFIX + "exec wl-copy -t image/png < " + shellQuote(pngPath)],
            detached: true,
        });
        wlCopy.Exited.Connect((exit) => {
            exited = exit;
        });
        const waited = await wlCopy.WaitAsync();
        const exit = waited || exited;
        if (!exit || exit.code !== 0) {
            Toast.Error("Couldn't copy diagram", exitFailure(exit));
            return;
        }
        Toast.Success("Diagram copied as PNG");
    }

    // Saves the rendered PNG through the native Save-As dialog. The PNG lives
    // in Downloads, outside the workspace ReadBytesAsync is confined to, so its
    // bytes come back base64-encoded through the shell.
    async function saveDiagramPng(source) {
        const pngPath = await renderDiagramPng(source);
        if (!pngPath) return;
        const read = await Process.RunAsync({
            program: "base64",
            args: ["-w0", pngPath],
            timeout: 30,
        });
        if (!read || !read.ok) {
            Toast.Error("Couldn't save diagram", processFailure(read));
            return;
        }
        // False means cancelled or failed; the dialog does not say which, so
        // a cancel stays silent.
        const saved = await Workspace.SaveFileAsAsync(pngPath.split("/").pop(), base64Bytes(read.stdout));
        if (saved) Toast.Success("Diagram saved as PNG");
    }

    // The mermaid fence to act on, asking which one when the message holds
    // several. Null when there is none or the picker is dismissed.
    async function pickDiagram(text, title, body) {
        const diagrams = mermaidFences(text);
        if (diagrams.length === 0) return null;
        if (diagrams.length === 1) return diagrams[0];
        const picked = await Dialog.SelectAsync({
            title: title,
            body: body,
            options: diagrams.map((diagram, index) => ({ value: String(index), label: diagramLabel(diagram, index) })),
        });
        if (picked == null) return null;
        return diagrams[Number(picked)] || null;
    }

    async function copyDiagramFromText(text) {
        const source = await pickDiagram(text, "Copy diagram as PNG", "This message has more than one diagram. Pick the one to copy.");
        if (source) await copyDiagramPng(source);
    }

    async function copyDiagramCodeFromText(text) {
        const source = await pickDiagram(text, "Copy diagram code", "This message has more than one diagram. Pick the one to copy.");
        if (!source) return;
        if (!System) {
            Toast.Error("Couldn't copy diagram code", "The host has no clipboard service.");
            return;
        }
        System.CopyText(source);
        Toast.Success("Diagram code copied");
    }

    async function saveDiagramFromText(text) {
        const source = await pickDiagram(text, "Save diagram as PNG", "This message has more than one diagram. Pick the one to save.");
        if (source) await saveDiagramPng(source);
    }

    ctx.AddMenuItem({
        menu: "session.message",
        id: "copy-diagram-png",
        title: "Copy diagram as PNG",
        icon: "outline-copy",
        order: 100,
        when: (target, context) => mermaidFences(context && context.text).length > 0,
        run: (target, context) => {
            const text = context && context.text;
            if (!text) return;
            task.spawn(async () => {
                try {
                    await copyDiagramFromText(text);
                } catch (error) {
                    Toast.Error("Couldn't copy diagram", errorText(error));
                }
            });
        },
    });

    ctx.AddMenuItem({
        menu: "session.message",
        id: "copy-diagram-code",
        title: "Copy diagram code",
        icon: "outline-code-brackets",
        order: 101,
        when: (target, context) => mermaidFences(context && context.text).length > 0,
        run: (target, context) => {
            const text = context && context.text;
            if (!text) return;
            task.spawn(async () => {
                try {
                    await copyDiagramCodeFromText(text);
                } catch (error) {
                    Toast.Error("Couldn't copy diagram code", errorText(error));
                }
            });
        },
    });

    ctx.AddMenuItem({
        menu: "session.message",
        id: "save-diagram-png",
        title: "Save diagram as PNG",
        icon: "outline-photo",
        order: 102,
        when: (target, context) => mermaidFences(context && context.text).length > 0,
        run: (target, context) => {
            const text = context && context.text;
            if (!text) return;
            task.spawn(async () => {
                try {
                    await saveDiagramFromText(text);
                } catch (error) {
                    Toast.Error("Couldn't save diagram", errorText(error));
                }
            });
        },
    });
});