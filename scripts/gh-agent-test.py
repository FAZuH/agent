#!/usr/bin/env python3
"""Tests for gh-agent: global plumbing, reads, issue workflow, labels, alias."""

import importlib.machinery
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("gh-agent")
ISSUE_CREATE = Path(__file__).with_name("issue-create")
STATUS_LABELS = Path(__file__).with_name("status-labels")
loader = importlib.machinery.SourceFileLoader("gh_agent", str(SCRIPT))
gh_agent = importlib.util.module_from_spec(importlib.util.spec_from_loader("gh_agent", loader))
loader.exec_module(gh_agent)

CANON = [label["name"] for label in gh_agent.STATUS_LABELS]
TOKEN = "ztok-test-sentinel"

FAKE_GH_TEMPLATE = r'''#!@PYTHON@
import json, os, re, sys

root = os.path.dirname(os.path.abspath(__file__))
state_path = os.path.join(root, "state.json")
args = sys.argv[1:]
needs_stdin = ("--input" in args and "-" in args) or ("--body-file" in args and "-" in args)
stdin_data = sys.stdin.read() if needs_stdin else ""
with open(os.path.join(root, "log"), "a") as log:
    log.write(json.dumps({"args": args, "gh_token": os.environ.get("GH_TOKEN", ""), "stdin": stdin_data}) + "\n")

with open(state_path) as handle:
    state = json.load(handle)

def save():
    with open(state_path, "w") as handle:
        json.dump(state, handle)

def fail(message):
    sys.stderr.write(message + "\n")
    sys.exit(1)

def option(name, default=None):
    if name in args:
        index = args.index(name)
        if index + 1 < len(args):
            return args[index + 1]
    return default

def option_all(name):
    values = []
    for index, value in enumerate(args):
        if value == name and index + 1 < len(args):
            values.append(args[index + 1])
    return values

def repo_arg():
    return option("-R") or option("--repo")

def labels_field(names):
    out = []
    for name in names:
        if isinstance(name, dict):
            out.append(name)
        else:
            out.append({"name": name})
    return out

def label_names(value):
    names = []
    for item in value or []:
        if isinstance(item, dict):
            names.append(item.get("name"))
        elif isinstance(item, str):
            names.append(item)
    return [name for name in names if isinstance(name, str)]

def issue_obj(repo, number):
    return state.setdefault("issues", {}).setdefault(repo, {}).get(str(number))

def issue_view_obj(repo, number, consume_readback=True):
    data = issue_obj(repo, number)
    if data is None:
        fail("issue not found")
    out = dict(data)
    out.setdefault("number", int(number))
    out.setdefault("url", "https://github.com/%s/issues/%s" % (repo, number))
    out["labels"] = labels_field(data.get("labels", []))
    out.setdefault("state", "OPEN")
    out.setdefault("stateReason", None)
    out.setdefault("title", "")
    out.setdefault("body", "")
    out.setdefault("author", {"login": "FAZuH"})
    assignees = data.get("assignees", [])
    out["assignees"] = [{"login": a} if isinstance(a, str) else a for a in assignees]
    out.setdefault("parent", None)
    out.setdefault("blockedBy", {"nodes": []})
    out.setdefault("blocking", {"nodes": []})
    out.setdefault("subIssues", {"nodes": []})
    out.setdefault("comments", [])
    out.setdefault("createdAt", "2027-01-01T00:00:00Z")
    out.setdefault("updatedAt", "2027-01-01T00:00:00Z")
    for key in ("blockedBy", "blocking", "subIssues"):
        value = out.get(key)
        if isinstance(value, dict) and isinstance(value.get("nodes"), list):
            for node in value["nodes"]:
                if isinstance(node, dict) and "state" not in node:
                    node["state"] = "OPEN"
    if consume_readback and state.get("pending_readback") is not None:
        override = state.pop("pending_readback")
        if isinstance(override, dict):
            out.update(override)
            if "labels" in override:
                out["labels"] = labels_field(override["labels"])
        save()
    return out

def check_write_fault_before():
    if state.get("fault") == "fail_before":
        state["fault"] = None
        save()
        fail("injected failure before write")

def finish_write():
    if state.get("fault") == "applied_error":
        state["fault"] = None
        save()
        fail("injected failure after write")
    rb = state.get("readback_on_write")
    if isinstance(rb, dict):
        state["pending_readback"] = rb
        state["readback_on_write"] = None
        save()

def apply_issue_fields(repo, number, payload):
    issue = issue_obj(repo, number)
    if issue is None:
        fail("issue not found")
    if "state" in payload:
        issue["state"] = str(payload["state"]).upper()
    if "state_reason" in payload:
        issue["stateReason"] = str(payload["state_reason"]).upper()
    if "labels" in payload:
        issue["labels"] = label_names(payload["labels"])
    if "body" in payload:
        issue["body"] = payload["body"]
    if "title" in payload:
        issue["title"] = payload["title"]
    if "assignees" in payload:
        issue["assignees"] = list(payload["assignees"])
    save()

def repo_info(repo):
    repos = state.get("repos", {})
    if repo in state.get("fail_repos", []) or repo not in repos:
        fail("repository not found")
    info = repos[repo]
    return {
        "nameWithOwner": repo,
        "url": "https://github.com/%s" % repo,
        "defaultBranchRef": {"name": info.get("defaultBranch", "main")},
        "isArchived": bool(info.get("archived", False)),
    }

if args[:3] == ["api", "user", "--jq"]:
    login = state.get("login", "FAZuH")
    if login is None or state.get("auth_fail"):
        fail("not logged into any GitHub hosts")
    print(login)
    sys.exit(0)

if args[:2] == ["repo", "view"]:
    repo = None
    for token in args[2:]:
        if token.startswith("-"):
            break
        repo = token
        break
    if repo is None:
        repo = state.get("default_repo")
    print(json.dumps(repo_info(repo)))
    sys.exit(0)

if args[:1] == ["search"]:
    kind = args[1] if len(args) > 1 else ""
    if state.get("fail_search"):
        fail("search failed")
    print(json.dumps(state.get("search", {}).get(kind, [])))
    sys.exit(0)

if args[:2] == ["label", "list"]:
    repo = repo_arg()
    if state.get("fail_label_list") or repo in state.get("fail_repos", []):
        fail("API rate limit exceeded")
    info = state.get("repos", {}).get(repo)
    if info is None:
        fail("repository not found")
    labels = []
    for entry in info.get("labels", []):
        if isinstance(entry, str):
            labels.append({"name": entry, "color": "000000", "description": ""})
        else:
            labels.append(entry)
    print(json.dumps(labels))
    sys.exit(0)

if args[:2] == ["label", "create"]:
    repo = repo_arg()
    if repo in state.get("fail_repos", []) or state.get("fail_label_op"):
        fail("label create failed")
    name = args[2]
    info = state["repos"][repo]
    labels = info.setdefault("labels", [])
    labels = [label for label in labels if (label if isinstance(label, str) else label["name"]) != name]
    labels.append({"name": name, "color": option("--color", ""), "description": option("--description", "")})
    info["labels"] = labels
    save()
    sys.exit(0)

if args[:2] == ["label", "edit"]:
    repo = repo_arg()
    if repo in state.get("fail_repos", []) or state.get("fail_label_op"):
        fail("label edit failed")
    name = args[2]
    info = state["repos"][repo]
    labels = []
    for entry in info.setdefault("labels", []):
        if isinstance(entry, str):
            entry = {"name": entry, "color": "", "description": ""}
        if entry.get("name") == name:
            entry = {"name": name, "color": option("--color", entry.get("color", "")), "description": option("--description", entry.get("description", ""))}
        labels.append(entry)
    info["labels"] = labels
    save()
    sys.exit(0)

if args[:2] == ["issue", "view"]:
    number = args[2]
    repo = repo_arg()
    if state.get("fail_read"):
        fail("issue read failed")
    print(json.dumps(issue_view_obj(repo, number)))
    sys.exit(0)

if args[:2] == ["issue", "list"]:
    repo = repo_arg()
    if state.get("fail_issue_list"):
        fail("issue list failed")
    if "issue_list" in state:
        print(json.dumps(state["issue_list"]))
        sys.exit(0)
    wanted_state = (option("--state", "open") or "open").lower()
    wanted_labels = option_all("--label")
    items = []
    for number, issue in state.get("issues", {}).get(repo, {}).items():
        state_value = issue.get("state", "OPEN").lower()
        if wanted_state != "all" and state_value != wanted_state:
            continue
        names = label_names(issue.get("labels", []))
        if any(label not in names for label in wanted_labels):
            continue
        items.append({
            "number": int(number),
            "title": issue.get("title", ""),
            "state": issue.get("state", "OPEN"),
            "labels": labels_field(names),
            "url": issue.get("url", "https://github.com/%s/issues/%s" % (repo, number)),
            "updatedAt": issue.get("updatedAt", "2027-01-01T00:00:00Z"),
        })
    print(json.dumps(items))
    sys.exit(0)

if args[:2] == ["issue", "create"]:
    if state.get("fail_create"):
        fail("could not create issue")
    check_write_fault_before()
    repo = repo_arg()
    issues = state.setdefault("issues", {}).setdefault(repo, {})
    number = max([int(key) for key in issues] or [0]) + 1
    labels = option_all("--label")
    issue = {
        "state": "OPEN",
        "stateReason": None,
        "title": option("--title", ""),
        "body": stdin_data,
        "labels": labels,
        "assignees": option_all("--assignee"),
    }
    if option("--parent") is not None:
        parent_number = int(option("--parent"))
        issue["parent"] = {"number": parent_number, "url": "https://github.com/%s/issues/%d" % (repo, parent_number), "state": "OPEN"}
    blocked = option("--blocked-by")
    if blocked:
        issue["blockedBy"] = {"nodes": [{"number": int(part), "state": "OPEN", "url": "https://github.com/%s/issues/%s" % (repo, part)} for part in blocked.split(",")]}
    blocking = option("--blocking")
    if blocking:
        issue["blocking"] = {"nodes": [{"number": int(part), "state": "OPEN", "url": "https://github.com/%s/issues/%s" % (repo, part)} for part in blocking.split(",")]}
    issues[str(number)] = issue
    save()
    finish_write()
    print("https://github.com/%s/issues/%d" % (repo, number))
    sys.exit(0)

if args[:2] == ["issue", "edit"]:
    number = args[2]
    repo = repo_arg()
    if state.get("fail_edit"):
        fail("issue edit failed")
    page = issue_obj(repo, number)
    if page is None:
        fail("issue not found")
    check_write_fault_before()
    parent = option("--parent")
    if parent is not None:
        page["parent"] = {"number": int(parent), "url": "https://github.com/%s/issues/%s" % (repo, parent), "state": "OPEN"}
    if "--remove-parent" in args:
        page["parent"] = None
    for flag, key in (("--add-blocked-by", "blockedBy"), ("--add-blocking", "blocking")):
        values = []
        for raw in option_all(flag):
            values += [part for part in raw.split(",") if part]
        if values:
            field = page.setdefault(key, {"nodes": []})
            nodes = field.setdefault("nodes", [])
            have = {str(node.get("number")) for node in nodes if isinstance(node, dict)}
            for value in values:
                if value not in have:
                    nodes.append({"number": int(value), "state": "OPEN", "url": "https://github.com/%s/issues/%s" % (repo, value)})
                    have.add(value)
    for flag, key in (("--remove-blocked-by", "blockedBy"), ("--remove-blocking", "blocking")):
        drop = set()
        for raw in option_all(flag):
            drop.update(part for part in raw.split(",") if part)
        if drop and key in page:
            page[key]["nodes"] = [node for node in page[key].get("nodes", []) if str(node.get("number")) not in drop]
    save()
    finish_write()
    sys.exit(0)

if args[:2] == ["pr", "view"]:
    number = args[2]
    repo = repo_arg()
    prs = state.get("prs", {}).get(repo, {})
    if str(number) not in prs:
        fail("pull request not found")
    data = dict(prs[str(number)])
    data.setdefault("number", int(number))
    data.setdefault("url", "https://github.com/%s/pull/%s" % (repo, number))
    if "labels" in data:
        data["labels"] = labels_field(data["labels"])
    print(json.dumps(data))
    sys.exit(0)

if args[:2] == ["pr", "list"]:
    if state.get("fail_pr_list"):
        fail("pr list failed")
    print(json.dumps(state.get("pr_list", [])))
    sys.exit(0)

if args[:2] == ["pr", "diff"]:
    if state.get("fail_pr_diff"):
        fail("pr diff failed")
    if "--name-only" in args:
        sys.stdout.write(state.get("pr_diff_files", "a.py\nb.py\n"))
    else:
        sys.stdout.write(state.get("pr_diff", "diff --git a/a.py b/a.py\n"))
    sys.exit(0)

if args[:1] == ["api"]:
    method = option("--method")
    path = None
    for index, value in enumerate(args):
        if value in ("--method", "--paginate", "--slurp", "--jq", "--input"):
            continue
        if value.startswith("-"):
            continue
        if index > 0 and args[index - 1] in ("--method", "--jq"):
            continue
        if method is not None or "repos/" in value or value.startswith("repos"):
            candidate = value
            if candidate.startswith("repos/") or (path is None and method is not None):
                path = candidate
                if candidate.startswith("repos/"):
                    break
    if path is None:
        for value in args[1:]:
            if not value.startswith("-") and value not in ("GET", "POST", "PUT", "PATCH"):
                path = value
                break
    comments_match = re.match(r"repos/([^/]+/[^/]+)/issues/([0-9]+)/comments", path or "")
    issue_labels_match = re.match(r"repos/([^/]+/[^/]+)/issues/([0-9]+)/labels", path or "")
    issue_match = re.match(r"repos/([^/]+/[^/]+)/issues/([0-9]+)$", path or "")
    if method is None and comments_match:
        repo, number = comments_match.group(1), comments_match.group(2)
        issue = issue_obj(repo, number)
        if issue is None:
            fail("issue not found")
        if state.get("fail_comments"):
            fail("comments failed")
        comments = issue.get("comments", [])
        print(json.dumps([comments]))
        sys.exit(0)
    if method == "GET":
        if state.get("fail_api_get"):
            fail("api get failed")
        if state.get("api_get_output") is not None:
            sys.stdout.write(state["api_get_output"])
        else:
            print(json.dumps({"method": "GET", "path": path}))
        sys.exit(0)
    if method == "PUT" and issue_labels_match:
        if state.get("fail_write"):
            fail("label write failed")
        repo, number = issue_labels_match.group(1), issue_labels_match.group(2)
        issue = issue_obj(repo, number)
        if issue is None:
            fail("issue not found")
        payload = json.loads(stdin_data)
        check_write_fault_before()
        issue["labels"] = label_names(payload.get("labels", []))
        save()
        finish_write()
        print(json.dumps({"labels": labels_field(issue["labels"])}))
        sys.exit(0)
    if method == "PATCH" and issue_match:
        if state.get("fail_write"):
            fail("issue write failed")
        repo, number = issue_match.group(1), issue_match.group(2)
        payload = json.loads(stdin_data)
        check_write_fault_before()
        apply_issue_fields(repo, number, payload)
        finish_write()
        print(json.dumps(issue_view_obj(repo, number, False)))
        sys.exit(0)
    if method == "POST" and comments_match:
        if state.get("fail_write"):
            fail("comment write failed")
        repo, number = comments_match.group(1), comments_match.group(2)
        issue = issue_obj(repo, number)
        if issue is None:
            fail("issue not found")
        payload = json.loads(stdin_data)
        check_write_fault_before()
        author = state.get("comment_author")
        if author is None:
            author = "zubot-jr[bot]" if os.environ.get("GH_TOKEN") else "FAZuH"
        user_type = "Bot" if author.endswith("[bot]") else "User"
        comments = issue.setdefault("comments", [])
        new_id = 100 + len(comments)
        comment = {"id": new_id, "body": payload.get("body", ""), "html_url": "https://github.com/%s/issues/%s#issuecomment-%d" % (repo, number, new_id), "user": {"login": author, "type": user_type}}
        comments.append(comment)
        save()
        finish_write()
        print(json.dumps(comment))
        sys.exit(0)
    fail("unexpected gh api call: " + " ".join(args))

fail("unexpected gh call: " + " ".join(args))
'''


