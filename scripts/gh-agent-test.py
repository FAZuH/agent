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

def pr_obj(repo, number):
    return state.setdefault("prs", {}).setdefault(repo, {}).get(str(number))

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
    data.setdefault("title", "")
    data.setdefault("body", "")
    data.setdefault("state", "OPEN")
    data.setdefault("isDraft", False)
    data.setdefault("mergeable", "MERGEABLE")
    data.setdefault("headRefOid", "a" * 40)
    data.setdefault("headRefName", "feat/x")
    data.setdefault("baseRefName", "main")
    data.setdefault("isCrossRepository", False)
    data.setdefault("statusCheckRollup", [])
    data.setdefault("closingIssuesReferences", [])
    data.setdefault("reviewDecision", "")
    data.setdefault("author", {"login": "FAZuH"})
    data.setdefault("reviews", [])
    data.setdefault("labels", [])
    data["labels"] = labels_field(data["labels"])
    print(json.dumps(data))
    sys.exit(0)

if args[:2] == ["pr", "create"]:
    if state.get("fail_pr_create"):
        fail("could not create pull request")
    check_write_fault_before()
    repo = repo_arg()
    prs = state.setdefault("prs", {}).setdefault(repo, {})
    number = max([int(key) for key in prs] or [0]) + 1
    body = option("--body", "")
    labels = option_all("--label")
    refs = []
    for match in re.finditer(r"(?i)\b(?:fixes|closes|resolves)\s+#([0-9]+)", body):
        refs.append({"number": int(match.group(1)), "repository": {"nameWithOwner": repo}})
    pr = {
        "number": number,
        "url": "https://github.com/%s/pull/%d" % (repo, number),
        "title": option("--title", ""),
        "body": body,
        "state": "OPEN",
        "isDraft": "--draft" in args,
        "mergeable": "MERGEABLE",
        "headRefOid": state.get("pr_create_head", "a" * 40),
        "headRefName": state.get("pr_create_head_ref", "feat/x"),
        "baseRefName": option("--base", "main"),
        "isCrossRepository": False,
        "statusCheckRollup": [],
        "labels": labels,
        "closingIssuesReferences": refs,
        "author": {"login": "FAZuH"},
        "reviews": [],
        "files": [],
    }
    prs[str(number)] = pr
    save()
    finish_write()
    print(pr["url"])
    sys.exit(0)

if args[:2] == ["pr", "edit"]:
    if state.get("fail_pr_edit"):
        fail("could not edit pull request")
    check_write_fault_before()
    number = args[2]
    repo = repo_arg()
    pr = pr_obj(repo, number)
    if pr is None:
        fail("pull request not found")
    if option("--title") is not None:
        pr["title"] = option("--title")
    if option("--body") is not None:
        pr["body"] = option("--body")
    if option("--base") is not None:
        pr["baseRefName"] = option("--base")
    save()
    finish_write()
    sys.exit(0)

if args[:2] == ["pr", "ready"]:
    if state.get("fail_pr_ready"):
        fail("could not mark pull request ready")
    check_write_fault_before()
    number = args[2]
    repo = repo_arg()
    pr = pr_obj(repo, number)
    if pr is None:
        fail("pull request not found")
    pr["isDraft"] = "--undo" in args
    save()
    finish_write()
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

if args[:2] == ["run", "list"]:
    if state.get("fail_run_list"):
        fail("run list failed")
    print(json.dumps(state.get("runs", [])))
    sys.exit(0)

if args[:2] == ["run", "view"]:
    run_id = args[2]
    if "--log" in args or "--log-failed" in args:
        if state.get("fail_run_log"):
            fail("run log failed")
        sys.stdout.write(state.get("run_log", "log line\n"))
        sys.exit(0)
    if state.get("fail_run_view"):
        fail("run view failed")
    views = state.get("run_views", {})
    if str(run_id) in views:
        entry = views[str(run_id)]
        if isinstance(entry, list):
            position = state.setdefault("run_view_pos", {}).get(str(run_id), 0)
            view = entry[min(position, len(entry) - 1)]
            state["run_view_pos"][str(run_id)] = position + 1
            save()
        else:
            view = entry
    else:
        view = {"status": "completed", "conclusion": "success", "url": "https://github.com/o/r/actions/runs/%s" % run_id, "jobs": []}
    print(json.dumps(view))
    sys.exit(0)

