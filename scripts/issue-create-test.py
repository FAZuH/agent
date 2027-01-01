#!/usr/bin/env python3
"""Tests for issue-create: compatibility alias over `gh-agent issue create`."""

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
needs_stdin = "--body-file" in args and "-" in args
stdin_data = sys.stdin.read() if needs_stdin else ""
with open(os.path.join(root, "log"), "a") as log:
    log.write(json.dumps({"args": args, "stdin": stdin_data}) + "\\n")
state = json.load(open(state_path))

def fail(message):
    sys.stderr.write(message + "\\n")
    sys.exit(1)

def option(name):
    return args[args.index(name) + 1] if name in args else None

def option_all(name):
    return [args[i + 1] for i, value in enumerate(args) if value == name and i + 1 < len(args)]

if args[:3] == ["api", "user", "--jq"]:
    login = state.get("login", "FAZuH")
    if login is None:
        fail("not logged into any GitHub hosts")
    print(login)
elif args[:2] == ["label", "list"]:
    repo = option("-R")
    if repo in state.get("fail", []):
        fail("API rate limit exceeded")
    if repo not in state["repos"]:
        fail("repository not found")
    labels = []
    for entry in state["repos"][repo]["labels"]:
        if isinstance(entry, str):
            labels.append({"name": entry, "color": "", "description": ""})
        else:
            labels.append(entry)
    print(json.dumps(labels))
elif args[:2] == ["issue", "create"]:
    if state.get("fail_create"):
        fail("could not create issue")
    payload = {"args": args, "body": stdin_data or option("--body") or ""}
    with open(os.path.join(root, "created.json"), "w") as handle:
        json.dump(payload, handle)
    print(state.get("url", "https://github.com/o/r/issues/12"))
else:
    fail("unexpected gh call: " + " ".join(args))
