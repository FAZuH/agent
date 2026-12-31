#!/usr/bin/env python3
"""Tests for status-labels: the shared list, CLI output, and repo sync."""

import importlib.machinery
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("status-labels")
loader = importlib.machinery.SourceFileLoader("status_labels", str(SCRIPT))
status_labels = importlib.util.module_from_spec(importlib.util.spec_from_loader("status_labels", loader))
loader.exec_module(status_labels)

DOC = Path(__file__).parent.parent / "docs/agents/triage-labels.md"
AGENT_BOARD_SKILL = Path(__file__).parent.parent / "skills/orchestration/agent-board/SKILL.md"
ISSUE_LIFECYCLE_SKILL = Path(__file__).parent.parent / "skills/workflow/issue-lifecycle/SKILL.md"

FAKE_GH = """#!/usr/bin/env python3
import json, os, sys
root = os.path.dirname(os.path.abspath(__file__))
state_path = os.path.join(root, "state.json")
args = sys.argv[1:]
with open(os.path.join(root, "log"), "a") as log:
    log.write(" ".join(args) + "\\n")
state = json.load(open(state_path))

def fail(message):
    sys.stderr.write(message + "\\n")
    sys.exit(1)

def repo_arg():
    return args[args.index("-R") + 1]

def save():
    with open(state_path, "w") as handle:
        json.dump(state, handle)

if args[:2] == ["repo", "view"]:
    repo = args[2]
    if repo in state.get("fail", []) or repo not in state["repos"]:
        fail("repository not found")
    print("true" if state["repos"][repo].get("archived") else "false")
elif args[:2] == ["label", "list"]:
    repo = repo_arg()
    if repo in state.get("fail", []):
        fail("API rate limit exceeded")
    print(json.dumps(state["repos"][repo]["labels"]))
elif args[:2] == ["label", "create"]:
    repo = repo_arg()
    if repo in state.get("fail", []):
        fail("API rate limit exceeded")
    state["repos"][repo]["labels"].append({
        "name": args[2],
        "color": args[args.index("--color") + 1],
        "description": args[args.index("--description") + 1],
    })
    save()
elif args[:2] == ["label", "edit"]:
    repo = repo_arg()
    if repo in state.get("fail", []):
        fail("API rate limit exceeded")
    for label in state["repos"][repo]["labels"]:
        if label["name"] == args[2]:
            label["color"] = args[args.index("--color") + 1]
            label["description"] = args[args.index("--description") + 1]
    save()
elif args[:2] == ["label", "delete"]:
    fail("status-labels must never delete labels")
else:
    fail("unexpected gh call: " + " ".join(args))
"""


def doc_table():
    lines = DOC.read_text().splitlines()
    start = lines.index("## Status labels")
    rows = []
    for line in lines[start + 1:]:
        if line.startswith("## "):
            break
        if line.startswith("| `"):
            cells = [cell.strip() for cell in line.strip("|").split("|")]
            rows.append((cells[0].strip("`"), cells[1], cells[3].strip("`")))
    return rows