if args[:2] == ["run", "rerun"]:
    if state.get("fail_run_rerun"):
        fail("run rerun failed")
    state.setdefault("rerun_calls", []).append(args)
    save()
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
    pr_review_match = re.match(r"repos/([^/]+/[^/]+)/pulls/([0-9]+)/reviews", path or "")
    pr_merge_match = re.match(r"repos/([^/]+/[^/]+)/pulls/([0-9]+)/merge$", path or "")
    pr_get_match = re.match(r"repos/([^/]+/[^/]+)/pulls/([0-9]+)$", path or "")
    reviews_list_match = re.match(r"repos/([^/]+/[^/]+)/pulls/([0-9]+)/reviews\?per_page=100", path or "")
    suites_list_match = re.match(r"repos/([^/]+/[^/]+)/commits/[^/]+/check-suites\?per_page=100", path or "")
    branch_delete_match = re.match(r"repos/([^/]+/[^/]+)/git/refs/heads/", path or "")
    approve_match = re.match(r"repos/([^/]+/[^/]+)/actions/runs/([0-9]+)/approve$", path or "")
    if method is None and reviews_list_match:
        print(json.dumps(state.get("pr_reviews", [[]])))
        sys.exit(0)
    if method is None and suites_list_match:
        print(json.dumps(state.get("pr_suites", [{"check_suites": []}])))
        sys.exit(0)
    if method is None and comments_match is None and pr_get_match:
        repo = pr_get_match.group(1)
        number = pr_get_match.group(2)
        author = state.get("merge_author", "zubot-jr[bot]")
        user_login = state.get("merge_user", "FAZuH")
        entry = state.get("pr_pull", {}).get("%s#%s" % (repo, number), {})
        payload = dict(entry)
        payload.setdefault("user", {"login": user_login, "type": "Bot" if user_login.endswith("[bot]") else "User"})
        payload.setdefault("merged_by", {"login": author, "type": "Bot" if author.endswith("[bot]") else "User"})
        print(json.dumps(payload))
        sys.exit(0)
    if method == "DELETE" and branch_delete_match:
        if state.get("fail_branch_delete"):
            fail("reference update failed")
        print(json.dumps({}))
        sys.exit(0)
    if method == "PUT" and pr_merge_match:
        if state.get("fail_pr_merge"):
            fail("pull request merge failed")
        print(json.dumps(state.get("merge_response", {"sha": state.get("merge_sha", "c" * 40)})))
        sys.exit(0)
    if method == "POST" and approve_match:
        if state.get("fail_run_approve"):
            fail("run is not waiting for approval")
        print(json.dumps({}))
        sys.exit(0)
    if method == "POST" and pr_review_match:
        if state.get("fail_pr_review"):
            fail("review post failed")
        repo = pr_review_match.group(1)
        number = pr_review_match.group(2)
        payload = json.loads(stdin_data)
        author = state.get("review_author")
        if author is None:
            author = "zubot-jr[bot]" if os.environ.get("GH_TOKEN") else "FAZuH"
        event_state = {"COMMENT": "COMMENTED", "APPROVE": "APPROVED", "REQUEST_CHANGES": "CHANGES_REQUESTED"}
        review_state = state.get("review_state", event_state.get(payload.get("event"), "COMMENTED"))
        review_id = state.get("review_id", 900)
        response = {
            "id": review_id,
            "state": review_state,
            "html_url": "https://github.com/%s/pull/%s#pullrequestreview-%s" % (repo, number, review_id),
            "commit_id": payload.get("commit_id"),
            "body": payload.get("body", ""),
            "comments": payload.get("comments", []),
            "user": {"login": author, "type": "Bot" if author.endswith("[bot]") else "User"},
        }
        state.setdefault("posted_reviews", []).append(response)
        save()
        finish_write()
        print(json.dumps(response))
        sys.exit(0)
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
        target = state.get("issues", {}).get(repo, {}).get(str(number))
        if target is None:
            target = state.get("prs", {}).get(repo, {}).get(str(number))
        if target is None:
            fail("issue not found")
        payload = json.loads(stdin_data)
        check_write_fault_before()
        target["labels"] = label_names(payload.get("labels", []))
        save()
        finish_write()
        print(json.dumps({"labels": labels_field(target["labels"])}))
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
        target = state.get("issues", {}).get(repo, {}).get(str(number))
        kind = "issues"
        if target is None:
            target = state.get("prs", {}).get(repo, {}).get(str(number))
            kind = "pull"
        if target is None:
            fail("issue not found")
        payload = json.loads(stdin_data)
        check_write_fault_before()
        author = state.get("comment_author")
        if author is None:
            author = "zubot-jr[bot]" if os.environ.get("GH_TOKEN") else "FAZuH"
        user_type = "Bot" if author.endswith("[bot]") else "User"
        comments = target.setdefault("comments", [])
        new_id = 100 + len(comments)
        comment = {"id": new_id, "body": payload.get("body", ""), "html_url": "https://github.com/%s/%s/%s#issuecomment-%d" % (repo, kind, number, new_id), "user": {"login": author, "type": user_type}}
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


HEAD = "a" * 40
OLD = "b" * 40
REVIEWER_ID = gh_agent.REVIEWER_ID


def pull(number=7, **extra):
    base = {
        "title": "PR",
        "body": "b",
        "state": "OPEN",
        "isDraft": False,
        "mergeable": "MERGEABLE",
        "headRefOid": HEAD,
        "headRefName": "feat/x",
        "baseRefName": "main",
        "isCrossRepository": False,
        "statusCheckRollup": [
            {"name": "Tests", "status": "COMPLETED", "conclusion": "SUCCESS"},
        ],
        "labels": [],
        "author": {"login": "FAZuH"},
        "reviews": [],
        "closingIssuesReferences": [],
        "url": f"https://github.com/o/r/pull/{number}",
    }
    base.update(extra)
    return base


def pull_review(state="APPROVED", commit=HEAD, user=REVIEWER_ID):
    return {"state": state, "commit_id": commit, "user": {"id": user}}


def pull_suite(conclusion="success", runs=1, app="github-actions", status="completed"):
    return {
        "app": {"slug": app},
        "status": status,
        "conclusion": conclusion,
        "latest_check_runs_count": runs,
    }


class Harness(unittest.TestCase):
    def invoke(self, *args, fixture=None, with_gh=True, mint=True, helper=None, stdin_text=None, cwd_root=False, cwd_path=None, script=None):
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
            if cwd_path is not None:
                cwd = str(cwd_path)
            elif cwd_root:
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


