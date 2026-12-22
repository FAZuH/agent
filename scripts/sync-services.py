#!/usr/bin/env python3
"""Read and compare the service config that sync.sh manages.

Usage:
    sync-services.py mcp-status   <config-dir> <name> <url> <token-file>
    sync-services.py mcp-get      <config-dir> <name>
    sync-services.py board-status <plugin.json> <url> <token-file>
    sync-services.py board-get    <plugin.json>
    sync-services.py board-write  <plugin.json> <url> <token-file>

`*-status` prints "<action>\\t<detail>", where action is create, keep, differs
or blocked. `*-get` prints the current url and token file on two lines;
`mcp-get` adds a third, "yes" when the entry exists.

MCP entries are only read here: sync.sh writes them with `opencode mcp add`.
Header values are never printed, because a literal one may be a token.

Exit codes: 0 ok, 2 unreadable config.
"""

import json
import os
import re
import sys

DEFAULT_BOARD_TOKEN = "~/.config/agent-board/token"
# OpenCode reads both, and the later one wins.
CONFIG_NAMES = ("opencode.json", "opencode.jsonc")
# Entry fields `opencode mcp add` can write. It replaces the whole entry, so
# any other field is lost.
CLI_FIELDS = {"type", "url", "headers", "command", "environment"}

STRING = r'"(?:\\.|[^"\\])*"'


def load_jsonc(path: str):
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    keep_strings = lambda match: match[1] or " "
    text = re.sub(rf"({STRING})|//[^\n]*|/\*.*?\*/", keep_strings, text, flags=re.S)
    text = re.sub(rf"({STRING})|,(?=\s*[}}\]])", keep_strings, text)
    return json.loads(text)


def find_entry(config_dir: str, name: str):
    """Return (entry, is_legacy, file_name); entry is None when absent."""
    current = legacy = None
    for file_name in CONFIG_NAMES:
        path = os.path.join(config_dir, file_name)
        if not os.path.isfile(path):
            continue
        mcp = load_jsonc(path).get("mcp") or {}
        servers = mcp.get("servers") or {}
        if name in servers:
            current = (servers[name], False, file_name)
        if name in mcp:
            legacy = (mcp[name], True, file_name)
    # mcp.servers wins over the old flat mcp.<name> form.
    return current or legacy or (None, False, "")


def same_path(left: str, right: str) -> bool:
    return os.path.expanduser(left) == os.path.expanduser(right)


def authorization(entry) -> str:
    for key, value in (entry.get("headers") or {}).items():
        if key.lower() == "authorization":
            return str(value)
    return ""


def token_ref(entry) -> str:
    match = re.fullmatch(r"Bearer \{file:(.+)\}", authorization(entry))
    return match[1] if match else ""


def mcp_status(config_dir: str, name: str, url: str, token_file: str):
    entry, legacy, file_name = find_entry(config_dir, name)
    if entry is None:
        return "create", url or "local server"
    if not isinstance(entry, dict):
        entry = {}
    notes = []
    if legacy:
        notes.append("old mcp.<name> form")
    if entry.get("disabled") is True or entry.get("enabled") is False:
        notes.append("disabled")

    # Only what sync.conf names can differ.
    changed = []
    if url:
        if entry.get("type") != "remote" or str(entry.get("url", "")).rstrip("/") != url.rstrip("/"):
            changed.append("url")
        if token_file and not (token_ref(entry) and same_path(token_ref(entry), token_file)):
            changed.append("token")
    if not changed:
        return "keep", "already configured" + (f" ({', '.join(notes)})" if notes else "")

    detail = f"{' and '.join(changed)} differ" + ("s" if len(changed) == 1 else "")
    if file_name == "opencode.jsonc" and os.path.isfile(os.path.join(config_dir, "opencode.json")):
        return "blocked", f"{detail}; opencode.jsonc overrides opencode.json, edit it by hand"
    lost = lost_fields(entry, token_file)
    if lost:
        detail += f"; replacing drops {', '.join(lost)}"
    if legacy:
        detail += "; the old mcp.<name> entry stays and is ignored"
    return "differs", detail


def lost_fields(entry, token_file: str):
    """What the new remote entry will not have."""
    lost = sorted(key for key in set(entry) - CLI_FIELDS if not (key == "enabled" and entry[key] is True))
    if any(key.lower() != "authorization" for key in entry.get("headers") or {}):
        lost.append("other headers")
    if authorization(entry) and not token_file:
        lost.append("the Authorization header")
    if "environment" in entry:
        lost.append("environment")
    return lost


def mcp_get(config_dir: str, name: str):
    entry = find_entry(config_dir, name)[0]
    exists = "" if entry is None else "yes"
    if not isinstance(entry, dict) or entry.get("type") != "remote":
        return "", "", exists
    return str(entry.get("url", "")), token_ref(entry), exists


def load_board(path: str):
    """Return the plugin's settings, {} when the file is missing."""
    if not os.path.exists(path):
        return {}
    data = load_jsonc(path)
    if not isinstance(data, dict):
        raise ValueError("not a JSON object")
    return data


def moved(data, url: str) -> bool:
    old = str(data.get("url") or "")
    return bool(old) and old.rstrip("/") != url.rstrip("/")


def board_status(path: str, url: str, token_file: str):
    data = load_board(path)
    current = str(data.get("tokenFile") or "")
    changed = ["url"] if moved(data, url) else []
    # A custom tokenFile is a setting of its own, with or without a url.
    if token_file and (data.get("url") or current):
        if not same_path(token_file, current or DEFAULT_BOARD_TOKEN):
            changed.append("token file")
    if not changed:
        return ("keep", "already configured") if data.get("url") else ("create", url)
    detail = f"{' and '.join(changed)} differ" + ("s" if len(changed) == 1 else "")
    if current and not token_file and moved(data, url):
        detail += "; replacing drops tokenFile"
    return "differs", detail


def board_get(path: str):
    data = load_board(path)
    return str(data.get("url") or ""), str(data.get("tokenFile") or "")


def board_write(path: str, url: str, token_file: str) -> None:
    data = load_board(path)
    if token_file and not same_path(token_file, DEFAULT_BOARD_TOKEN):
        data["tokenFile"] = token_file
    elif token_file or moved(data, url):
        # A token file belongs to its server: never carry it to another one.
        data.pop("tokenFile", None)
    data["url"] = url
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    # Written in place, so a symlinked plugin.json stays a symlink.
    with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2)
        handle.write("\n")


def main(argv) -> int:
    commands = {
        "mcp-status": (mcp_status, 4),
        "mcp-get": (mcp_get, 2),
        "board-status": (board_status, 3),
        "board-get": (board_get, 1),
        "board-write": (board_write, 3),
    }
    if len(argv) < 2 or argv[1] not in commands or len(argv) - 2 != commands[argv[1]][1]:
        print(__doc__, file=sys.stderr)
        return 2
    function = commands[argv[1]][0]
    try:
        result = function(*argv[2:])
    except (OSError, ValueError, AttributeError, TypeError) as error:
        print(f"{argv[2]}: {error}", file=sys.stderr)
        return 2
    if argv[1].endswith("-status"):
        print("\t".join(result))
    elif argv[1].endswith("-get"):
        print("\n".join(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
