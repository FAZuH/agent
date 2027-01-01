#!/usr/bin/env python3
"""Tests for the github-bot-review compatibility alias: flags, payloads, and exits."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("github-bot-review")
HEAD = "a" * 40
TOKEN = "tok-gbr-sentinel"

FAKE_GH = r'''#!{python}
import json, os, sys
from pathlib import Path

root = Path(os.environ["FAKE_GH_ROOT"])
args = sys.argv[1:]
entry = {"args": args, "token": os.environ.get("GH_TOKEN", "")}
with (root / "log").open("a") as log:
    log.write(json.dumps(entry) + "\n")

def config(name):
    path = root / name
    return json.loads(path.read_text()) if path.exists() else {}

if args[:2] == ["api", "user"]:
    print("FAZuH")
    sys.exit(0)
if args[:2] == ["api", "--method"] and "POST" in args and any(arg.endswith("/reviews") for arg in args):
    cfg = config("behavior.json")
    if cfg.get("fail"):
        print(cfg.get("stderr", "gh: failed"), file=sys.stderr)
        sys.exit(cfg.get("exit", 1))
    payload = json.loads(sys.stdin.read() or "{}")
    (root / "payload.json").write_text(json.dumps(payload))
    state_map = {"COMMENT": "COMMENTED", "APPROVE": "APPROVED", "REQUEST_CHANGES": "CHANGES_REQUESTED"}
    author = cfg.get("author", "zubot-jr[bot]")
    user_type = "Bot" if author.endswith("[bot]") else "User"
    event = payload.get("event", "COMMENT")
    result = {
        "id": cfg.get("id", 101),
        "state": cfg.get("state", state_map.get(event, "COMMENTED")),
        "html_url": cfg.get("url", "https://github.com/o/r/pull/7#pullrequestreview-101"),
        "user": {"login": author, "type": user_type},
    }
    if "commit_id" in payload:
        result["commit_id"] = payload["commit_id"]
    print(json.dumps(result))
    sys.exit(0)
print("unexpected gh call: " + " ".join(args), file=sys.stderr)
sys.exit(70)
'''

FAKE_HELPER = '''#!{python}
print({token})
'''


class ReviewAlias(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="github-bot-review-test-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        fake = self.bin / "gh"
        fake.write_text(FAKE_GH.replace("{python}", sys.executable))
        fake.chmod(0o755)
        self.helper = self.bin / "zubot-token"
        self.helper.write_text(FAKE_HELPER.replace("{python}", sys.executable).replace("{token}", repr(TOKEN)))
        self.helper.chmod(0o755)
        self.response_url = "https://github.com/o/r/pull/7#pullrequestreview-101"

    def set_behavior(self, **behavior):
        (self.root / "behavior.json").write_text(json.dumps(behavior))

    def env(self, helper_path=None, extra=None):
        env = {
            key: value
            for key, value in os.environ.items()
            if key not in ("GH_TOKEN", "GITHUB_TOKEN", "ZUBOT_TOKEN_HELPER")
        }
        env["PATH"] = f"{self.bin}:{env.get('PATH', '')}"
        env["FAKE_GH_ROOT"] = str(self.root)
        env["ZUBOT_TOKEN_HELPER"] = str(helper_path if helper_path is not None else self.helper)
        if extra:
            env.update(extra)
        return env

    def run_alias(self, *args, input=None, helper_path=None, extra_env=None):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            input=input,
            capture_output=True,
            text=True,
            env=self.env(helper_path, extra_env),
            check=False,
            timeout=20,
        )

    def calls(self):
        path = self.root / "log"
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text().splitlines()]

    def payload(self):
        return json.loads((self.root / "payload.json").read_text())

    def clear_log(self):
        (self.root / "log").unlink(missing_ok=True)
        (self.root / "payload.json").unlink(missing_ok=True)

    def test_help_and_usage_errors(self):
        for flag in ("-h", "--help"):
            done = self.run_alias(flag)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(done.stdout.startswith("Usage: github-bot-review"), done.stdout)
        self.assertEqual(self.calls(), [])

        empty = self.root / "empty.txt"
        empty.write_text("")
        bad_cases = [
            [],
            ["o/r"],
            ["o/r", "abc"],
            ["o/r", "7", "--event", "BOGUS", "--body", "x"],
            ["o/r", "7"],
            ["o/r", "7", "--body", ""],
            ["o/r", "7", "--body", "x", "--body-file", str(self.root / "missing.json")],
            ["o/r", "7", "--body-file", str(empty)],
            ["o/r", "7", "--event"],
            ["o/r", "7", "--body", "x", "--unknown"],
            ["o/r", "7", "extra", "--body", "x"],
        ]
        for args in bad_cases:
            done = self.run_alias(*args)
            self.assertEqual(done.returncode, 2, (args, done.stdout, done.stderr))
        self.assertEqual(self.calls(), [])

    def test_verdict_requires_full_commit(self):
        for event in ("APPROVE", "REQUEST_CHANGES"):
            done = self.run_alias("o/r", "7", "--event", event, "--body", "verdict")
            self.assertEqual(done.returncode, 2, done.stderr)
            self.assertIn(f"github-bot-review: {event} needs --commit", done.stderr)
        done = self.run_alias("o/r", "7", "--event", "APPROVE", "--commit", "abc", "--body", "verdict")
        self.assertEqual(done.returncode, 2, done.stderr)
        self.assertIn("github-bot-review: --commit needs the full SHA", done.stderr)
        done = self.run_alias("o/r", "7", "--commit", "abc", "--body", "note")
        self.assertEqual(done.returncode, 2, done.stderr)
        self.assertIn("github-bot-review: --commit needs the full SHA", done.stderr)
        self.assertEqual(self.calls(), [])

    def test_default_comment_payload_and_output(self):
        done = self.run_alias(
            "o/r", "7", "--body", "hello",
            extra_env={"GH_TOKEN": "parent-secret", "GITHUB_TOKEN": "parent-secret-2"},
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, f"review 101 COMMENTED: {self.response_url}\n")
        self.assertEqual(done.stderr, "")
        self.assertEqual(self.payload(), {"body": "hello", "event": "COMMENT", "comments": []})
        calls = self.calls()
        self.assertEqual(len(calls), 1)
        self.assertEqual(
            calls[0]["args"],
            ["api", "--method", "POST", "repos/o/r/pulls/7/reviews", "--input", "-"],
        )
        self.assertEqual(calls[0]["token"], TOKEN)
        self.assertNotIn(TOKEN, " ".join(calls[0]["args"]))
        self.assertNotIn(TOKEN, done.stdout + done.stderr)
        self.assertNotIn("hello", done.stdout + done.stderr)

    def test_approve_and_request_changes_with_comments_and_body_file(self):
        comments_path = self.root / "comments.json"
        comments_path.write_text(json.dumps([
            {"path": "a.py", "line": 3, "body": "fix", "start_line": 2},
        ]))
        done = self.run_alias(
            "o/r", "7", "--event", "APPROVE", "--commit", HEAD,
            "--body", "ok", "--comments", str(comments_path),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, f"review 101 APPROVED: {self.response_url}\n")
        payload = self.payload()
        self.assertEqual(payload["event"], "APPROVE")
        self.assertEqual(payload["commit_id"], HEAD)
        self.assertEqual(payload["body"], "ok")
        self.assertEqual(payload["comments"], [{"path": "a.py", "line": 3, "body": "fix", "start_line": 2}])

        self.clear_log()
        body_path = self.root / "body.txt"
        body_path.write_text("please fix\n\n")
        done = self.run_alias(
            "o/r", "7", "--event", "REQUEST_CHANGES", "--commit", HEAD,
            "--body-file", str(body_path),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, f"review 101 CHANGES_REQUESTED: {self.response_url}\n")
        payload = self.payload()
        self.assertEqual(payload["event"], "REQUEST_CHANGES")
        self.assertEqual(payload["commit_id"], HEAD)
        self.assertEqual(payload["body"], "please fix")
        self.assertEqual(payload["comments"], [])

    def test_author_state_and_gh_failures(self):
        self.set_behavior(author="FAZuH")
        done = self.run_alias("o/r", "7", "--body", "hello")
        self.assertEqual(done.returncode, 5, done.stderr)
        self.assertEqual(done.stdout, "")
        self.assertIn("pr review author is FAZuH; expected zubot-jr[bot]", done.stderr)

        self.clear_log()
        self.set_behavior(state="COMMENTED")
        done = self.run_alias("o/r", "7", "--event", "APPROVE", "--commit", HEAD, "--body", "ok")
        self.assertEqual(done.returncode, 1, done.stderr)
        self.assertEqual(done.stdout, "")
        self.assertIn("review state is COMMENTED; expected APPROVED", done.stderr)

        self.clear_log()
        self.set_behavior(fail=True, stderr="gh: validation failed\n", exit=1)
        done = self.run_alias("o/r", "7", "--body", "hello")
        self.assertEqual(done.returncode, 1, done.stderr)
        self.assertEqual(done.stdout, "")
        self.assertIn("validation failed", done.stderr)

    def test_missing_helper_exits_1_without_gh_call(self):
        done = self.run_alias(
            "o/r", "7", "--body", "hello",
            helper_path=self.root / "missing-helper",
        )
        self.assertEqual(done.returncode, 1, done.stderr)
        self.assertEqual(done.stdout, "")
        self.assertIn("set ZUBOT_TOKEN_HELPER or put zubot-token on PATH", done.stderr)
        self.assertEqual(self.calls(), [])

    def test_alias_delegates_without_direct_api_code(self):
        source = SCRIPT.read_text()
        for needle in ("repos/", "--method", "POST", "zubot"):
            self.assertNotIn(needle, source)


if __name__ == "__main__":
    unittest.main()
