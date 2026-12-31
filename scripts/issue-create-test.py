#!/usr/bin/env python3
"""Tests for issue-create: label rules, gh passthrough, and failure handling."""

import importlib.machinery
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("issue-create")
loader = importlib.machinery.SourceFileLoader("status_labels", str(Path(__file__).with_name("status-labels")))
status_labels = importlib.util.module_from_spec(importlib.util.spec_from_loader("status_labels", loader))
loader.exec_module(status_labels)

STATUS = [label["name"] for label in status_labels.STATUS_LABELS]
URL = "https://github.com/o/r/issues/12"

FAKE_GH = """#!/usr/bin/env python3
import json, os, sys
root = os.path.dirname(os.path.abspath(__file__))
state_path = os.path.join(root, "state.json")
args = sys.argv[1:]
with open(os.path.join(root, "log"), "a") as log:
    log.write(json.dumps(args) + "\\n")
state = json.load(open(state_path))

def fail(message):
    sys.stderr.write(message + "\\n")
    sys.exit(1)

def repo_arg():
    return args[args.index("-R") + 1]

if args[:2] == ["label", "list"]:
    repo = repo_arg()
    if repo in state.get("fail", []):
        fail("API rate limit exceeded")
    if repo not in state["repos"]:
        fail("repository not found")
    print(json.dumps([{"name": name} for name in state["repos"][repo]["labels"]]))
elif args[:2] == ["issue", "create"]:
    if state.get("fail_create"):
        fail("could not create issue")
    payload = {"args": args}
    if "--body" in args:
        payload["body"] = args[args.index("--body") + 1]
    elif "--body-file" in args:
        with open(args[args.index("--body-file") + 1]) as handle:
            payload["body"] = handle.read()
    with open(os.path.join(root, "created.json"), "w") as handle:
        json.dump(payload, handle)
    print(state.get("url", "https://github.com/o/r/issues/12"))
else:
    fail("unexpected gh call: " + " ".join(args))
"""


def flag_values(args, flag):
    return [args[index + 1] for index, value in enumerate(args) if value == flag and index + 1 < len(args)]


def state(labels=None, **extra):
    return {"repos": {"o/r": {"labels": list(STATUS if labels is None else labels)}}, **extra}


class Command(unittest.TestCase):
    def invoke(self, *args, fixture=None, with_gh=True, body_file=None, stdin_text=None):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            (root / "state.json").write_text(json.dumps(fixture if fixture is not None else state()))
            (root / "log").write_text("")
            fake = root / "gh"
            fake.write_text(FAKE_GH)
            fake.chmod(0o755)
            if body_file is not None:
                (root / "body.md").write_text(body_file)
            resolved = [str(root / "body.md") if arg == "{body_file}" else arg for arg in args]
            env = {**os.environ, "PATH": f"{root}:{os.environ['PATH']}" if with_gh else "/nonexistent"}
            done = subprocess.run(
                [sys.executable, str(SCRIPT), *resolved],
                env=env, capture_output=True, text=True, input=stdin_text, check=False,
            )
            calls = [json.loads(line) for line in (root / "log").read_text().splitlines()]
            created = json.loads((root / "created.json").read_text()) if (root / "created.json").exists() else None
        return done, calls, created


