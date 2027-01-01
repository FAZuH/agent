#!/usr/bin/env python3
"""Tests for gh-agent worktree cleanup: merged proofs, safety guards, ignored files."""

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

GH_AGENT = Path(__file__).with_name("gh-agent")
PR_LAND = Path(__file__).with_name("pr-land")

DEFAULT_GITIGNORE = (
    "node_modules/\n"
    "__pycache__/\n"
    ".pytest_cache/\n"
    ".mypy_cache/\n"
    ".ruff_cache/\n"
    ".scratch/\n"
    ".env\n"
    "evals/\n"
    "build/\n"
)

FAKE_GH = r'''#!/usr/bin/env python3
import json, os, sys

root = os.path.dirname(os.path.abspath(__file__))
args = sys.argv[1:]
with open(os.path.join(root, "gh.log"), "a") as log:
    log.write(json.dumps(args) + "\n")
with open(os.path.join(root, "gh-state.json")) as handle:
    state = json.load(handle)

if args[:2] == ["api", "user"]:
    print("FAZuH")
    sys.exit(0)
if args[:2] == ["pr", "view"]:
    print(json.dumps(state.get("pr", {})))
    sys.exit(0)
if args[:2] == ["pr", "list"]:
    if state.get("fail"):
        sys.stderr.write("gh pr list failed\n")
        sys.exit(1)
    branch = None
    if "--head" in args:
        branch = args[args.index("--head") + 1]
    repo = None
    if "-R" in args:
        repo = args[args.index("-R") + 1]
    entries = []
    for kind, label in (("merged", "MERGED"), ("closed", "CLOSED")):
        for item in state.get(kind, []):
            if item.get("branch") != branch:
                continue
            if item.get("repo") is not None and item.get("repo") != repo:
                continue
            entries.append({
                "state": label,
                "headRefName": branch,
                "headRefOid": item.get("oid", ""),
            })
    print(json.dumps(entries))
    sys.exit(0)
if args[:1] == ["api"]:
    method = None
    if "--method" in args:
        method = args[args.index("--method") + 1]
    path = next((arg for arg in args if arg.startswith("repos/")), None)
    if method == "PUT" and path and path.endswith("/merge"):
        print(json.dumps({"sha": "c" * 40}))
        sys.exit(0)
    if method == "DELETE":
        print(json.dumps({}))
        sys.exit(0)
    if method is None and path and "/reviews" in path:
        print(json.dumps([[
            {
                "state": "APPROVED",
                "commit_id": state.get("head", ""),
                "user": {"id": 370127271},
            }
        ]]))
        sys.exit(0)
    if method is None and path and "check-suites" in path:
        print(json.dumps([{
            "check_suites": [{
                "app": {"slug": "github-actions"},
                "status": "completed",
                "conclusion": "success",
                "latest_check_runs_count": 1,
            }]
        }]))
        sys.exit(0)
    if method is None and path and "/pulls/" in path and "?" not in path:
        print(json.dumps({
            "user": {"login": "FAZuH", "type": "User"},
            "merged_by": {"login": "zubot-jr[bot]", "type": "Bot"},
        }))
        sys.exit(0)
sys.stderr.write("unexpected gh call: " + " ".join(args) + "\n")
sys.exit(1)
'''


