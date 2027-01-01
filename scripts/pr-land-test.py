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
loader = importlib.machinery.SourceFileLoader("gh_agent", str(Path(__file__).with_name("gh-agent")))
gh_agent = importlib.util.module_from_spec(importlib.util.spec_from_loader("gh_agent", loader))
loader.exec_module(gh_agent)
REVIEWER_ID = gh_agent.REVIEWER_ID
STATUS_LABEL_NAMES = gh_agent.STATUS_LABEL_NAMES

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


def review(state="APPROVED", commit=HEAD, user=REVIEWER_ID):
    return {"state": state, "commit_id": commit, "user": {"id": user}}


def suite(conclusion="success", runs=1, app="github-actions", status="completed"):
    return {"app": {"slug": app}, "status": status, "conclusion": conclusion, "latest_check_runs_count": runs}


def ref(number, repo="o/r"):
    owner, name = repo.split("/", 1)
    return {"number": number, "repository": {"name": name, "owner": {"login": owner}}}


def issue(state="CLOSED", labels=(), **extra):
    return {"state": state, "labels": [{"name": name} for name in labels], **extra}


def node(number, state="OPEN", url=None):
    return {"number": number, "state": state, "url": url or f"https://github.com/o/r/issues/{number}"}


def nodes(*items):
    return {"nodes": list(items), "totalCount": len(items)}


def parent_ref(number, url=None):
    return {"number": number, "url": url or f"https://github.com/o/r/issues/{number}"}


FAKE_GH = r"""#!/usr/bin/env python3
import json, os, re, sys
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

if args[:2] == ["api", "user"]:
    print("FAZuH")
elif args[:2] == ["pr", "view"]:
    if "closingIssuesReferences" in args:
        sys.stdout.write(json.dumps(load("refs.json")))
    else:
        sys.stdout.write(json.dumps(load("pr.json")))
elif args[:2] == ["issue", "view"]:
    number = args[2]
    repo = option("--repo") if "--repo" in args else option("-R")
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
    current = issues[repo][number]
    if "--remove-label" in args:
        drop = set(option("--remove-label").split(","))
        current["labels"] = [label for label in current["labels"] if label["name"] not in drop]
    if "--add-label" in args:
        have = {label["name"] for label in current["labels"]}
        for name in option("--add-label").split(","):
            if name and name not in have:
                current["labels"].append({"name": name})
                have.add(name)
    save("issues.json", issues)
elif any("reviews" in arg for arg in args):
    sys.stdout.write(json.dumps(load("reviews.json")))
elif any("check-suites" in arg for arg in args):
    sys.stdout.write(json.dumps(load("suites.json")))
elif any("/merge" in arg for arg in args):
    sys.stdout.write(json.dumps({"sha": "c" * 40}))
elif len(args) == 2 and re.fullmatch(r"repos/[\w.-]+/[\w.-]+/pulls/[0-9]+", args[1]):
    pull_get = load("pull_get.json") if os.path.exists(os.path.join(root, "pull_get.json")) else {}
    pull_get.setdefault("user", {"login": "FAZuH", "type": "User"})
    pull_get.setdefault("merged_by", {"login": "zubot-jr[bot]", "type": "Bot"})
    sys.stdout.write(json.dumps(pull_get))
elif args[:1] == ["api"]:
    if "--method" in args and args[args.index("--method") + 1] == "DELETE":
        sys.stdout.write("{}")
    elif "--method" in args and args[args.index("--method") + 1] == "PUT" and any(arg.endswith("/labels") for arg in args):
        path = next(arg for arg in args if arg.endswith("/labels"))
        match = re.fullmatch(r"repos/([\w.-]+/[\w.-]+)/issues/([0-9]+)/labels", path)
        if not match:
            sys.stderr.write("bad labels path\n")
            sys.exit(1)
        repo, number = match.group(1), match.group(2)
        if f"{repo}#{number}" in load("fail.json"):
            sys.stderr.write("label update refused\n")
            sys.exit(1)
        payload = json.load(sys.stdin)
        issues = load("issues.json")
        issues[repo][number]["labels"] = [{"name": name} for name in payload["labels"]]
        save("issues.json", issues)
else:
    sys.stderr.write("unexpected gh call: " + " ".join(args) + "\n")
    sys.exit(1)
"""


