#!/usr/bin/env python3
"""Tests for pr-watch: targets, the settled rule, the listen race, signals, pagination, and exit codes."""

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("pr-watch")
HEAD, OLD = "a" * 40, "b" * 40
URL = "https://github.com/o/r/pull/42"
FIELDS = "number,url,state,isDraft,headRefOid,headRefName,reviewDecision"
REVIEWS_ARGS = ["api", "--paginate", "--slurp", "repos/o/r/pulls/42/reviews?per_page=100"]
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

def current_view():
    counter = root / "view-count"
    n = int(counter.read_text()) if counter.exists() else 1
    for name in (f"view-{n}.json", "view.json"):
        path = root / name
        if path.exists():
            return json.loads(path.read_text())
    return None

if args[:2] == ["pr", "view"]:
    if (root / "view-fail").exists():
        print("fake gh: no pull request found", file=sys.stderr)
        sys.exit(1)
    counter = root / "view-count"
    n = int(counter.read_text()) + 1 if counter.exists() else 1
    counter.write_text(str(n))
    state = current_view()
    if state is None:
        print("fake gh: no view state", file=sys.stderr)
        sys.exit(1)
    state.pop("reviews", None)
    sys.stdout.write(json.dumps(state))
    sys.exit(0)

if args[:1] == ["api"]:
    if args != ["api", "--paginate", "--slurp", "repos/o/r/pulls/42/reviews?per_page=100"]:
        print("fake gh: unexpected api args", file=sys.stderr)
        sys.exit(70)
    if (root / "reviews-fail").exists():
        print("fake gh: reviews unavailable", file=sys.stderr)
        sys.exit(1)
    state = current_view() or {}
    rest = []
    for review in state.get("reviews") or []:
        rest.append({
            "id": review.get("id"),
            "user": {"login": (review.get("author") or {}).get("login")},
            "state": review.get("state"),
            "commit_id": (review.get("commit") or {}).get("oid"),
            "submitted_at": review.get("submittedAt"),
        })
    pages = [rest[i:i + 100] for i in range(0, len(rest), 100)] or [[]]
    json.dump(pages, sys.stdout)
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

    def env(self):
        env = os.environ.copy()
        env["FAKE_GH_ROOT"] = str(self.root)
        env["PATH"] = f"{self.root}:{env['PATH']}"
        return env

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
        env = self.env()
        if path is not None:
            env["PATH"] = path
        command = [sys.executable, str(SCRIPT), *args] if use_python else [str(SCRIPT), *args]
        return subprocess.run(command, env=env, capture_output=True, text=True, timeout=timeout)

    def spawn_watch(self, *args, views, listen=None):
        self.prepare(views, listen)
        (self.root / "listener.pid").unlink(missing_ok=True)
        return subprocess.Popen(
            [str(SCRIPT), *args],
            env=self.env(),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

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

    def wait_for_listener(self):
        pid_file = self.root / "listener.pid"
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if pid_file.exists():
                return
            time.sleep(0.02)
        self.fail("listener did not start")

    def test_no_arg_uses_current_branch_pr(self):
        done = self.run_watch(views=[pull(reviews=[review()], reviewDecision="APPROVED")])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.log()[0], ["pr", "view", "--json", FIELDS])
        self.assertIn(REVIEWS_ARGS, self.log())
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

    def test_more_than_one_hundred_reviews_are_paginated(self):
        reviews = [review(commit=OLD, rid=f"R{number}") for number in range(100)]
        reviews.append(review(commit=HEAD, rid="R101"))
        done = self.run_watch("42", views=[pull(reviews=reviews)])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("reviews: 101", done.stdout)
        self.assertIn("watch=settled-before-listen", done.stdout)
        review_lines = [line for line in done.stdout.splitlines() if line.startswith("review: ")]
        self.assertEqual(len(review_lines), 101)
        self.assertEqual(
            review_lines[-1],
            "review: zubot-jr APPROVED commit=aaaaaaa submitted=2026-12-27T09:44:39Z",
        )
        self.assertIn(REVIEWS_ARGS, self.log())
        self.assertEqual(self.listener_calls(), [])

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

    def test_event_with_non_string_type_uses_event_reason(self):
        done = self.run_watch(
            "42", views=[pull()],
            listen={"attach": True, "event": ["malformed"], "exit": 0},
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

    def test_timeout_equals_form_passes_through(self):
        done = self.run_watch(
            "42", "--timeout=30s", views=[pull()],
            listen={"attach": True, "exit": 8},
        )
        self.assertEqual(done.returncode, 8, done.stderr)
        self.assertEqual(self.listener_calls()[0][-2:], ["--timeout", "30s"])

    def test_timeout_bare_seconds_passes_through(self):
        done = self.run_watch(
            "42", "--timeout", "2", views=[pull()],
            listen={"attach": True, "exit": 8},
        )
        self.assertEqual(done.returncode, 8, done.stderr)
        self.assertEqual(self.listener_calls()[0][-2:], ["--timeout", "2"])

    def test_attach_timeout_stops_listener_and_exits_eight(self):
        started = time.monotonic()
        done = self.run_watch(
            "42", "--timeout", "1s", views=[pull()],
            listen={"attach": False, "sleep": 60, "exit": 0},
            timeout=10,
        )
        elapsed = time.monotonic() - started
        self.assertEqual(done.returncode, 8, done.stderr)
        self.assertIn("watch=timeout", done.stdout)
        self.assertLess(elapsed, 5)
        self.assertEqual(len(self.listener_calls()), 1)
        self.assert_listener_gone()

    def test_listener_error_is_prefixed_and_exits_four(self):
        done = self.run_watch(
            "42", views=[pull()],
            listen={"attach": False, "stderr": "subscription denied", "exit": 1},
        )
        self.assertEqual(done.returncode, 4)
        self.assertIn("pr-watch: gh event listen failed: subscription denied", done.stderr)
        self.assertNotIn("Traceback", done.stderr)

    def test_gh_pr_view_failure_is_prefixed_and_exits_four(self):
        (self.root / "view-fail").write_text("")
        done = self.run_watch("42", views=[pull()], listen={"attach": True, "exit": 8})
        self.assertEqual(done.returncode, 4)
        self.assertTrue(done.stderr.startswith("pr-watch: gh pr view failed:"), done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        self.assertEqual(self.listener_calls(), [])

    def test_gh_reviews_failure_is_prefixed_and_exits_four(self):
        (self.root / "reviews-fail").write_text("")
        done = self.run_watch("42", views=[pull()], listen={"attach": True, "exit": 8})
        self.assertEqual(done.returncode, 4)
        self.assertTrue(done.stderr.startswith("pr-watch: gh api reviews failed:"), done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        self.assertEqual(self.listener_calls(), [])

    def test_missing_gh_is_prefixed_and_exits_four(self):
        done = self.run_watch("42", views=[pull()], use_python=True, path="/nonexistent")
        self.assertEqual(done.returncode, 4)
        self.assertTrue(done.stderr.startswith("pr-watch:"), done.stderr)
        self.assertNotIn("Traceback", done.stderr)

    def check_signal_cleans_up_listener(self, signum, expected):
        proc = self.spawn_watch(
            "42", views=[pull()],
            listen={"attach": True, "sleep": 60, "exit": 0},
        )
        self.wait_for_listener()
        started = time.monotonic()
        proc.send_signal(signum)
        try:
            out, err = proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            self.fail(f"pr-watch did not exit after signal {signum}")
        elapsed = time.monotonic() - started
        self.assertEqual(proc.returncode, expected, err)
        self.assertLess(elapsed, 5)
        self.assertNotIn("Traceback", err)
        self.assert_listener_gone()

    def test_sigterm_stops_listener_and_exits_143(self):
        self.check_signal_cleans_up_listener(signal.SIGTERM, 143)

    def test_sighup_stops_listener_and_exits_129(self):
        self.check_signal_cleans_up_listener(signal.SIGHUP, 129)

    def test_broken_pipe_exits_cleanly(self):
        self.prepare([pull(reviews=[review()])], None)
        proc = subprocess.Popen(
            [str(SCRIPT), "42"],
            env=self.env(),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        proc.stdout.close()
        err = proc.stderr.read()
        proc.wait(timeout=5)
        proc.stderr.close()
        self.assertIn(proc.returncode, (-signal.SIGPIPE, 128 + signal.SIGPIPE))
        self.assertNotIn(b"Broken pipe", err)
        self.assertNotIn(b"Traceback", err)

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
