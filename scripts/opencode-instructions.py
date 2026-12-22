#!/usr/bin/env python3
"""Keep an OpenCode config loading every instruction file in a directory.

Usage:
    opencode-instructions.py check|ensure|remove <config.json> <glob>

`ensure` adds the glob to the top-level `instructions` array, `check` reports
whether it is there, and `remove` takes it out. Edits are textual: the config
is hand-formatted, and json.dump would reflow every model entry. The config may
be JSONC (comments and trailing commas, as OpenCode accepts), so it is read and
re-checked with loads_jsonc. The result is parsed again before it is written,
so a broken edit never lands.

Exit codes: 0 ok or present, 1 absent (check only), 2 error.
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


def skip_trivia(text: str, i: int) -> int:
    """Return the index of the next character that is not space or a comment."""
    while i < len(text):
        if text[i] in " \t\r\n":
            i += 1
        elif text.startswith("//", i):
            newline = text.find("\n", i)
            i = len(text) if newline < 0 else newline
        elif text.startswith("/*", i):
            close = text.find("*/", i + 2)
            if close < 0:
                raise ValueError("unterminated comment")
            i = close + 2
        else:
            break
    return i


def array_end(text: str, start: int) -> int:
    """Return the index of the ] that closes the array at start."""
    depth = 0
    i = start
    while i < len(text):
        i = skip_trivia(text, i)
        if i >= len(text):
            break
        c = text[i]
        if c == '"':
            i = skip_string(text, i)
            continue
        if c == "[":
            depth += 1
        elif c == "]":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise ValueError("unterminated array")


def array_elements(text: str, start: int, end: int):
    """Return (first, last, comma) for each element inside the array at start..end.

    `first`..`last` bounds the value; `comma` is the index of the comma that
    follows it, or None for a last element without one.
    """
    elements = []
    i = start + 1
    while i < end:
        i = skip_trivia(text, i)
        if i >= end:
            break
        first = value_end = i
        depth = 0
        while i < end:
            i = skip_trivia(text, i)
            if i >= end:
                break
            c = text[i]
            if c == "," and depth == 0:
                break
            if c == '"':
                i = skip_string(text, i)
            elif c in "[{":
                depth += 1
                i += 1
            elif c in "]}":
                if depth == 0:
                    break
                depth -= 1
                i += 1
            else:
                i += 1
            value_end = i
        comma = i if i < end and text[i] == "," else None
        elements.append((first, value_end, comma))
        if comma is None:
            break
        i = comma + 1
    return elements


def last_significant(text: str) -> str:
    """Return the last non-space, non-comment character of text, or ''."""
    last = ""
    i = 0
    while i < len(text):
        c = text[i]
        if c == '"':
            i = skip_string(text, i)
            last = '"'
            continue
        j = skip_trivia(text, i)
        if j == i:
            last = c
            i += 1
        else:
            i = j
    return last


def strip_jsonc(text: str) -> str:
    """Drop comments and trailing commas, leaving string contents alone."""
    out = []
    i = 0
    while i < len(text):
        c = text[i]
        if c == '"':
            end = skip_string(text, i)
            out.append(text[i:end])
            i = end
            continue
        if text.startswith("//", i):
            newline = text.find("\n", i)
            i = len(text) if newline < 0 else newline
            continue
        if text.startswith("/*", i):
            close = text.find("*/", i + 2)
            if close < 0:
                raise ValueError("unterminated comment")
            # A space keeps the tokens on either side apart ([1/*c*/2] is not
            # [12]); newlines keep line structure for error messages.
            out.append(" " + "\n" * text.count("\n", i, close + 2))
            i = close + 2
            continue
        if c in "}]":
            k = len(out) - 1
            while k >= 0 and out[k] in " \t\r\n":
                k -= 1
            if k >= 0 and out[k] == ",":
                # Only a trailing comma after a member. The sole comma of a
                # malformed container ({,}, [,]) is kept so parsing still fails.
                m = k - 1
                while m >= 0 and out[m] in " \t\r\n":
                    m -= 1
                if m < 0 or out[m] not in "{[,:":
                    del out[k]
        out.append(c)
        i += 1
    return "".join(out)


def loads_jsonc(text: str):
    """json.loads for a JSONC document: comments and trailing commas allowed."""
    return json.loads(strip_jsonc(text))


def top_level_array(text: str, key: str):
    """Return (key_start, array_start, array_end) for a top-level key, or None."""
    depth = 0
    i = 0
    while i < len(text):
        i = skip_trivia(text, i)
        if i >= len(text):
            break
        c = text[i]
        if c == '"':
            start = i
            end = skip_string(text, i)
            if depth == 1:
                j = skip_trivia(text, end)
                if j < len(text) and text[j] == ":":
                    try:
                        name = json.loads(text[start:end])
                    except json.JSONDecodeError:
                        name = None
                    if name == key:
                        value = skip_trivia(text, j + 1)
                        if value < len(text) and text[value] == "[":
                            return start, value, array_end(text, value)
                        return None
            i = end
            continue
        if c in "{[":
            depth += 1
        elif c in "}]":
            depth -= 1
        i += 1
    return None


def ensure(text: str, entry: str) -> str:
    span = top_level_array(text, "instructions")
    data = loads_jsonc(text)
    current = data.get("instructions")
    if current is not None and not isinstance(current, list):
        raise ValueError('"instructions" is not an array')

    if span is None:
        # No key yet: put it first, after the opening brace. An empty object
        # must not get a trailing comma.
        open_at = skip_trivia(text, 0)
        if open_at >= len(text) or text[open_at] != "{":
            raise ValueError("config is not a JSON object")
        j = skip_trivia(text, open_at + 1)
        comma = "" if j < len(text) and text[j] == "}" else ","
        insert = '\n  "instructions": [%s]%s' % (json.dumps(entry), comma)
        return text[: open_at + 1] + insert + text[open_at + 1 :]

    if entry in (current or []):
        return text
    _, start, end = span
    inside = text[start + 1 : end]
    # A trailing comma (JSONC) already separates the new entry; comments may
    # follow it, so look at the last significant character, not the raw tail.
    last = last_significant(inside)
    insert = (json.dumps(entry) if last in ("", ",") else ", " + json.dumps(entry))
    return text[:end] + insert + text[end:]


def remove(text: str, entry: str) -> str:
    span = top_level_array(text, "instructions")
    data = loads_jsonc(text)
    current = data.get("instructions")
    if not isinstance(current, list) or span is None:
        return text

    key_start, start, end = span
    elements = array_elements(text, start, end)
    matches = [
        index
        for index, (first, last, _) in enumerate(elements)
        if json.loads(strip_jsonc(text[first:last])) == entry
    ]
    if not matches:
        return text

    if len(matches) < len(elements):
        # Cut only the matching element's text (and one comma), so comments
        # elsewhere in the array survive. Re-read the array after every cut so
        # no stored span goes stale, which matters for duplicate entries.
        while True:
            span = top_level_array(text, "instructions")
            if span is None:
                return text
            _, start, end = span
            elements = array_elements(text, start, end)
            for index, (first, last, comma) in enumerate(elements):
                if json.loads(strip_jsonc(text[first:last])) != entry:
                    continue
                cut_first, cut_last = (first, comma + 1) if comma is not None else (first, last)
                line_start = text.rfind("\n", 0, cut_first) + 1
                line_end = text.find("\n", cut_last)
                if line_end < 0:
                    line_end = len(text)
                if (
                    line_start <= cut_first
                    and not text[line_start:cut_first].strip()
                    and not text[cut_last:line_end].strip()
                ):
                    cut_first, cut_last = line_start, min(line_end + 1, len(text))
                text = text[:cut_first] + text[cut_last:]
                if comma is None and index > 0:
                    # The element had no comma of its own: drop the one before it.
                    before = elements[index - 1][2]
                    text = text[:before] + text[before + 1 :]
                break
            else:
                return text

    # Drop the whole key. Take its line with it, plus the following comma and
    # newline, or the preceding comma when it was the last member.
    line_start = text.rfind("\n", 0, key_start) + 1
    if text[line_start:key_start].strip():
        line_start = key_start
    after = end + 1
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


def write_atomic(path: str, text: str) -> None:
    mode = stat.S_IMODE(os.stat(path).st_mode)
    directory = os.path.dirname(path) or "."
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".opencode-instructions-", text=True)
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
    if len(argv) != 4 or argv[1] not in ("check", "ensure", "remove"):
        print("usage: opencode-instructions.py check|ensure|remove <config.json> <glob>", file=sys.stderr)
        return 2
    action, path, entry = argv[1], argv[2], argv[3]

    try:
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
        data = loads_jsonc(text)
    except FileNotFoundError:
        print(f"missing config: {path}", file=sys.stderr)
        return 2
    except (json.JSONDecodeError, ValueError) as error:
        print(f"{path}: invalid JSON: {error}", file=sys.stderr)
        return 2

    if action == "check":
        current = data.get("instructions")
        return 0 if isinstance(current, list) and entry in current else 1

    try:
        updated = ensure(text, entry) if action == "ensure" else remove(text, entry)
    except ValueError as error:
        print(f"{path}: {error}", file=sys.stderr)
        return 2

    if updated != text:
        try:
            loads_jsonc(updated)
        except (json.JSONDecodeError, ValueError) as error:
            print(f"{path}: refusing to write invalid JSON: {error}", file=sys.stderr)
            return 2
        write_atomic(path, updated)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