class PrCreateEdit(Harness):
    def test_pr_create_auto_hold_on_needs_design_linked_issue(self):
        fixture = base_state(issues={5: issue(5, ["needs-design"])})
        done, log, final = self.invoke(
            "--json", "--repo", "o/r", "pr", "create",
            "--title", "T", "--body", "Fixes #5", "--base", "main",
            "--head", "feat/x", "--label", "bug",
            fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["number"], 1)
        self.assertTrue(payload["data"]["hold_applied"])
        self.assertEqual(payload["labels_after"], ["bug", "ready-for-human"])
        self.assertEqual(final["prs"]["o/r"]["1"]["labels"], ["bug", "ready-for-human"])
        self.assertNotIn("Fixes #5", done.stdout)
        self.assertTrue(any(entry["args"][:2] == ["pr", "create"] for entry in log))
        self.assertTrue(all(entry["gh_token"] == "" for entry in log))

    def test_pr_create_no_hold_and_refusals(self):
        done, log, final = self.invoke(
            "--json", "--repo", "o/r", "pr", "create", "--title", "T", "--body", "plain",
            fixture=base_state(issues={5: issue(5, ["needs-triage"])}),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["data"]["hold_applied"])
        self.assertEqual(final["prs"]["o/r"]["1"]["labels"], [])

        fixture = base_state()
        for args, code in [
            (["--repo", "o/r", "pr", "create", "--body", "b"], 2),
            (["--repo", "o/r", "pr", "create", "--title", "T"], 2),
            (["--repo", "o/r", "pr", "create", "--title", "T", "--body", ""], 1),
            (["--repo", "o/r", "pr", "create", "--title", "T", "--body", "b", "--label", "ready-for-human"], 1),
            (["--repo", "o/r", "pr", "create", "--title", "T", "--body", "b", "--label", "scope:missing"], 1),
        ]:
            done, log, _ = self.invoke(*args, fixture=fixture)
            self.assertEqual(done.returncode, code, (args, done.stderr))
            self.assertFalse(any(entry["args"][:2] == ["pr", "create"] for entry in log), args)
        done, log, final = self.invoke(
            "--json", "--dry-run", "--repo", "o/r", "pr", "create",
            "--title", "T", "--body", "b", "--label", "bug", fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(self.json_of(done)["dry_run"])
        self.assertEqual(final.get("prs", {}).get("o/r", {}), {})
        self.assertFalse(any(entry["args"][:2] == ["pr", "create"] for entry in log))

    def test_pr_edit_fields_labels_draft_and_closed(self):
        fixture = base_state(prs={"o/r": {"7": pull(labels=["bug"], isDraft=True)}})
        done, log, final = self.invoke(
            "--json", "--repo", "o/r", "pr", "edit", "7",
            "--title", "New", "--add-label", "enhancement", "--remove-label", "bug", "--ready",
            fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["labels_before"], ["bug"])
        self.assertEqual(payload["labels_after"], ["enhancement"])
        self.assertFalse(payload["data"]["isDraft"])
        self.assertEqual(payload["data"]["base"], "main")
        pr = final["prs"]["o/r"]["7"]
        self.assertEqual(pr["title"], "New")
        self.assertEqual(pr["labels"], ["enhancement"])
        self.assertFalse(pr["isDraft"])
        self.assertTrue(any(entry["args"][:2] == ["pr", "edit"] for entry in log))
        self.assertTrue(any("pr ready" in " ".join(entry["args"]) for entry in log))
        self.assertTrue(any(entry["args"][:2] == ["api", "--method"] and "PUT" in entry["args"] for entry in log))

        fixture = base_state(prs={"o/r": {"7": pull(isDraft=False)}})
        done, log, final = self.invoke(
            "--json", "--repo", "o/r", "pr", "edit", "7", "--draft", fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(self.json_of(done)["data"]["isDraft"])
        self.assertTrue(final["prs"]["o/r"]["7"]["isDraft"])
        ready = [entry["args"] for entry in log if entry["args"][:2] == ["pr", "ready"]]
        self.assertEqual(ready, [["pr", "ready", "7", "-R", "o/r", "--undo"]])

        for args, code in [
            (["--repo", "o/r", "pr", "edit", "7", "--ready", "--draft"], 2),
            (["--repo", "o/r", "pr", "edit", "7"], 2),
            (["--repo", "o/r", "pr", "edit", "7", "--add-label", "ready-for-human"], 1),
            (["--repo", "o/r", "pr", "edit", "7", "--add-label", "scope:missing"], 1),
        ]:
            done, log, _ = self.invoke(*args, fixture=base_state(prs={"o/r": {"7": pull()}}))
            self.assertEqual(done.returncode, code, (args, done.stderr))
            self.assertFalse(write_calls(log), args)
        done, log, _ = self.invoke(
            "--repo", "o/r", "pr", "edit", "7", "--title", "X",
            fixture=base_state(prs={"o/r": {"7": pull(state="CLOSED")}}),
        )
        self.assertEqual(done.returncode, 1)
        self.assertFalse(write_calls(log))
        done, log, final = self.invoke(
            "--json", "--dry-run", "--repo", "o/r", "pr", "edit", "7", "--title", "X", "--add-label", "bug",
            fixture=base_state(prs={"o/r": {"7": pull()}}),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(self.json_of(done)["dry_run"])
        self.assertFalse(write_calls(log))

    def test_pr_hold_and_allow_markers_idempotent_and_closed(self):
        def pr_fixture(labels=(), state="OPEN"):
            return base_state(prs={"o/r": {"7": pull(labels=list(labels), state=state)}})

        done, log, final = self.invoke("--json", "--repo", "o/r", "pr", "hold", "7", fixture=pr_fixture())
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["labels_after"], ["ready-for-human"])
        self.assertEqual(final["prs"]["o/r"]["7"]["labels"], ["ready-for-human"])
        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "hold", "7", fixture=pr_fixture(["ready-for-human"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["changed"])
        self.assertEqual(write_calls(log), [])
        done, log, final = self.invoke(
            "--json", "--repo", "o/r", "pr", "hold", "7", "--clear", fixture=pr_fixture(["ready-for-human", "bug"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["labels_after"], ["bug"])
        self.assertEqual(final["prs"]["o/r"]["7"]["labels"], ["bug"])

        done, log, final = self.invoke("--json", "--repo", "o/r", "pr", "allow", "7", fixture=pr_fixture())
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["labels_after"], ["ready-for-agent"])
        self.assertEqual(payload["data"]["headRefOid"], HEAD)
        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "allow", "7", fixture=pr_fixture(["ready-for-agent"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(self.json_of(done)["changed"])
        self.assertEqual(write_calls(log), [])
        done, log, final = self.invoke(
            "--json", "--repo", "o/r", "pr", "allow", "7", "--revoke", fixture=pr_fixture(["ready-for-agent"]),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["labels_after"], [])
        self.assertEqual(final["prs"]["o/r"]["7"]["labels"], [])

        for args in (
            ["pr", "hold", "7"],
            ["pr", "allow", "7"],
        ):
            done, log, _ = self.invoke(
                "--repo", "o/r", *args, fixture=pr_fixture(state="MERGED"),
            )
            self.assertEqual(done.returncode, 1, done.stderr)
            self.assertFalse(write_calls(log), args)
        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "allow", "7", "--revoke",
            fixture=pr_fixture(["ready-for-agent"], state="CLOSED"),
        )
        self.assertEqual(done.returncode, 0, done.stderr)


class PrReviewChecksMerge(Harness):
    def test_pr_comment_and_review_author_verification_and_payloads(self):
        fixture = base_state(prs={"o/r": {"7": pull()}})
        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "comment", "7", "--body", "hello", fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["author"], "zubot-jr[bot]")
        self.assertNotIn(TOKEN, done.stdout + done.stderr)
        posts = [entry for entry in log if entry["args"][:2] == ["api", "--method"] and "POST" in entry["args"]]
        self.assertEqual(len(posts), 1)
        self.assertEqual(posts[0]["gh_token"], TOKEN)
        self.assertEqual(posts[0]["args"][3], "repos/o/r/issues/7/comments")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "comment", "7", "--body", "hello",
            fixture=base_state(prs={"o/r": {"7": pull()}}, comment_author="FAZuH"),
        )
        self.assertEqual(done.returncode, 5, done.stderr)
        self.assertEqual(self.json_of(done)["error"]["code"], "author_mismatch")

        with tempfile.TemporaryDirectory() as tmp:
            comments_path = Path(tmp) / "comments.json"
            comments_path.write_text(json.dumps([
                {"path": "a.py", "line": 3, "body": "fix", "start_line": 2},
            ]))
            done, log, final = self.invoke(
                "--json", "--repo", "o/r", "pr", "review", "7",
                "--body", "please fix", "--comments", str(comments_path),
                fixture=base_state(prs={"o/r": {"7": pull()}}),
            )
            self.assertEqual(done.returncode, 0, done.stderr)
            payload = self.json_of(done)
            self.assertEqual(payload["data"]["state"], "COMMENTED")
            self.assertEqual(payload["data"]["author"], "zubot-jr[bot]")
            self.assertEqual(payload["data"]["commit"], None)
            review_posts = [entry for entry in log if entry["args"][:2] == ["api", "--method"] and "POST" in entry["args"]]
            self.assertEqual(len(review_posts), 1)
            self.assertEqual(review_posts[0]["args"][3], "repos/o/r/pulls/7/reviews")
            self.assertEqual(review_posts[0]["gh_token"], TOKEN)
            sent = json.loads(review_posts[0]["stdin"])
            self.assertEqual(sent["event"], "COMMENT")
            self.assertEqual(sent["body"], "please fix")
            self.assertEqual(sent["comments"], [{"path": "a.py", "line": 3, "body": "fix", "start_line": 2}])
            self.assertNotIn("please fix", done.stdout)
            self.assertNotIn(TOKEN, done.stdout + done.stderr)

            bad_path = Path(tmp) / "bad.json"
            bad_path.write_text("not json")
            for extra, code in [
                (["--event", "APPROVE"], 2),
                (["--event", "APPROVE", "--commit", "abc"], 2),
                (["--comments", str(bad_path)], 2),
                (["--comments", str(Path(tmp) / "missing.json")], 2),
            ]:
                done, log, _ = self.invoke(
                    "--repo", "o/r", "pr", "review", "7", "--body", "b", *extra,
                    fixture=base_state(prs={"o/r": {"7": pull()}}),
                )
                self.assertEqual(done.returncode, code, (extra, done.stderr))
                self.assertFalse(write_calls(log), extra)
        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "review", "7",
            "--event", "APPROVE", "--commit", HEAD, "--body", "ok",
            fixture=base_state(prs={"o/r": {"7": pull()}}),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["state"], "APPROVED")
        self.assertEqual(self.json_of(done)["data"]["commit"], HEAD)
        sent = json.loads([entry for entry in log if "POST" in entry["args"]][0]["stdin"])
        self.assertEqual(sent["commit_id"], HEAD)
        self.assertEqual(sent["event"], "APPROVE")

        done, _, _ = self.invoke(
            "--repo", "o/r", "pr", "review", "7", "--body", "", fixture=base_state(prs={"o/r": {"7": pull()}}),
        )
        self.assertEqual(done.returncode, 1)
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "review", "7", "--body", "ok",
            fixture=base_state(prs={"o/r": {"7": pull()}}, review_author="FAZuH"),
        )
        self.assertEqual(done.returncode, 5, done.stderr)
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "review", "7", "--event", "APPROVE", "--commit", HEAD, "--body", "ok",
            fixture=base_state(prs={"o/r": {"7": pull()}}, review_state="COMMENTED"),
        )
        self.assertEqual(done.returncode, 4, done.stderr)
        self.assertEqual(self.json_of(done)["error"]["code"], "review_state_mismatch")

    def test_pr_checks_pass_fail_pending_and_suites(self):
        pass_fixture = base_state(
            prs={"o/r": {"7": pull(statusCheckRollup=[
                {"name": "Tests", "status": "COMPLETED", "conclusion": "SUCCESS", "detailsUrl": "u1"},
                {"context": "deploy", "state": "SUCCESS", "targetUrl": "u2"},
            ])}},
            pr_suites=[{"check_suites": [pull_suite(runs=2)]}],
        )
        done, log, _ = self.invoke("--json", "--repo", "o/r", "pr", "checks", "7", fixture=pass_fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["overall"], "pass")
        self.assertEqual([c["name"] for c in payload["data"]["checks"]], ["Tests", "deploy"])
        self.assertEqual(payload["data"]["checks"][0]["url"], "u1")

        fail_fixture = base_state(prs={"o/r": {"7": pull(statusCheckRollup=[
            {"name": "Tests", "status": "COMPLETED", "conclusion": "FAILURE"},
        ])}})
        done, _, _ = self.invoke("--json", "--repo", "o/r", "pr", "checks", "7", fixture=fail_fixture)
        self.assertEqual(done.returncode, 1, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "checks_failed")
        self.assertEqual(payload["data"]["overall"], "fail")

        pending_fixture = base_state(prs={"o/r": {"7": pull(statusCheckRollup=[
            {"name": "Tests", "status": "IN_PROGRESS", "conclusion": ""},
        ])}})
        done, _, _ = self.invoke("--json", "--repo", "o/r", "pr", "checks", "7", fixture=pending_fixture)
        self.assertEqual(done.returncode, 8, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["overall"], "pending")

        none_fixture = base_state(prs={"o/r": {"7": pull(statusCheckRollup=[])}}, pr_suites=[{"check_suites": []}])
        done, _, _ = self.invoke("--json", "--repo", "o/r", "pr", "checks", "7", fixture=none_fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["overall"], "pass")

        suite_fixture = base_state(
            prs={"o/r": {"7": pull(statusCheckRollup=[])}},
            pr_suites=[{"check_suites": [pull_suite("startup_failure", 0)]}],
        )
        done, _, _ = self.invoke("--json", "--repo", "o/r", "pr", "checks", "7", fixture=suite_fixture)
        self.assertEqual(done.returncode, 1, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["overall"], "fail")

        done, _, _ = self.invoke("--repo", "o/r", "pr", "checks", "not-a-pr", fixture=pass_fixture)
        self.assertEqual(done.returncode, 2)

    def test_pr_merge_check_merge_cleanup_and_verify(self):
        def merge_fixture(**extra):
            fixture = base_state(
                prs={"o/r": {"7": pull(
                    closingIssuesReferences=[{"number": 9, "repository": {"nameWithOwner": "o/r"}}],
                )}},
                pr_reviews=[[pull_review()]],
                pr_suites=[{"check_suites": [pull_suite()]}],
                merge_sha="c" * 40,
                issues={9: issue(9, ["in-progress", "bug"], state="CLOSED")},
            )
            fixture.update(extra)
            return fixture

        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7", "--check", fixture=merge_fixture(),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["data"]["may_merge"])
        self.assertEqual(payload["data"]["head"], HEAD)
        self.assertFalse(any("/merge" in " ".join(entry["args"]) for entry in log))

        refused = merge_fixture(pr_reviews=[[]])
        done, log, _ = self.invoke("--json", "--repo", "o/r", "pr", "merge", "7", "--check", fixture=refused)
        self.assertEqual(done.returncode, 1, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "merge_refused")
        self.assertIn("no review by ZuBot Jr", payload["error"]["reasons"])
        self.assertFalse(any("/merge" in " ".join(entry["args"]) for entry in log))

        done, log, final = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7", fixture=merge_fixture(),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["merged_sha"], "c" * 40)
        self.assertTrue(payload["data"]["branch_deleted"])
        self.assertEqual(payload["data"]["cleaned_issues"], [9])
        self.assertEqual(final["issues"]["o/r"]["9"]["labels"], ["bug"])
        merge_calls = [entry for entry in log if "/pulls/7/merge" in " ".join(entry["args"]) and "PUT" in entry["args"]]
        self.assertEqual(len(merge_calls), 1)
        self.assertEqual(merge_calls[0]["gh_token"], TOKEN)
        self.assertEqual(
            merge_calls[0]["args"],
            ["api", "--method", "PUT", "repos/o/r/pulls/7/merge", "-f", "merge_method=merge", "-f", f"sha={HEAD}"],
        )
        tokens = [entry for entry in log if entry["gh_token"]]
        self.assertEqual(len(tokens), 1, tokens)
        self.assertNotIn(TOKEN, done.stdout + done.stderr)
        deletes = [entry for entry in log if "DELETE" in entry["args"]]
        self.assertEqual(len(deletes), 1)
        self.assertIn("git/refs/heads/feat/x", deletes[0]["args"][3])

        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=merge_fixture(merge_author="FAZuH", merge_user="zubot-jr[bot]"),
        )
        self.assertEqual(done.returncode, 5, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "author_mismatch")
        self.assertEqual(payload["data"]["merged_sha"], "c" * 40)
        self.assertEqual(sum(1 for entry in log if "/pulls/7/merge" in " ".join(entry["args"])), 1)
        self.assertFalse(any("DELETE" in entry["args"] for entry in log))

        no_checks = merge_fixture(
            prs={"o/r": {"7": pull(statusCheckRollup=[], closingIssuesReferences=[])}},
            pr_suites=[{"check_suites": []}],
            issues={},
        )
        done, _, _ = self.invoke("--json", "--repo", "o/r", "pr", "merge", "7", fixture=no_checks)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(any("no PR checks" in w for w in payload["warnings"]))

        done, _, _ = self.invoke(
            "--repo", "o/r", "pr", "merge", "7",
            fixture=merge_fixture(fail_write=True),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("merged o/r#7 as ccccccc", done.stdout)
        self.assertIn("could not remove status labels", done.stderr)
        self.assertNotIn("could not remove status labels", done.stdout)

        done, log, _ = self.invoke(
            "--json", "--dry-run", "--repo", "o/r", "pr", "merge", "7", fixture=merge_fixture(),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(self.json_of(done)["dry_run"])
        self.assertFalse(any("/merge" in " ".join(entry["args"]) for entry in log))

        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7", "--check",
            fixture=merge_fixture(), mint=False,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=merge_fixture(), mint=False,
        )
        self.assertEqual(done.returncode, 3, done.stderr)
        self.assertEqual(self.json_of(done)["error"]["code"], "zubot_token_missing")

        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7", "--check",
            fixture=merge_fixture(prs={"o/r": {"7": pull(state="MERGED")}}),
        )
        self.assertEqual(done.returncode, 1, done.stderr)