class Labels(Command):
    def test_default_applies_needs_triage_and_never_ready_for_agent(self):
        done, _, created = self.invoke("--repo", "o/r", "--title", "Reply mail can arrive without waking the session", "--body", "## What\n\nBody")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(flag_values(created["args"], "--label"), ["needs-triage"])
        self.assertNotIn("ready-for-agent", flag_values(created["args"], "--label"))

    def test_explicit_status_label_replaces_the_default(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "needs-design", "--label", "bug",
            fixture=state(STATUS + ["bug"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(flag_values(created["args"], "--label"), ["needs-design", "bug"])

    def test_repeated_labels_are_passed_once(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "bug", "--label", "bug",
            fixture=state(STATUS + ["bug"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(flag_values(created["args"], "--label"), ["needs-triage", "bug"])

    def test_missing_repo_label_is_refused_with_guidance(self):
        done, calls, created = self.invoke("--repo", "o/r", "--title", "T", "--body", "B", "--label", "scope:zubot")
        self.assertEqual(done.returncode, 1)
        self.assertIn("'scope:zubot' does not exist in o/r", done.stderr)
        self.assertIn("gh label list", done.stderr)
        self.assertFalse([call for call in calls if call[:2] == ["issue", "create"]], calls)
        self.assertIsNone(created)

    def test_missing_status_label_points_to_sync(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "bug",
            fixture=state(["bug"]),
        )
        self.assertEqual(done.returncode, 1)
        self.assertIn("status label 'needs-triage' is missing from o/r", done.stderr)
        self.assertIn("scripts/status-labels sync o/r", done.stderr)
        self.assertFalse([call for call in calls if call[:2] == ["issue", "create"]], calls)
        self.assertIsNone(created)

    def test_planned_with_ready_for_agent_is_refused_before_any_gh_call(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B",
            "--label", "planned", "--label", "ready-for-agent",
        )
        self.assertEqual(done.returncode, 1)
        self.assertIn("planned and ready-for-agent cannot both be set", done.stderr)
        self.assertEqual(calls, [])
        self.assertIsNone(created)

    def test_ready_for_agent_is_passed_only_when_given_explicitly(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "ready-for-agent",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(flag_values(created["args"], "--label"), ["ready-for-agent"])


class BodyAndArgs(Command):
    def test_passes_title_and_body_file_to_gh(self):
        body = "## What\n\nText with `markdown` and a \"quote\".\n"
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "Plain sentence title", "--body-file", "{body_file}",
            "--label", "bug", fixture=state(STATUS + ["bug"]), body_file=body,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        args = created["args"]
        self.assertEqual(args[args.index("--title") + 1], "Plain sentence title")
        self.assertIn("--body-file", args)
        self.assertEqual(created["body"], body)
        self.assertEqual(done.stdout.strip(), URL)

    def test_passes_body_text_directly(self):
        done, _, created = self.invoke("--repo", "o/r", "--title", "T", "--body", "## What\n\nInline body")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(created["body"], "## What\n\nInline body")

    def test_passes_stdin_body_and_removes_the_temporary_file(self):
        done, _, created = self.invoke("--repo", "o/r", "--title", "T", "--body-file", "-", stdin_text="## What\n\nStdin body")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(created["body"], "## What\n\nStdin body")
        path = created["args"][created["args"].index("--body-file") + 1]
        self.assertFalse(Path(path).exists())

    def test_passes_parent_blockers_blocking_and_assignee(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B",
            "--parent", "5", "--blocked-by", "3, 4", "--blocking", "9",
            "--assignee", "me", "--assignee", "other",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        args = created["args"]
        self.assertEqual(flag_values(args, "--parent"), ["5"])
        self.assertEqual(flag_values(args, "--blocked-by"), ["3,4"])
        self.assertEqual(flag_values(args, "--blocking"), ["9"])
        self.assertEqual(flag_values(args, "--assignee"), ["me", "other"])

    def test_empty_body_is_refused_before_calling_gh(self):
        done, calls, created = self.invoke("--repo", "o/r", "--title", "T", "--body", "  \n")
        self.assertEqual(done.returncode, 1)
        self.assertIn("the body is empty", done.stderr)
        self.assertEqual(calls, [])
        self.assertIsNone(created)

    def test_missing_body_file_is_refused(self):
        done, calls, _ = self.invoke("--repo", "o/r", "--title", "T", "--body-file", "{body_file}")
        self.assertEqual(done.returncode, 1)
        self.assertIn("body file not found", done.stderr)
        self.assertEqual(calls, [])

    def test_empty_body_file_is_refused(self):
        done, calls, _ = self.invoke("--repo", "o/r", "--title", "T", "--body-file", "{body_file}", body_file="\n")
        self.assertEqual(done.returncode, 1)
        self.assertIn("body file is empty", done.stderr)
        self.assertEqual(calls, [])


class DryRunAndFailures(Command):
    def test_dry_run_prints_the_command_and_creates_nothing(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "enhancement", "--dry-run",
            fixture=state(STATUS + ["enhancement"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("issue-create: dry run: gh issue create", done.stdout)
        self.assertIn("--label needs-triage", done.stdout)
        self.assertIn("--label enhancement", done.stdout)
        self.assertFalse([call for call in calls if call[:2] == ["issue", "create"]], calls)
        self.assertIsNone(created)

    def test_github_create_failure_is_reported_without_a_url(self):
        done, _, _ = self.invoke("--repo", "o/r", "--title", "T", "--body", "B", fixture=state(fail_create=True))
        self.assertEqual(done.returncode, 1)
        self.assertEqual(done.stdout, "")
        self.assertIn("gh issue create failed: could not create issue", done.stderr)

    def test_label_list_failure_is_reported_and_creates_nothing(self):
        done, calls, created = self.invoke("--repo", "o/r", "--title", "T", "--body", "B", fixture=state(fail=["o/r"]))
        self.assertEqual(done.returncode, 1)
        self.assertIn("gh label list failed: API rate limit exceeded", done.stderr)
        self.assertEqual(len(calls), 1)
        self.assertIsNone(created)

    def test_missing_gh_is_reported_without_a_traceback(self):
        done, _, _ = self.invoke("--repo", "o/r", "--title", "T", "--body", "B", with_gh=False)
        self.assertEqual(done.returncode, 1)
        self.assertIn("cannot run gh", done.stderr)
        self.assertNotIn("Traceback", done.stderr)

    def test_bad_usage_exits_2(self):
        for args in [
            [],
            ["--repo", "o/r", "--title", "T"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--body-file", "/tmp/x"],
            ["--repo", "not a repo", "--title", "T", "--body", "x"],
            ["--repo", "o/r", "--title", " ", "--body", "x"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--parent", "abc"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--parent", "1,2"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--parent", "0"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--blocked-by", "1,x"],
        ]:
            done = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, env={"PATH": "/nonexistent"})
            self.assertEqual(done.returncode, 2, args)


class FlatDeploy(unittest.TestCase):
    def test_runs_from_a_flat_copy_with_status_labels_next_to_it(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            shutil.copy(SCRIPT, root / "issue-create")
            shutil.copy(SCRIPT.with_name("status-labels"), root / "status-labels")
            (root / "issue-create").chmod(0o755)
            (root / "state.json").write_text(json.dumps(state()))
            (root / "log").write_text("")
            fake = root / "gh"
            fake.write_text(FAKE_GH)
            fake.chmod(0o755)
            env = {**os.environ, "PATH": f"{root}:{os.environ['PATH']}"}
            done = subprocess.run(
                [sys.executable, str(root / "issue-create"), "--repo", "o/r", "--title", "T", "--body", "B"],
                env=env, capture_output=True, text=True, check=False,
            )
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(done.stdout.strip(), URL)


if __name__ == "__main__":
    unittest.main()