def fake_gh(python=sys.executable):
    return FAKE_GH_TEMPLATE.replace("@PYTHON@", python)


def issue(number, labels=(), state="OPEN", **extra):
    return {
        "number": number,
        "state": state,
        "stateReason": extra.pop("stateReason", "COMPLETED" if state == "CLOSED" else None),
        "title": extra.pop("title", f"Issue {number}"),
        "body": extra.pop("body", ""),
        "labels": list(labels),
        "assignees": extra.pop("assignees", []),
        **extra,
    }


def repo_labels(extra=()):
    labels = [dict(label) for label in gh_agent.STATUS_LABELS]
    for name in extra:
        labels.append({"name": name, "color": "ededed", "description": "custom"})
    return labels


def base_state(labels=None, issues=None, **extra):
    state = {
        "login": "FAZuH",
        "default_repo": "o/r",
        "repos": {
            "o/r": {"labels": repo_labels(("bug", "enhancement", "scope:x")) if labels is None else labels, "archived": False},
        },
        "issues": {"o/r": {str(k): v for k, v in (issues or {}).items()}},
    }
    state.update(extra)
    return state


class Harness(unittest.TestCase):
    def invoke(self, *args, fixture=None, with_gh=True, mint=True, helper=None, stdin_text=None, cwd_root=False, script=None):
        with tempfile.TemporaryDirectory() as root_name:
            root = Path(root_name)
            (root / "state.json").write_text(json.dumps(fixture if fixture is not None else base_state()))
            (root / "log").write_text("")
            if with_gh:
                fake = root / "gh"
                fake.write_text(fake_gh())
                fake.chmod(0o755)
            if mint:
                mint_script = root / "zubot-token"
                if helper is not None:
                    mint_script.write_text(helper)
                else:
                    mint_script.write_text("#!/bin/sh\necho " + TOKEN + "\n")
                mint_script.chmod(0o755)
            env = {k: v for k, v in os.environ.items() if k not in ("GH_TOKEN", "GITHUB_TOKEN", "ZUBOT_TOKEN_HELPER")}
            if with_gh:
                env["PATH"] = f"{root}:/usr/bin:/bin"
            else:
                env["PATH"] = "/nonexistent"
            if cwd_root:
                cwd = str(root)
            else:
                cwd = str(Path(__file__).parent)
            done = subprocess.run(
                [sys.executable, str(script or SCRIPT), *args],
                env=env,
                capture_output=True,
                text=True,
                input=stdin_text,
                cwd=cwd,
                check=False,
            )
            log = []
            for line in (root / "log").read_text().splitlines():
                if line.strip():
                    log.append(json.loads(line))
            final = json.loads((root / "state.json").read_text())
            return done, log, final

    def json_of(self, done):
        try:
            return json.loads(done.stdout)
        except json.JSONDecodeError as error:
            self.fail(f"stdout is not JSON: {done.stdout!r} stderr={done.stderr!r} ({error})")