class LabelList(unittest.TestCase):
    def test_has_the_eight_shared_labels_in_order(self):
        self.assertEqual(
            status_labels.STATUS_LABEL_NAMES,
            (
                "needs-triage", "needs-info", "needs-design", "planned",
                "ready-for-agent", "in-progress", "ready-for-human", "wontfix",
            ),
        )

    def test_label_list_matches_the_doc_table(self):
        expected = [(label["name"], label["description"], label["color"]) for label in status_labels.STATUS_LABELS]
        self.assertEqual(doc_table(), expected)

    def test_list_prints_name_color_description_rows(self):
        done = subprocess.run([sys.executable, str(SCRIPT), "list"], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        lines = done.stdout.splitlines()
        self.assertEqual(len(lines), 8)
        self.assertEqual(lines[0], "needs-triage\tF9D0C4\tNobody has judged it")
        self.assertEqual(lines[-1], "wontfix\tffffff\tNot doing it")

    def test_list_json_prints_the_canonical_objects(self):
        done = subprocess.run([sys.executable, str(SCRIPT), "list", "--json"], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(json.loads(done.stdout), status_labels.STATUS_LABELS)

    def test_bad_usage_exits_2(self):
        for args in [[], ["bogus"], ["list", "extra"], ["sync"], ["sync", "not-a-repo"]]:
            done = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True)
            self.assertEqual(done.returncode, 2, args)


class ClaimReleaseDocs(unittest.TestCase):
    def test_skills_create_in_progress_with_canonical_color_and_description(self):
        canonical = next(label for label in status_labels.STATUS_LABELS if label["name"] == "in-progress")
        for path in (AGENT_BOARD_SKILL, ISSUE_LIFECYCLE_SKILL):
            match = re.search(
                r"gh label create in-progress -R \S+ --color (\S+) --description \"([^\"]+)\"",
                path.read_text(),
            )
            self.assertIsNotNone(match, f"{path} must create in-progress canonically")
            self.assertEqual(match.group(1), canonical["color"], path)
            self.assertEqual(match.group(2), canonical["description"], path)

    def test_claim_and_release_edit_the_issue_label(self):
        for path in (AGENT_BOARD_SKILL, ISSUE_LIFECYCLE_SKILL):
            text = path.read_text()
            self.assertIn("about=<owner>/<repo>#<n>", text, path)
            self.assertIn("--add-label in-progress", text, path)
            self.assertIn("--remove-label in-progress", text, path)

    def test_skills_find_labels_above_the_gh_default_limit(self):
        for path in (AGENT_BOARD_SKILL, ISSUE_LIFECYCLE_SKILL):
            self.assertRegex(path.read_text(), r"gh label list[^\n]*(--limit 1000|--search)", path)

    def test_board_skill_names_the_issue_task_channel(self):
        for path in (AGENT_BOARD_SKILL, ISSUE_LIFECYCLE_SKILL):
            self.assertIn("projects/<repo>/issues", path.read_text(), path)


class Sync(unittest.TestCase):
    def run_sync(self, state, *args):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            (root / "state.json").write_text(json.dumps(state))
            (root / "log").write_text("")
            fake = root / "gh"
            fake.write_text(FAKE_GH)
            fake.chmod(0o755)
            env = {**os.environ, "PATH": f"{root}:{os.environ['PATH']}"}
            done = subprocess.run([sys.executable, str(SCRIPT), *args], env=env, capture_output=True, text=True)
            final_state = json.loads((root / "state.json").read_text())
            calls = (root / "log").read_text().splitlines()
        return done, final_state, calls

    def test_sync_creates_missing_labels_on_empty_repo(self):
        state = {"repos": {"o/empty": {"archived": False, "labels": []}}}
        done, final, _ = self.run_sync(state, "sync", "o/empty")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(final["repos"]["o/empty"]["labels"], status_labels.STATUS_LABELS)

    def test_sync_edits_outdated_labels_and_keeps_matching_ones(self):
        state = {"repos": {"o/partial": {"archived": False, "labels": [
            {"name": "needs-triage", "color": "F9D0C4", "description": "Nobody has judged it"},
            {"name": "planned", "color": "000000", "description": "old wording"},
        ]}}}
        done, final, calls = self.run_sync(state, "sync", "o/partial")
        self.assertEqual(done.returncode, 0, done.stderr)
        labels = {label["name"]: label for label in final["repos"]["o/partial"]["labels"]}
        self.assertEqual(labels["planned"], {"name": "planned", "color": "0e8a16", "description": "Will do, not now; don't start"})
        self.assertIn("label edit planned", " ".join(calls))
        self.assertNotIn("label edit needs-triage", " ".join(calls))
        self.assertNotIn("label create needs-triage", " ".join(calls))

    def test_sync_leaves_true_colors_alone_when_case_differs(self):
        state = {"repos": {"o/case": {"archived": False, "labels": [
            {"name": label["name"], "color": label["color"].lower(), "description": label["description"]}
            for label in status_labels.STATUS_LABELS
        ]}}}
        done, _, calls = self.run_sync(state, "sync", "o/case")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse([call for call in calls if call.startswith("label ") and not call.startswith("label list")], calls)

    def test_sync_leaves_other_labels_alone(self):
        state = {"repos": {"o/other": {"archived": False, "labels": [
            {"name": "bug", "color": "d73a4a", "description": "Something isn't working"},
            {"name": "scope:zubot", "color": "5319e7", "description": "ZuBug"},
        ]}}}
        done, final, _ = self.run_sync(state, "sync", "o/other")
        self.assertEqual(done.returncode, 0, done.stderr)
        names = [label["name"] for label in final["repos"]["o/other"]["labels"]]
        self.assertIn("bug", names)
        self.assertIn("scope:zubot", names)

    def test_sync_skips_archived_repo(self):
        state = {"repos": {"o/old": {"archived": True, "labels": []}}}
        done, final, calls = self.run_sync(state, "sync", "o/old")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(final["repos"]["o/old"]["labels"], [])
        self.assertFalse([call for call in calls if call.startswith("label create")], calls)
        self.assertIn("o/old: archived, skipped", done.stdout)

    def test_sync_dry_run_write_nothing(self):
        state = {"repos": {"o/empty": {"archived": False, "labels": []}}}
        done, final, calls = self.run_sync(state, "sync", "--dry-run", "o/empty")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(final["repos"]["o/empty"]["labels"], [])
        self.assertFalse([call for call in calls if call.startswith(("label create", "label edit"))], calls)
        self.assertIn("dry run: 1 repos: 8 created, 0 updated, 0 archived skipped, 0 failed", done.stdout)

    def test_sync_reports_per_repo_failure_and_continues(self):
        state = {
            "fail": ["o/broken"],
            "repos": {
                "o/broken": {"archived": False, "labels": []},
                "o/good": {"archived": False, "labels": []},
            },
        }
        done, final, _ = self.run_sync(state, "sync", "o/broken", "o/good")
        self.assertEqual(done.returncode, 1, done.stderr)
        self.assertIn("o/broken: failed:", done.stderr)
        self.assertEqual(final["repos"]["o/good"]["labels"], status_labels.STATUS_LABELS)
        self.assertIn("1 failed", done.stdout)

    def test_sync_missing_gh_is_reported_not_a_traceback(self):
        env = {**os.environ, "PATH": "/nonexistent"}
        done = subprocess.run([sys.executable, str(SCRIPT), "sync", "o/empty"], env=env, capture_output=True, text=True)
        self.assertEqual(done.returncode, 1, done.stderr)
        self.assertIn("o/empty: failed: cannot run gh", done.stderr)
        self.assertNotIn("Traceback", done.stderr)


if __name__ == "__main__":
    unittest.main()