class SweepHarness(unittest.TestCase):
    def setUp(self):
        self.holder = tempfile.TemporaryDirectory()
        self.addCleanup(self.holder.cleanup)
        self.root = Path(self.holder.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        gh = self.bin / "gh"
        gh.write_text(FAKE_GH)
        gh.chmod(0o755)
        self.gh_log = self.bin / "gh.log"
        self.gh_state = self.bin / "gh-state.json"
        self.set_gh_state()
        self.projects = self.root / "projects"
        self.projects.mkdir()

    def install_fake_opencode(self, sessions=None, exit_code=0, raw=None):
        state = self.bin / "opencode-sessions.json"
        state.write_text(raw if raw is not None else json.dumps(sessions or []))
        script = self.bin / "opencode"
        script.write_text(
            "#!/usr/bin/env python3\n"
            "import os, sys\n"
            f"if {exit_code}:\n"
            f"    sys.exit({exit_code})\n"
            "root = os.path.dirname(os.path.abspath(__file__))\n"
            "with open(os.path.join(root, 'opencode-sessions.json')) as handle:\n"
            "    sys.stdout.write(handle.read())\n"
        )
        script.chmod(0o755)
        return state

    def spawn_process_in(self, path):
        proc = subprocess.Popen(["sleep", "30"], cwd=str(path))

        def stop():
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)

        self.addCleanup(stop)
        deadline = time.monotonic() + 5
        expected = os.path.realpath(path)
        while time.monotonic() < deadline:
            try:
                if os.path.realpath(os.readlink(f"/proc/{proc.pid}/cwd")) == expected:
                    return proc
            except OSError:
                pass
            time.sleep(0.02)
        self.fail("child process did not enter worktree cwd")

    def set_gh_state(self, merged=None, closed=None, fail=False, pr=None, head=None):
        self.gh_state.write_text(json.dumps({
            "merged": merged or [],
            "closed": closed or [],
            "fail": fail,
            "pr": pr or {},
            "head": head or "",
        }))

    def git_env(self):
        return {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}

    def git(self, *args, cwd, check=True):
        done = subprocess.run(
            ["git", *args], cwd=str(cwd), env=self.git_env(),
            capture_output=True, text=True, check=False,
        )
        if check and done.returncode != 0:
            self.fail(f"git {' '.join(args)} failed: {done.stderr}")
        return done.stdout.strip()

    def invoke(self, *args, cwd=None, gh_state=None, script=None):
        if gh_state is not None:
            self.set_gh_state(**gh_state)
        if self.gh_log.exists():
            self.gh_log.write_text("")
        env = self.git_env()
        for key in ("GH_TOKEN", "GITHUB_TOKEN", "ZUBOT_TOKEN_HELPER"):
            env.pop(key, None)
        env["PATH"] = f"{self.bin}:/usr/bin:/bin"
        done = subprocess.run(
            [sys.executable, str(script or GH_AGENT), *args],
            cwd=str(cwd or self.root), env=env,
            capture_output=True, text=True, check=False,
        )
        log = []
        if self.gh_log.exists():
            for line in self.gh_log.read_text().splitlines():
                if line.strip():
                    log.append(json.loads(line))
        return done, log

    def json_of(self, done):
        try:
            return json.loads(done.stdout)
        except json.JSONDecodeError as error:
            self.fail(f"stdout is not JSON: {done.stdout!r} stderr={done.stderr!r} ({error})")

    def make_repo(self, name="repo", origin_slug="o/r", default="main"):
        bare = self.root / f"{name}-origin.git"
        self.git("init", "-q", "--bare", str(bare), cwd=self.root)
        repo = self.projects / name
        repo.mkdir(parents=True)
        self.git("init", "-q", cwd=repo)
        self.git("config", "user.email", "t@e.st", cwd=repo)
        self.git("config", "user.name", "t", cwd=repo)
        self.git("config", "commit.gpgsign", "false", cwd=repo)
        (repo / ".gitignore").write_text(DEFAULT_GITIGNORE)
        (repo / "a.txt").write_text("a\n")
        (repo / "src").mkdir()
        (repo / "src" / "keep.txt").write_text("keep\n")
        self.git("add", "-A", cwd=repo)
        self.git("commit", "-qm", "init", cwd=repo)
        self.git("branch", "-M", default, cwd=repo)
        origin_url = f"https://github.com/{origin_slug}.git"
        self.git("remote", "add", "origin", origin_url, cwd=repo)
        self.git("config", f"url.{bare}.insteadOf", origin_url, cwd=repo)
        self.git("push", "-q", "-u", "origin", default, cwd=repo)
        self.git("fetch", "-q", "origin", cwd=repo)
        self.git("symbolic-ref", "refs/remotes/origin/HEAD", f"refs/remotes/origin/{default}", cwd=repo)
        return repo

    def sha(self, repo, ref="HEAD"):
        return self.git("rev-parse", ref, cwd=repo)

    def current_branch(self, repo):
        return self.git("symbolic-ref", "--short", "HEAD", cwd=repo)

    def branch_from_main(self, repo, branch, default="main", merge=False):
        self.git("checkout", "-q", "-b", branch, cwd=repo)
        (repo / f"{branch.replace('/', '-')}.txt").write_text(branch + "\n")
        self.git("add", "-A", cwd=repo)
        self.git("commit", "-qm", f"feature {branch}", cwd=repo)
        tip = self.sha(repo)
        self.git("checkout", "-q", default, cwd=repo)
        if merge:
            self.git("merge", "--no-ff", "-q", "-m", f"merge {branch}", branch, cwd=repo)
            self.git("push", "-q", "origin", default, cwd=repo)
            self.git("fetch", "-q", "origin", cwd=repo)
        return tip

    def add_worktree(self, repo, branch, name=None, detached_ref=None):
        name = name or branch.replace("/", "-")
        path = self.projects / f"{repo.name}-wt" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if detached_ref is not None:
            self.git("worktree", "add", "-q", "--detach", str(path), detached_ref, cwd=repo)
        else:
            self.git("worktree", "add", "-q", str(path), branch, cwd=repo)
        return path

    def merged_worktree(self, repo, branch, name=None):
        self.branch_from_main(repo, branch, merge=True)
        return self.add_worktree(repo, branch, name=name)

    def merged_branch(self, repo, branch):
        self.branch_from_main(repo, branch, merge=True)
        return branch

    def items_by_branch(self, payload):
        result = {}
        for item in payload["data"]["items"]:
            if item.get("branch"):
                result[item["branch"]] = item
            elif item.get("path"):
                result[item["path"]] = item
        return result