def api_calls(log):
    return [entry["args"] for entry in log if entry["args"][:1] == ["api"]]


def write_calls(log):
    calls = []
    for args in api_calls(log):
        if "--method" in args and args[args.index("--method") + 1] in ("PUT", "PATCH", "POST"):
            calls.append(args)
    return calls


class GlobalPlumbing(Harness):
    def test_json_success_envelope_labels_list(self):
        done, log, _ = self.invoke("--json", "labels", "list")
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["action"], "labels.list")
        self.assertEqual([label["name"] for label in payload["data"]["labels"]], CANON)
        self.assertEqual(log, [])

    def test_json_error_envelope_unknown_flag(self):
        done, _, _ = self.invoke("--json", "issue", "view", "1", "--bogus")
        self.assertEqual(done.returncode, 2)
        payload = self.json_of(done)
        self.assertFalse(payload["ok"])
        self.assertIn("code", payload["error"])
        self.assertIn("reasons", payload["error"])

    def test_unknown_command_and_bad_number_exit_2(self):
        for args in [["bogus"], ["issue", "claim"], ["issue", "claim", "x"], ["issue", "status", "set", "1"]]:
            done, _, _ = self.invoke(*args)
            self.assertEqual(done.returncode, 2, args)

    def test_usage_error_json_still_emits_envelope(self):
        done, _, _ = self.invoke("--repo", "bad repo", "--json", "issue", "list")
        self.assertEqual(done.returncode, 2)
        payload = self.json_of(done)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "usage")

    def test_text_error_goes_to_stderr(self):
        done, _, _ = self.invoke("issue", "view", "9")
        self.assertEqual(done.returncode, 4)
        self.assertEqual(done.stdout, "")
        self.assertIn("gh-agent:", done.stderr)
        self.assertNotIn("Traceback", done.stderr)

    def test_default_repo_from_current_checkout(self):
        done, log, final = self.invoke(
            "--json", "issue", "create", "--title", "T", "--body", "B", "--state", "planned",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["repo"], "o/r")
        self.assertTrue(any(entry["args"][:3] == ["repo", "view", "--json"] for entry in log))
        self.assertEqual(final["issues"]["o/r"]["1"]["labels"], ["planned"])

    def test_url_selector_resolves_repo_and_mismatch_refused(self):
        fixture = base_state(issues={7: issue(7, ["ready-for-agent"])})
        done, log, _ = self.invoke("--json", "issue", "view", "https://github.com/o/r/issues/7", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["repo"], "o/r")
        self.assertEqual(payload["number"], 7)
        done, _, _ = self.invoke("--repo", "o/r", "issue", "view", "https://github.com/x/y/issues/7")
        self.assertEqual(done.returncode, 2)

    def test_bad_url_selector_exit_2(self):
        for selector in ["https://example.com/o/r/issues/1", "https://github.com/o/r/pull/1"]:
            done, _, _ = self.invoke("issue", "view", selector)
            self.assertEqual(done.returncode, 2, selector)

    def test_fazuh_login_checked_for_writes(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage"])}, login="someone")
        done, log, final = self.invoke("--json", "issue", "status", "set", "1", "planned", fixture=fixture)
        self.assertEqual(done.returncode, 3)
        payload = self.json_of(done)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "auth_error")
        self.assertEqual(final["issues"]["o/r"]["1"]["labels"], ["needs-triage"])
        self.assertEqual(write_calls(log), [])

    def test_missing_gh_auth_exits_3(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage"])}, auth_fail=True)
        done, _, _ = self.invoke("issue", "status", "set", "1", "planned", fixture=fixture)
        self.assertEqual(done.returncode, 3)

    def test_dry_run_writes_nothing_for_status_and_close(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage"], body="- [ ] a")})
        for args in [
            ["--json", "--dry-run", "issue", "status", "set", "1", "planned"],
            ["--json", "--dry-run", "issue", "close", "1", "--tick-criteria"],
        ]:
            done, log, final = self.invoke(*args, fixture=fixture)
            self.assertEqual(done.returncode, 0, args)
            payload = self.json_of(done)
            self.assertTrue(payload["dry_run"])
            self.assertEqual(write_calls(log), [])
            self.assertEqual(final["issues"]["o/r"]["1"]["labels"], ["needs-triage"])
            self.assertEqual(final["issues"]["o/r"]["1"]["state"], "OPEN")

    def test_dry_run_json_has_no_body_text(self):
        body = "secret body text"
        done, _, _ = self.invoke(
            "--json", "--dry-run", "issue", "create", "--title", "T", "--body", body, "--state", "planned",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertNotIn(body, done.stdout)

    def test_no_token_in_argv_output_or_json(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage"])})
        done, log, final = self.invoke("--json", "issue", "comment", "1", "--body", "hello", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertNotIn(TOKEN, done.stdout)
        self.assertNotIn(TOKEN, done.stderr)
        for entry in log:
            self.assertNotIn(TOKEN, " ".join(entry["args"]))
        post_lines = [entry for entry in log if "--method" in entry["args"] and "POST" in entry["args"]]
        self.assertEqual(len(post_lines), 1)
        self.assertEqual(post_lines[0]["gh_token"], TOKEN)
        self.assertEqual(len(final["issues"]["o/r"]["1"]["comments"]), 1)

    def test_missing_helper_exits_3_without_leaking(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage"])})
        done, _, _ = self.invoke("issue", "comment", "1", "--body", "hello", fixture=fixture, mint=False)
        self.assertEqual(done.returncode, 3)
        self.assertIn("ZUBOT_TOKEN_HELPER", done.stderr)
        done, _, _ = self.invoke(
            "issue", "comment", "1", "--body", "hello", fixture=fixture,
            helper="#!/bin/sh\necho helper-secret >&2\nexit 1\n",
        )
        self.assertEqual(done.returncode, 3)
        self.assertNotIn("helper-secret", done.stderr)
        self.assertNotIn("helper-secret", done.stdout)

    def test_empty_body_refused_before_gh(self):
        for args in [
            ["issue", "create", "--title", "T", "--body", "  \n", "--state", "planned"],
            ["issue", "edit", "1", "--body", "  "],
            ["issue", "comment", "1", "--body", "  "],
        ]:
            done, log, _ = self.invoke(*args, fixture=base_state(issues={1: issue(1, ["needs-triage"])}))
            self.assertEqual(done.returncode, 1, args)
            self.assertIn("empty", done.stderr.lower())
            self.assertEqual(write_calls(log), [])

    def test_body_file_stdin_and_missing_file(self):
        done, _, final = self.invoke(
            "issue", "create", "--title", "T", "--body-file", "-", "--state", "planned",
            stdin_text="## What\n\nStdin",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(final["issues"]["o/r"]["1"]["body"], "## What\n\nStdin")
        done, _, _ = self.invoke("issue", "create", "--title", "T", "--body-file", "/nonexistent/body.md", "--state", "planned")
        self.assertEqual(done.returncode, 1)

    def test_status_label_rejected_in_label_flags_before_gh(self):
        for args in [
            ["issue", "create", "--title", "T", "--body", "B", "--state", "planned", "--label", "ready-for-agent"],
            ["issue", "edit", "1", "--add-label", "in-progress"],
            ["issue", "edit", "1", "--remove-label", "wontfix"],
        ]:
            done, log, _ = self.invoke(*args, fixture=base_state(issues={1: issue(1, ["needs-triage"])}))
            self.assertEqual(done.returncode, 1, args)
            payload = self.json_of(self.invoke("--json", *args, fixture=base_state(issues={1: issue(1, ["needs-triage"])}))[0])
            self.assertEqual(payload["error"]["code"], "status_label_forbidden")
            self.assertEqual(write_calls(log), [])

    def test_missing_repo_label_points_to_labels_sync(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage"])}, labels=[{"name": "bug", "color": "000000", "description": ""}])
        done, log, _ = self.invoke("--json", "issue", "create", "--title", "T", "--body", "B", "--state", "planned", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "state_label_missing")
        self.assertIn("labels sync", payload["error"]["message"])
        self.assertEqual(write_calls(log), [])
        done, _, _ = self.invoke("--json", "issue", "create", "--title", "T", "--body", "B", "--state", "planned", "--label", "scope:missing", fixture=base_state())
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "label_missing")

    def test_labels_flag_forbids_missing_custom_label(self):
        done, _, _ = self.invoke(
            "--json", "issue", "edit", "1", "--add-label", "scope:nope",
            fixture=base_state(issues={1: issue(1, ["needs-triage"])}),
        )
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "label_missing")

    def test_issue_create_requires_state_and_refuses_in_progress(self):
        fixture = base_state()
        done, log, _ = self.invoke("--json", "issue", "create", "--title", "T", "--body", "B", fixture=fixture)
        self.assertEqual(done.returncode, 2)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "usage")
        done, log, _ = self.invoke(
            "--json", "issue", "create", "--title", "T", "--body", "B", "--state", "planned", "--state", "ready-for-agent",
            fixture=fixture,
        )
        self.assertEqual(done.returncode, 2)
        done, log, _ = self.invoke(
            "--json", "issue", "create", "--title", "T", "--body", "B", "--state", "in-progress", fixture=fixture,
        )
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "use_claim")
        self.assertEqual(write_calls(log), [])


class Reads(Harness):
    def test_repo_view_fields(self):
        done, log, _ = self.invoke("--json", "repo", "view", "o/r")
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["nameWithOwner"], "o/r")
        self.assertEqual(payload["data"]["defaultBranch"], "main")
        self.assertFalse(payload["data"]["isArchived"])
        self.assertEqual(log[0]["args"][:2], ["repo", "view"])

    def test_repo_view_default_repo(self):
        done, log, _ = self.invoke("--json", "repo", "view")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["nameWithOwner"], "o/r")
        self.assertEqual(log[0]["args"][:2], ["repo", "view"])

    def test_repo_view_honors_global_repo_and_rejects_mismatch(self):
        fixture = base_state()
        fixture["repos"]["x/y"] = {"labels": repo_labels(), "archived": False}
        done, log, _ = self.invoke("--json", "--repo", "x/y", "repo", "view", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["nameWithOwner"], "x/y")
        self.assertEqual(payload["repo"], "x/y")
        self.assertEqual(log[0]["args"][:3], ["repo", "view", "x/y"])
        done, log, _ = self.invoke("--json", "-R", "x/y", "repo", "view", "x/y", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["nameWithOwner"], "x/y")
        self.assertEqual(log[0]["args"][:3], ["repo", "view", "x/y"])
        done, log, _ = self.invoke("--json", "--repo", "o/r", "repo", "view", "x/y", fixture=fixture)
        self.assertEqual(done.returncode, 2)
        self.assertEqual(self.json_of(done)["error"]["code"], "usage")
        self.assertEqual(log, [])

    def test_search_kinds_and_limit(self):
        fixture = base_state(search={
            "issues": [{"number": 3, "title": "T", "url": "u", "state": "OPEN"}],
            "repos": [{"fullName": "o/r", "url": "ru", "description": "d"}],
        })
        done, log, _ = self.invoke("--json", "search", "issues", "mail", "--limit", "5", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["results"][0]["number"], 3)
        search = next(entry for entry in log if entry["args"][:1] == ["search"])
        args = search["args"]
        self.assertEqual(args[:2], ["search", "issues"])
        self.assertEqual(args[args.index("--repo") + 1], "o/r")
        self.assertIn("--limit", args)
        self.assertEqual(args[args.index("--limit") + 1], "5")
        done, _, _ = self.invoke("--json", "search", "repos", "agent", fixture=fixture)
        self.assertEqual(self.json_of(done)["action"], "search.repos")
        done, _, _ = self.invoke("search", "bogus", "q")
        self.assertEqual(done.returncode, 2)
        done, _, _ = self.invoke("search", "issues", "q", "--limit", "0")
        self.assertEqual(done.returncode, 2)

    def test_search_honors_global_repo_and_rejects_repos_scope(self):
        fixture = base_state(search={"issues": [], "prs": [], "code": [], "commits": []})
        fixture["repos"]["x/y"] = {"labels": repo_labels(), "archived": False}
        for kind in ("issues", "prs", "code", "commits"):
            done, log, _ = self.invoke("--json", "-R", "x/y", "search", kind, "q", fixture=fixture)
            self.assertEqual(done.returncode, 0, (kind, done.stderr))
            search = next(entry for entry in log if entry["args"][:1] == ["search"])
            self.assertEqual(search["args"][:2], ["search", kind])
            self.assertEqual(search["args"][search["args"].index("--repo") + 1], "x/y")
        done, log, _ = self.invoke("--json", "-R", "o/r", "search", "repos", "q", fixture=fixture)
        self.assertEqual(done.returncode, 2)
        self.assertEqual(self.json_of(done)["error"]["code"], "usage")
        self.assertFalse([entry for entry in log if entry["args"][:1] == ["search"]], log)

    def test_issue_view_fields_and_comments(self):
        comments = [{"body": "a comment", "user": {"login": "someone", "type": "User"}}]
        fixture = base_state(issues={4: issue(4, ["bug", "needs-design"], body="hello", comments=comments, blockedBy={"nodes": [{"number": 2, "state": "OPEN"}]})})
        done, log, _ = self.invoke("--json", "issue", "view", "4", "--comments", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["number"], 4)
        data = payload["data"]
        for field in ("number", "url", "title", "body", "state", "stateReason", "author", "labels", "assignees", "parent", "blockedBy", "blocking", "createdAt", "updatedAt"):
            self.assertIn(field, data, field)
        self.assertIn("comments", data)
        view_entry = next(entry for entry in log if entry["args"][:2] == ["issue", "view"])
        fields = view_entry["args"][view_entry["args"].index("--json") + 1]
        self.assertIn("comments", fields)
        done, _, _ = self.invoke("issue", "view", "4", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("hello", done.stdout)

    def test_issue_list_filters_and_errors(self):
        fixture = base_state(issues={
            1: issue(1, ["bug", "needs-triage"], title="One"),
            2: issue(2, ["bug"], title="Two", state="CLOSED"),
        })
        done, log, _ = self.invoke("--json", "issue", "list", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([item["number"] for item in self.json_of(done)["data"]["issues"]], [1])
        done, _, _ = self.invoke("--json", "issue", "list", "--state", "closed", fixture=fixture)
        self.assertEqual([item["number"] for item in self.json_of(done)["data"]["issues"]], [2])
        done, log, _ = self.invoke("--json", "--repo", "o/r", "issue", "list", "--state", "all", "--label", "bug", "--search", "Two", "--limit", "1", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        args = log[0]["args"]
        self.assertIn("--search", args)
        self.assertIn("--limit", args)
        done, _, _ = self.invoke("issue", "list", "--state", "bogus")
        self.assertEqual(done.returncode, 2)

    def test_pr_view_list_and_diff(self):
        fixture = base_state(
            prs={"o/r": {"7": {
                "title": "PR", "body": "b", "state": "OPEN", "isDraft": False, "mergeable": "MERGEABLE",
                "headRefOid": "a" * 40, "headRefName": "feat/x", "baseRefName": "main",
                "author": {"login": "FAZuH"}, "labels": ["ready-for-human"], "reviews": [],
                "files": [{"path": "a.py", "additions": 2, "deletions": 1}],
            }}},
            pr_list=[{"number": 7, "title": "PR", "state": "OPEN", "isDraft": False, "headRefName": "feat/x", "labels": [], "url": "u"}],
            pr_diff="diff --git a/a.py b/a.py\n",
            pr_diff_files="a.py\nb.py\n",
        )
        done, _, _ = self.invoke("--json", "pr", "view", "7", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        data = self.json_of(done)["data"]
        for field in ("number", "url", "title", "body", "state", "isDraft", "mergeable", "headRefOid", "headRefName", "baseRefName", "author", "labels", "reviews"):
            self.assertIn(field, data, field)
        done, _, _ = self.invoke("--json", "pr", "list", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["prs"][0]["number"], 7)
        done, _, _ = self.invoke("--json", "pr", "diff", "7", fixture=fixture)
        self.assertEqual(self.json_of(done)["data"]["diff"], "diff --git a/a.py b/a.py\n")
        done, _, _ = self.invoke("--json", "pr", "diff", "7", "--name-only", fixture=fixture)
        self.assertEqual(self.json_of(done)["data"]["files"], ["a.py", "b.py"])
        done, _, _ = self.invoke("--json", "pr", "diff", "7", "--stat", fixture=fixture)
        self.assertEqual(self.json_of(done)["data"]["files"][0]["path"], "a.py")
        done, _, _ = self.invoke("pr", "diff", "7", fixture=fixture)
        self.assertEqual(done.stdout, "diff --git a/a.py b/a.py\n")
        done, _, _ = self.invoke("pr", "view", "https://github.com/o/r/issues/7")
        self.assertEqual(done.returncode, 2)

    def test_labels_list_text_rows(self):
        done, _, _ = self.invoke("labels", "list")
        self.assertEqual(done.returncode, 0, done.stderr)
        lines = done.stdout.splitlines()
        self.assertEqual(len(lines), 8)
        self.assertEqual(lines[0], "needs-triage\tF9D0C4\tNobody has judged it")

    def test_api_get_raw_get_only_and_query(self):
        fixture = base_state(api_get_output='{"ok":1}\n')
        done, log, _ = self.invoke("--json", "api", "get", "/repos/o/r/issues/1", "--query", "state=open", "--query", "per_page=5", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, '{"ok":1}\n')
        args = log[0]["args"]
        self.assertEqual(args[:3], ["api", "--method", "GET"])
        endpoint = args[3]
        self.assertNotIn("/", endpoint[:1])
        self.assertIn("state=open", endpoint)
        self.assertIn("per_page=5", endpoint)
        self.assertEqual(args[1], "--method")
        self.assertEqual(args[2], "GET")
        for write_method in ("POST", "PUT", "PATCH", "DELETE"):
            self.assertNotIn(write_method, args)
        for banned in [["--method", "PUT"], ["-X", "POST"], ["-f", "x=1"], ["--input", "-"], ["--field", "x=1"], ["--raw-field", "x=1"]]:
            done, log, _ = self.invoke("api", "get", "repos/o/r", *banned, fixture=fixture)
            self.assertEqual(done.returncode, 2, banned)
            self.assertEqual(log, [], banned)
        done, _, _ = self.invoke("api", "get")
        self.assertEqual(done.returncode, 2)
        done, log, _ = self.invoke("--json", "api", "get", "repos/o/r", "--query", "x=-X", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("x=-X", log[0]["args"][3])
        done, log, _ = self.invoke("--json", "api", "get", "repos/o/r", "--paginate", "--slurp", "--jq", ".x", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        args = log[0]["args"]
        for flag in ("--paginate", "--slurp", "--jq"):
            self.assertIn(flag, args)


class IssueCreate(Harness):
    def test_all_seven_states_allowed_and_no_implicit_needs_triage(self):
        for state in gh_agent.CREATE_STATES:
            done, log, final = self.invoke(
                "--json", "issue", "create", "--title", "T", "--body", "B", "--state", state,
            )
            self.assertEqual(done.returncode, 0, (state, done.stderr))
            payload = self.json_of(done)
            self.assertEqual(payload["state_after"], state)
            self.assertEqual(payload["labels_after"], [state])
            self.assertEqual(payload["data"]["number"], 1)
            self.assertEqual(final["issues"]["o/r"]["1"]["labels"], [state])
            self.assertNotEqual(state, "needs-triage" if False else "in-progress")

    def test_create_labels_relations_assignees_and_body(self):
        done, log, final = self.invoke(
            "--json", "issue", "create", "--title", "Title", "--body-file", "-", "--state", "planned",
            "--label", "bug", "--label", "bug", "--label", "scope:x",
            "--parent", "5", "--blocked-by", "3, 4", "--blocking", "9", "--assignee", "me", "--assignee", "other",
            stdin_text="## What\n\nText",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["labels_after"], ["planned", "bug", "scope:x"])
        self.assertEqual(payload["data"]["state"], "planned")
        self.assertEqual(payload["url"], "https://github.com/o/r/issues/1")
        self.assertNotIn("Text", done.stdout)
        issue_data = final["issues"]["o/r"]["1"]
        self.assertEqual(issue_data["body"], "## What\n\nText")
        self.assertEqual(issue_data["labels"], ["planned", "bug", "scope:x"])
        self.assertEqual(issue_data["parent"]["number"], 5)
        self.assertEqual([n["number"] for n in issue_data["blockedBy"]["nodes"]], [3, 4])
        self.assertEqual([n["number"] for n in issue_data["blocking"]["nodes"]], [9])
        self.assertEqual(issue_data["assignees"], ["me", "other"])

    def test_create_dry_run_and_failure(self):
        done, log, final = self.invoke(
            "--json", "--dry-run", "issue", "create", "--title", "T", "--body", "B", "--state", "planned",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["dry_run"])
        self.assertEqual(payload["labels_after"], ["planned"])
        self.assertFalse(any(call[:2] == ["issue", "create"] for call in [entry["args"] for entry in log]))
        self.assertEqual(final["issues"]["o/r"], {})
        done, _, final = self.invoke(
            "--json", "issue", "create", "--title", "T", "--body", "B", "--state", "planned",
            fixture=base_state(fail_create=True),
        )
        self.assertEqual(done.returncode, 4)
        self.assertFalse(self.json_of(done)["ok"])

    def test_create_usage_refusals(self):
        for args, code in [
            (["--title", " ", "--body", "B", "--state", "planned"], 2),
            (["--title", "T", "--body", "B", "--state", "nope"], 2),
            (["--title", "T", "--body", "B", "--state", "planned", "--parent", "x"], 2),
            (["--title", "T", "--body", "B", "--state", "planned", "--blocked-by", "1,"], 2),
            (["--title", "T", "--body", "B", "--state", "planned", "--blocking", "0"], 2),
        ]:
            done, _, _ = self.invoke("issue", "create", *args)
            self.assertEqual(done.returncode, code, args)

    def test_create_text_prints_url(self):
        done, _, _ = self.invoke("issue", "create", "--title", "T", "--body", "B", "--state", "planned")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.strip(), "https://github.com/o/r/issues/1")


class IssueEditAndRelations(Harness):
    def test_edit_fields_and_nonstate_labels_preserve_state(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage", "bug"], title="Old", body="Old body")})
        done, log, final = self.invoke(
            "--json", "issue", "edit", "1", "--title", "New", "--body", "New body",
            "--add-label", "scope:x", "--remove-label", "bug", fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["labels_before"], ["needs-triage", "bug"])
        self.assertEqual(payload["labels_after"], ["needs-triage", "scope:x"])
        self.assertEqual(payload["data"]["changed_fields"], ["title", "body", "labels"])
        issue_data = final["issues"]["o/r"]["1"]
        self.assertEqual(issue_data["title"], "New")
        self.assertEqual(issue_data["body"], "New body")
        self.assertEqual(issue_data["labels"], ["needs-triage", "scope:x"])
        writes = write_calls(log)
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][:3], ["api", "--method", "PATCH"])
        self.assertNotIn("--add-label", writes[0])

    def test_edit_label_only_uses_full_replacement_put_with_readback(self):
        fixture = base_state(issues={1: issue(1, ["bug", "scope:x"])})
        done, log, final = self.invoke(
            "--json", "issue", "edit", "1", "--add-label", "enhancement", "--remove-label", "bug", fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        writes = write_calls(log)
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][:4], ["api", "--method", "PUT", "repos/o/r/issues/1/labels"])
        payload = json.loads(next(entry for entry in log if entry["args"] == writes[0])["stdin"])
        self.assertEqual(payload, {"labels": ["scope:x", "enhancement"]})
        self.assertEqual(final["issues"]["o/r"]["1"]["labels"], ["scope:x", "enhancement"])
        views = [entry for entry in log if entry["args"][:2] == ["issue", "view"]]
        self.assertGreaterEqual(len(views), 2)

    def test_edit_readback_mismatch_exits_4_without_retry(self):
        fixture = base_state(
            issues={1: issue(1, ["bug"])},
            readback_on_write={"labels": ["bug", "other"]},
        )
        done, log, _ = self.invoke("--json", "issue", "edit", "1", "--add-label", "enhancement", fixture=fixture)
        self.assertEqual(done.returncode, 4)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "readback_mismatch")
        self.assertEqual(payload["labels_after"], ["bug", "other"])
        puts = [args for args in write_calls(log) if "PUT" in args]
        self.assertEqual(len(puts), 1)

    def test_edit_assignees_and_clear_assignees(self):
        fixture = base_state(issues={1: issue(1, ["bug"], assignees=["alice"])})
        done, _, final = self.invoke("--json", "issue", "edit", "1", "--assignee", "bob", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(final["issues"]["o/r"]["1"]["assignees"], ["bob"])
        done, _, final = self.invoke("--json", "issue", "edit", "1", "--clear-assignees", fixture=fixture)
        self.assertEqual(final["issues"]["o/r"]["1"]["assignees"], [])

    def test_edit_usage_refusals(self):
        fixture = base_state(issues={1: issue(1, ["bug"])})
        for args in [
            ["issue", "edit", "1"],
            ["issue", "edit", "1", "--body", "x", "--body-file", "y"],
            ["issue", "edit", "1", "--assignee", "a", "--clear-assignees"],
            ["issue", "edit", "1", "--title", " "],
        ]:
            done, log, _ = self.invoke(*args, fixture=fixture)
            self.assertEqual(done.returncode, 2, args)
            self.assertEqual(write_calls(log), [])

    def test_edit_noop_when_labels_unchanged(self):
        fixture = base_state(issues={1: issue(1, ["bug"])})
        done, log, _ = self.invoke("--json", "issue", "edit", "1", "--remove-label", "scope:x", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertFalse(payload["changed"])
        self.assertEqual(payload["labels_after"], ["bug"])
        self.assertEqual(write_calls(log), [])

    def test_relation_add_remove_and_output(self):
        fixture = base_state(issues={
            1: issue(1, ["needs-triage"]),
            2: issue(2, ["needs-triage"]),
        })
        done, log, final = self.invoke("--json", "issue", "relation", "add", "1", "--parent", "2", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["parent"]["number"], 2)
        self.assertEqual(final["issues"]["o/r"]["1"]["parent"]["number"], 2)
        fixture = {**fixture, "issues": final["issues"]}
        done, _, final = self.invoke("--json", "issue", "relation", "add", "1", "--blocked-by", "2,3", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([n["number"] for n in final["issues"]["o/r"]["1"]["blockedBy"]["nodes"]], [2, 3])
        fixture = {**fixture, "issues": final["issues"]}
        done, _, final = self.invoke("--json", "issue", "relation", "remove", "1", "--blocked-by", "2", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([n["number"] for n in final["issues"]["o/r"]["1"]["blockedBy"]["nodes"]], [3])
        fixture = {**fixture, "issues": final["issues"]}
        done, _, _ = self.invoke("--json", "issue", "relation", "remove", "1", "--parent", "2", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_relation_refusals_and_dry_run(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage"])})
        for args, code in [
            (["issue", "relation", "add", "1", "--parent", "1"], 1),
            (["issue", "relation", "add", "1", "--blocked-by", "1"], 1),
            (["issue", "relation", "add", "1", "--blocking", "1"], 1),
            (["issue", "relation", "add", "1"], 2),
            (["issue", "relation", "add", "1", "--parent", "2", "--blocking", "3"], 2),
            (["issue", "relation", "add", "1", "--parent", "x"], 2),
        ]:
            done, _, _ = self.invoke(*args, fixture=fixture)
            self.assertEqual(done.returncode, code, args)
        done, log, final = self.invoke("--json", "--dry-run", "issue", "relation", "add", "1", "--parent", "2", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(write_calls(log), [])
        self.assertIsNone(final["issues"]["o/r"]["1"].get("parent"))


class StatusTransitions(Harness):
    def test_status_set_moves_between_non_in_progress_states(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage", "bug"])})
        done, log, final = self.invoke("--json", "issue", "status", "set", "1", "planned", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["changed"])
        self.assertEqual(payload["labels_before"], ["needs-triage", "bug"])
        self.assertEqual(payload["labels_after"], ["planned", "bug"])
        self.assertEqual(payload["state_after"], "planned")
        writes = write_calls(log)
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][:4], ["api", "--method", "PUT", "repos/o/r/issues/1/labels"])
        sent = json.loads(next(entry for entry in log if entry["args"] == writes[0])["stdin"])
        self.assertEqual(sent, {"labels": ["planned", "bug"]})
        views = [entry for entry in log if entry["args"][:2] == ["issue", "view"]]
        self.assertGreaterEqual(len(views), 2)
        updated = {**fixture, "issues": final["issues"]}
        done, log, _ = self.invoke("--json", "issue", "status", "set", "1", "planned", fixture=updated)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["changed"])
        self.assertEqual(write_calls(log), [])

    def test_status_set_refusals(self):
        fixture = base_state(issues={
            1: issue(1, ["needs-triage"]),
            2: issue(2, ["in-progress", "bug"]),
            3: issue(3, ["planned"], state="CLOSED"),
        })
        for number, target, code in [
            ("2", "ready-for-agent", "use_release"),
            ("1", "in-progress", "use_claim"),
            ("3", "planned", "closed_issue"),
        ]:
            done, log, _ = self.invoke("--json", "issue", "status", "set", number, target, fixture=fixture)
            self.assertEqual(done.returncode, 1, (number, target))
            self.assertEqual(self.json_of(done)["error"]["code"], code)
            self.assertEqual(write_calls(log), [])
        done, _, _ = self.invoke("issue", "status", "set", "1", "bogus", fixture=fixture)
        self.assertEqual(done.returncode, 2)
        done, _, _ = self.invoke("issue", "status", "set", "1", fixture=fixture)
        self.assertEqual(done.returncode, 2)

    def test_status_validate_reports_every_problem_kind(self):
        fixture = base_state(issues={
            1: issue(1, ["planned"]),
            2: issue(2, []),
            3: issue(3, ["planned", "ready-for-agent"]),
            4: issue(4, ["wontfix"], state="CLOSED"),
            5: issue(5, [], state="CLOSED"),
        })
        done, log, _ = self.invoke("--json", "issue", "status", "validate", "1", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["data"]["issues"][0]["valid"])
        self.assertEqual(payload["data"]["issues"][0]["problems"], [])
        done, _, _ = self.invoke("--json", "issue", "status", "validate", "2", "3", "4", "5", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "validation_failed")
        by_number = {report["number"]: report for report in payload["data"]["issues"]}
        self.assertEqual(by_number[2]["problems"], ["no_state"])
        self.assertEqual(by_number[3]["problems"], ["multiple_state"])
        self.assertEqual(by_number[4]["problems"], ["state_on_closed"])
        self.assertEqual(by_number[5]["problems"], [])
        self.assertTrue(by_number[5]["valid"])
        done, _, _ = self.invoke("issue", "status", "validate", fixture=fixture)
        self.assertEqual(done.returncode, 2)

    def test_status_normalize_repairs_and_is_idempotent(self):
        fixture = base_state(issues={
            1: issue(1, [], body="open with no state"),
            2: issue(2, ["planned", "ready-for-agent", "bug", "scope:x"]),
        })
        done, log, final = self.invoke("--json", "issue", "status", "normalize", "1", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["changed"])
        self.assertEqual(payload["state_after"], "needs-triage")
        self.assertEqual(payload["labels_after"], ["needs-triage"])
        self.assertEqual(len(write_calls(log)), 1)
        done, log, _ = self.invoke(
            "--json", "issue", "status", "normalize", "1",
            fixture={**fixture, "issues": final["issues"]},
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["changed"])
        self.assertEqual(write_calls(log), [])
        done, log, final = self.invoke("--json", "issue", "status", "normalize", "2", "--state", "in-progress", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["labels_after"], ["in-progress", "bug", "scope:x"])
        self.assertEqual(final["issues"]["o/r"]["2"]["labels"], ["in-progress", "bug", "scope:x"])

    def test_status_normalize_open_zero_uses_needs_triage_and_closed_strips_state(self):
        fixture = base_state(issues={
            1: issue(1, ["scope:x"]),
            2: issue(2, ["planned", "bug"], state="CLOSED"),
            3: issue(3, ["bug"], state="CLOSED"),
        })
        done, log, final = self.invoke("--json", "issue", "status", "normalize", "1", "2", "3", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        repairs = {item["number"]: item for item in payload["data"]["repairs"]}
        self.assertEqual(repairs[1]["labels_after"], ["needs-triage", "scope:x"])
        self.assertEqual(repairs[2]["labels_after"], ["bug"])
        self.assertFalse(repairs[3]["changed"])
        self.assertEqual(len(write_calls(log)), 2)
        done, _, _ = self.invoke("--json", "issue", "status", "normalize", "2", "--state", "planned", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "state_on_closed")

    def test_status_normalize_multi_state_requires_explicit_state(self):
        fixture = base_state(issues={1: issue(1, ["planned", "ready-for-agent", "bug"])})
        done, log, _ = self.invoke("--json", "issue", "status", "normalize", "1", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "ambiguous_multi")
        self.assertEqual(write_calls(log), [])
        done, _, final = self.invoke("--json", "--dry-run", "issue", "status", "normalize", "1", "--state", "planned", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["labels_after"], ["planned", "bug"])
        self.assertEqual(final["issues"]["o/r"]["1"]["labels"], ["planned", "ready-for-agent", "bug"])

    def test_status_normalize_in_progress_only_repairs_invalid_state(self):
        fixture = base_state(issues={
            1: issue(1, ["ready-for-agent", "bug"]),
            2: issue(2, ["in-progress", "planned", "bug"]),
            3: issue(3, ["in-progress", "bug"]),
            4: issue(4, ["bug"]),
        })
        done, log, _ = self.invoke(
            "--json", "issue", "status", "normalize", "1", "--state", "in-progress", fixture=fixture
        )
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "not_invalid_state")
        self.assertEqual(write_calls(log), [])
        done, log, final = self.invoke(
            "--json", "issue", "status", "normalize", "2", "--state", "in-progress", fixture=fixture
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["labels_after"], ["in-progress", "bug"])
        self.assertEqual(final["issues"]["o/r"]["2"]["labels"], ["in-progress", "bug"])
        done, log, _ = self.invoke(
            "--json", "issue", "status", "normalize", "3", "--state", "in-progress", fixture=fixture
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["changed"])
        self.assertEqual(write_calls(log), [])
        done, log, final = self.invoke(
            "--json", "issue", "status", "normalize", "4", "--state", "in-progress", fixture=fixture
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(final["issues"]["o/r"]["4"]["labels"], ["in-progress", "bug"])


class ClaimReleaseApprovals(Harness):
    def blockers(self, *nodes):
        return {"nodes": list(nodes)}

    def test_claim_requires_ready_for_agent_and_no_open_blockers(self):
        fixture = base_state(issues={
            1: issue(1, ["ready-for-agent", "bug"], blockedBy=self.blockers(
                {"number": 5, "state": "OPEN", "title": "Blocking work"},
                {"number": 6, "state": "CLOSED"},
            )),
            2: issue(2, ["ready-for-agent", "bug"], blockedBy=self.blockers(
                {"number": 6, "state": "CLOSED"},
            )),
            3: issue(3, ["planned"]),
        })
        done, log, _ = self.invoke("--json", "issue", "claim", "1", fixture=fixture)
        self.assertEqual(done.returncode, 1, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "blocked")
        self.assertIn("#5", " ".join(payload["error"]["reasons"]))
        self.assertEqual(write_calls(log), [])
        done, log, final = self.invoke("--json", "issue", "claim", "2", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["changed"])
        self.assertEqual(payload["labels_after"], ["in-progress", "bug"])
        self.assertEqual(payload["state_after"], "in-progress")
        self.assertEqual(payload["data"]["blockers_checked"], [6])
        self.assertEqual(final["issues"]["o/r"]["2"]["labels"], ["in-progress", "bug"])
        done, _, _ = self.invoke("--json", "issue", "claim", "3", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "not_ready")

    def test_claim_is_noop_when_already_in_progress_and_refuses_closed(self):
        fixture = base_state(issues={
            1: issue(1, ["in-progress", "bug"]),
            2: issue(2, ["ready-for-agent"], state="CLOSED"),
        })
        done, log, _ = self.invoke("--json", "issue", "claim", "1", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["changed"])
        self.assertEqual(write_calls(log), [])
        done, _, _ = self.invoke("--json", "issue", "claim", "2", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "closed_issue")

    def test_release_targets_and_refusals(self):
        fixture = base_state(issues={
            1: issue(1, ["in-progress", "bug"]),
            2: issue(2, ["ready-for-agent", "bug"]),
            3: issue(3, ["planned"]),
        })
        done, log, final = self.invoke("--json", "issue", "release", "1", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["state_after"], "ready-for-agent")
        self.assertEqual(payload["labels_after"], ["ready-for-agent", "bug"])
        self.assertEqual(final["issues"]["o/r"]["1"]["labels"], ["ready-for-agent", "bug"])
        done, log, _ = self.invoke("--json", "issue", "release", "1", "--to", "ready-for-human", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["labels_after"], ["ready-for-human", "bug"])
        for target in ("planned", "needs-triage", "closed"):
            done, log, _ = self.invoke("--json", "issue", "release", "1", "--to", target, fixture=fixture)
            self.assertEqual(done.returncode, 1, target)
            self.assertEqual(self.json_of(done)["error"]["code"], "bad_release_target")
            self.assertEqual(write_calls(log), [])
        done, _, _ = self.invoke("--json", "issue", "release", "3", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "not_in_progress")
        done, log, _ = self.invoke("--json", "issue", "release", "2", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["changed"])
        self.assertEqual(write_calls(log), [])

    def test_approvals_sync_marks_only_eligible_approved_children(self):
        parent_body = "## Sub-issues\n\nApproved: #2, #3, #4, #5, #6, #7, #8, #9\n"
        child = {"number": 10, "url": "https://github.com/o/r/issues/10"}
        fixture = base_state(issues={
            10: issue(10, ["planned"], body=parent_body),
            2: issue(2, ["needs-triage", "bug"], parent=child),
            3: issue(3, ["planned"], parent=child),
            4: issue(4, ["needs-triage"], parent=child, blockedBy=self.blockers({"number": 9, "state": "OPEN"})),
            5: issue(5, ["needs-triage"], parent=child, state="CLOSED"),
            6: issue(6, ["needs-triage", "scope:x", "bug"], parent=child),
            7: issue(7, ["needs-triage"]),
            8: issue(8, ["needs-triage"], parent={"number": 11, "url": "https://github.com/o/r/issues/11"}),
            9: issue(9, ["needs-triage"], parent={"number": 10, "url": "https://github.com/x/y/issues/10"}),
        })
        done, log, final = self.invoke("--json", "issue", "approvals", "sync", "--parent", "10", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["marked"], [2, 6])
        skipped = {item["number"]: item["reason"] for item in payload["data"]["skipped"]}
        self.assertEqual(skipped[3], "state is not needs-triage (currently planned)")
        self.assertEqual(skipped[4], "open blocker")
        self.assertEqual(skipped[5], "closed")
        for number in (7, 8, 9):
            self.assertEqual(skipped[number], "not a sub-issue of o/r#10")
            self.assertEqual(final["issues"]["o/r"][str(number)]["labels"], ["needs-triage"])
        self.assertEqual(final["issues"]["o/r"]["2"]["labels"], ["ready-for-agent", "bug"])
        self.assertEqual(final["issues"]["o/r"]["6"]["labels"], ["ready-for-agent", "scope:x", "bug"])
        self.assertEqual(final["issues"]["o/r"]["3"]["labels"], ["planned"])
        done, log, _ = self.invoke("--json", "--dry-run", "issue", "approvals", "sync", "--parent", "10", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["marked"], [2, 6])
        self.assertEqual(write_calls(log), [])

    def test_approvals_sync_reports_partial_failure_and_usage(self):
        parent_body = "Approved: #2, #3\n"
        child = {"number": 10}
        fixture = base_state(
            issues={
                10: issue(10, ["planned"], body=parent_body),
                2: issue(2, ["needs-triage"], parent=child),
                3: issue(3, ["needs-triage"], parent=child),
            },
            fault="fail_before",
        )
        done, log, final = self.invoke("--json", "issue", "approvals", "sync", "--parent", "10", fixture=fixture)
        self.assertEqual(done.returncode, 4)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "approvals_sync_failed")
        self.assertEqual(payload["data"]["marked"], [3])
        self.assertEqual([item["number"] for item in payload["data"]["errors"]], [2])
        self.assertEqual(final["issues"]["o/r"]["2"]["labels"], ["needs-triage"])
        self.assertEqual(final["issues"]["o/r"]["3"]["labels"], ["ready-for-agent"])
        done, _, _ = self.invoke("issue", "approvals", "sync")
        self.assertEqual(done.returncode, 2)
        done, _, _ = self.invoke("issue", "approvals", "bogus")
        self.assertEqual(done.returncode, 2)


class CommentCloseCloseoutOpen(Harness):
    SHA = "a" * 40

    def test_comment_author_must_be_zubot_and_dry_run_mints_nothing(self):
        fixture = base_state(issues={1: issue(1, ["needs-triage"])}, comment_author="FAZuH")
        done, log, _ = self.invoke("--json", "issue", "comment", "1", "--body", "hello", fixture=fixture)
        self.assertEqual(done.returncode, 5)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "author_mismatch")
        posts = [entry for entry in log if "POST" in entry["args"]]
        self.assertEqual(len(posts), 1)
        self.assertEqual(posts[0]["gh_token"], TOKEN)
        done, log, _ = self.invoke(
            "--json", "--dry-run", "issue", "comment", "1", "--body", "hello",
            fixture=fixture, mint=False,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(self.json_of(done)["dry_run"])
        self.assertEqual(write_calls(log), [])
        self.assertFalse(any(entry["args"][:1] == ["api"] for entry in log))

    def test_close_ticks_criteria_and_uses_single_update_with_reason(self):
        fixture = base_state(issues={
            1: issue(1, ["ready-for-agent", "bug"], body="- [ ] done\n- [x] already"),
            2: issue(2, ["planned", "bug"]),
            3: issue(3, ["planned", "bug"], state="CLOSED", stateReason="COMPLETED"),
        })
        done, log, final = self.invoke("--json", "issue", "close", "1", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "unchecked_criteria")
        self.assertEqual(write_calls(log), [])
        done, log, final = self.invoke("--json", "issue", "close", "1", "--tick-criteria", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["data"]["closed"])
        self.assertEqual(payload["data"]["state_reason"], "completed")
        self.assertEqual(payload["labels_after"], ["bug"])
        issue_after = final["issues"]["o/r"]["1"]
        self.assertEqual(issue_after["state"], "CLOSED")
        self.assertEqual(issue_after["stateReason"], "COMPLETED")
        self.assertEqual(issue_after["labels"], ["bug"])
        self.assertNotIn("- [ ]", issue_after["body"])
        self.assertIn("- [x] done", issue_after["body"])
        done, _, final = self.invoke("--json", "issue", "close", "2", "--not-planned", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["state_reason"], "not_planned")
        self.assertEqual(final["issues"]["o/r"]["2"]["stateReason"], "NOT_PLANNED")
        self.assertEqual(final["issues"]["o/r"]["2"]["labels"], ["bug"])
        done, log, final = self.invoke("--json", "issue", "close", "3", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["data"]["closed"])
        self.assertEqual(final["issues"]["o/r"]["3"]["labels"], ["bug"])
        done, _, _ = self.invoke("issue", "close", "1", "--not-planned", "--tick-criteria", fixture=fixture)
        self.assertEqual(done.returncode, 2)

    def test_close_readback_missing_state_reason_exits_4(self):
        fixture = base_state(
            issues={1: issue(1, ["ready-for-agent"])},
            readback_on_write={"stateReason": None},
        )
        done, log, _ = self.invoke("--json", "issue", "close", "1", fixture=fixture)
        self.assertEqual(done.returncode, 4)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "readback_mismatch")
        self.assertTrue(any("state_reason" in reason for reason in payload["error"]["reasons"]), payload)
        self.assertEqual(len(write_calls(log)), 1)

    def test_close_sweeps_approved_blocked_children(self):
        fixture = base_state(issues={
            1: issue(1, ["ready-for-agent"], body="Approved: #2", blocking={"nodes": [{"number": 2, "state": "OPEN"}]}),
            2: issue(2, ["needs-triage", "bug"], parent={"number": 1, "url": "https://github.com/o/r/issues/1"}),
        })
        done, log, final = self.invoke("--json", "issue", "close", "1", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["released_subissues"], [2])
        self.assertEqual(final["issues"]["o/r"]["2"]["labels"], ["ready-for-agent", "bug"])
        self.assertEqual(final["issues"]["o/r"]["1"]["state"], "CLOSED")

    def test_closeout_posts_marker_then_closes_and_skips_repeat(self):
        fixture = base_state(issues={
            1: issue(1, ["ready-for-agent", "bug"], body="- [ ] task"),
        })
        args = ["--json", "issue", "closeout", "1", "--pr", "7", "--merge-commit", self.SHA, "--resolved"]
        done, log, final = self.invoke(*args, fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["comment"], "posted")
        self.assertTrue(payload["data"]["closed"])
        self.assertEqual(payload["data"]["labels_after"], ["bug"])
        issue_after = final["issues"]["o/r"]["1"]
        self.assertEqual(issue_after["state"], "CLOSED")
        self.assertEqual(issue_after["labels"], ["bug"])
        marker = f"Merged via #7 ({self.SHA})."
        self.assertEqual(len(issue_after["comments"]), 1)
        self.assertIn(marker, issue_after["comments"][0]["body"])
        self.assertEqual(issue_after["comments"][0]["user"]["login"], "zubot-jr[bot]")
        self.assertNotIn("- [ ]", issue_after["body"])
        correct = base_state(issues={
            1: issue(1, ["ready-for-agent", "bug"], comments=[
                {"id": 1, "body": marker, "user": {"login": "zubot-jr[bot]", "type": "Bot"}},
            ]),
        })
        partial_args = ["--json", "issue", "closeout", "1", "--pr", "7", "--merge-commit", self.SHA, "--partial"]
        done, log, final = self.invoke(*partial_args, fixture=correct)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["comment"], "skipped")
        self.assertFalse(payload["data"]["closed"])
        self.assertEqual(final["issues"]["o/r"]["1"]["state"], "OPEN")
        self.assertEqual(final["issues"]["o/r"]["1"]["labels"], ["ready-for-agent", "bug"])
        self.assertEqual(write_calls(log), [])

    def test_closeout_default_is_partial(self):
        fixture = base_state(issues={
            1: issue(1, ["in-progress", "bug"], body="- [ ] task"),
        })
        done, log, final = self.invoke(
            "--json", "issue", "closeout", "1", "--pr", "7", "--merge-commit", self.SHA,
            fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["comment"], "posted")
        self.assertFalse(payload["data"]["closed"])
        self.assertEqual(payload["data"]["labels_after"], ["in-progress", "bug"])
        self.assertEqual(final["issues"]["o/r"]["1"]["state"], "OPEN")
        self.assertEqual(final["issues"]["o/r"]["1"]["labels"], ["in-progress", "bug"])
        self.assertEqual(final["issues"]["o/r"]["1"]["body"], "- [ ] task")
        self.assertFalse([call for call in write_calls(log) if "--method" in call and "PATCH" in call], log)

    def test_closeout_wrong_author_marker_exits_5_before_any_write(self):
        fixture = base_state(issues={
            1: issue(1, ["ready-for-agent"], comments=[
                {"id": 1, "body": f"Merged via #7 ({self.SHA}).", "user": {"login": "FAZuH", "type": "User"}},
            ]),
        })
        done, log, final = self.invoke(
            "--json", "issue", "closeout", "1", "--pr", "7", "--merge-commit", self.SHA, "--resolved",
            fixture=fixture,
        )
        self.assertEqual(done.returncode, 5)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "author_mismatch")
        self.assertEqual(write_calls(log), [])
        self.assertEqual(final["issues"]["o/r"]["1"]["state"], "OPEN")
        self.assertEqual(len(final["issues"]["o/r"]["1"]["comments"]), 1)

    def test_closeout_dry_run_and_usage(self):
        fixture = base_state(issues={1: issue(1, ["ready-for-agent"], body="- [ ] x")})
        done, log, final = self.invoke(
            "--json", "--dry-run", "issue", "closeout", "1", "--pr", "7", "--merge-commit", self.SHA, "--resolved",
            fixture=fixture, mint=False,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["dry_run"])
        self.assertTrue(payload["data"]["closed"])
        self.assertEqual(write_calls(log), [])
        self.assertEqual(final["issues"]["o/r"]["1"]["state"], "OPEN")
        for args in [
            ["issue", "closeout", "1", "--merge-commit", self.SHA],
            ["issue", "closeout", "1", "--pr", "7"],
            ["issue", "closeout", "1", "--pr", "7", "--merge-commit", "abc"],
            ["issue", "closeout", "1", "--pr", "7", "--merge-commit", self.SHA, "--resolved", "--partial"],
        ]:
            done, _, _ = self.invoke(*args, fixture=fixture)
            self.assertEqual(done.returncode, 2, args)

    def test_open_sets_state_and_refuses_wrong_cases(self):
        fixture = base_state(issues={
            1: issue(1, ["bug"], state="CLOSED"),
            2: issue(2, ["planned"]),
        })
        done, log, final = self.invoke("--json", "issue", "open", "1", "--state", "planned", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["state_after"], "planned")
        self.assertEqual(payload["labels_after"], ["planned", "bug"])
        issue_after = final["issues"]["o/r"]["1"]
        self.assertEqual(issue_after["state"], "OPEN")
        self.assertEqual(issue_after["labels"], ["planned", "bug"])
        writes = write_calls(log)
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][:3], ["api", "--method", "PATCH"])
        sent = json.loads(next(entry for entry in log if entry["args"] == writes[0])["stdin"])
        self.assertEqual(sent["state"], "open")
        done, _, final = self.invoke("--json", "issue", "open", "1", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["labels_after"], ["needs-triage", "bug"])
        done, log, _ = self.invoke("--json", "issue", "open", "2", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        self.assertEqual(self.json_of(done)["error"]["code"], "already_open")
        done, _, _ = self.invoke("issue", "open", "1", "--state", "in-progress", fixture=fixture)
        self.assertEqual(done.returncode, 1)
        done, _, _ = self.invoke("issue", "open", "1", "--state", "bogus", fixture=fixture)
        self.assertEqual(done.returncode, 2)


class LabelsSync(Harness):
    def test_sync_creates_missing_labels_and_updates_drift(self):
        fixture = base_state(labels=[], issues={})
        done, log, final = self.invoke("--json", "labels", "sync", "o/r", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["totals"]["created"], len(CANON))
        self.assertEqual(payload["data"]["totals"]["updated"], 0)
        self.assertEqual(payload["data"]["repos"][0]["created"], CANON)
        created = [entry["args"] for entry in log if entry["args"][:2] == ["label", "create"]]
        self.assertEqual(len(created), len(CANON))
        self.assertEqual({entry["name"] for entry in final["repos"]["o/r"]["labels"]}, set(CANON))
        drifted = [{"name": label["name"], "color": "000000", "description": ""} for label in gh_agent.STATUS_LABELS]
        fixture = base_state(labels=drifted)
        done, log, _ = self.invoke("--json", "labels", "sync", "o/r", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["totals"]["updated"], len(CANON))
        self.assertEqual(payload["data"]["totals"]["created"], 0)
        edits = [entry["args"] for entry in log if entry["args"][:2] == ["label", "edit"]]
        self.assertEqual(len(edits), len(CANON))

    def test_sync_up_to_date_archived_dry_run_and_failure(self):
        fixture = base_state()
        done, log, _ = self.invoke("--json", "labels", "sync", "o/r", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["changed"])
        self.assertEqual([entry["args"] for entry in log if entry["args"][:2][0] == "label" and entry["args"][1] in ("create", "edit")], [])
        archived = base_state(labels=[])
        archived["repos"]["o/r"]["archived"] = True
        done, log, _ = self.invoke("--json", "labels", "sync", "o/r", fixture=archived)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["totals"]["archived"], 1)
        self.assertEqual(payload["data"]["totals"]["created"], 0)
        dry = base_state(labels=[])
        done, log, _ = self.invoke("--json", "--dry-run", "labels", "sync", "o/r", fixture=dry)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(self.json_of(done)["dry_run"])
        self.assertEqual([entry["args"] for entry in log if entry["args"][:2] in (["label", "create"], ["label", "edit"])], [])
        failing = base_state(labels=[], fail_label_op=True)
        done, _, _ = self.invoke("--json", "labels", "sync", "o/r", fixture=failing)
        self.assertEqual(done.returncode, 4)
        self.assertEqual(self.json_of(done)["error"]["code"], "labels_sync_failed")
        done, _, _ = self.invoke("labels", "sync", "not a repo")
        self.assertEqual(done.returncode, 2)


class AliasAndBoundaries(Harness):
    def test_issue_create_alias_translates_status_labels(self):
        done, _, final = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned", "--label", "bug",
            script=ISSUE_CREATE, fixture=base_state(),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(final["issues"]["o/r"]["1"]["labels"], ["planned", "bug"])
        done, log, _ = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B",
            script=ISSUE_CREATE, fixture=base_state(),
        )
        self.assertEqual(done.returncode, 2)
        self.assertEqual(write_calls(log), [])
        done, _, _ = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "in-progress",
            script=ISSUE_CREATE, fixture=base_state(),
        )
        self.assertEqual(done.returncode, 1)
        done, _, _ = self.invoke(
            "--repo", "o/r", "--title", "T", "--body", "B", "--label", "planned", "--label", "scope:missing",
            script=ISSUE_CREATE, fixture=base_state(),
        )
        self.assertEqual(done.returncode, 1)

    def test_no_board_or_pr_mutation_commands_surface(self):
        source = SCRIPT.read_text()
        for needle in ("board_post", "board_task", "board_threads", "gh pr create", "gh pr merge"):
            self.assertNotIn(needle, source)
        for args in [
            ["pr", "create"], ["pr", "merge", "1"], ["pr", "comment", "1"], ["pr", "review", "1"],
            ["issue", "board", "1"], ["ci", "status"],
        ]:
            done, log, _ = self.invoke(*args)
            self.assertEqual(done.returncode, 2, args)
            self.assertEqual(log, [])


class ModelTestWiring(unittest.TestCase):
    def test_model_suite_passes_catches_planted_bug_and_replays(self):
        script = Path(__file__).with_name("gh-agent-model-test.py")
        env = {k: v for k, v in os.environ.items() if k not in ("GH_TOKEN", "GITHUB_TOKEN", "ZUBOT_TOKEN_HELPER")}
        done = subprocess.run(
            [sys.executable, str(script), "--runs", "4", "--steps", "8"],
            capture_output=True, text=True, env=env, check=False,
        )
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("12 passed, 0 failed, 12 checks", done.stdout)
        planted = subprocess.run(
            [sys.executable, str(script), "--plant-bug", "old_board", "--steps", "20"],
            capture_output=True, text=True, env=env, check=False,
        )
        self.assertEqual(planted.returncode, 1, planted.stdout + planted.stderr)
        self.assertIn("FAIL planted bug caught", planted.stdout)
        token = None
        for line in planted.stdout.splitlines():
            if line.startswith("replay: "):
                token = line.split("replay: ", 1)[1].strip()
        self.assertIsNotNone(token)
        replay = subprocess.run(
            [sys.executable, str(script), "--replay", token],
            capture_output=True, text=True, env=env, check=False,
        )
        self.assertEqual(replay.returncode, 1, replay.stdout + replay.stderr)
        self.assertIn("first failure at step 3", replay.stdout)


if __name__ == "__main__":
    unittest.main()