"""


def flag_values(args, flag):
    return [args[index + 1] for index, value in enumerate(args) if value == flag and index + 1 < len(args)]


def state(labels=None, **extra):
    return {
        "login": "FAZuH",
        "repos": {"o/r": {"labels": list(STATUS if labels is None else labels)}},
        **extra,
    }


class Command(unittest.TestCase):
    def invoke(self, *args, fixture=None, with_gh=True, body_file=None, stdin_text=None, script=None):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            (root / "state.json").write_text(json.dumps(fixture if fixture is not None else state()))
            (root / "log").write_text("")
            fixed = list(args)
            if body_file is not None:
                (root / "body.md").write_text(body_file)
                fixed = [str(root / "body.md") if arg == "{body_file}" else arg for arg in fixed]
            if with_gh:
                fake = root / "gh"
                fake.write_text(FAKE_GH)
                fake.chmod(0o755)
                env = {k: v for k, v in os.environ.items() if k not in ("GH_TOKEN", "GITHUB_TOKEN", "ZUBOT_TOKEN_HELPER")}
                env["PATH"] = f"{root}:/usr/bin:/bin"
            else:
                env = {"PATH": "/nonexistent"}
            done = subprocess.run(
                [sys.executable, str(script or SCRIPT), *fixed],
                env=env, capture_output=True, text=True, input=stdin_text, check=False,
            )
            calls = [json.loads(line) for line in (root / "log").read_text().splitlines() if line.strip()]
            created = json.loads((root / "created.json").read_text()) if (root / "created.json").exists() else None
        return done, calls, created


class Labels(Command):
    def test_explicit_status_label_becomes_state_and_keeps_custom_labels(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned", "--label", "bug",
            fixture=state(STATUS + ["bug"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(flag_values(created["args"], "--label"), ["planned", "bug"])
        self.assertEqual(done.stdout.strip(), URL)

    def test_calls_without_state_now_fail(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B",
            fixture=state(STATUS + ["bug"]),
        )
        self.assertEqual(done.returncode, 2)
        self.assertIn("--state is required", done.stderr)
        self.assertEqual(calls, [])
        self.assertIsNone(created)

    def test_two_status_labels_are_refused(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B",
            "--label", "planned", "--label", "ready-for-agent",
        )
        self.assertEqual(done.returncode, 2)
        self.assertEqual(calls, [])
        self.assertIsNone(created)

    def test_equals_form_and_ready_for_agent(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label=ready-for-agent",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(flag_values(created["args"], "--label"), ["ready-for-agent"])

    def test_in_progress_is_use_claim(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "in-progress",
        )
        self.assertEqual(done.returncode, 1)
        self.assertIn("created only by issue claim", done.stderr)
        self.assertEqual(calls, [])
        self.assertIsNone(created)

    def test_repeated_labels_are_passed_once(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B",
            "--label", "planned", "--label", "bug", "--label", "bug",
            fixture=state(STATUS + ["bug"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(flag_values(created["args"], "--label"), ["planned", "bug"])

    def test_missing_repo_label_is_refused_with_guidance(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B",
            "--label", "planned", "--label", "scope:zubot",
        )
        self.assertEqual(done.returncode, 1)
        self.assertIn("'scope:zubot' does not exist in o/r", done.stderr)
        self.assertIn("gh label list", done.stderr)
        self.assertFalse([call for call in calls if call["args"][:2] == ["issue", "create"]], calls)
        self.assertIsNone(created)

    def test_missing_status_label_points_to_sync(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned", "--label", "bug",
            fixture=state(["bug"]),
        )
        self.assertEqual(done.returncode, 1)
        self.assertIn("status label 'planned' is missing from o/r", done.stderr)
        self.assertIn("gh-agent labels sync o/r", done.stderr)
        self.assertFalse([call for call in calls if call["args"][:2] == ["issue", "create"]], calls)
        self.assertIsNone(created)


class BodyAndArgs(Command):
    def test_passes_title_and_body_file_to_gh(self):
        body = "## What\n\nText with `markdown` and a \"quote\".\n"
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "Plain sentence title", "--body-file", "{body_file}",
            "--label", "planned", "--label", "bug",
            fixture=state(STATUS + ["bug"]), body_file=body,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        args = created["args"]
        self.assertEqual(args[args.index("--title") + 1], "Plain sentence title")
        self.assertIn("--body-file", args)
        self.assertEqual(created["body"], body)
        self.assertEqual(done.stdout.strip(), URL)

    def test_passes_body_text_directly(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "## What\n\nInline body", "--label", "planned",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(created["body"], "## What\n\nInline body")

    def test_passes_stdin_body(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body-file", "-", "--label", "planned",
            stdin_text="## What\n\nStdin body",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(created["body"], "## What\n\nStdin body")

    def test_passes_parent_blockers_blocking_and_assignee(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned",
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
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "  \n", "--label", "planned",
        )
        self.assertEqual(done.returncode, 1)
        self.assertIn("the body is empty", done.stderr)
        self.assertEqual(calls, [])
        self.assertIsNone(created)

    def test_missing_body_file_is_refused(self):
        done, calls, _ = self.invoke(
            "--repo", "o/r", "--title", "T", "--body-file", "{body_file}", "--label", "planned",
        )
        self.assertEqual(done.returncode, 1)
        self.assertIn("body file not found", done.stderr)
        self.assertEqual(calls, [])

    def test_empty_body_file_is_refused(self):
        done, calls, _ = self.invoke(
            "--repo", "o/r", "--title", "T", "--body-file", "{body_file}", "--label", "planned",
            body_file="\n",
        )
        self.assertEqual(done.returncode, 1)
        self.assertIn("body file is empty", done.stderr)
        self.assertEqual(calls, [])


class DryRunAndFailures(Command):
    def test_dry_run_creates_nothing(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B",
            "--label", "planned", "--label", "bug", "--dry-run",
            fixture=state(STATUS + ["bug"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("dry run: issue create o/r", done.stdout)
        self.assertIn("--state planned", done.stdout)
        self.assertFalse([call for call in calls if call["args"][:2] == ["issue", "create"]], calls)
        self.assertIsNone(created)

    def test_github_create_failure_is_reported_without_a_url(self):
        done, _, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned",
            fixture=state(fail_create=True),
        )
        self.assertEqual(done.returncode, 4)
        self.assertEqual(done.stdout, "")
        self.assertIn("gh issue create failed: could not create issue", done.stderr)
        self.assertIsNone(created)

    def test_label_list_failure_is_reported_and_creates_nothing(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned",
            fixture=state(fail=["o/r"]),
        )
        self.assertEqual(done.returncode, 4)
        self.assertIn("gh label list failed: API rate limit exceeded", done.stderr)
        self.assertFalse([call for call in calls if call["args"][:2] == ["issue", "create"]], calls)
        self.assertIsNone(created)

    def test_wrong_login_is_refused(self):
        done, calls, created = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned",
            fixture=state(login="someone"),
        )
        self.assertEqual(done.returncode, 3)
        self.assertIn("FAZuH", done.stderr)
        self.assertEqual(len(calls), 1)
        self.assertIsNone(created)

    def test_missing_gh_is_reported_without_a_traceback(self):
        done, _, _ = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned", with_gh=False,
        )
        self.assertEqual(done.returncode, 4)
        self.assertIn("cannot run gh", done.stderr)
        self.assertNotIn("Traceback", done.stderr)

    def test_bad_usage_exits_2(self):
        for args in [
            [],
            ["--repo", "o/r", "--title", "T", "--label", "planned"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--body-file", "/tmp/x", "--label", "planned"],
            ["--repo", "not a repo", "--title", "T", "--body", "x", "--label", "planned"],
            ["--repo", "o/r", "--title", " ", "--body", "x", "--label", "planned"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--label", "planned", "--parent", "abc"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--label", "planned", "--parent", "1,2"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--label", "planned", "--parent", "0"],
            ["--repo", "o/r", "--title", "T", "--body", "x", "--label", "planned", "--blocked-by", "1,x"],
        ]:
            done = subprocess.run(
                [sys.executable, str(SCRIPT), *args],
                capture_output=True, text=True, env={"PATH": "/nonexistent"},
            )
            self.assertEqual(done.returncode, 2, args)


class FlatDeploy(unittest.TestCase):
    def test_runs_from_a_flat_copy_with_siblings_next_to_it(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            for name in ("issue-create", "gh-agent", "status-labels"):
                shutil.copy(SCRIPT.with_name(name), root / name)
            (root / "issue-create").chmod(0o755)
            (root / "gh-agent").chmod(0o755)
            (root / "state.json").write_text(json.dumps(state(STATUS + ["bug"])))
            (root / "log").write_text("")
            fake = root / "gh"
            fake.write_text(FAKE_GH)
            fake.chmod(0o755)
            env = {k: v for k, v in os.environ.items() if k not in ("GH_TOKEN", "GITHUB_TOKEN", "ZUBOT_TOKEN_HELPER")}
            env["PATH"] = f"{root}:/usr/bin:/bin"
            done = subprocess.run(
                [
                    sys.executable, str(root / "issue-create"),
                    "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned", "--label", "bug",
                ],
                env=env, capture_output=True, text=True, check=False,
            )
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(done.stdout.strip(), URL)


if __name__ == "__main__":
    unittest.main()