class Sweep(SweepHarness):
    def test_dry_run_default_lists_merged_worktree_and_ignored_paths_without_mutation(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/done")
        (path / "node_modules" / "pkg").mkdir(parents=True)
        (path / "node_modules" / "pkg" / "a.js").write_text("abc")
        (path / "__pycache__").mkdir()
        (path / "__pycache__" / "a.pyc").write_text("xy")
        (path / "src" / "__pycache__").mkdir()
        (path / "src" / "__pycache__" / "b.pyc").write_text("1234")
        done, log = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["dry_run"])
        self.assertEqual(payload["action"], "worktree.cleanup")
        self.assertFalse(payload["data"]["apply"])
        self.assertEqual(payload["data"]["counts"]["remove"], 1)
        item = self.items_by_branch(payload)["feat/done"]
        self.assertEqual(item["action"], "remove worktree+branch")
        self.assertEqual(item["status"], "would-remove")
        self.assertEqual(item["path"], str(path))
        ignored = {entry["path"]: entry for entry in item["ignored_paths"]}
        self.assertEqual(set(ignored), {"__pycache__/", "node_modules/", "src/__pycache__/"})
        self.assertTrue(all(entry["allowlisted"] for entry in ignored.values()))
        self.assertEqual(item["ignored_size"], 9)
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/done", cwd=repo), "")
        self.assertEqual(log, [])

        human, _ = self.invoke(
            "worktree", "cleanup", "--directory", str(repo),
        )
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("worktree cleanup (dry-run)", human.stdout)
        self.assertIn("would remove worktree+branch feat/done", human.stdout)
        self.assertIn("node_modules/ (3 bytes)", human.stdout)
        self.assertIn("total 9 bytes", human.stdout)

    def test_apply_removes_merged_worktree_and_branch_including_allowlisted_ignores(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/done")
        (path / "node_modules" / "pkg").mkdir(parents=True)
        (path / "node_modules" / "pkg" / "a.js").write_text("abc")
        (path / "__pycache__").mkdir()
        (path / "__pycache__" / "a.pyc").write_text("xy")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertFalse(payload["dry_run"])
        self.assertTrue(payload["data"]["apply"])
        self.assertTrue(payload["changed"])
        item = self.items_by_branch(payload)["feat/done"]
        self.assertEqual(item["status"], "removed")
        self.assertTrue(item["worktree_removed"])
        self.assertTrue(item["branch_deleted"])
        self.assertEqual(payload["data"]["counts"]["removed"], 1)
        self.assertEqual(payload["data"]["counts"]["failed"], 0)
        self.assertFalse(path.exists())
        self.assertEqual(self.git("branch", "--list", "feat/done", cwd=repo), "")
        human, _ = self.invoke(
            "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("keep main", human.stdout)

    def test_apply_removes_branch_only_merged_branch(self):
        repo = self.make_repo()
        self.merged_branch(repo, "feat/merged-only")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.items_by_branch(self.json_of(done))["feat/merged-only"]
        self.assertEqual(item["action"], "remove branch")
        self.assertIsNone(item["path"])
        self.assertNotEqual(self.git("branch", "--list", "feat/merged-only", cwd=repo), "")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.items_by_branch(self.json_of(done))["feat/merged-only"]
        self.assertEqual(item["status"], "removed")
        self.assertTrue(item["branch_deleted"])
        self.assertEqual(self.git("branch", "--list", "feat/merged-only", cwd=repo), "")

    def test_squash_merged_via_pr_head_removed_and_closed_or_wrong_head_kept(self):
        repo = self.make_repo()
        squash_tip = self.branch_from_main(repo, "feat/squash")
        squash_path = self.add_worktree(repo, "feat/squash")
        closed_tip = self.branch_from_main(repo, "feat/closed")
        self.add_worktree(repo, "feat/closed")
        wrong_tip = self.branch_from_main(repo, "feat/wrong")
        self.add_worktree(repo, "feat/wrong")
        state = {
            "merged": [
                {"branch": "feat/squash", "oid": squash_tip},
                {"branch": "feat/wrong", "oid": "e" * 40},
            ],
            "closed": [{"branch": "feat/closed", "oid": closed_tip}],
        }
        done, log = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), gh_state=state,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        items = self.items_by_branch(self.json_of(done))
        self.assertEqual(items["feat/squash"]["action"], "remove worktree+branch")
        self.assertEqual(items["feat/closed"]["action"], "keep")
        self.assertEqual(items["feat/closed"]["reason"], "unmerged")
        self.assertEqual(items["feat/wrong"]["action"], "keep")
        self.assertEqual(items["feat/wrong"]["reason"], "unmerged")
        self.assertTrue(any(call[:2] == ["pr", "list"] for call in log))
        self.assertNotEqual(wrong_tip, "e" * 40)
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(squash_path.exists())
        self.assertEqual(self.git("branch", "--list", "feat/squash", cwd=repo), "")
        self.assertTrue((self.projects / "repo-wt" / "feat-closed").exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/closed", cwd=repo), "")
        self.assertTrue((self.projects / "repo-wt" / "feat-wrong").exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/wrong", cwd=repo), "")

    def test_dirty_and_untracked_worktrees_kept(self):
        repo = self.make_repo()
        dirty = self.merged_worktree(repo, "feat/dirty")
        (dirty / "a.txt").write_text("changed\n")
        (dirty / "node_modules").mkdir()
        (dirty / "node_modules" / "a.js").write_text("abc")
        untracked = self.merged_worktree(repo, "feat/untracked")
        (untracked / "new.txt").write_text("new\n")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        items = self.items_by_branch(self.json_of(done))
        self.assertEqual(items["feat/dirty"]["action"], "keep")
        self.assertEqual(items["feat/dirty"]["reason"], "dirty worktree")
        dirty_ignored = {entry["path"]: entry for entry in items["feat/dirty"]["ignored_paths"]}
        self.assertEqual(set(dirty_ignored), {"node_modules/"})
        self.assertEqual(items["feat/dirty"]["ignored_size"], 3)
        self.assertEqual(items["feat/untracked"]["reason"], "dirty worktree")
        self.assertTrue(dirty.exists())
        self.assertTrue(untracked.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/dirty", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", "feat/untracked", cwd=repo), "")

    def test_non_allowlisted_ignored_paths_keep_worktree_and_report(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/private")
        (path / ".scratch").mkdir()
        (path / ".scratch" / "notes.md").write_text("notes")
        (path / ".env").write_text("x\n")
        (path / "evals").mkdir()
        (path / "evals" / "out.json").write_text("{}")
        (path / "build").mkdir()
        (path / "build" / "out.o").write_text("bin")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.items_by_branch(self.json_of(done))["feat/private"]
        self.assertEqual(item["action"], "keep")
        self.assertIn("ignored files not rebuildable", item["reason"])
        for needle in (".scratch/", ".env", "evals/", "build/"):
            self.assertIn(needle, item["reason"])
        entries = {entry["path"]: entry for entry in item["ignored_paths"]}
        self.assertFalse(entries[".scratch/"]["allowlisted"])
        self.assertFalse(entries[".env"]["allowlisted"])
        self.assertEqual(item["ignored_size"], 5 + 2 + 2 + 3)
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(path.exists())
        self.assertEqual((path / ".scratch" / "notes.md").read_text(), "notes")
        self.assertEqual((path / ".env").read_text(), "x\n")
        self.assertNotEqual(self.git("branch", "--list", "feat/private", cwd=repo), "")

    def test_unmerged_branch_and_worktree_kept(self):
        repo = self.make_repo()
        self.branch_from_main(repo, "feat/wip")
        path = self.add_worktree(repo, "feat/wip")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.items_by_branch(self.json_of(done))["feat/wip"]
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "unmerged")
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/wip", cwd=repo), "")

    def test_protected_main_deploy_origin_default_and_current_checkout(self):
        repo = self.make_repo()
        self.git("branch", "deploy", "main", cwd=repo)
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        items = self.items_by_branch(self.json_of(done))
        self.assertEqual(items["main"]["reason"], "main checkout")
        self.assertEqual(items["deploy"]["action"], "keep")
        self.assertIn("protected branch (deploy)", items["deploy"]["reason"])

        root = self.make_repo(name="dflt", origin_slug="o/dflt")
        self.git("push", "-q", "origin", "main:release", cwd=root)
        self.git("fetch", "-q", "origin", cwd=root)
        self.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release", cwd=root)
        self.git("branch", "release", "main", cwd=root)
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(root),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["repos"][0]["default_branch"], "release")
        items = self.items_by_branch(payload)
        self.assertEqual(items["release"]["action"], "keep")
        self.assertIn("protected branch (release)", items["release"]["reason"])

        repo = self.make_repo(name="current")
        path = self.merged_worktree(repo, "feat/cwd")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", cwd=path,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        items = self.items_by_branch(self.json_of(done))
        self.assertEqual(items["feat/cwd"]["action"], "keep")
        self.assertEqual(items["feat/cwd"]["reason"], "worktree contains cwd")
        self.assertTrue(path.exists())

    def test_detached_reviewer_home_and_locked_worktrees_kept(self):
        repo = self.make_repo()
        reviewer = self.add_worktree(repo, None, name="reviewer-home", detached_ref="main")
        detached = self.add_worktree(repo, None, name="detached", detached_ref="main")
        locked = self.merged_worktree(repo, "feat/locked")
        self.git("worktree", "lock", str(locked), cwd=repo)
        free = self.merged_worktree(repo, "feat/free")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        by_path = {item["path"]: item for item in payload["data"]["items"] if item.get("path")}
        self.assertEqual(by_path[str(reviewer)]["action"], "keep")
        self.assertEqual(by_path[str(reviewer)]["reason"], "reviewer-home worktree")
        self.assertEqual(by_path[str(detached)]["action"], "keep")
        self.assertEqual(by_path[str(detached)]["reason"], "detached worktree")
        self.assertEqual(by_path[str(locked)]["action"], "keep")
        self.assertEqual(by_path[str(locked)]["reason"], "locked worktree")
        self.assertTrue(reviewer.exists())
        self.assertTrue(detached.exists())
        self.assertTrue(locked.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/locked", cwd=repo), "")
        self.assertFalse(free.exists())
        self.assertEqual(self.git("branch", "--list", "feat/free", cwd=repo), "")

    def test_all_scans_root_and_reports_unregistered_worktree_directory(self):
        repo1 = self.make_repo(name="repo1")
        repo2 = self.make_repo(name="repo2", origin_slug="o/r2")
        path1 = self.merged_worktree(repo1, "feat/one")
        self.merged_worktree(repo2, "feat/two")
        leftover = self.projects / "repo1-wt" / "leftover"
        leftover.mkdir(parents=True)
        (leftover / ".git").write_text("gitdir: /nonexistent\n")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--all", "--root", str(self.projects),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["counts"]["repos"], 2)
        self.assertEqual(payload["data"]["repo"], None)
        by_branch = self.items_by_branch(payload)
        self.assertEqual(by_branch["feat/one"]["action"], "remove worktree+branch")
        self.assertEqual(by_branch["feat/two"]["action"], "remove worktree+branch")
        leftover_item = by_branch[str(leftover)]
        self.assertEqual(leftover_item["action"], "keep")
        self.assertEqual(leftover_item["reason"], "unregistered worktree directory")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--all", "--root", str(self.projects), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(path1.exists())
        self.assertTrue(leftover.exists())
        self.assertEqual((leftover / ".git").read_text(), "gitdir: /nonexistent\n")

    def test_fetch_failure_warns_and_uses_local_refs(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/localrefs")
        self.git("remote", "set-url", "origin", str(self.root / "missing-origin.git"), cwd=repo)
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["repos"][0]["fetch"], "failed")
        self.assertTrue(any("git fetch --prune origin failed" in w for w in payload["warnings"]))
        self.assertEqual(self.items_by_branch(payload)["feat/localrefs"]["status"], "removed")
        self.assertFalse(path.exists())

    def test_gh_failure_warns_and_falls_back_to_ancestry_only(self):
        repo = self.make_repo()
        tip = self.branch_from_main(repo, "feat/squash")
        path = self.add_worktree(repo, "feat/squash")
        done, log = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo),
            gh_state={"merged": [{"branch": "feat/squash", "oid": tip}], "fail": True},
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(any("gh pr list failed for o/r" in w for w in payload["warnings"]))
        item = self.items_by_branch(payload)["feat/squash"]
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "unmerged")
        self.assertTrue(path.exists())
        self.assertTrue(any(call[:2] == ["pr", "list"] for call in log))

    def test_submodule_uninitialized_removed_ignored_checked_recursively(self):
        sub = self.root / "subsrc"
        sub.mkdir()
        self.git("init", "-q", cwd=sub)
        self.git("config", "user.email", "t@e.st", cwd=sub)
        self.git("config", "user.name", "t", cwd=sub)
        self.git("config", "commit.gpgsign", "false", cwd=sub)
        (sub / ".gitignore").write_text("node_modules/\n__pycache__/\n.env\n")
        (sub / "s.txt").write_text("sub\n")
        self.git("add", "-A", cwd=sub)
        self.git("commit", "-qm", "sub", cwd=sub)

        repo = self.make_repo(name="subrepo")
        self.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", str(sub), "sub", cwd=repo)
        self.git("commit", "-qm", "add submodule", cwd=repo)
        self.git("push", "-q", "origin", "main", cwd=repo)
        self.git("fetch", "-q", "origin", cwd=repo)

        uninit_path = self.merged_worktree(repo, "feat/subuninit")
        clean_path = self.merged_worktree(repo, "feat/subclean")
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=clean_path)
        cache_path = self.merged_worktree(repo, "feat/subcache")
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=cache_path)
        (cache_path / "sub" / "__pycache__").mkdir()
        (cache_path / "sub" / "__pycache__" / "a.pyc").write_text("xy")
        env_path = self.merged_worktree(repo, "feat/subenv")
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=env_path)
        (env_path / "sub" / ".env").write_text("secret")
        (env_path / "sub" / "node_modules").mkdir()
        (env_path / "sub" / "node_modules" / "a.js").write_text("abc")
        dirty_path = self.merged_worktree(repo, "feat/subdirty")
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=dirty_path)
        (dirty_path / "sub" / "s.txt").write_text("changed\n")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        items = self.items_by_branch(self.json_of(done))
        self.assertEqual(items["feat/subuninit"]["action"], "remove worktree+branch")
        self.assertEqual(items["feat/subclean"]["action"], "remove worktree+branch")
        cache_ignored = {
            entry["path"]: entry for entry in items["feat/subcache"]["ignored_paths"]
        }
        self.assertTrue(cache_ignored["sub/__pycache__/"]["allowlisted"])
        self.assertEqual(items["feat/subcache"]["action"], "remove worktree+branch")
        self.assertEqual(items["feat/subenv"]["action"], "keep")
        self.assertIn("sub/.env", items["feat/subenv"]["reason"])
        env_ignored = {entry["path"]: entry for entry in items["feat/subenv"]["ignored_paths"]}
        self.assertFalse(env_ignored["sub/.env"]["allowlisted"])
        self.assertTrue(env_ignored["sub/node_modules/"]["allowlisted"])
        self.assertEqual(items["feat/subenv"]["ignored_size"], 6 + 3)
        self.assertEqual(items["feat/subdirty"]["action"], "keep")
        self.assertEqual(items["feat/subdirty"]["reason"], "dirty submodule")

        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        items = self.items_by_branch(self.json_of(done))
        self.assertEqual(items["feat/subuninit"]["status"], "removed")
        self.assertEqual(items["feat/subclean"]["status"], "removed")
        self.assertEqual(items["feat/subcache"]["status"], "removed")
        self.assertFalse(uninit_path.exists())
        self.assertFalse(clean_path.exists())
        self.assertFalse(cache_path.exists())
        self.assertEqual(items["feat/subenv"]["status"], "kept")
        self.assertTrue(env_path.exists())
        self.assertEqual((env_path / "sub" / ".env").read_text(), "secret")
        self.assertNotEqual(self.git("branch", "--list", "feat/subenv", cwd=repo), "")
        self.assertEqual(items["feat/subdirty"]["status"], "kept")
        self.assertTrue(dirty_path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/subdirty", cwd=repo), "")

    def test_apply_failure_reports_item_continues_and_exits_4(self):
        repo = self.make_repo()
        self.git("branch", "feat/lockfail", "main", cwd=repo)
        self.git("branch", "feat/ok", "main", cwd=repo)
        lock = repo / ".git" / "refs" / "heads" / "feat" / "lockfail.lock"
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.write_text("")
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 4, done.stderr)
        payload = self.json_of(done)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "worktree_cleanup_failed")
        items = self.items_by_branch(payload)
        self.assertEqual(items["feat/lockfail"]["status"], "failed")
        self.assertIn("git branch -D failed", items["feat/lockfail"]["error"])
        self.assertEqual(items["feat/ok"]["status"], "removed")
        self.assertEqual(payload["data"]["counts"]["failed"], 1)
        self.assertEqual(payload["data"]["counts"]["removed"], 1)
        self.assertNotEqual(self.git("branch", "--list", "feat/lockfail", cwd=repo), "")
        self.assertEqual(self.git("branch", "--list", "feat/ok", cwd=repo), "")

    def test_pr_land_inherits_local_cleanup_and_opt_out(self):
        mint = self.bin / "zubot-token"
        mint.write_text("#!/bin/sh\necho ztok\n")
        mint.chmod(0o755)
        for extra, removed in (([], True), (["--no-worktree-cleanup"], False)):
            repo = self.make_repo(name="land-repo" if not extra else "land-repo-optout")
            tip = self.branch_from_main(repo, "feat/x")
            path = self.add_worktree(repo, "feat/x")
            pr = {
                "state": "OPEN",
                "isDraft": False,
                "mergeable": "MERGEABLE",
                "labels": [],
                "headRefOid": tip,
                "headRefName": "feat/x",
                "isCrossRepository": False,
                "statusCheckRollup": [
                    {"name": "Tests", "status": "COMPLETED", "conclusion": "SUCCESS"},
                ],
                "closingIssuesReferences": [],
            }
            done, log = self.invoke(
                "o/r", "7", *extra,
                cwd=repo, gh_state={"pr": pr, "head": tip}, script=PR_LAND,
            )
            self.assertEqual(done.returncode, 0, (extra, done.stderr))
            self.assertIn("pr-land: merged o/r#7", done.stdout)
            if removed:
                self.assertFalse(path.exists())
                self.assertEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")
            else:
                self.assertTrue(path.exists())
                self.assertNotEqual(self.git("branch", "--list", "feat/x", cwd=repo), "")
            self.assertTrue(any("/merge" in " ".join(call) for call in log))

    def test_usage_errors_positional_directory_and_default_target(self):
        repo = self.make_repo()
        self.merged_worktree(repo, "feat/pos")
        for cwd, args in [
            (self.root, ["worktree"]),
            (self.root, ["worktree", "cleanup"]),
            (self.root, ["worktree", "cleanup", "--all", "--directory", str(repo)]),
            (self.root, ["worktree", "cleanup", "--root", str(self.projects)]),
            (self.root, ["worktree", "cleanup", "--all", "--root", str(self.root / "missing")]),
            (self.root, ["worktree", "cleanup", "--directory", str(self.root / "missing")]),
            (self.root, ["worktree", "cleanup", str(repo), str(repo)]),
        ]:
            done, _ = self.invoke(*args, cwd=cwd)
            self.assertEqual(done.returncode, 2, (args, done.stderr))
        done, _ = self.invoke("--json", "worktree", "cleanup", str(repo), cwd=self.root)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["repo"], str(repo))
        self.assertEqual(self.items_by_branch(payload)["feat/pos"]["action"], "remove worktree+branch")
        done, _ = self.invoke("--json", "worktree", "cleanup", cwd=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.json_of(done)["data"]["repo"], str(repo))


