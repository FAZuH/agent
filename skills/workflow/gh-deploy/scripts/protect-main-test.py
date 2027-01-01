#!/usr/bin/env python3
"""Tests for protect-main, run through a fake gh that records what is written."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("protect-main")
NAME = "main: reviewed and green"
FAKE = """#!{python}
import json, os, sys
root = os.path.dirname(__file__)
state = json.load(open(root + "/state.json"))
path = sys.argv[2]
if "--method" in sys.argv:
    with open(root + "/log", "a") as log:
        log.write(json.dumps([sys.argv[4], path, json.load(sys.stdin)]) + "\\n")
    print(json.dumps({{"id": 9}}))
elif state["garbage"]:
    print("oops")
elif "/rulesets/" in path:
    print(json.dumps({{"rules": [{{"type": "deletion"}}, {{"type": "required_status_checks", "parameters": {{"required_status_checks": [{{"context": "Lint"}}]}}}}], "bypass_actors": [{{"actor_id": 42, "actor_type": "Integration"}}]}}))
elif "/rulesets" in path:
    if state["private"]:
        sys.exit("gh: Upgrade to GitHub Pro or make this repository public (HTTP 403)")
    print(json.dumps(state["rulesets"]))
elif "/pulls" in path:
    print(json.dumps([{{"head": {{"sha": sha}}}} for sha in state["runs"]]))
elif "/check-runs" in path:
    runs = state["runs"][path.split("/")[4]]
    print(json.dumps({{"check_runs": [{{"name": n, "conclusion": c}} for n, c in runs]}}))
elif path.startswith("users/"):
    print(json.dumps({{"id": 1234}}))
elif "/rules/branches/trunk" in path:
    print(json.dumps([{{"type": "pull_request", "parameters": {{"required_approving_review_count": 1}}}}]))
else:
    print(json.dumps({{"default_branch": "trunk"}}))
"""


class ProtectMain(unittest.TestCase):
    def run_it(self, *args, rulesets=(), private=False, garbage=False):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            (root / "state.json").write_text(json.dumps({
                "private": private, "garbage": garbage, "rulesets": list(rulesets),
                "runs": {"s1": [["Tests", "success"], ["Docs", "skipped"]], "s2": [["Tests", "failure"], ["Docs", "success"]]},
            }))
            (root / "gh").write_text(FAKE.format(python=sys.executable))
            (root / "gh").chmod(0o755)
            env = {**os.environ, "PATH": f"{root}:{os.environ['PATH']}"}
            done = subprocess.run([sys.executable, str(SCRIPT), *args], env=env, capture_output=True, text=True)
            log = root / "log"
            return done, [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def test_creates_the_rule(self):
        done, writes = self.run_it("o/r", "--check", "Tests", rulesets=[{"id": 1, "name": "other", "enforcement": "active"}])
        self.assertEqual(done.returncode, 0, done.stderr)
        [[method, path, body]] = writes
        self.assertEqual((method, path, body["name"], body["bypass_actors"]), ("POST", "repos/o/r/rulesets", NAME, []))
        rules = {rule["type"]: rule.get("parameters", {}) for rule in body["rules"]}
        self.assertEqual(rules["pull_request"]["required_approving_review_count"], 1)
        self.assertTrue(rules["pull_request"]["dismiss_stale_reviews_on_push"])
        self.assertEqual(rules["required_status_checks"]["required_status_checks"], [{"context": "Tests"}])
        self.assertIn("applies to trunk", done.stdout)

    def test_second_run_replaces_it(self):
        _, writes = self.run_it("o/r", "--bypass-app", "42", rulesets=[{"id": 9, "name": NAME, "enforcement": "active"}])
        [[method, path, body]] = writes
        self.assertEqual((method, path), ("PUT", "repos/o/r/rulesets/9"))
        self.assertEqual([(a["actor_id"], a["actor_type"]) for a in body["bypass_actors"]], [(42, "Integration")])
        self.assertNotIn("required_status_checks", [rule["type"] for rule in body["rules"]])

    def test_bypass_user_resolves_and_is_saved_with_app(self):
        done, writes = self.run_it("o/r", "--bypass-app", "42", "--bypass-user", "FAZuH")
        self.assertEqual(done.returncode, 0, done.stderr)
        [[method, path, body]] = writes
        self.assertEqual((method, path), ("POST", "repos/o/r/rulesets"))
        self.assertEqual(
            [(a["actor_id"], a["actor_type"], a["bypass_mode"]) for a in body["bypass_actors"]],
            [(42, "Integration", "always"), (1234, "User", "always")],
        )

    def test_dry_run_counts_checks_and_writes_nothing(self):
        done, writes = self.run_it("o/r", "--dry-run", "--bypass-user", "FAZuH", rulesets=[{"id": 9, "name": NAME, "enforcement": "active"}])
        self.assertEqual((done.returncode, writes), (0, []))
        self.assertIn("2/2  Tests", done.stdout)
        self.assertIn("1/2  Docs", done.stdout)
        for kept in ["id 9", "check: Lint", "may skip it: Integration 42", "may skip it: User 1234"]:
            self.assertIn(kept, done.stdout)

    def test_answer_that_is_not_json(self):
        done, _ = self.run_it("o/r", garbage=True)
        self.assertEqual((done.returncode, "Traceback" in done.stderr), (2, False), done.stderr)

    def test_unknown_check_writes_nothing(self):
        done, writes = self.run_it("o/r", "--check", "Tets")
        self.assertEqual((done.returncode, writes), (2, []))
        self.assertIn("Tets", done.stderr)

    def test_private_repo_on_a_free_plan(self):
        done, writes = self.run_it("o/r", private=True)
        self.assertEqual((done.returncode, writes), (3, []))

    def test_bad_usage(self):
        for args in [
            [], ["repo"], ["o/r", "--bypass-app", "x"], ["o/r", "--bypass-app", "0"],
            ["o/r", "--bypass-user", ""], ["o/r", "--bypass-user", "bad login"], ["o/r", "--check", ""],
        ]:
            self.assertEqual(self.run_it(*args)[0].returncode, 2, args)


if __name__ == "__main__":
    unittest.main()
