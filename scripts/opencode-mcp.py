#!/usr/bin/env python3
"""Keep the papercuts MCP server registered and the hindsight one gone.

Usage:
    opencode-mcp.py check|ensure|remove <config.json>

`check` verifies a `papercuts` server entry exists under `mcp.servers` and
no `hindsight` entry remains. `ensure` removes the hindsight entry.
`remove` takes out both entries (uninstall). Edits are textual and
comment-aware: the config is hand-formatted JSONC, and a json.dump
round-trip would reflow it and drop the comments. The result is parsed
again before it is written, so a broken edit never lands.

The papercuts entry itself is machine-private — local stdio
(`["papercuts", "mcp"]`) or a remote server, written by hand into the live
config (see the papercuts repo's docs/mcp.md for the shape). This helper
never writes it; it only removes hindsight and verifies papercuts.

Exit codes: 0 ok or present, 1 absent or dirty (check only), 2 error.
"""

import json
import os
import stat
import sys
import tempfile


def skip_string(text: str, start: int) -> int:
    """Return the index just past the closing quote of the string at start."""
    i = start + 1
    while i < len(text):
        if text[i] == "\\":
            i += 2
            continue
        if text[i] == '"':
            return i + 1
        i += 1
    raise ValueError("unterminated string")


def skip_comment(text: str, start: int) -> int:
    """Return the index just past the comment at start (text[start] is '/')."""
    if text.startswith("//", start):
        end = text.find("\n", start)
        return len(text) if end == -1 else end
    if text.startswith("/*", start):
        end = text.find("*/", start + 2)
        if end == -1:
            raise ValueError("unterminated comment")
        return end + 2
    return start + 1


def strip_comments(text: str) -> str:
    """Blank out comments (string-aware) so strict json can parse the text."""
    out = []
    i = 0
    while i < len(text):
        c = text[i]
        if c == '"':
            j = skip_string(text, i)
            out.append(text[i:j])
            i = j
            continue
        if c == "/" and i + 1 < len(text) and text[i + 1] in "/*":
            j = skip_comment(text, i)
            out.append("".join("\n" if ch == "\n" else " " for ch in text[i:j]))
            i = j
            continue
        out.append(c)
        i += 1
    return "".join(out)


def skip_trivia(text: str, i: int) -> int:
    while i < len(text):
        if text[i] in " \t\r\n":
            i += 1
            continue
        if text[i] == "/" and i + 1 < len(text) and text[i + 1] in "/*":
            i = skip_comment(text, i)
            continue
        break
    return i


def matching_brace(text: str, start: int) -> int:
    """Return the index of the } that closes the { at start."""
    depth = 0
    i = start
    while i < len(text):
        c = text[i]
        if c == '"':
            i = skip_string(text, i)
            continue
        if c == "/" and i + 1 < len(text) and text[i + 1] in "/*":
            i = skip_comment(text, i)
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise ValueError("unterminated object")


def server_span(text: str, name: str):
    """Return (key_start, brace_start, brace_end) for mcp.servers.<name>."""
    stack = []  # (kind, key) per open container; kind is "{" or "["
    pending_key = None
    i = 0
    while i < len(text):
        c = text[i]
        if c == '"':
            j = skip_string(text, i)
            k = skip_trivia(text, j)
            if k < len(text) and text[k] == ":":
                try:
                    key = json.loads(text[i:j])
                except json.JSONDecodeError:
                    key = None
                path = [k2 for kind, k2 in stack if kind == "{"]
                if path in ([None, "mcp"], [None, "mcp", "servers"]) and key == name:
                    m = skip_trivia(text, k + 1)
                    if m < len(text) and text[m] == "{":
                        return i, m, matching_brace(text, m)
                    return None
                pending_key = key
            i = j
            continue
        if c == "/" and i + 1 < len(text) and text[i + 1] in "/*":
            i = skip_comment(text, i)
            continue
        if c == "{":
            stack.append(("{", pending_key))
            pending_key = None
        elif c == "[":
            stack.append(("[", None))
            pending_key = None
        elif c in "}]":
            if stack:
                stack.pop()
            pending_key = None
        i += 1
    return None