class WorktreeCleanupGuards(SweepHarness):
    def test_process_cwd_keeps_clean_merged_worktree_dry_run_and_apply(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/process")
        proc = self.spawn_process_in(path)
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo),
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.items_by_branch(self.json_of(done))["feat/process"]
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["status"], "kept")
        self.assertIn("in use by process", item["reason"])
        self.assertIn(str(proc.pid), item["reason"])
        human, _ = self.invoke("worktree", "cleanup", "--directory", str(repo))
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("keep feat/process", human.stdout)
        self.assertIn("in use by process", human.stdout)
        self.assertIn(str(proc.pid), human.stdout)
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.items_by_branch(self.json_of(done))["feat/process"]
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "in use by process " + str(proc.pid))
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/process", cwd=repo), "")

    def test_idle_session_directory_keeps_clean_merged_worktree(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/session")
        self.install_fake_opencode([
            {"id": "ses_other", "directory": str(repo), "title": "other"},
            {"id": "ses_idle", "directory": str(path / "src"), "title": "idle"},
        ])
        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.items_by_branch(self.json_of(done))["feat/session"]
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["status"], "kept")
        self.assertEqual(item["reason"], "in use by session ses_idle")
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/session", cwd=repo), "")
        human, _ = self.invoke("worktree", "cleanup", "--directory", str(repo))
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("keep feat/session", human.stdout)
        self.assertIn("in use by session ses_idle", human.stdout)

    def test_session_lookup_failure_is_ignored(self):
        for inner in ({"exit_code": 1}, {"raw": "not json"}):
            repo = self.make_repo(
                name="failrepo" if inner.get("exit_code") else "badjsonrepo"
            )
            path = self.merged_worktree(repo, "feat/fail")
            self.install_fake_opencode(exit_code=inner.get("exit_code", 0), raw=inner.get("raw"))
            done, _ = self.invoke(
                "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
            )
            self.assertEqual(done.returncode, 0, (inner, done.stderr))
            item = self.items_by_branch(self.json_of(done))["feat/fail"]
            self.assertEqual(item["status"], "removed")
            self.assertFalse(path.exists())
            self.assertEqual(self.git("branch", "--list", "feat/fail", cwd=repo), "")

    def test_help_paths_exit_zero_with_usage(self):
        cases = [
            (["worktree", "cleanup", "--help"], "worktree cleanup"),
            (["worktree", "cleanup", "-h"], "worktree cleanup"),
            (["worktree", "--help"], "worktree cleanup"),
            (["worktree", "-h"], "worktree cleanup"),
            (["--help"], "gh-agent"),
        ]
        for args, needle in cases:
            done, log = self.invoke(*args)
            self.assertEqual(done.returncode, 0, (args, done.stderr))
            self.assertIn(needle, done.stdout)
            self.assertEqual(log, [])
        done, _ = self.invoke("worktree", "cleanup", "--help")
        for flag in ("--directory", "--all", "--root", "--apply"):
            self.assertIn(flag, done.stdout)
        done, _ = self.invoke("--json", "worktree", "cleanup", "--help")
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["ok"])
        self.assertIn("--apply", payload["data"]["usage"])

    def test_branch_only_dry_run_and_apply_wording(self):
        repo = self.make_repo()
        self.merged_branch(repo, "feat/merged-only")
        dry, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo),
        )
        self.assertEqual(dry.returncode, 0, dry.stderr)
        item = self.items_by_branch(self.json_of(dry))["feat/merged-only"]
        self.assertEqual(item["action"], "remove branch")
        self.assertEqual(item["status"], "would-remove")
        human, _ = self.invoke("worktree", "cleanup", "--directory", str(repo))
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("would remove branch feat/merged-only", human.stdout)
        self.assertNotIn("gh-agent: remove branch", human.stdout)
        human, _ = self.invoke(
            "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("removed feat/merged-only", human.stdout)
        self.assertNotIn("would remove", human.stdout)
        self.assertEqual(self.git("branch", "--list", "feat/merged-only", cwd=repo), "")

    def test_worktree_branch_dry_run_apply_wording_and_json_action_stable(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/wording")
        dry, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo),
        )
        self.assertEqual(dry.returncode, 0, dry.stderr)
        item = self.items_by_branch(self.json_of(dry))["feat/wording"]
        self.assertEqual(item["action"], "remove worktree+branch")
        self.assertEqual(item["status"], "would-remove")
        self.assertFalse(item["branch_deleted"])
        human, _ = self.invoke("worktree", "cleanup", "--directory", str(repo))
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("would remove worktree+branch feat/wording at " + str(path), human.stdout)
        human, _ = self.invoke(
            "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("removed feat/wording at " + str(path), human.stdout)
        self.assertNotIn("would remove", human.stdout)
        self.assertFalse(path.exists())
        path2 = self.merged_worktree(repo, "feat/wording2")
        applied, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(applied.returncode, 0, applied.stderr)
        item = self.items_by_branch(self.json_of(applied))["feat/wording2"]
        self.assertEqual(item["action"], "remove worktree+branch")
        self.assertEqual(item["status"], "removed")
        self.assertFalse(path2.exists())

    def test_pr_merge_local_cleanup_keeps_process_and_session_in_use_worktrees(self):
        for kind in ("process", "session"):
            name = "merge-repo-" + kind
            repo = self.make_repo(name=name)
            tip = self.branch_from_main(repo, "feat/merge")
            path = self.add_worktree(repo, "feat/merge")
            mint = self.bin / "zubot-token"
            mint.write_text("#!/bin/sh\necho ztok\n")
            mint.chmod(0o755)
            if kind == "process":
                proc = self.spawn_process_in(path)
                needle = "in use by process " + str(proc.pid)
            else:
                self.install_fake_opencode([
                    {"id": "ses_merge", "directory": str(path), "title": "merge"},
                ])
                needle = "in use by session ses_merge"
            pr = {
                "state": "OPEN",
                "isDraft": False,
                "mergeable": "MERGEABLE",
                "labels": [],
                "headRefOid": tip,
                "headRefName": "feat/merge",
                "isCrossRepository": False,
                "statusCheckRollup": [
                    {"name": "Tests", "status": "COMPLETED", "conclusion": "SUCCESS"},
                ],
                "closingIssuesReferences": [],
            }
            done, _ = self.invoke(
                "--json", "--repo", "o/r", "pr", "merge", "7",
                cwd=repo, gh_state={"pr": pr, "head": tip},
            )
            self.assertEqual(done.returncode, 0, (kind, done.stderr))
            payload = self.json_of(done)
            cleanup = payload["data"]["worktree_cleanup"]
            self.assertTrue(cleanup["attempted"])
            self.assertFalse(cleanup["worktree_removed"])
            self.assertFalse(cleanup["branch_deleted"])
            self.assertEqual(cleanup["reason"], needle)
            self.assertEqual(cleanup["worktree"], str(path))
            self.assertTrue(path.exists())
            self.assertNotEqual(self.git("branch", "--list", "feat/merge", cwd=repo), "")
            self.assertTrue(
                any("kept local worktree" in w and needle in w for w in payload["warnings"])
            )


if __name__ == "__main__":
    unittest.main()