class Rule(unittest.TestCase):
    def refused(self, text, pr=None, reviews=None, suites=()):
        found = gh_agent.pr_merge_reasons(pr or pull(), [review()] if reviews is None else reviews, suites)
        self.assertEqual(len(found), 1, found)
        self.assertIn(text, found[0])

    def test_reviewed_and_green_may_merge(self):
        self.assertEqual(gh_agent.pr_merge_reasons(pull(), [review()], [suite()]), [])

    def test_repo_without_checks_may_merge(self):
        self.assertEqual(gh_agent.pr_merge_reasons(pull(statusCheckRollup=[]), [review()], []), [])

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
        self.assertEqual(gh_agent.pr_merge_reasons(pull(), [review("CHANGES_REQUESTED", OLD), review(), review("COMMENTED")], []), [])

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
        self.assertEqual(gh_agent.pr_merge_reasons(nothing, [review()], healthy), [])

    def test_checks(self):
        for check, word in [
            ({"name": "T", "status": "COMPLETED", "conclusion": "FAILURE"}, "failure"),
            ({"name": "T", "status": "IN_PROGRESS", "conclusion": ""}, "in_progress"),
            ({"context": "T", "state": "PENDING"}, "pending"),
            ({"name": "T"}, "unknown"),
        ]:
            self.refused(f"check T: {word}", pull(statusCheckRollup=[check]))


class Approved(unittest.TestCase):
    def test_single_number(self):
        self.assertEqual(gh_agent.parent_approved_numbers("Approved: #304"), {304})

    def test_comma_list_and_leading_whitespace(self):
        self.assertEqual(
            gh_agent.parent_approved_numbers("intro\n  Approved: #304, #305,\t#309\n"),
            {304, 305, 309},
        )

    def test_ranges_and_mixed_tokens(self):
        self.assertEqual(
            gh_agent.parent_approved_numbers("Approved: #304-#307, #309, #311"),
            {304, 305, 306, 307, 309, 311},
        )
        self.assertEqual(gh_agent.parent_approved_numbers("Approved: #304 - #306"), {304, 305, 306})

    def test_every_approved_line_counts(self):
        self.assertEqual(gh_agent.parent_approved_numbers("Approved: #1\nApproved: #3-#4"), {1, 3, 4})

    def test_unlisted_candidate_and_missing_line(self):
        self.assertNotIn(310, gh_agent.parent_approved_numbers("Approved: #304-#307, #309"))
        for body in ["", None, "No approval here", "Not Approved: #304", "Approved #304"]:
            self.assertEqual(gh_agent.parent_approved_numbers(body), set())

    def test_malformed_tokens_are_ignored(self):
        body = "Approved: #304, 305, #306-, #-307, #abc, #309-#307, #310-#312, , #"
        self.assertEqual(gh_agent.parent_approved_numbers(body), {304, 310, 311, 312})


