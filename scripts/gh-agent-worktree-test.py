#!/usr/bin/env python3
"""Tests for gh-agent worktree cleanup: named targets, safety guards, ignored files."""

import json
import os
import shutil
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
        if isinstance(raw, (bytes, bytearray)):
            state.write_bytes(raw)
        else:
            state.write_text(raw if raw is not None else json.dumps(sessions or []))
        script = self.bin / "opencode"
        script.write_text(
            "#!/usr/bin/env python3\n"
            "import os, sys\n"
            f"if {exit_code}:\n"
            f"    sys.exit({exit_code})\n"
            "root = os.path.dirname(os.path.abspath(__file__))\n"
            "with open(os.path.join(root, 'opencode-sessions.json'), 'rb') as handle:\n"
            "    sys.stdout.buffer.write(handle.read())\n"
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

    def cleanup(self, target=None, *extra, directory=None, apply=False, cwd=None,
                json_mode=True, gh_state=None):
        argv = []
        if json_mode:
            argv.append("--json")
        argv.extend(["worktree", "cleanup"])
        if target is not None:
            argv.append(str(target))
        argv.extend(str(arg) for arg in extra)
        if directory is not None:
            argv.extend(["--directory", str(directory)])
        if apply:
            argv.append("--apply")
        return self.invoke(*argv, cwd=cwd, gh_state=gh_state)

    def json_of(self, done):
        try:
            return json.loads(done.stdout)
        except json.JSONDecodeError as error:
            self.fail(f"stdout is not JSON: {done.stdout!r} stderr={done.stderr!r} ({error})")

    def single_item(self, payload):
        items = payload["data"]["items"]
        self.assertEqual(len(items), 1, items)
        return items[0]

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

    def merge_file_in_worktree(self, path, name, content="x\n"):
        (path / name).write_text(content)
        self.git("add", name, cwd=path)
        self.git("commit", "-qm", f"change {name}", cwd=path)
        return self.sha(path)

    def merged_worktree(self, repo, branch, name=None):
        self.branch_from_main(repo, branch, merge=True)
        return self.add_worktree(repo, branch, name=name)

    def merged_branch(self, repo, branch):
        self.branch_from_main(repo, branch, merge=True)
        return branch


class WorktreeCleanupTarget(SweepHarness):
    def test_no_target_errors_with_usage_and_deletes_nothing(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/done")
        branch = self.merged_branch(repo, "feat/done-branch")
        done, _ = self.cleanup(None, json_mode=False, apply=True)
        self.assertEqual(done.returncode, 2, done.stderr)
        self.assertIn("requires a branch or worktree path", done.stderr)
        self.assertIn("gh-agent worktree cleanup <branch|path>", done.stderr)
        self.assertIn("--directory", done.stderr)
        self.assertIn("--apply", done.stderr)
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/done", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", branch, cwd=repo), "")

        done, _ = self.cleanup(None, apply=True)
        self.assertEqual(done.returncode, 2, done.stderr)
        payload = self.json_of(done)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "usage")
        self.assertIn("gh-agent worktree cleanup <branch|path>", payload["error"]["message"])
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/done", cwd=repo), "")

        done, _ = self.invoke(
            "--json", "worktree", "cleanup", "--directory", str(repo), "--apply",
        )
        self.assertEqual(done.returncode, 2, done.stderr)
        self.assertEqual(self.json_of(done)["error"]["code"], "usage")
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/done", cwd=repo), "")

    def test_named_branch_dry_run_and_apply_removes_only_target(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/done")
        (path / "node_modules" / "pkg").mkdir(parents=True)
        (path / "node_modules" / "pkg" / "a.js").write_text("abc")
        (path / "__pycache__").mkdir()
        (path / "__pycache__" / "a.pyc").write_text("xy")
        (path / "src" / "__pycache__").mkdir()
        (path / "src" / "__pycache__" / "b.pyc").write_text("1234")
        other = self.merged_worktree(repo, "feat/other")
        other_branch = self.merged_branch(repo, "feat/other-branch")
        detached = self.add_worktree(repo, None, name="detached", detached_ref="main")
        done, log = self.cleanup("feat/done", directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["dry_run"])
        self.assertEqual(payload["action"], "worktree.cleanup")
        self.assertFalse(payload["data"]["apply"])
        self.assertEqual(payload["data"]["counts"]["remove"], 1)
        item = self.single_item(payload)
        self.assertEqual(item["branch"], "feat/done")
        self.assertEqual(item["action"], "remove worktree+branch")
        self.assertEqual(item["status"], "would-remove")
        self.assertEqual(item["path"], str(path))
        ignored = {entry["path"]: entry for entry in item["ignored_paths"]}
        self.assertEqual(set(ignored), {"__pycache__/", "node_modules/", "src/__pycache__/"})
        self.assertTrue(all(entry["allowlisted"] for entry in ignored.values()))
        self.assertEqual(item["ignored_size"], 9)
        self.assertTrue(path.exists())
        self.assertTrue(other.exists())
        self.assertTrue(detached.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/done", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", "feat/other", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", other_branch, cwd=repo), "")
        self.assertEqual(log, [])

        human, _ = self.cleanup("feat/done", directory=repo, json_mode=False)
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("worktree cleanup (dry-run)", human.stdout)
        self.assertIn("would remove worktree+branch feat/done", human.stdout)
        self.assertIn("node_modules/ (3 bytes)", human.stdout)
        self.assertIn("total 9 bytes", human.stdout)

        done, _ = self.cleanup("feat/done", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertFalse(payload["dry_run"])
        self.assertTrue(payload["data"]["apply"])
        self.assertTrue(payload["changed"])
        item = self.single_item(payload)
        self.assertEqual(item["status"], "removed")
        self.assertTrue(item["worktree_removed"])
        self.assertTrue(item["branch_deleted"])
        self.assertEqual(payload["data"]["counts"]["removed"], 1)
        self.assertEqual(payload["data"]["counts"]["failed"], 0)
        self.assertFalse(path.exists())
        self.assertEqual(self.git("branch", "--list", "feat/done", cwd=repo), "")
        self.assertTrue(other.exists())
        self.assertTrue(detached.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/other", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", other_branch, cwd=repo), "")

    def test_named_branch_without_worktree_removes_only_branch(self):
        repo = self.make_repo()
        self.merged_branch(repo, "feat/merged-only")
        keep = self.merged_branch(repo, "feat/keep")
        done, _ = self.cleanup("feat/merged-only", directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "remove branch")
        self.assertEqual(item["status"], "would-remove")
        self.assertIsNone(item["path"])
        self.assertNotEqual(self.git("branch", "--list", "feat/merged-only", cwd=repo), "")
        done, _ = self.cleanup("feat/merged-only", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["status"], "removed")
        self.assertTrue(item["branch_deleted"])
        self.assertFalse(item["worktree_removed"])
        self.assertEqual(self.git("branch", "--list", "feat/merged-only", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", keep, cwd=repo), "")

    def test_named_worktree_path_attached_branch_removes_worktree_and_branch(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/path")
        other = self.merged_worktree(repo, "feat/other")
        done, _ = self.cleanup(str(path), directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "remove worktree+branch")
        self.assertEqual(item["path"], str(path))
        self.assertEqual(item["branch"], "feat/path")
        self.assertEqual(item["status"], "would-remove")
        done, _ = self.cleanup(str(path), directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["status"], "removed")
        self.assertTrue(item["worktree_removed"])
        self.assertTrue(item["branch_deleted"])
        self.assertFalse(path.exists())
        self.assertEqual(self.git("branch", "--list", "feat/path", cwd=repo), "")
        self.assertTrue(other.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/other", cwd=repo), "")

    def test_named_detached_worktree_saved_by_local_branch_removed_no_branch_deleted(self):
        repo = self.make_repo()
        tip = self.branch_from_main(repo, "feat/saved")
        path = self.add_worktree(repo, None, name="detached-saved", detached_ref=tip)
        other = self.add_worktree(repo, None, name="detached-other", detached_ref="main")
        done, _ = self.cleanup(str(path), directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertIsNone(item["branch"])
        self.assertEqual(item["action"], "remove worktree")
        self.assertEqual(item["status"], "would-remove")
        human, _ = self.cleanup(str(path), directory=repo, json_mode=False)
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("would remove worktree " + str(path), human.stdout)
        done, _ = self.cleanup(str(path), directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["status"], "removed")
        self.assertTrue(item["worktree_removed"])
        self.assertFalse(item["branch_deleted"])
        self.assertFalse(path.exists())
        self.assertTrue(other.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/saved", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", "main", cwd=repo), "")
        self.assertNotEqual(self.git("rev-parse", "feat/saved", cwd=repo), "")

    def test_named_detached_worktree_saved_by_remote_tracking_ref_removed(self):
        repo = self.make_repo()
        tip = self.branch_from_main(repo, "feat/remote")
        self.git("push", "-q", "origin", "feat/remote", cwd=repo)
        self.git("fetch", "-q", "origin", cwd=repo)
        self.git("branch", "-D", "feat/remote", cwd=repo)
        path = self.add_worktree(repo, None, name="detached-remote", detached_ref=tip)
        done, _ = self.cleanup(str(path), directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "remove worktree")
        done, _ = self.cleanup(str(path), directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["status"], "removed")
        self.assertFalse(path.exists())
        self.assertEqual(self.git("branch", "--list", "feat/remote", cwd=repo), "")
        self.assertEqual(
            self.git("rev-parse", "--verify", "refs/remotes/origin/feat/remote", cwd=repo),
            tip,
        )

    def test_named_detached_worktree_tag_only_commit_kept(self):
        repo = self.make_repo()
        self.git("checkout", "-q", "-b", "tmp/tag", cwd=repo)
        (repo / "tagged.txt").write_text("tagged\n")
        self.git("add", "tagged.txt", cwd=repo)
        self.git("commit", "-qm", "tag only", cwd=repo)
        tip = self.sha(repo)
        self.git("tag", "tag-only", tip, cwd=repo)
        self.git("checkout", "-q", "main", cwd=repo)
        self.git("branch", "-D", "tmp/tag", cwd=repo)
        path = self.add_worktree(repo, None, name="detached-tag", detached_ref="tag-only")
        done, _ = self.cleanup(str(path), directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "detached HEAD not saved elsewhere")
        self.assertTrue(path.exists())
        self.assertEqual(self.git("rev-parse", "tag-only", cwd=repo), tip)

    def test_branch_named_like_existing_subdirectory_cleans_branch(self):
        repo = self.make_repo()
        (repo / "docs" / "api").mkdir(parents=True)
        (repo / "docs" / "api" / "index.md").write_text("api\n")
        self.git("add", "-A", cwd=repo)
        self.git("commit", "-qm", "add docs dir", cwd=repo)
        self.git("push", "-q", "origin", "main", cwd=repo)
        self.git("fetch", "-q", "origin", cwd=repo)
        self.merged_branch(repo, "src")
        self.merged_branch(repo, "docs/api")
        for cwd in (repo, self.root):
            for branch in ("src", "docs/api"):
                done, _ = self.cleanup(branch, directory=repo, cwd=cwd)
                self.assertEqual(done.returncode, 0, (cwd, branch, done.stderr))
                item = self.single_item(self.json_of(done))
                self.assertEqual(item["action"], "remove branch", (cwd, branch))
                self.assertEqual(item["branch"], branch)
        done, _ = self.cleanup("src", directory=repo, cwd=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["status"], "removed")
        self.assertEqual(self.git("branch", "--list", "src", cwd=repo), "")
        self.assertTrue((repo / "src" / "keep.txt").exists())
        self.assertTrue((repo / "docs" / "api" / "index.md").exists())
        done, _ = self.cleanup("docs/api", directory=repo, cwd=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.single_item(self.json_of(done))["status"], "removed")
        self.assertEqual(self.git("branch", "--list", "docs/api", cwd=repo), "")

    def test_named_detached_worktree_unsaved_head_kept(self):
        repo = self.make_repo()
        path = self.add_worktree(repo, None, name="detached-unsaved", detached_ref="main")
        head = self.merge_file_in_worktree(path, "local-only.txt", "not pushed\n")
        self.assertNotEqual(head, self.sha(repo, "main"))
        done, _ = self.cleanup(str(path), directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["status"], "kept")
        self.assertEqual(item["reason"], "detached HEAD not saved elsewhere")
        done, _ = self.cleanup(str(path), directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["reason"], "detached HEAD not saved elsewhere")
        self.assertTrue(path.exists())
        self.assertEqual(self.git("rev-parse", "HEAD", cwd=path), head)
        self.assertEqual(self.git("branch", "--list", "feat/unsaved", cwd=repo), "")

    def test_named_detached_worktree_guards_keep_targets(self):
        repo = self.make_repo()
        cases = {}
        for name in ("dirty", "untracked", "ignored", "process", "session", "locked"):
            cases[name] = self.add_worktree(repo, None, name=f"detached-{name}", detached_ref="main")
        reviewer = self.add_worktree(repo, None, name="reviewer-home", detached_ref="main")
        (cases["dirty"] / "a.txt").write_text("changed\n")
        (cases["untracked"] / "new.txt").write_text("new\n")
        (cases["ignored"] / ".scratch").mkdir()
        (cases["ignored"] / ".scratch" / "notes.md").write_text("notes")
        (cases["ignored"] / ".env").write_text("x\n")
        proc = self.spawn_process_in(cases["process"])
        self.install_fake_opencode([
            {"id": "ses_detached", "directory": str(cases["session"]), "title": "detached"},
        ])
        self.git("worktree", "lock", str(cases["locked"]), cwd=repo)

        expectations = {
            "dirty": "dirty worktree",
            "untracked": "dirty worktree",
            "ignored": "ignored files not rebuildable",
            "process": "in use by process " + str(proc.pid),
            "session": "in use by session ses_detached",
            "locked": "locked worktree",
        }
        for name, reason in expectations.items():
            done, _ = self.cleanup(str(cases[name]), directory=repo, apply=True)
            self.assertEqual(done.returncode, 0, (name, done.stderr))
            item = self.single_item(self.json_of(done))
            self.assertEqual(item["action"], "keep", name)
            self.assertEqual(item["status"], "kept", name)
            self.assertIn(reason, item["reason"], name)
            self.assertTrue(cases[name].exists(), name)
        item = self.single_item(self.json_of(self.cleanup(str(cases["ignored"]), directory=repo)[0]))
        needles = (".scratch/", ".env")
        for needle in needles:
            self.assertIn(needle, item["reason"])
        entries = {entry["path"]: entry for entry in item["ignored_paths"]}
        self.assertFalse(entries[".scratch/"]["allowlisted"])
        self.assertFalse(entries[".env"]["allowlisted"])

        done, _ = self.cleanup(str(reviewer), directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["reason"], "reviewer-home worktree")
        self.assertTrue(reviewer.exists())
        self.assertNotEqual(self.git("branch", "--list", "main", cwd=repo), "")

    def test_detached_non_target_worktree_never_swept(self):
        repo = self.make_repo()
        detached = self.add_worktree(repo, None, name="detached", detached_ref="main")
        target = self.merged_worktree(repo, "feat/target")
        other = self.merged_worktree(repo, "feat/other")
        done, _ = self.cleanup("feat/target", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["status"], "removed")
        self.assertFalse(target.exists())
        self.assertTrue(detached.exists())
        self.assertTrue(other.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/other", cwd=repo), "")

    def test_unmerged_branch_and_worktree_kept(self):
        repo = self.make_repo()
        self.branch_from_main(repo, "feat/wip")
        path = self.add_worktree(repo, "feat/wip")
        done, _ = self.cleanup("feat/wip", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "unmerged")
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/wip", cwd=repo), "")

        self.branch_from_main(repo, "feat/wip-branch")
        done, _ = self.cleanup("feat/wip-branch", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "unmerged")
        self.assertNotEqual(self.git("branch", "--list", "feat/wip-branch", cwd=repo), "")

    def test_dirty_and_untracked_worktree_targets_kept(self):
        repo = self.make_repo()
        dirty = self.merged_worktree(repo, "feat/dirty")
        (dirty / "a.txt").write_text("changed\n")
        (dirty / "node_modules").mkdir()
        (dirty / "node_modules" / "a.js").write_text("abc")
        untracked = self.merged_worktree(repo, "feat/untracked")
        (untracked / "new.txt").write_text("new\n")
        done, _ = self.cleanup("feat/dirty", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "dirty worktree")
        dirty_ignored = {entry["path"]: entry for entry in item["ignored_paths"]}
        self.assertEqual(set(dirty_ignored), {"node_modules/"})
        self.assertEqual(item["ignored_size"], 3)
        done, _ = self.cleanup("feat/untracked", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["reason"], "dirty worktree")
        self.assertTrue(dirty.exists())
        self.assertTrue(untracked.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/dirty", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", "feat/untracked", cwd=repo), "")

    def test_non_allowlisted_ignored_paths_keep_target_and_report(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/private")
        (path / ".scratch").mkdir()
        (path / ".scratch" / "notes.md").write_text("notes")
        (path / ".env").write_text("x\n")
        (path / "evals").mkdir()
        (path / "evals" / "out.json").write_text("{}")
        (path / "build").mkdir()
        (path / "build" / "out.o").write_text("bin")
        done, _ = self.cleanup("feat/private", directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertIn("ignored files not rebuildable", item["reason"])
        for needle in (".scratch/", ".env", "evals/", "build/"):
            self.assertIn(needle, item["reason"])
        entries = {entry["path"]: entry for entry in item["ignored_paths"]}
        self.assertFalse(entries[".scratch/"]["allowlisted"])
        self.assertFalse(entries[".env"]["allowlisted"])
        self.assertEqual(item["ignored_size"], 5 + 2 + 2 + 3)
        done, _ = self.cleanup("feat/private", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(path.exists())
        self.assertEqual((path / ".scratch" / "notes.md").read_text(), "notes")
        self.assertEqual((path / ".env").read_text(), "x\n")
        self.assertNotEqual(self.git("branch", "--list", "feat/private", cwd=repo), "")

    def test_protected_main_deploy_origin_default_and_main_checkout(self):
        repo = self.make_repo()
        self.git("branch", "deploy", "main", cwd=repo)
        done, _ = self.cleanup("main", directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "main checkout")
        done, _ = self.cleanup("deploy", directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertIn("protected branch (deploy)", item["reason"])
        done, _ = self.cleanup(str(repo))
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "main checkout")

        root = self.make_repo(name="dflt", origin_slug="o/dflt")
        self.git("push", "-q", "origin", "main:release", cwd=root)
        self.git("fetch", "-q", "origin", cwd=root)
        self.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release", cwd=root)
        self.git("branch", "release", "main", cwd=root)
        done, _ = self.cleanup("release", directory=root)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["repos"][0]["default_branch"], "release")
        item = self.single_item(payload)
        self.assertEqual(item["action"], "keep")
        self.assertIn("protected branch (release)", item["reason"])

    def test_worktree_containing_cwd_kept(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/cwd")
        done, _ = self.cleanup("feat/cwd", directory=repo, cwd=path)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "worktree contains cwd")
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/cwd", cwd=repo), "")

    def test_reviewer_home_locked_and_prunable_kept_and_free_removed(self):
        repo = self.make_repo()
        reviewer = self.add_worktree(repo, None, name="reviewer-home", detached_ref="main")
        locked = self.merged_worktree(repo, "feat/locked")
        self.git("worktree", "lock", str(locked), cwd=repo)
        prunable = self.merged_worktree(repo, "feat/prunable")
        shutil.rmtree(prunable)
        done, _ = self.cleanup(str(reviewer), directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["reason"], "reviewer-home worktree")
        done, _ = self.cleanup("feat/locked", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["reason"], "locked worktree")
        done, _ = self.cleanup(str(prunable), directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "prunable worktree")
        self.assertTrue(reviewer.exists())
        self.assertTrue(locked.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/locked", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", "feat/prunable", cwd=repo), "")

        free = self.merged_worktree(repo, "feat/free")
        done, _ = self.cleanup("feat/free", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["status"], "removed")
        self.assertFalse(free.exists())
        self.assertEqual(self.git("branch", "--list", "feat/free", cwd=repo), "")

    def test_squash_merged_via_pr_head_removed_closed_or_wrong_head_kept(self):
        repo = self.make_repo()
        squash_tip = self.branch_from_main(repo, "feat/squash")
        squash_path = self.add_worktree(repo, "feat/squash")
        closed_tip = self.branch_from_main(repo, "feat/closed")
        closed_path = self.add_worktree(repo, "feat/closed")
        wrong_tip = self.branch_from_main(repo, "feat/wrong")
        wrong_path = self.add_worktree(repo, "feat/wrong")
        state = {
            "merged": [
                {"branch": "feat/squash", "oid": squash_tip},
                {"branch": "feat/wrong", "oid": "e" * 40},
            ],
            "closed": [{"branch": "feat/closed", "oid": closed_tip}],
        }
        done, log = self.cleanup("feat/squash", directory=repo, gh_state=state)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "remove worktree+branch")
        self.assertTrue(any(call[:2] == ["pr", "list"] for call in log))
        done, _ = self.cleanup("feat/closed", directory=repo, apply=True, gh_state=state)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "unmerged")
        done, _ = self.cleanup("feat/wrong", directory=repo, apply=True, gh_state=state)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "unmerged")
        done, _ = self.cleanup("feat/squash", directory=repo, apply=True, gh_state=state)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["status"], "removed")
        self.assertFalse(squash_path.exists())
        self.assertEqual(self.git("branch", "--list", "feat/squash", cwd=repo), "")
        self.assertTrue(closed_path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/closed", cwd=repo), "")
        self.assertTrue(wrong_path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/wrong", cwd=repo), "")
        self.assertNotEqual(wrong_tip, "e" * 40)

    def test_gh_failure_warns_and_falls_back_to_ancestry_only(self):
        repo = self.make_repo()
        tip = self.branch_from_main(repo, "feat/squash")
        path = self.add_worktree(repo, "feat/squash")
        done, log = self.cleanup(
            "feat/squash", directory=repo,
            gh_state={"merged": [{"branch": "feat/squash", "oid": tip}], "fail": True},
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(any("gh pr list failed for o/r" in w for w in payload["warnings"]))
        item = self.single_item(payload)
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "unmerged")
        self.assertTrue(path.exists())
        self.assertTrue(any(call[:2] == ["pr", "list"] for call in log))

    def test_fetch_failure_warns_and_uses_local_refs(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/localrefs")
        self.git("remote", "set-url", "origin", str(self.root / "missing-origin.git"), cwd=repo)
        done, _ = self.cleanup("feat/localrefs", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["repos"][0]["fetch"], "failed")
        self.assertTrue(any("git fetch --prune origin failed" in w for w in payload["warnings"]))
        item = self.single_item(payload)
        self.assertEqual(item["status"], "removed")
        self.assertFalse(path.exists())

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

        paths = {}
        uninit_path = self.merged_worktree(repo, "feat/subuninit")
        paths["feat/subuninit"] = uninit_path
        clean_path = self.merged_worktree(repo, "feat/subclean")
        paths["feat/subclean"] = clean_path
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=clean_path)
        cache_path = self.merged_worktree(repo, "feat/subcache")
        paths["feat/subcache"] = cache_path
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=cache_path)
        (cache_path / "sub" / "__pycache__").mkdir()
        (cache_path / "sub" / "__pycache__" / "a.pyc").write_text("xy")
        env_path = self.merged_worktree(repo, "feat/subenv")
        paths["feat/subenv"] = env_path
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=env_path)
        (env_path / "sub" / ".env").write_text("secret")
        (env_path / "sub" / "node_modules").mkdir()
        (env_path / "sub" / "node_modules" / "a.js").write_text("abc")
        dirty_path = self.merged_worktree(repo, "feat/subdirty")
        paths["feat/subdirty"] = dirty_path
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=dirty_path)
        (dirty_path / "sub" / "s.txt").write_text("changed\n")

        for branch in ("feat/subuninit", "feat/subclean", "feat/subcache"):
            done, _ = self.cleanup(branch, directory=repo, apply=True)
            self.assertEqual(done.returncode, 0, (branch, done.stderr))
            item = self.single_item(self.json_of(done))
            self.assertEqual(item["action"], "remove worktree+branch", branch)
            self.assertEqual(item["status"], "removed", branch)
            self.assertFalse(paths[branch].exists(), branch)

        done, _ = self.cleanup("feat/subenv", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertIn("sub/.env", item["reason"])
        env_ignored = {entry["path"]: entry for entry in item["ignored_paths"]}
        self.assertFalse(env_ignored["sub/.env"]["allowlisted"])
        self.assertTrue(env_ignored["sub/node_modules/"]["allowlisted"])
        self.assertEqual(item["ignored_size"], 6 + 3)
        self.assertTrue(env_path.exists())
        self.assertEqual((env_path / "sub" / ".env").read_text(), "secret")
        self.assertNotEqual(self.git("branch", "--list", "feat/subenv", cwd=repo), "")

        done, _ = self.cleanup("feat/subdirty", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "dirty submodule")
        self.assertTrue(dirty_path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/subdirty", cwd=repo), "")

        cache_ignored = None
        cache_path = self.merged_worktree(repo, "feat/subcache2")
        self.git("-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", cwd=cache_path)
        (cache_path / "sub" / "__pycache__").mkdir()
        (cache_path / "sub" / "__pycache__" / "a.pyc").write_text("xy")
        done, _ = self.cleanup("feat/subcache2", directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        cache_ignored = {entry["path"]: entry for entry in item["ignored_paths"]}
        self.assertTrue(cache_ignored["sub/__pycache__/"]["allowlisted"])
        self.assertEqual(item["action"], "remove worktree+branch")

    def test_apply_failure_reports_item_continues_and_exits_4(self):
        repo = self.make_repo()
        self.git("branch", "feat/lockfail", "main", cwd=repo)
        self.git("branch", "feat/untouched", "main", cwd=repo)
        lock = repo / ".git" / "refs" / "heads" / "feat" / "lockfail.lock"
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.write_text("")
        done, _ = self.cleanup("feat/lockfail", directory=repo, apply=True)
        self.assertEqual(done.returncode, 4, done.stderr)
        payload = self.json_of(done)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "worktree_cleanup_failed")
        item = self.single_item(payload)
        self.assertEqual(item["status"], "failed")
        self.assertIn("git branch -D failed", item["error"])
        self.assertEqual(payload["data"]["counts"]["failed"], 1)
        self.assertEqual(payload["data"]["counts"]["removed"], 0)
        self.assertNotEqual(self.git("branch", "--list", "feat/lockfail", cwd=repo), "")
        self.assertNotEqual(self.git("branch", "--list", "feat/untouched", cwd=repo), "")

    def test_usage_errors_target_resolution_and_removed_sweep_flags(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/pos")
        cases = [
            (self.root, ["worktree"]),
            (self.root, ["worktree", "cleanup"]),
            (self.root, ["worktree", "cleanup", "--apply"]),
            (self.root, ["worktree", "cleanup", "--directory", str(repo)]),
            (self.root, ["worktree", "cleanup", "--all", "--root", str(self.projects)]),
            (self.root, ["worktree", "cleanup", "--all", "feat/pos", "--directory", str(repo)]),
            (self.root, ["worktree", "cleanup", "--root", str(self.projects), "feat/pos"]),
            (self.root, ["worktree", "cleanup", str(self.root / "missing")]),
            (self.root, ["worktree", "cleanup", "--directory", str(self.root / "missing"), "feat/pos"]),
            (self.root, ["worktree", "cleanup", "feat/pos", "feat/pos"]),
            (self.root, ["worktree", "cleanup", "--directory", str(repo), "feat/missing"]),
            (self.root, ["worktree", "cleanup", "feat/pos"]),
        ]
        for cwd, args in cases:
            done, _ = self.invoke(*args, cwd=cwd)
            self.assertEqual(done.returncode, 2, (args, done.stderr))
        done, _ = self.invoke("worktree", "cleanup", "--all", "--apply", cwd=self.root)
        self.assertEqual(done.returncode, 2, done.stderr)
        self.assertIn("unknown flag: --all", done.stderr)

        done, _ = self.invoke("--json", "worktree", "cleanup", "--directory", str(repo), "feat/pos", cwd=self.root)
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertEqual(payload["data"]["repo"], str(repo))
        item = self.single_item(payload)
        self.assertEqual(item["branch"], "feat/pos")
        self.assertEqual(item["action"], "remove worktree+branch")

        done, _ = self.cleanup("feat/pos", cwd=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.single_item(self.json_of(done))["branch"], "feat/pos")

        done, _ = self.cleanup(str(path), cwd=self.root)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.single_item(self.json_of(done))["path"], str(path))

        done, _ = self.cleanup(str(repo), cwd=self.root)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "main checkout")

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


class WorktreeCleanupGuards(SweepHarness):
    def test_process_cwd_keeps_clean_merged_target_dry_run_and_apply(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/process")
        proc = self.spawn_process_in(path)
        done, _ = self.cleanup("feat/process", directory=repo)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["status"], "kept")
        self.assertIn("in use by process", item["reason"])
        self.assertIn(str(proc.pid), item["reason"])
        human, _ = self.cleanup("feat/process", directory=repo, json_mode=False)
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("keep feat/process", human.stdout)
        self.assertIn("in use by process", human.stdout)
        self.assertIn(str(proc.pid), human.stdout)
        done, _ = self.cleanup("feat/process", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["reason"], "in use by process " + str(proc.pid))
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/process", cwd=repo), "")

    def test_idle_session_directory_keeps_clean_merged_target(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/session")
        self.install_fake_opencode([
            {"id": "ses_other", "directory": str(repo), "title": "other"},
            {"id": "ses_idle", "directory": str(path / "src"), "title": "idle"},
        ])
        done, _ = self.cleanup("feat/session", directory=repo, apply=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        item = self.single_item(self.json_of(done))
        self.assertEqual(item["action"], "keep")
        self.assertEqual(item["status"], "kept")
        self.assertEqual(item["reason"], "in use by session ses_idle")
        self.assertTrue(path.exists())
        self.assertNotEqual(self.git("branch", "--list", "feat/session", cwd=repo), "")
        human, _ = self.cleanup("feat/session", directory=repo, json_mode=False)
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("keep feat/session", human.stdout)
        self.assertIn("in use by session ses_idle", human.stdout)

    def test_session_lookup_failure_is_ignored(self):
        cases = [
            ("failrepo", {"exit_code": 1}),
            ("badjsonrepo", {"raw": "not json"}),
            ("badutf8repo", {"raw": b"\xff\xfe"}),
        ]
        for name, inner in cases:
            repo = self.make_repo(name=name)
            path = self.merged_worktree(repo, "feat/fail")
            self.install_fake_opencode(exit_code=inner.get("exit_code", 0), raw=inner.get("raw"))
            done, _ = self.cleanup("feat/fail", directory=repo, apply=True)
            self.assertEqual(done.returncode, 0, (inner, done.stderr))
            item = self.single_item(self.json_of(done))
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
        self.assertIn("<branch|path>", done.stdout)
        for flag in ("--directory", "--apply"):
            self.assertIn(flag, done.stdout)
        for flag in ("--all", "--root"):
            self.assertNotIn(flag, done.stdout)
        done, _ = self.invoke("--json", "worktree", "cleanup", "--help")
        self.assertEqual(done.returncode, 0, done.stderr)
        payload = self.json_of(done)
        self.assertTrue(payload["ok"])
        self.assertIn("--apply", payload["data"]["usage"])
        self.assertIn("<branch|path>", payload["data"]["usage"])

    def test_branch_only_dry_run_and_apply_wording(self):
        repo = self.make_repo()
        self.merged_branch(repo, "feat/merged-only")
        dry, _ = self.cleanup("feat/merged-only", directory=repo)
        self.assertEqual(dry.returncode, 0, dry.stderr)
        item = self.single_item(self.json_of(dry))
        self.assertEqual(item["action"], "remove branch")
        self.assertEqual(item["status"], "would-remove")
        human, _ = self.cleanup("feat/merged-only", directory=repo, json_mode=False)
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("would remove branch feat/merged-only", human.stdout)
        self.assertNotIn("gh-agent: remove branch", human.stdout)
        human, _ = self.cleanup("feat/merged-only", directory=repo, apply=True, json_mode=False)
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("removed feat/merged-only", human.stdout)
        self.assertNotIn("would remove", human.stdout)
        self.assertEqual(self.git("branch", "--list", "feat/merged-only", cwd=repo), "")

    def test_worktree_branch_dry_run_apply_wording_and_json_action_stable(self):
        repo = self.make_repo()
        path = self.merged_worktree(repo, "feat/wording")
        dry, _ = self.cleanup("feat/wording", directory=repo)
        self.assertEqual(dry.returncode, 0, dry.stderr)
        item = self.single_item(self.json_of(dry))
        self.assertEqual(item["action"], "remove worktree+branch")
        self.assertEqual(item["status"], "would-remove")
        self.assertFalse(item["branch_deleted"])
        human, _ = self.cleanup("feat/wording", directory=repo, json_mode=False)
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("would remove worktree+branch feat/wording at " + str(path), human.stdout)
        human, _ = self.cleanup("feat/wording", directory=repo, apply=True, json_mode=False)
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("removed feat/wording at " + str(path), human.stdout)
        self.assertNotIn("would remove", human.stdout)
        self.assertFalse(path.exists())
        path2 = self.merged_worktree(repo, "feat/wording2")
        applied, _ = self.cleanup("feat/wording2", directory=repo, apply=True)
        self.assertEqual(applied.returncode, 0, applied.stderr)
        item = self.single_item(self.json_of(applied))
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
