#!/usr/bin/env python3
"""Tests for pr-watch: target handling, the settled rule, the listen race, and exit codes."""

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("pr-watch")
HEAD, OLD = "a" * 40, "b" * 40
URL = "https://github.com/o/r/pull/42"
FIELDS = "number,url,state,isDraft,headRefOid,headRefName,reviewDecision,reviews"
REVIEW_EVENT = "com.github.pull_request.review.submitted.v1"
STATE_EVENT = "com.github.pull_request.state.changed.v1"
LISTEN_ARGS = [
    "event", "listen", "--resource", URL,
    "--event", f"{REVIEW_EVENT},{STATE_EVENT}",
    "--timeout", "30m",
]

FAKE_GH = r'''#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path

root = Path(os.environ["FAKE_GH_ROOT"])
args = sys.argv[1:]
with (root / "log").open("a") as log:
    log.write(json.dumps(args) + "\n")

if args[:2] == ["pr", "view"]:
    if (root / "view-fail").exists():
        print("fake gh: no pull request found", file=sys.stderr)
        sys.exit(1)
    counter = root / "view-count"
    n = int(counter.read_text()) + 1 if counter.exists() else 1
    counter.write_text(str(n))
    for name in (f"view-{n}.json", "view.json"):
        path = root / name
        if path.exists():
            sys.stdout.write(path.read_text())
            break
    else:
        print("fake gh: no view state", file=sys.stderr)
        sys.exit(1)
    sys.exit(0)

if args[:2] == ["event", "listen"]:
    (root / "listener.pid").write_text(str(os.getpid()))
    config = json.loads((root / "listen.json").read_text())
    if config.get("attach", True):
        print("Listening for events on a new subscription.", file=sys.stderr, flush=True)
    sleep = config.get("sleep", 0)
    if sleep:
        time.sleep(sleep)
    if "event" in config:
        print(json.dumps({"type": config["event"], "data": {}}), flush=True)
    if config.get("stderr"):
        print(config["stderr"], file=sys.stderr, flush=True)
    sys.exit(config.get("exit", 0))

print("fake gh: unexpected args", file=sys.stderr)
sys.exit(70)
'''


def pull(**changes):
    return {
        "number": 42,
        "url": URL,
        "state": "OPEN",
        "isDraft": False,
        "headRefOid": HEAD,
        "headRefName": "feat/x",
        "reviewDecision": "",
        "reviews": [],
        **changes,
    }


def review(state="APPROVED", commit=HEAD, login="zubot-jr", submitted="2026-12-27T09:44:39Z", rid="R1"):
    return {
        "id": rid,
        "author": {"login": login},
        "state": state,
        "commit": {"oid": commit},
        "submittedAt": submitted,
    }