class PrMergeLocalCleanup(Harness):
    def git(self, *args, cwd, check=True):
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        done = subprocess.run(
            ["git", *args], cwd=str(cwd), env=env, capture_output=True, text=True, check=False
        )
        if check and done.returncode != 0:
            self.fail(f"git {' '.join(args)} failed: {done.stderr}")
        return done.stdout.strip()

    def set_up_repo(self, origin="https://github.com/o/r.git"):
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        root = Path(holder.name)
        repo = root / "repo"
        repo.mkdir()
        self.git("init", "-q", cwd=repo)
        self.git("config", "user.email", "t@e.st", cwd=repo)
        self.git("config", "user.name", "t", cwd=repo)
        self.git("config", "commit.gpgsign", "false", cwd=repo)
        (repo / ".gitignore").write_text("node_modules/\n__pycache__/\n.scratch/\n.env\n")
        (repo / "a.txt").write_text("a\n")
        self.git("add", "-A", cwd=repo)
        self.git("commit", "-qm", "init", cwd=repo)
        self.git("branch", "-M", "main", cwd=repo)
        self.git("remote", "add", "origin", origin, cwd=repo)
        return root, repo

    def sha(self, repo, ref="HEAD"):
        return self.git("rev-parse", ref, cwd=repo)

    def merge_fixture(self, head, branch="feat/x", pr_fields=None, **extra):
        fixture = base_state(
            prs={"o/r": {"7": pull(headRefOid=head, headRefName=branch, **(pr_fields or {}))}},
            pr_reviews=[[pull_review(commit=head)]],
            pr_suites=[{"check_suites": [pull_suite()]}],
        )
        fixture.update(extra)
        return fixture

    def worktree(self, root, repo, branch="feat/x", name=None):
        path = root / (name or f"wt-{branch.replace('/', '-')}")
        self.git("worktree", "add", "-q", "-b", branch, str(path), cwd=repo)
        return path

    def test_pr_merge_removes_clean_worktree_and_branch_with_allowlisted_ignores(self):
        root, repo = self.set_up_repo()
        path = self.worktree(root, repo)
        (path / "node_modules" / "pkg").mkdir(parents=True)
        (path / "node_modules" / "pkg" / "a.js").write_text("abc")
        (path / "__pycache__").mkdir()
        (path / "__pycache__" / "a.pyc").write_text("xy")
        head = self.sha(repo, "feat/x")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        cleanup = payload["data"]["worktree_cleanup"]
        self.assertTrue(cleanup["attempted"])
        self.assertTrue(cleanup["worktree_removed"])
        self.assertTrue(cleanup["branch_deleted"])
        self.assertEqual(cleanup["branch"], "feat/x")
        self.assertEqual(cleanup["worktree"], str(path))
        ignored = {entry["path"]: entry for entry in cleanup["ignored_paths"]}
        self.assertEqual(set(ignored), {"__pycache__/", "node_modules/"})
        self.assertTrue(all(entry["allowlisted"] for entry in ignored.values()))
        self.assertEqual(cleanup["ignored_size"], 5)
        self.assertFalse(path.exists())
        self.assertEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")
        main_head = self.sha(repo)
        self.git("branch", "feat/human", cwd=repo)
        human, _, _ = self.invoke(
            "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(main_head, branch="feat/human"),
            cwd_path=repo,
        )
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("removed local branch feat/human", human.stdout)

    def test_pr_merge_removes_branch_only(self):
        root, repo = self.set_up_repo()
        self.git("checkout", "-q", "-b", "feat/x", cwd=repo)
        head = self.sha(repo)
        self.git("checkout", "-q", "main", cwd=repo)
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertTrue(cleanup["attempted"])
        self.assertFalse(cleanup["worktree_removed"])
        self.assertTrue(cleanup["branch_deleted"])
        self.assertIsNone(cleanup["worktree"])
        self.assertEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")

    def test_pr_merge_local_cleanup_leaves_other_merged_worktree_untouched(self):
        root, repo = self.set_up_repo()
        path = self.worktree(root, repo)
        self.git("checkout", "-q", "-b", "feat/other", cwd=repo)
        (repo / "other.txt").write_text("other\n")
        self.git("add", "other.txt", cwd=repo)
        self.git("commit", "-qm", "other", cwd=repo)
        self.git("checkout", "-q", "main", cwd=repo)
        self.git("merge", "--no-ff", "-q", "-m", "merge other", "feat/other", cwd=repo)
        other = root / "wt-other"
        self.git("worktree", "add", "-q", str(other), "feat/other", cwd=repo)
        head = self.sha(repo, "feat/x")
        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertTrue(cleanup["worktree_removed"])
        self.assertTrue(cleanup["branch_deleted"])
        self.assertFalse(path.exists())
        self.assertEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")
        self.assertTrue(other.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/other", cwd=repo), "")
        self.assertIn(str(other), self.git("worktree", "list", cwd=repo))
        deletes = [
            " ".join(entry["args"]) for entry in log
            if "--method" in entry["args"] and "DELETE" in entry["args"]
        ]
        self.assertTrue(any("refs/heads/feat/x" in call for call in deletes))
        self.assertFalse(any("feat/other" in call for call in deletes))

    def test_pr_merge_keeps_dirty_and_untracked_worktrees(self):
        for kind in ("dirty", "untracked"):
            root, repo = self.set_up_repo()
            path = self.worktree(root, repo)
            if kind == "dirty":
                (path / "a.txt").write_text("changed\n")
            else:
                (path / "new.txt").write_text("new\n")
            head = self.sha(repo, "feat/x")
            done, _, _ = self.invoke(
                "--json", "--repo", "o/r", "pr", "merge", "7",
                fixture=self.merge_fixture(head), cwd_path=repo,
            )
            self.assertEqual(done.returncode, 0, (kind, done.stderr))
            payload = self.json_of(done)
            cleanup = payload["data"]["worktree_cleanup"]
            self.assertTrue(cleanup["attempted"])
            self.assertFalse(cleanup["branch_deleted"])
            self.assertFalse(cleanup["worktree_removed"])
            self.assertEqual(cleanup["reason"], "dirty worktree")
            self.assertTrue(path.exists())
            self.assertNotEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")
            self.assertTrue(any("kept local worktree" in warning for warning in payload["warnings"]))

    def test_pr_merge_keeps_non_allowlisted_ignored_files_and_reports_paths(self):
        root, repo = self.set_up_repo()
        path = self.worktree(root, repo)
        (path / "node_modules").mkdir()
        (path / "node_modules" / "a.js").write_text("abc")
        (path / ".scratch").mkdir()
        (path / ".scratch" / "note.md").write_text("keep me")
        (path / ".env").write_text("secret")
        head = self.sha(repo, "feat/x")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        cleanup = payload["data"]["worktree_cleanup"]
        self.assertFalse(cleanup["branch_deleted"])
        self.assertIn(".scratch/", cleanup["reason"])
        self.assertIn(".env", cleanup["reason"])
        entries = {entry["path"]: entry for entry in cleanup["ignored_paths"]}
        self.assertFalse(entries[".scratch/"]["allowlisted"])
        self.assertFalse(entries[".env"]["allowlisted"])
        self.assertTrue(entries["node_modules/"]["allowlisted"])
        self.assertEqual(cleanup["ignored_size"], 3 + 7 + 6)
        self.assertTrue((path / ".scratch" / "note.md").exists())
        self.assertTrue(path.exists())
        self.assertTrue(
            any("ignored files not rebuildable" in warning for warning in payload["warnings"])
        )

    def test_pr_merge_keeps_unmerged_and_wrong_local_head(self):
        root, repo = self.set_up_repo()
        path = self.worktree(root, repo)
        local_tip = self.sha(repo, "feat/x")
        head = "b" * 40
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertFalse(cleanup["branch_deleted"])
        self.assertEqual(cleanup["reason"], "unmerged")
        self.assertTrue(path.exists())
        self.assertNotEqual(local_tip, head)
        self.assertNotEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")

    def test_pr_merge_merged_proof_by_merge_commit_ancestry(self):
        root, repo = self.set_up_repo()
        self.git("checkout", "-q", "-b", "feat/x", cwd=repo)
        (repo / "b.txt").write_text("b\n")
        self.git("add", "b.txt", cwd=repo)
        self.git("commit", "-qm", "feature", cwd=repo)
        feature = self.sha(repo)
        self.git("checkout", "-q", "main", cwd=repo)
        (repo / "c.txt").write_text("c\n")
        self.git("add", "c.txt", cwd=repo)
        self.git("commit", "-qm", "mainline", cwd=repo)
        mainline = self.sha(repo)
        self.git("merge", "--no-ff", "-m", "merge feature", "feat/x", cwd=repo)
        merge_commit = self.sha(repo)
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(mainline, merge_sha=merge_commit),
            cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertTrue(cleanup["branch_deleted"])
        self.assertEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")
        self.assertNotEqual(feature, mainline)

    def test_pr_merge_protects_main_deploy_locked_and_current_branch(self):
        for branch in ("main", "deploy"):
            root, repo = self.set_up_repo()
            if branch == "deploy":
                self.git("checkout", "-q", "-b", "deploy", cwd=repo)
            head = self.sha(repo, branch)
            done, _, _ = self.invoke(
                "--json", "--repo", "o/r", "pr", "merge", "7",
                fixture=self.merge_fixture(head, branch=branch), cwd_path=repo,
            )
            self.assertEqual(done.returncode, 0, (branch, done.stderr))
            cleanup = self.json_of(done)["data"]["worktree_cleanup"]
            self.assertFalse(cleanup["branch_deleted"])
            self.assertIn("protected branch", cleanup["reason"])
            self.assertNotEqual(self.git("branch", "--list", branch, cwd=repo), "")

        root, repo = self.set_up_repo()
        path = self.worktree(root, repo)
        self.git("worktree", "lock", str(path), cwd=repo)
        head = self.sha(repo, "feat/x")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertEqual(cleanup["reason"], "locked worktree")
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")
        self.git("worktree", "unlock", str(path), cwd=repo)

        root, repo = self.set_up_repo()
        path = self.worktree(root, repo)
        head = self.sha(repo, "feat/x")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=path,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertEqual(cleanup["reason"], "current branch")
        self.assertTrue(path.exists())

    def test_pr_merge_leaves_detached_reviewer_home_alone(self):
        root, repo = self.set_up_repo()
        detached = root / "reviewer-home"
        self.git("worktree", "add", "-q", "--detach", str(detached), "main", cwd=repo)
        path = self.worktree(root, repo)
        head = self.sha(repo, "feat/x")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertTrue(cleanup["branch_deleted"])
        self.assertFalse(path.exists())
        self.assertTrue(detached.exists())
        self.assertIn(str(detached), self.git("worktree", "list", cwd=repo))

    def test_pr_merge_skips_origin_mismatch_cross_repo_and_opt_out(self):
        root, repo = self.set_up_repo(origin="https://github.com/other/repo.git")
        path = self.worktree(root, repo)
        head = self.sha(repo, "feat/x")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        cleanup = payload["data"]["worktree_cleanup"]
        self.assertFalse(cleanup["attempted"])
        self.assertEqual(cleanup["reason"], "origin mismatch")
        self.assertTrue(path.exists())
        self.assertFalse(any("local" in warning for warning in payload["warnings"]))

        root, repo = self.set_up_repo()
        path = self.worktree(root, repo)
        head = self.sha(repo, "feat/x")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head, pr_fields={"isCrossRepository": True}), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertFalse(cleanup["attempted"])
        self.assertEqual(cleanup["reason"], "cross-repository")
        self.assertTrue(path.exists())

        root, repo = self.set_up_repo()
        path = self.worktree(root, repo)
        head = self.sha(repo, "feat/x")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7", "--no-worktree-cleanup",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        cleanup = payload["data"]["worktree_cleanup"]
        self.assertFalse(cleanup["attempted"])
        self.assertEqual(cleanup["reason"], "disabled")
        self.assertTrue(path.exists())

        root, repo = self.set_up_repo()
        head = self.sha(repo)
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head, branch="feat/missing"), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertFalse(cleanup["attempted"])
        self.assertEqual(cleanup["reason"], "no local branch")

    def test_pr_merge_submodule_uninitialized_removed_and_ignored_checked(self):
        root, repo = self.set_up_repo()
        sub = root / "subsrc"
        sub.mkdir()
        self.git("init", "-q", cwd=sub)
        self.git("config", "user.email", "t@e.st", cwd=sub)
        self.git("config", "user.name", "t", cwd=sub)
        self.git("config", "commit.gpgsign", "false", cwd=sub)
        (sub / ".gitignore").write_text("node_modules/\n__pycache__/\n.env\n")
        (sub / "s.txt").write_text("sub\n")
        self.git("add", "-A", cwd=sub)
        self.git("commit", "-qm", "sub", cwd=sub)
        self.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", str(sub), "sub", cwd=repo)
        self.git("commit", "-qm", "add submodule", cwd=repo)

        def add_worktree(branch):
            path = root / f"wt-{branch.replace('/', '-')}"
            self.git("worktree", "add", "-q", "-b", branch, str(path), cwd=repo)
            return path

        uninit = add_worktree("feat/subuninit")
        head = self.sha(repo, "feat/subuninit")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head, branch="feat/subuninit"), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertTrue(cleanup["worktree_removed"])
        self.assertTrue(cleanup["branch_deleted"])
        self.assertFalse(uninit.exists())

        env_wt = add_worktree("feat/subenv")
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=env_wt)
        (env_wt / "sub" / ".env").write_text("secret")
        head = self.sha(repo, "feat/subenv")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head, branch="feat/subenv"), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        cleanup = self.json_of(done)["data"]["worktree_cleanup"]
        self.assertFalse(cleanup["branch_deleted"])
        self.assertIn("sub/.env", cleanup["reason"])
        entries = {entry["path"]: entry for entry in cleanup["ignored_paths"]}
        self.assertFalse(entries["sub/.env"]["allowlisted"])
        self.assertEqual(cleanup["ignored_size"], 6)
        self.assertTrue((env_wt / "sub" / ".env").exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/subenv", cwd=repo), "")

        cache_wt = add_worktree("feat/subcache")
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=cache_wt)
        (cache_wt / "sub" / "__pycache__").mkdir()
        (cache_wt / "sub" / "__pycache__" / "a.pyc").write_text("xy")
        head = self.sha(repo, "feat/subcache")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head, branch="feat/subcache"), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        cleanup = payload["data"]["worktree_cleanup"]
        self.assertTrue(cleanup["worktree_removed"])
        self.assertTrue(cleanup["branch_deleted"])
        entries = {entry["path"]: entry for entry in cleanup["ignored_paths"]}
        self.assertTrue(entries["sub/__pycache__/"]["allowlisted"])
        self.assertFalse(cache_wt.exists())

    def test_pr_merge_cleanup_failures_do_not_fail_the_merge(self):
        root, repo = self.set_up_repo()
        self.git("checkout", "-q", "-b", "feat/x", cwd=repo)
        head = self.sha(repo)
        self.git("checkout", "-q", "main", cwd=repo)
        lock = repo / ".git" / "refs" / "heads" / "feat" / "x.lock"
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.write_text("")
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "pr", "merge", "7",
            fixture=self.merge_fixture(head), cwd_path=repo,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        cleanup = payload["data"]["worktree_cleanup"]
        self.assertEqual(payload["data"]["merged_sha"], "c" * 40)
        self.assertFalse(cleanup["branch_deleted"])
        self.assertEqual(cleanup["reason"], "branch delete failed")
        self.assertTrue(any("could not delete local branch" in warning for warning in payload["warnings"]))
        self.assertNotEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")
        lock.unlink()

        root, repo = self.set_up_repo()
        path = self.worktree(root, repo)
        head = self.sha(repo, "feat/x")
        os.chmod(root, 0o555)
        try:
            done, _, _ = self.invoke(
                "--json", "--repo", "o/r", "pr", "merge", "7",
                fixture=self.merge_fixture(head), cwd_path=repo,
            )
        finally:
            os.chmod(root, 0o755)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        cleanup = payload["data"]["worktree_cleanup"]
        self.assertEqual(cleanup["reason"], "worktree remove failed")
        self.assertFalse(cleanup["worktree_removed"])
        self.assertFalse(cleanup["branch_deleted"])
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")
        self.assertTrue(any("worktree remove failed" in warning for warning in payload["warnings"]))

