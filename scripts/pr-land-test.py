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


def ref(number, repo="o/r"):
    owner, name = repo.split("/", 1)
    return {"number": number, "repository": {"name": name, "owner": {"login": owner}}}


def issue(state="CLOSED", labels=()):
    return {"state": state, "labels": [{"name": name} for name in labels]}


FAKE_GH = r"""#!/usr/bin/env python3
import json, os, sys
root = os.path.dirname(os.path.abspath(__file__))
args = sys.argv[1:]
with open(os.path.join(root, "log"), "a") as log:
    log.write(" ".join([os.environ.get("GH_TOKEN", "own"), *args]) + "\n")

def load(name):
    with open(os.path.join(root, name)) as handle:
        return json.load(handle)

def save(name, value):
    with open(os.path.join(root, name), "w") as handle:
        json.dump(value, handle)

def option(name):
    return args[args.index(name) + 1]

if args[:2] == ["pr", "view"]:
    if "closingIssuesReferences" in args:
        sys.stdout.write(json.dumps(load("refs.json")))
    else:
        sys.stdout.write(json.dumps(load("pr.json")))
elif args[:2] == ["issue", "view"]:
    number, repo = args[2], option("--repo")
    issues = load("issues.json")
    if repo not in issues or number not in issues[repo]:
        sys.stderr.write("issue not found\n")
        sys.exit(1)
    sys.stdout.write(json.dumps(issues[repo][number]))
elif args[:2] == ["issue", "edit"]:
    number, repo = args[2], option("--repo")
    if f"{repo}#{number}" in load("fail.json"):
        sys.stderr.write("label update refused\n")
        sys.exit(1)
    issues = load("issues.json")
    drop = set(option("--remove-label").split(","))
    current = issues[repo][number]
    current["labels"] = [label for label in current["labels"] if label["name"] not in drop]
    save("issues.json", issues)
elif any("reviews" in arg for arg in args):
    sys.stdout.write(json.dumps(load("reviews.json")))
elif any("check-suites" in arg for arg in args):
    sys.stdout.write(json.dumps(load("suites.json")))
elif any("/merge" in arg for arg in args):
    sys.stdout.write(json.dumps({"sha": "c" * 40}))
elif args[:1] == ["api"]:
    pass
else:
    sys.stderr.write("unexpected gh call: " + " ".join(args) + "\n")
    sys.exit(1)
"""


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
    def land(self, *flags, reviews=None, branch="feat/x", refs=(), issues=None, fail_issues=()):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            (root / "pr.json").write_text(json.dumps(pull(headRefName=branch)))
            (root / "reviews.json").write_text(json.dumps([reviews if reviews is not None else [review()]]))
            (root / "suites.json").write_text(json.dumps([{"check_suites": [suite()]}]))
            refs_value = None if refs is None else list(refs)
            (root / "refs.json").write_text(json.dumps({"closingIssuesReferences": refs_value}))
            (root / "issues.json").write_text(json.dumps(issues if issues is not None else {}))
            (root / "fail.json").write_text(json.dumps(list(fail_issues)))
            fake = root / "gh"
            fake.write_text(FAKE_GH)
            mint = root / "mint"
            mint.write_text('#!/bin/sh\necho "token$1"\n')
            fake.chmod(0o755)
            mint.chmod(0o755)
            env = {k: v for k, v in os.environ.items() if k != "GH_TOKEN"}
            env.update(PATH=f"{root}:{env['PATH']}", ZUBOT_TOKEN_HELPER=str(mint))
            done = subprocess.run([str(SCRIPT), "o/r", "7", *flags], env=env, capture_output=True, text=True)
            return done, (root / "log").read_text().splitlines(), json.loads((root / "issues.json").read_text())

    def test_merges_the_checked_commit_as_zubot(self):
        done, log, _ = self.land()
        self.assertEqual(done.returncode, 0, done.stderr)
        merges = [line for line in log if "/merge" in line]
        self.assertEqual(merges, [f"token--merge api --method PUT repos/o/r/pulls/7/merge -f merge_method=merge -f sha={HEAD}"])
        self.assertEqual(log[-1], "own api --method DELETE repos/o/r/git/refs/heads/feat/x")

    def test_deletes_only_its_own_branch(self):
        _, log, _ = self.land(branch="feat/x#2")
        self.assertTrue(log[-1].endswith("/git/refs/heads/feat/x%232"), log[-1])

    def test_closed_linked_issue_loses_all_status_labels_and_keeps_others(self):
        labels = list(pr_land.STATUS_LABEL_NAMES) + ["enhancement", "scope:zubot"]
        issues = {"o/r": {"9": issue("CLOSED", labels)}}
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("pr-land: merged o/r#7 as ccccccc", done.stdout)
        self.assertTrue(any("pr view 7 --repo o/r --json closingIssuesReferences" in line for line in log), log)
        self.assertEqual([label["name"] for label in final["o/r"]["9"]["labels"]], ["enhancement", "scope:zubot"])
        edits = [line for line in log if "issue edit" in line]
        self.assertEqual(
            edits,
            ["own issue edit 9 --repo o/r --remove-label " + ",".join(pr_land.STATUS_LABEL_NAMES)],
        )

    def test_open_linked_issue_is_untouched(self):
        issues = {"o/r": {"9": issue("OPEN", ["in-progress", "enhancement"])}}
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([label["name"] for label in final["o/r"]["9"]["labels"]], ["in-progress", "enhancement"])
        self.assertFalse([line for line in log if "issue edit" in line], log)

    def test_multiple_and_cross_repo_refs(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", ["in-progress", "bug"]),
                "20": issue("CLOSED", ["bug"]),
            },
            "up/other": {"12": issue("CLOSED", ["ready-for-agent", "scope:x"])},
        }
        done, log, final = self.land(refs=[ref(9), ref(20), ref(12, "up/other")], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([label["name"] for label in final["o/r"]["9"]["labels"]], ["bug"])
        self.assertEqual([label["name"] for label in final["o/r"]["20"]["labels"]], ["bug"])
        self.assertEqual([label["name"] for label in final["up/other"]["12"]["labels"]], ["scope:x"])
        edits = [line for line in log if "issue edit" in line]
        self.assertEqual(edits, [
            "own issue edit 9 --repo o/r --remove-label in-progress",
            "own issue edit 12 --repo up/other --remove-label ready-for-agent",
        ])

    def test_label_removal_failure_is_reported_and_merge_still_succeeds(self):
        issues = {"o/r": {"9": issue("CLOSED", ["in-progress"])}}
        done, log, final = self.land(refs=[ref(9)], issues=issues, fail_issues=["o/r#9"])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("pr-land: merged o/r#7 as ccccccc", done.stdout)
        self.assertIn("o/r#9", done.stderr)
        self.assertIn("label update refused", done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        self.assertEqual([label["name"] for label in final["o/r"]["9"]["labels"]], ["in-progress"])
        self.assertTrue(log[-1].endswith("/git/refs/heads/feat/x"), log[-1])

    def test_no_linked_issues_is_fine(self):
        done, log, _ = self.land(refs=[])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("pr-land: merged o/r#7 as ccccccc", done.stdout)
        self.assertTrue(any("closingIssuesReferences" in line for line in log), log)
        self.assertFalse([line for line in log if "issue " in line], log)

    def test_null_or_malformed_closing_refs_still_delete_branch(self):
        for refs, issues in [
            (None, {}),
            ([{"number": 9, "repository": None}], {}),
            ([ref(9)], {"o/r": {"9": {}}}),
        ]:
            done, log, _ = self.land(refs=refs, issues=issues)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn("pr-land: merged o/r#7 as ccccccc", done.stdout)
            self.assertNotIn("Traceback", done.stderr)
            self.assertTrue(log[-1].endswith("/git/refs/heads/feat/x"), log[-1])

    def test_missing_program_is_not_a_refusal(self):
        done = subprocess.run([sys.executable, str(SCRIPT), "o/r", "7"], env={"PATH": "/nonexistent"}, capture_output=True, text=True)
        self.assertEqual((done.returncode, "Traceback" in done.stderr), (2, False), done.stderr)

    def test_refusal_and_check_write_nothing(self):
        issues = {"o/r": {"9": issue("CLOSED", ["in-progress"])}}
        for flags, reviews, code in [((), [], 1), (("--check",), None, 0)]:
            done, log, final = self.land(*flags, reviews=reviews, refs=[ref(9)], issues=issues)
            self.assertEqual(done.returncode, code, done.stderr)
            self.assertFalse(
                [line for line in log if "--method" in line or "issue edit" in line or "issue view" in line],
                log,
            )
            self.assertEqual([label["name"] for label in final["o/r"]["9"]["labels"]], ["in-progress"])

    def test_bad_usage(self):
        for args in [[], ["repo", "7"], ["o/r", "x"], ["o/r", "7", "8"]]:
            self.assertEqual(subprocess.run([str(SCRIPT), *args], capture_output=True).returncode, 2, args)


if __name__ == "__main__":
    unittest.main()