class Watch(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="pr-watch-test-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        fake = self.root / "gh"
        fake.write_text(FAKE_GH)
        fake.chmod(0o755)

    def prepare(self, views, listen):
        if len(views) == 1:
            (self.root / "view.json").write_text(json.dumps(views[0]))
        else:
            for number, state in enumerate(views, 1):
                (self.root / f"view-{number}.json").write_text(json.dumps(state))
        if listen is not None:
            (self.root / "listen.json").write_text(json.dumps(listen))

    def run_watch(self, *args, views, listen=None, timeout=15, use_python=False, path=None):
        self.prepare(views, listen)
        env = os.environ.copy()
        env["FAKE_GH_ROOT"] = str(self.root)
        env["PATH"] = path if path is not None else f"{self.root}:{env['PATH']}"
        command = [sys.executable, str(SCRIPT), *args] if use_python else [str(SCRIPT), *args]
        return subprocess.run(command, env=env, capture_output=True, text=True, timeout=timeout)

    def log(self):
        path = self.root / "log"
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text().splitlines()]

    def listener_calls(self):
        return [entry for entry in self.log() if entry[:2] == ["event", "listen"]]

    def assert_listener_gone(self):
        pid = int((self.root / "listener.pid").read_text())
        for _ in range(40):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return
            time.sleep(0.05)
        self.fail(f"listener process {pid} is still running")

    def test_no_arg_uses_current_branch_pr(self):
        done = self.run_watch(views=[pull(reviews=[review()], reviewDecision="APPROVED")])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.log()[0], ["pr", "view", "--json", FIELDS])
        self.assertIn("watch=settled-before-listen", done.stdout)
        self.assertEqual(self.listener_calls(), [])

    def test_number_target_is_passed_through(self):
        done = self.run_watch("42", views=[pull(reviews=[review()])])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.log()[0], ["pr", "view", "42", "--json", FIELDS])
        self.assertEqual(self.listener_calls(), [])

    def test_url_target_is_passed_through(self):
        done = self.run_watch(URL, views=[pull(reviews=[review()])])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.log()[0], ["pr", "view", URL, "--json", FIELDS])
        self.assertEqual(self.listener_calls(), [])

    def test_settled_review_at_head_exits_before_listening(self):
        state = pull(reviews=[review()], reviewDecision="APPROVED")
        done = self.run_watch("42", views=[state])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.listener_calls(), [])
        for line in [
            "number: 42",
            f"url: {URL}",
            "state: OPEN",
            "draft: false",
            f"head: {HEAD}",
            "branch: feat/x",
            "reviewDecision: APPROVED",
            "reviews: 1",
            "review: zubot-jr APPROVED commit=aaaaaaa submitted=2026-12-27T09:44:39Z",
            "watch=settled-before-listen",
        ]:
            self.assertIn(line, done.stdout.splitlines())

    def test_merged_state_exits_before_listening(self):
        done = self.run_watch("42", views=[pull(state="MERGED", reviewDecision="APPROVED")])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.listener_calls(), [])
        self.assertIn("state: MERGED", done.stdout)
        self.assertIn("watch=settled-before-listen", done.stdout)

    def test_review_at_old_commit_keeps_waiting(self):
        old = pull(reviews=[review(state="APPROVED", commit=OLD)])
        done = self.run_watch("42", views=[old], listen={"attach": True, "exit": 8})
        self.assertEqual(done.returncode, 8, done.stderr)
        calls = self.listener_calls()
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0], LISTEN_ARGS)
        self.assertIn("watch=timeout", done.stdout)

    def test_draft_and_empty_decision_keep_waiting(self):
        draft = pull(isDraft=True, reviewDecision="")
        done = self.run_watch("42", views=[draft], listen={"attach": True, "exit": 8})
        self.assertEqual(done.returncode, 8, done.stderr)
        self.assertEqual(len(self.listener_calls()), 1)
        self.assertIn("reviewDecision: none", done.stdout)
        self.assertIn("watch=timeout", done.stdout)

    def test_review_at_head_after_attach_settles_without_timeout(self):
        views = [pull(), pull(reviews=[review()], reviewDecision="APPROVED")]
        started = time.monotonic()
        done = self.run_watch(
            "42", views=views,
            listen={"attach": True, "sleep": 60, "exit": 0},
            timeout=15,
        )
        elapsed = time.monotonic() - started
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertLess(elapsed, 10)
        self.assertIn("watch=settled-after-attach", done.stdout)
        self.assertIn("reviews: 1", done.stdout)
        self.assertEqual(len(self.listener_calls()), 1)
        self.assert_listener_gone()

    def test_state_change_after_attach_settles_without_timeout(self):
        views = [
            pull(),
            pull(reviews=[review(state="CHANGES_REQUESTED", commit=OLD)], reviewDecision="CHANGES_REQUESTED"),
        ]
        done = self.run_watch(
            "42", views=views,
            listen={"attach": True, "sleep": 60, "exit": 0},
            timeout=15,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("watch=state-changed", done.stdout)
        self.assertEqual(len(self.listener_calls()), 1)
        self.assert_listener_gone()

    def test_review_event_reads_final_state_and_exits_zero(self):
        views = [pull(), pull(), pull(reviews=[review()], reviewDecision="APPROVED")]
        done = self.run_watch(
            "42", views=views,
            listen={"attach": True, "event": REVIEW_EVENT, "exit": 0},
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("watch=review-submitted", done.stdout)
        self.assertIn("reviews: 1", done.stdout)
        self.assertIn("reviewDecision: APPROVED", done.stdout)

    def test_state_event_reads_final_state_and_exits_zero(self):
        views = [pull(), pull(), pull(state="MERGED", reviewDecision="APPROVED")]
        done = self.run_watch(
            "42", views=views,
            listen={"attach": True, "event": STATE_EVENT, "exit": 0},
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("watch=state-changed", done.stdout)
        self.assertIn("state: MERGED", done.stdout)

    def test_event_without_parse_uses_event_reason(self):
        done = self.run_watch(
            "42", views=[pull()],
            listen={"attach": True, "exit": 0},
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("watch=event", done.stdout)

    def test_timeout_prints_state_and_exits_eight(self):
        done = self.run_watch(
            "42", "--timeout", "10s", views=[pull()],
            listen={"attach": True, "exit": 8},
        )
        self.assertEqual(done.returncode, 8, done.stderr)
        self.assertIn("watch=timeout", done.stdout)
        self.assertIn("state: OPEN", done.stdout)
        calls = self.listener_calls()
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][-2:], ["--timeout", "10s"])

    def test_listener_error_is_prefixed_and_exits_two(self):
        done = self.run_watch(
            "42", views=[pull()],
            listen={"attach": False, "stderr": "subscription denied", "exit": 1},
        )
        self.assertEqual(done.returncode, 2)
        self.assertIn("pr-watch: gh event listen failed: subscription denied", done.stderr)
        self.assertNotIn("Traceback", done.stderr)

    def test_gh_pr_view_failure_is_prefixed_and_exits_two(self):
        (self.root / "view-fail").write_text("")
        done = self.run_watch("42", views=[pull()], listen={"attach": True, "exit": 8})
        self.assertEqual(done.returncode, 2)
        self.assertTrue(done.stderr.startswith("pr-watch: gh pr view failed:"), done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        self.assertEqual(self.listener_calls(), [])

    def test_missing_gh_is_prefixed_and_exits_two(self):
        done = self.run_watch("42", views=[pull()], use_python=True, path="/nonexistent")
        self.assertEqual(done.returncode, 2)
        self.assertTrue(done.stderr.startswith("pr-watch:"), done.stderr)
        self.assertNotIn("Traceback", done.stderr)

    def test_bad_usage_exits_two_with_hint(self):
        for args in [
            ("--bogus",),
            ("--timeout", "nope"),
            ("--timeout", "0s"),
            ("--timeout",),
            ("42", "43"),
            ("not-a-pr",),
        ]:
            done = self.run_watch(*args, views=[])
            self.assertEqual(done.returncode, 2, args)
            self.assertIn("Usage: pr-watch", done.stderr, args)
            self.assertNotIn("Traceback", done.stderr, args)
        self.assertEqual(self.log(), [])

    def test_help_prints_usage_and_exits_zero(self):
        for flag in ("--help", "-h"):
            done = self.run_watch(flag, views=[])
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn("Usage: pr-watch", done.stdout)
            self.assertIn("Exit: 0", done.stdout)
            self.assertEqual(done.stderr, "")
        self.assertEqual(self.log(), [])


if __name__ == "__main__":
    unittest.main()
