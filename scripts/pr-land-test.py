#!/usr/bin/env python3
"""Tests for pr-land: the merge rule, and the commands it runs through a fake gh."""

import importlib.machinery
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("pr-land")
loader = importlib.machinery.SourceFileLoader("pr_land", str(SCRIPT))
pr_land = importlib.util.module_from_spec(importlib.util.spec_from_loader("pr_land", loader))
loader.exec_module(pr_land)

HEAD, OLD = "a" * 40, "b" * 40


def pull(**changes):
    return {
        "state": "OPEN", "isDraft": False, "mergeable": "MERGEABLE", "labels": [],
        "headRefOid": HEAD, "headRefName": "feat/x", "isCrossRepository": False,
        "statusCheckRollup": [
            {"name": "Tests", "status": "COMPLETED", "conclusion": "SUCCESS"},
            {"context": "deploy", "state": "SUCCESS"},
        ],
        **changes,
    }


def review(state="APPROVED", commit=HEAD, user=pr_land.REVIEWER_ID):
    return {"state": state, "commit_id": commit, "user": {"id": user}}


def suite(conclusion="success", runs=1, app="github-actions", status="completed"):
    return {"app": {"slug": app}, "status": status, "conclusion": conclusion, "latest_check_runs_count": runs}


class Rule(unittest.TestCase):
    def refused(self, text, pr=None, reviews=None, suites=()):
        found = pr_land.reasons(pr or pull(), [review()] if reviews is None else reviews, suites)
        self.assertEqual(len(found), 1, found)
        self.assertIn(text, found[0])

    def test_reviewed_and_green_may_merge(self):
        self.assertEqual(pr_land.reasons(pull(), [review()], [suite()]), [])

    def test_repo_without_checks_may_merge(self):
        self.assertEqual(pr_land.reasons(pull(statusCheckRollup=[]), [review()], []), [])

    def test_no_review(self):
        self.refused("no review", reviews=[])

    def test_approval_by_somebody_else_does_not_count(self):
        self.refused("no review", reviews=[review(user=1), {**review(), "user": None}])

    def test_comment_is_not_a_verdict(self):
        self.refused("no review", reviews=[review("COMMENTED")])

    def test_push_after_the_approval(self):
        self.refused("approval is for bbbbbbb", reviews=[review(commit=OLD)])

    def test_last_verdict_counts(self):
        self.refused("changes requested", reviews=[review(), review("CHANGES_REQUESTED")])
        self.refused("dismissed", reviews=[review("DISMISSED")])
        self.assertEqual(pr_land.reasons(pull(), [review("CHANGES_REQUESTED", OLD), review(), review("COMMENTED")], []), [])

    def test_hold_label(self):
        self.refused("ready-for-human", pull(labels=[{"name": "ready-for-human"}]))

    def test_draft_conflict_closed(self):
        self.refused("draft", pull(isDraft=True))
        self.refused("conflicting", pull(mergeable="CONFLICTING"))
        self.refused("merged", pull(state="MERGED"))
        self.refused("run this again", pull(mergeable="UNKNOWN"))

    def test_workflow_that_did_not_start(self):
        nothing = pull(statusCheckRollup=[])
        self.refused("startup_failure", nothing, suites=[suite("startup_failure", 0), suite()])
        self.refused("queued", nothing, suites=[suite(None, 0, status="queued")])
        healthy = [suite("skipped", 0), suite(None, 0, app="other", status="queued")]
        self.assertEqual(pr_land.reasons(nothing, [review()], healthy), [])

    def test_checks(self):
        for check, word in [
            ({"name": "T", "status": "COMPLETED", "conclusion": "FAILURE"}, "failure"),
            ({"name": "T", "status": "IN_PROGRESS", "conclusion": ""}, "in_progress"),
            ({"context": "T", "state": "PENDING"}, "pending"),
            ({"name": "T"}, "unknown"),
        ]:
            self.refused(f"check T: {word}", pull(statusCheckRollup=[check]))


class Command(unittest.TestCase):
    def land(self, *flags, reviews=None, branch="feat/x"):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            (root / "pr.json").write_text(json.dumps(pull(headRefName=branch)))
            (root / "reviews.json").write_text(json.dumps([reviews if reviews is not None else [review()]]))
            (root / "suites.json").write_text(json.dumps([{"check_suites": [suite()]}]))
            fake = root / "gh"
            fake.write_text(
                f'#!/bin/sh\necho "${{GH_TOKEN:-own}} $*" >> {root}/log\n'
                f'case "$*" in "pr view"*) cat {root}/pr.json ;; *reviews*) cat {root}/reviews.json ;; *check-suites*) cat {root}/suites.json ;;\n'
                f"*/merge*) echo '{{\"sha\": \"{'c' * 40}\"}}' ;; esac\n"
            )
            mint = root / "mint"
            mint.write_text('#!/bin/sh\necho "token$1"\n')
            fake.chmod(0o755)
            mint.chmod(0o755)
            env = {k: v for k, v in os.environ.items() if k != "GH_TOKEN"}
            env.update(PATH=f"{root}:{env['PATH']}", ZUBOT_TOKEN_HELPER=str(mint))
            done = subprocess.run([str(SCRIPT), "o/r", "7", *flags], env=env, capture_output=True, text=True)
            return done, (root / "log").read_text().splitlines()

    def test_merges_the_checked_commit_as_zubot(self):
        done, log = self.land()
        self.assertEqual(done.returncode, 0, done.stderr)
        merges = [line for line in log if "/merge" in line]
        self.assertEqual(merges, [f"token--merge api --method PUT repos/o/r/pulls/7/merge -f merge_method=merge -f sha={HEAD}"])
        self.assertEqual(log[-1], "own api --method DELETE repos/o/r/git/refs/heads/feat/x")

    def test_deletes_only_its_own_branch(self):
        _, log = self.land(branch="feat/x#2")
        self.assertTrue(log[-1].endswith("/git/refs/heads/feat/x%232"), log[-1])

    def test_missing_program_is_not_a_refusal(self):
        done = subprocess.run([sys.executable, str(SCRIPT), "o/r", "7"], env={"PATH": "/nonexistent"}, capture_output=True, text=True)
        self.assertEqual((done.returncode, "Traceback" in done.stderr), (2, False), done.stderr)

    def test_refusal_and_check_write_nothing(self):
        for flags, reviews, code in [((), [], 1), (("--check",), None, 0)]:
            done, log = self.land(*flags, reviews=reviews)
            self.assertEqual(done.returncode, code, done.stderr)
            self.assertFalse([line for line in log if "--method" in line], log)

    def test_bad_usage(self):
        for args in [[], ["repo", "7"], ["o/r", "x"], ["o/r", "7", "8"]]:
            self.assertEqual(subprocess.run([str(SCRIPT), *args], capture_output=True).returncode, 2, args)


if __name__ == "__main__":
    unittest.main()