class CiCommands(Harness):
    def test_ci_runs_list_and_run_view(self):
        fixture = base_state(
            runs=[
                {
                    "databaseId": 55, "workflowName": "CI", "displayTitle": "Fix",
                    "status": "completed", "conclusion": "success", "headSha": HEAD,
                    "url": "https://github.com/o/r/actions/runs/55", "createdAt": "2027-01-01T00:00:00Z",
                }
            ],
            run_views={
                "55": {
                    "status": "completed", "conclusion": "success",
                    "url": "https://github.com/o/r/actions/runs/55",
                    "jobs": [{
                        "databaseId": 7, "name": "tests", "status": "completed", "conclusion": "success",
                        "steps": [{"number": 1, "name": "checkout", "status": "completed", "conclusion": "success"}],
                    }],
                }
            },
            run_log="log line\n",
        )
        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "ci", "runs", "list",
            "--branch", "main", "--workflow", "CI", "--event", "push", "--status", "completed", "--limit", "5",
            fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        run = self.json_of(done)["data"]["runs"][0]
        self.assertEqual(run["id"], 55)
        self.assertEqual(run["title"], "Fix")
        self.assertEqual(run["workflowName"], "CI")
        args = log[0]["args"]
        for flag in ("--branch", "main", "--workflow", "CI", "--event", "push", "--status", "completed", "--limit", "5"):
            self.assertIn(flag, args)
        self.assertIn("databaseId", args[args.index("--json") + 1])

        done, log, _ = self.invoke("--json", "--repo", "o/r", "ci", "run", "view", "55", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)["data"]
        self.assertEqual(payload["status"], "completed")
        self.assertEqual(payload["conclusion"], "success")
        self.assertEqual(payload["jobs"][0]["id"], 7)
        self.assertEqual(payload["jobs"][0]["name"], "tests")
        self.assertEqual(payload["jobs"][0]["steps"][0]["name"], "checkout")

        for flag, gh_flag in (("--log", "--log"), ("--failed", "--log-failed")):
            done, log, _ = self.invoke(
                "--json", "--repo", "o/r", "ci", "run", "view", "55", flag, fixture=fixture,
            )
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(self.json_of(done)["data"]["log"], "log line\n")
            self.assertIn(gh_flag, log[0]["args"])
        done, log, _ = self.invoke(
            "--repo", "o/r", "ci", "run", "view", "55", "--log", "--failed", fixture=fixture,
        )
        self.assertEqual(done.returncode, 2)
        done, log, _ = self.invoke("--repo", "o/r", "ci", "run", "view", "x", fixture=fixture)
        self.assertEqual(done.returncode, 2)

    def test_ci_run_watch_success_fail_and_timeout(self):
        fixture = base_state(run_views={
            "55": [
                {"status": "in_progress", "conclusion": None, "url": "u"},
                {"status": "completed", "conclusion": "success", "url": "u"},
            ],
            "56": {"status": "completed", "conclusion": "failure", "url": "u"},
            "57": {"status": "in_progress", "conclusion": None, "url": "u"},
        })
        done, _, _ = self.invoke("--json", "--repo", "o/r", "ci", "run", "watch", "55", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)["data"]
        self.assertEqual(payload["status"], "completed")
        self.assertEqual(payload["conclusion"], "success")

        done, _, _ = self.invoke("--json", "--repo", "o/r", "ci", "run", "watch", "56", fixture=fixture)
        self.assertEqual(done.returncode, 1, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["error"]["code"], "run_failed")
        self.assertEqual(payload["data"]["conclusion"], "failure")

        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "ci", "run", "watch", "57", "--timeout", "0.3", fixture=fixture,
        )
        self.assertEqual(done.returncode, 8, done.stderr)
        payload = self.json_of(done)["data"]
        self.assertTrue(payload["timed_out"])
        self.assertEqual(payload["status"], "in_progress")
        done, _, _ = self.invoke("--repo", "o/r", "ci", "run", "watch", "57", "--timeout", "nope", fixture=fixture)
        self.assertEqual(done.returncode, 2)

    def test_ci_run_approve_and_rerun_payloads(self):
        fixture = base_state(run_views={"55": {"status": "queued", "conclusion": None, "url": "u"}})
        done, log, _ = self.invoke("--json", "--repo", "o/r", "ci", "run", "approve", "55", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)["data"]
        self.assertEqual(payload["run_id"], 55)
        self.assertEqual(payload["status"], "queued")
        posts = [entry for entry in log if entry["args"][:2] == ["api", "--method"] and "POST" in entry["args"]]
        self.assertEqual(len(posts), 1)
        self.assertEqual(posts[0]["args"], ["api", "--method", "POST", "repos/o/r/actions/runs/55/approve"])
        self.assertEqual(posts[0]["gh_token"], "")
        self.assertFalse(any(entry["args"][:2] == ["run", "approve"] for entry in log))

        done, log, _ = self.invoke(
            "--json", "--dry-run", "--repo", "o/r", "ci", "run", "approve", "55", fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["dry_run"])
        self.assertEqual(payload["data"]["path"], "repos/o/r/actions/runs/55/approve")
        self.assertFalse(any("POST" in " ".join(entry["args"]) for entry in log))

        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "ci", "run", "approve", "55",
            fixture=base_state(run_views={"55": {"status": "queued"}}, fail_run_approve=True,),
        )
        self.assertEqual(done.returncode, 4, done.stderr)
        done, _, _ = self.invoke("--repo", "o/r", "ci", "run", "approve", "x", fixture=fixture)
        self.assertEqual(done.returncode, 2)

        done, log, _ = self.invoke("--json", "--repo", "o/r", "ci", "run", "rerun", "55", fixture=fixture)
        self.assertEqual(done.returncode, 0, done.stderr)
        reruns = [entry["args"] for entry in log if entry["args"][:2] == ["run", "rerun"]]
        self.assertEqual(reruns, [["run", "rerun", "55", "-R", "o/r"]])
        done, log, _ = self.invoke(
            "--json", "--repo", "o/r", "ci", "run", "rerun", "55", "--failed-only", fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        reruns = [entry["args"] for entry in log if entry["args"][:2] == ["run", "rerun"]]
        self.assertEqual(reruns, [["run", "rerun", "55", "-R", "o/r", "--failed"]])
        self.assertTrue(self.json_of(done)["data"]["failed_only"])
        done, log, _ = self.invoke(
            "--json", "--dry-run", "--repo", "o/r", "ci", "run", "rerun", "55", fixture=fixture,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(any(entry["args"][:2] == ["run", "rerun"] for entry in log))
        done, _, _ = self.invoke(
            "--json", "--repo", "o/r", "ci", "run", "rerun", "55",
            fixture=base_state(auth_fail=True),
        )
        self.assertEqual(done.returncode, 3, done.stderr)

    def test_api_get_rejects_new_write_flags(self):
        for args in (
            ["--method", "POST", "repos/o/r/pulls/1"],
            ["-f", "state=closed", "repos/o/r/issues/1"],
            ["--body", "x", "repos/o/r/issues/1"],
            ["--commit", HEAD, "repos/o/r/issues/1"],
            ["--ready", "repos/o/r/pulls/1"],
            ["--event", "APPROVE", "repos/o/r/pulls/1"],
        ):
            done, log, _ = self.invoke("--repo", "o/r", "api", "get", *args)
            self.assertEqual(done.returncode, 2, args)
            self.assertEqual(log, [], args)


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

    def test_no_board_commands_and_unknown_commands_refused(self):
        source = SCRIPT.read_text()
        for needle in ("board_post", "board_task", "board_threads"):
            self.assertNotIn(needle, source)
        for needle in ("gh pr create", "gh pr merge"):
            self.assertIn(needle, source)
        for args in [
            ["issue", "board", "1"], ["ci", "status"], ["pr", "bogus"], ["ci", "run", "bogus", "1"],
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
        self.assertIn("14 passed, 0 failed, 14 checks", done.stdout)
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
