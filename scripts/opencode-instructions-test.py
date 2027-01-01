#!/usr/bin/env python3
"""Tests for opencode-instructions: JSONC configs and the textual edits."""

import importlib.machinery
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("opencode-instructions.py")
loader = importlib.machinery.SourceFileLoader("opencode_instructions", str(SCRIPT))
oi = importlib.util.module_from_spec(importlib.util.spec_from_loader("opencode_instructions", loader))
loader.exec_module(oi)

ENTRY = "instructions/*.md"

CONFIG = """{
  // what the session loads
  "instructions": [
    "instructions/*.md", // every rule file
  ],
  /* models stay hand-formatted */
  "experimental": {
    "todo": true,
  },
}
"""


class EndOfTurnFooterTest(unittest.TestCase):
    def test_global_instruction_ends_replies_with_the_three_field_footer(self):
        instruction = (Path(__file__).parent.parent / "instructions/global-instruction.md").read_text()
        end_of_turn = instruction.split("### End of turn (EOT)", 1)[1]
        footer = end_of_turn.split("```", 2)[1]
        self.assertEqual(
            footer.strip(),
            "---\n\n"
            "**in progress**: <the agent's tasks in progress; omit if none>\n\n"
            "**needs you**: <the user's tasks; omit if none>\n\n"
            "**next**: <the agent's next tasks; none if none>",
        )


class DiagramRuleTest(unittest.TestCase):
    def test_global_instruction_requires_the_opencode_diagram_renderer(self):
        instruction = (Path(__file__).parent.parent / "instructions/global-instruction.md").read_text()
        diagrams = instruction.split("## Diagrams", 1)[1].split("\n## ", 1)[0]
        self.assertIn("opencode-diagram.sh", diagrams)
        self.assertIn("Do not call `mmdc`", diagrams)