def remove_server(text: str, name: str) -> str:
    span = server_span(text, name)
    if span is None:
        return text
    key_start, _, brace_end = span
    line_start = text.rfind("\n", 0, key_start) + 1
    if text[line_start:key_start].strip():
        line_start = key_start
    after = brace_end + 1
    j = after
    while j < len(text) and text[j] in " \t":
        j += 1
    if j < len(text) and text[j] == ",":
        j += 1
        while j < len(text) and text[j] in " \t":
            j += 1
        if j < len(text) and text[j] == "\n":
            j += 1
    else:
        k = line_start - 1
        while k >= 0 and text[k] in " \t\r\n":
            k -= 1
        if k >= 0 and text[k] == ",":
            line_start = k
    return text[:line_start] + text[j:]


def strip_trailing_commas(text: str) -> str:
    """Drop commas directly before } or ] (legal in JSONC, not in JSON)."""
    out = []
    i = 0
    while i < len(text):
        c = text[i]
        if c == '"':
            j = skip_string(text, i)
            out.append(text[i:j])
            i = j
            continue
        if c == ",":
            j = i + 1
            while j < len(text) and text[j] in " \t\r\n":
                j += 1
            if j < len(text) and text[j] in "}]":
                i += 1
                continue
        out.append(c)
        i += 1
    return "".join(out)


def parse(text: str) -> dict:
    return json.loads(strip_trailing_commas(strip_comments(text)))


def servers_of(text: str):
    """All MCP servers by name. Entries may sit at mcp.<name> or nested
    under mcp.servers.<name>; OpenCode v2 accepts both, so check treats
    the two levels as one namespace."""
    data = parse(text)
    mcp = data.get("mcp") if isinstance(data, dict) else None
    if not isinstance(mcp, dict):
        return None
    merged = {k: v for k, v in mcp.items() if k != "servers" and isinstance(v, dict)}
    nested = mcp.get("servers")
    if isinstance(nested, dict):
        merged.update(nested)
    elif "servers" in mcp:
        return None
    return merged


def write_atomic(path: str, text: str) -> None:
    mode = stat.S_IMODE(os.stat(path).st_mode)
    directory = os.path.dirname(path) or "."
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".opencode-mcp-", text=True)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def main(argv) -> int:
    if len(argv) != 3 or argv[1] not in ("check", "ensure", "remove"):
        print("usage: opencode-mcp.py check|ensure|remove <config.json>", file=sys.stderr)
        return 2
    action, path = argv[1], argv[2]

    try:
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
        servers = servers_of(text)
    except FileNotFoundError:
        print(f"missing config: {path}", file=sys.stderr)
        return 2
    except (json.JSONDecodeError, ValueError) as error:
        print(f"{path}: invalid JSONC: {error}", file=sys.stderr)
        return 2

    if action == "check":
        problems = []
        if servers is None:
            problems.append("no mcp.servers object")
        else:
            if "hindsight" in servers:
                problems.append("hindsight MCP entry still present")
            if "papercuts" not in servers:
                problems.append("no papercuts MCP entry registered")
        for problem in problems:
            print(f"{path}: {problem}", file=sys.stderr)
        return 1 if problems else 0

    try:
        updated = remove_server(text, "hindsight")
        if action == "remove":
            updated = remove_server(updated, "papercuts")
    except ValueError as error:
        print(f"{path}: {error}", file=sys.stderr)
        return 2

    if updated != text:
        try:
            servers_of(updated)
        except (json.JSONDecodeError, ValueError) as error:
            print(f"{path}: refusing to write invalid JSONC: {error}", file=sys.stderr)
            return 2
        write_atomic(path, updated)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))