class Command(unittest.TestCase):
    def land(self, *flags, reviews=None, branch="feat/x", refs=(), issues=None, fail_issues=(), rollup=None, suites=None, pull_get=None):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            pr = pull(headRefName=branch)
            if rollup is not None:
                pr["statusCheckRollup"] = rollup
            (root / "pr.json").write_text(json.dumps(pr))
            (root / "reviews.json").write_text(json.dumps([reviews if reviews is not None else [review()]]))
            (root / "suites.json").write_text(json.dumps([{"check_suites": [suite()] if suites is None else suites}]))
            refs_value = None if refs is None else list(refs)
            (root / "refs.json").write_text(json.dumps({"closingIssuesReferences": refs_value}))
            (root / "issues.json").write_text(json.dumps(issues if issues is not None else {}))
            (root / "fail.json").write_text(json.dumps(list(fail_issues)))
            if pull_get is not None:
                (root / "pull_get.json").write_text(json.dumps(pull_get))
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

    def test_merged_by_mismatch_fails_after_merge(self):
        done, log, _ = self.land(pull_get={
            "user": {"login": "zubot-jr[bot]", "type": "Bot"},
            "merged_by": {"login": "FAZuH", "type": "User"},
        })
        self.assertEqual(done.returncode, 2, done.stderr)
        self.assertIn("merged-by is FAZuH", done.stderr)
        self.assertEqual(len([line for line in log if "/merge" in line]), 1)
        self.assertFalse([line for line in log if "/git/refs/heads/" in line])

    def test_no_checks_merges_with_the_local_ci_note(self):
        for flags, code in [((), 0), (("--check",), 0)]:
            done, log, _ = self.land(*flags, rollup=[], suites=[])
            self.assertEqual(done.returncode, code, done.stderr)
            self.assertIn(f"no PR checks on {HEAD[:7]}", done.stderr)
            self.assertIn("local CI evidence", done.stderr)
            if flags:
                self.assertFalse([line for line in log if "/merge" in line], log)

    def test_checks_present_have_no_note(self):
        done, _, _ = self.land()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertNotIn("no PR checks", done.stderr)

    def test_deletes_only_its_own_branch(self):
        _, log, _ = self.land(branch="feat/x#2")
        self.assertTrue(log[-1].endswith("/git/refs/heads/feat/x%232"), log[-1])

    def test_closed_linked_issue_loses_all_status_labels_and_keeps_others(self):
        labels = list(STATUS_LABEL_NAMES) + ["enhancement", "scope:zubot"]
        issues = {"o/r": {"9": issue("CLOSED", labels)}}
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("pr-land: merged o/r#7 as ccccccc", done.stdout)
        self.assertTrue(any("pr view 7 -R o/r --json closingIssuesReferences" in line for line in log), log)
        self.assertEqual([label["name"] for label in final["o/r"]["9"]["labels"]], ["enhancement", "scope:zubot"])
        edits = [line for line in log if "issue edit" in line]
        self.assertEqual(edits, [])
        writes = [line for line in log if "--method PUT" in line and "/labels" in line]
        self.assertEqual(writes, ["own api --method PUT repos/o/r/issues/9/labels --input -"])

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
        self.assertEqual(edits, [])
        writes = [line for line in log if "--method PUT" in line and "/labels" in line]
        self.assertEqual(writes, [
            "own api --method PUT repos/o/r/issues/9/labels --input -",
            "own api --method PUT repos/up/other/issues/12/labels --input -",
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
        issues = {
            "o/r": {
                "9": issue("CLOSED", ["in-progress"], blocking=nodes(node(10))),
                "10": issue("OPEN", blockedBy=nodes(node(9, "CLOSED")), parent=parent_ref(50)),
                "50": {"body": "Approved: #10"},
            }
        }
        for flags, reviews, code in [((), [], 1), (("--check",), None, 0)]:
            done, log, final = self.land(*flags, reviews=reviews, refs=[ref(9)], issues=issues)
            self.assertEqual(done.returncode, code, done.stderr)
            self.assertFalse(
                [line for line in log if "--method" in line or "issue edit" in line or "issue view" in line],
                log,
            )
            self.assertEqual([label["name"] for label in final["o/r"]["9"]["labels"]], ["in-progress"])
            self.assertEqual(final["o/r"]["10"]["labels"], [])

    def test_approved_unblocked_subissue_becomes_ready(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", ["in-progress"], blocking=nodes(node(10))),
                "10": issue(
                    "OPEN", ["enhancement", "needs-triage"],
                    blockedBy=nodes(node(9, "CLOSED")),
                    parent=parent_ref(50),
                ),
                "50": {"body": "Approved: #10"},
            }
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stderr, "")
        self.assertEqual([label["name"] for label in final["o/r"]["10"]["labels"]], ["enhancement", "ready-for-agent"])
        self.assertIn("own api --method PUT repos/o/r/issues/9/labels --input -", log)
        self.assertIn("own api --method PUT repos/o/r/issues/10/labels --input -", log)
        self.assertFalse([line for line in log if "issue edit" in line], log)

    def test_approved_ranges_union_and_unlisted_candidates(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", blocking=nodes(*(node(n) for n in range(10, 16)))),
                "10": issue("OPEN", ["needs-triage"], blockedBy=nodes(node(9, "CLOSED")), parent=parent_ref(50)),
                "11": issue("OPEN", ["needs-triage"], blockedBy=nodes(node(9, "CLOSED")), parent=parent_ref(50)),
                "12": issue("OPEN", blockedBy=nodes(node(9, "CLOSED")), parent=parent_ref(50)),
                "13": issue("OPEN", ["needs-triage"], blockedBy=nodes(node(9, "CLOSED")), parent=parent_ref(50)),
                "14": issue("OPEN", ["needs-triage"], blockedBy=nodes(node(9, "CLOSED")), parent=parent_ref(50)),
                "15": issue("OPEN", ["needs-triage"], blockedBy=nodes(node(9, "CLOSED")), parent=parent_ref(51)),
                "50": {"body": "Approved: #10-#11, #13\nApproved: #14"},
                "51": {"body": "No approval line"},
            }
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        for number in ("10", "11", "13", "14"):
            self.assertEqual(
                [label["name"] for label in final["o/r"][number]["labels"]],
                ["ready-for-agent"],
                number,
            )
        self.assertEqual([label["name"] for label in final["o/r"]["12"]["labels"]], [])
        self.assertEqual([label["name"] for label in final["o/r"]["15"]["labels"]], ["needs-triage"])

    def test_only_exact_needs_triage_is_released(self):
        cases = [
            [], ["planned"], ["needs-info"], ["needs-design"], ["ready-for-human"],
            ["wontfix"], ["ready-for-agent"], ["in-progress"],
            ["needs-triage", "planned"], ["needs-triage", "enhancement", "ready-for-human"],
            ["enhancement"],
        ]
        for labels in cases:
            issues = {
                "o/r": {
                    "9": issue("CLOSED", blocking=nodes(node(10))),
                    "10": issue(
                        "OPEN", labels,
                        blockedBy=nodes(node(9, "CLOSED")),
                        parent=parent_ref(50),
                    ),
                    "50": {"body": "Approved: #10"},
                }
            }
            done, log, final = self.land(refs=[ref(9)], issues=issues)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual([label["name"] for label in final["o/r"]["10"]["labels"]], labels)
            self.assertFalse([line for line in log if "labels" in line and "issues/10/" in line], (labels, log))

    def test_unlabeled_approved_candidate_is_skipped(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", blocking=nodes(node(10))),
                "10": issue("OPEN", ["enhancement"], blockedBy=nodes(node(9, "CLOSED")), parent=parent_ref(50)),
                "50": {"body": "Approved: #10"},
            }
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([label["name"] for label in final["o/r"]["10"]["labels"]], ["enhancement"])
        self.assertFalse([line for line in log if "issues/10/" in line], log)

    def test_open_blocker_skips_but_all_closed_and_absent_mark(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", blocking=nodes(node(10), node(11), node(12), node(13))),
                "10": issue(
                    "OPEN", ["needs-triage"],
                    blockedBy=nodes(node(9, "CLOSED"), node(99, "OPEN")),
                    parent=parent_ref(50),
                ),
                "11": issue(
                    "OPEN", ["needs-triage"],
                    blockedBy=nodes(node(9, "CLOSED"), node(98, "CLOSED")),
                    parent=parent_ref(50),
                ),
                "12": issue("OPEN", ["needs-triage"], blockedBy=nodes(), parent=parent_ref(50)),
                "13": issue("OPEN", ["needs-triage"], parent=parent_ref(50)),
                "50": {"body": "Approved: #10-#13"},
            }
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([label["name"] for label in final["o/r"]["10"]["labels"]], ["needs-triage"])
        for number in ("11", "12", "13"):
            self.assertEqual(
                [label["name"] for label in final["o/r"][number]["labels"]],
                ["ready-for-agent"],
                number,
            )

    def test_closed_candidate_is_skipped(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", blocking=nodes(node(10))),
                "10": issue(
                    "CLOSED",
                    blockedBy=nodes(node(9, "CLOSED")),
                    parent=parent_ref(50),
                ),
                "50": {"body": "Approved: #10"},
            }
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse([line for line in log if "issue edit" in line], log)
        self.assertFalse([line for line in log if "issue view 50" in line], log)
        self.assertEqual(final["o/r"]["10"]["labels"], [])

    def test_already_ready_candidate_is_not_labeled_again(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", blocking=nodes(node(10))),
                "10": issue(
                    "OPEN", ["ready-for-agent"],
                    blockedBy=nodes(node(9, "CLOSED")),
                    parent=parent_ref(50),
                ),
                "50": {"body": "Approved: #10"},
            }
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse([line for line in log if "issue edit" in line], log)
        self.assertFalse([line for line in log if "issue view 50" in line], log)
        self.assertEqual([label["name"] for label in final["o/r"]["10"]["labels"]], ["ready-for-agent"])

    def test_multiple_closed_issues_mark_each_candidate_once(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", ["in-progress"], blocking=nodes(node(10))),
                "20": issue("CLOSED", ["planned"], blocking=nodes(node(10), node(11))),
                "10": issue(
                    "OPEN", ["needs-triage"],
                    blockedBy=nodes(node(9, "CLOSED"), node(20, "CLOSED")),
                    parent=parent_ref(50),
                ),
                "11": issue(
                    "OPEN", ["needs-triage"],
                    blockedBy=nodes(node(20, "CLOSED")),
                    parent=parent_ref(50),
                ),
                "50": {"body": "Approved: #10-#11"},
            }
        }
        done, log, final = self.land(refs=[ref(9), ref(20)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([label["name"] for label in final["o/r"]["10"]["labels"]], ["ready-for-agent"])
        self.assertEqual([label["name"] for label in final["o/r"]["11"]["labels"]], ["ready-for-agent"])
        writes = [line for line in log if "issues/" in line and line.endswith("/labels --input -")]
        self.assertEqual(writes, [
            "own api --method PUT repos/o/r/issues/9/labels --input -",
            "own api --method PUT repos/o/r/issues/10/labels --input -",
            "own api --method PUT repos/o/r/issues/20/labels --input -",
            "own api --method PUT repos/o/r/issues/11/labels --input -",
        ])

    def test_cross_repo_candidate_uses_its_repository(self):
        issues = {
            "o/r": {
                "9": issue(
                    "CLOSED",
                    blocking=nodes(node(12, url="https://github.com/up/other/issues/12")),
                ),
            },
            "up/other": {
                "12": issue(
                    "OPEN", ["scope:x", "needs-triage"],
                    blockedBy=nodes(node(9, "CLOSED", url="https://github.com/o/r/issues/9")),
                    parent=parent_ref(5, "https://github.com/up/other/issues/5"),
                ),
                "5": {"body": "Approved: #12"},
            },
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(
            [label["name"] for label in final["up/other"]["12"]["labels"]],
            ["scope:x", "ready-for-agent"],
        )
        self.assertIn(
            "own api --method PUT repos/up/other/issues/12/labels --input -",
            log,
        )

    def test_ready_label_failure_is_reported_and_branch_deleted_last(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", blocking=nodes(node(10))),
                "10": issue(
                    "OPEN", ["needs-triage"],
                    blockedBy=nodes(node(9, "CLOSED")),
                    parent=parent_ref(50),
                ),
                "50": {"body": "Approved: #10"},
            }
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues, fail_issues=["o/r#10"])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("pr-land: merged o/r#7 as ccccccc", done.stdout)
        self.assertIn("o/r#10", done.stderr)
        self.assertIn("label update refused", done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        self.assertEqual([label["name"] for label in final["o/r"]["10"]["labels"]], ["needs-triage"])
        self.assertTrue(log[-1].endswith("/git/refs/heads/feat/x"), log[-1])

    def test_closed_label_failure_still_marks_unblocked_candidate(self):
        issues = {
            "o/r": {
                "9": issue("CLOSED", ["in-progress"], blocking=nodes(node(10))),
                "10": issue(
                    "OPEN", ["needs-triage"],
                    blockedBy=nodes(node(9, "CLOSED")),
                    parent=parent_ref(50),
                ),
                "50": {"body": "Approved: #10"},
            }
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues, fail_issues=["o/r#9"])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("o/r#9", done.stderr)
        self.assertIn("label update refused", done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        self.assertEqual([label["name"] for label in final["o/r"]["9"]["labels"]], ["in-progress"])
        self.assertEqual([label["name"] for label in final["o/r"]["10"]["labels"]], ["ready-for-agent"])
        self.assertTrue(log[-1].endswith("/git/refs/heads/feat/x"), log[-1])

    def test_malformed_blocked_and_candidate_data_does_not_crash_or_skip_branch_delete(self):
        for blocking in [
            None,
            "bad",
            {"nodes": None},
            {"nodes": [None, {}, {"number": "x"}, node(10)]},
        ]:
            issues = {"o/r": {"9": issue("CLOSED", blocking=blocking)}}
            done, log, final = self.land(refs=[ref(9)], issues=issues)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertNotIn("Traceback", done.stderr)
            self.assertTrue(log[-1].endswith("/git/refs/heads/feat/x"), log[-1])
        issues = {
            "o/r": {
                "9": issue("CLOSED", blocking=nodes(node(10), node(11), node(12), node(13))),
                "10": issue("OPEN", blockedBy="bad", parent=None),
                "11": issue("OPEN", blockedBy=nodes(None, {}), parent=parent_ref(50)),
                "12": issue("OPEN", blockedBy=nodes(node(9, "CLOSED")), parent={"number": 50}),
                "13": issue(
                    "OPEN", labels="bad",
                    blockedBy=nodes(node(9, "CLOSED")),
                    parent={"number": 50},
                ),
                "50": {"body": None},
            }
        }
        done, log, final = self.land(refs=[ref(9)], issues=issues)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        self.assertTrue(log[-1].endswith("/git/refs/heads/feat/x"), log[-1])

    def test_bad_usage(self):
        for args in [[], ["repo", "7"], ["o/r", "x"], ["o/r", "7", "8"]]:
            self.assertEqual(subprocess.run([str(SCRIPT), *args], capture_output=True).returncode, 2, args)


if __name__ == "__main__":
    unittest.main()