class JsoncTest(unittest.TestCase):
    def test_loads_jsonc_with_comments_and_trailing_commas(self):
        data = oi.loads_jsonc(CONFIG)
        self.assertEqual(data["instructions"], [ENTRY])
        self.assertEqual(data["experimental"], {"todo": True})

    def test_comments_inside_strings_are_kept(self):
        data = oi.loads_jsonc('{"url": "http://x/*y*/", "list": [1,]}')
        self.assertEqual(data["url"], "http://x/*y*/")
        self.assertEqual(data["list"], [1])

    def test_ensure_keeps_comments_and_avoids_a_double_comma(self):
        text = CONFIG.replace('"instructions/*.md"', '"other/*.md"')
        updated = oi.ensure(text, ENTRY)
        self.assertIn("// every rule file", updated)
        self.assertIn("// what the session loads", updated)
        self.assertNotIn(",,", updated)
        self.assertEqual(oi.loads_jsonc(updated)["instructions"], ["other/*.md", ENTRY])

    def test_ensure_is_idempotent(self):
        once = oi.ensure(CONFIG, ENTRY)
        self.assertEqual(oi.ensure(once, ENTRY), once)

    def test_ensure_adds_a_missing_key(self):
        text = '{\n  // keep me\n  "experimental": {"todo": true},\n}\n'
        updated = oi.ensure(text, ENTRY)
        self.assertIn("// keep me", updated)
        self.assertEqual(oi.loads_jsonc(updated)["instructions"], [ENTRY])

    def test_ensure_ignores_a_brace_in_the_leading_comment(self):
        text = '{\n  // schema: { "type": "object" }\n  "experimental": {"todo": true},\n}\n'
        updated = oi.ensure(text, ENTRY)
        self.assertEqual(oi.loads_jsonc(updated)["experimental"], {"todo": True})
        self.assertEqual(oi.loads_jsonc(updated)["instructions"], [ENTRY])

    def test_ensure_of_an_empty_object_with_a_comment_has_no_trailing_comma(self):
        text = '{\n  // nothing yet\n}\n'
        updated = oi.ensure(text, ENTRY)
        self.assertEqual(oi.loads_jsonc(updated), {"instructions": [ENTRY]})

    def test_remove_from_jsonc(self):
        text = CONFIG.replace('"instructions/*.md"', '"keep/*.md", "instructions/*.md"')
        updated = oi.remove(text, ENTRY)
        self.assertEqual(oi.loads_jsonc(updated)["instructions"], ["keep/*.md"])

    def test_remove_keeps_comments_in_the_array(self):
        text = '{\n  "instructions": [\n    "keep/*.md", // keep this one\n    "instructions/*.md",\n  ],\n}\n'
        updated = oi.remove(text, ENTRY)
        self.assertIn("// keep this one", updated)
        self.assertEqual(oi.loads_jsonc(updated)["instructions"], ["keep/*.md"])

    def test_remove_the_last_element_keeps_the_comment_before_it(self):
        text = '{\n  "instructions": [\n    "keep/*.md",\n    // shipped rules\n    "instructions/*.md"\n  ],\n}\n'
        updated = oi.remove(text, ENTRY)
        self.assertIn("// shipped rules", updated)
        self.assertEqual(oi.loads_jsonc(updated)["instructions"], ["keep/*.md"])

    def test_remove_duplicate_entries(self):
        for text in (
            '{"instructions":["x","e","e"]}',
            '{"instructions":["e","e","x"]}',
            '{\n  "instructions": [\n    "x", // keep\n    "e",\n    "e"\n  ],\n}\n',
        ):
            updated = oi.remove(text, "e")
            self.assertEqual(oi.loads_jsonc(updated)["instructions"], ["x"], text)
            self.assertIn("instructions", updated)

    def test_a_block_comment_does_not_merge_tokens(self):
        with self.assertRaises(json.JSONDecodeError):
            oi.loads_jsonc("[1/*c*/2]")

    def test_a_lone_comma_is_not_treated_as_trailing(self):
        for text in ("{,}", "[,]", '{"a": ,}'):
            with self.assertRaises(json.JSONDecodeError, msg=text):
                oi.loads_jsonc(text)

    def test_remove_the_only_key_drops_its_comma(self):
        text = '{\n  "instructions": ["instructions/*.md"],\n  "experimental": {"todo": true},\n}\n'
        updated = oi.remove(text, ENTRY)
        self.assertNotIn("instructions", updated)
        self.assertEqual(oi.loads_jsonc(updated), {"experimental": {"todo": True}})

    def test_commented_brackets_do_not_confuse_the_scanner(self):
        text = '{\n  // "instructions": [\n  "instructions": ["a/*.md"],\n}\n'
        span = oi.top_level_array(text, "instructions")
        self.assertIsNotNone(span)
        self.assertEqual(text[span[1] : span[2] + 1], '["a/*.md"]')

    def test_invalid_jsonc_is_rejected(self):
        with self.assertRaises(json.JSONDecodeError):
            oi.loads_jsonc('{"a": }')


class CliTest(unittest.TestCase):
    def run_cli(self, *args):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args], capture_output=True, text=True
        )

    def write(self, text):
        handle = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        handle.write(text)
        handle.close()
        self.addCleanup(Path(handle.name).unlink)
        return handle.name

    def test_check_accepts_jsonc(self):
        path = self.write(CONFIG)
        self.assertEqual(self.run_cli("check", path, ENTRY).returncode, 0)

    def test_check_reports_absent(self):
        path = self.write(CONFIG)
        self.assertEqual(self.run_cli("check", path, "missing/*.md").returncode, 1)

    def test_ensure_writes_valid_jsonc(self):
        path = self.write(CONFIG.replace('"instructions/*.md"', '"other/*.md"'))
        result = self.run_cli("ensure", path, ENTRY)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(oi.loads_jsonc(Path(path).read_text())["instructions"][-1], ENTRY)

    def test_invalid_config_exits_2(self):
        path = self.write('{"a": }')
        result = self.run_cli("check", path, ENTRY)
        self.assertEqual(result.returncode, 2)
        self.assertIn("invalid JSON", result.stderr)


if __name__ == "__main__":
    unittest.main()
