#!/usr/bin/env python3
"""Tests for reviewer-home: worktree creation, files, clashes, and reruns."""

import contextlib
import importlib.machinery
import importlib.util
import io
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("reviewer-home")
CONFIG = Path(__file__).with_name("opencode-instructions.py")
loader = importlib.machinery.SourceFileLoader("opencode_instructions", str(CONFIG))
oi = importlib.util.module_from_spec(importlib.util.spec_from_loader("opencode_instructions", loader))
loader.exec_module(oi)
script_loader = importlib.machinery.SourceFileLoader("reviewer_home_script", str(SCRIPT))
rh = importlib.util.module_from_spec(importlib.util.spec_from_loader("reviewer_home_script", script_loader))
script_loader.exec_module(rh)

TRACKED_OPENCODE = '{\n  "instructions": [".opencode/extra/*.md"],\n  "experimental": {\n    "subagent_depth": 2\n  }\n}\n'


class ReviewerHomeTest(unittest.TestCase):
    def setUp(self):
        base = Path("/tmp/opencode")
        self.tmp = tempfile.TemporaryDirectory(prefix="reviewer-home-test-", dir=base if base.is_dir() else None)
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.home = self.root / "home"
        self.home.mkdir()
        gitconfig = self.home / ".gitconfig"
        gitconfig.write_text('[protocol "file"]\n\tallow = always\n', encoding="utf-8")
        self.env = {
            **os.environ,
            "HOME": str(self.home),
            "GIT_CONFIG_GLOBAL": str(gitconfig),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.com",
        }

    def git(self, cwd, *args, check=True):
        return subprocess.run(
            ["git", "-C", str(cwd), *args],
            check=check,
            capture_output=True,
            text=True,
            env=self.env,
        )

    def init_repo(self, path, branch="trunk"):
        path.mkdir(parents=True)
        self.git(path, "init", "-q")
        self.git(path, "symbolic-ref", "HEAD", f"refs/heads/{branch}")

    def make_project(self, submodule=False):
        if submodule:
            sub = self.root / "sub"
            self.init_repo(sub, "trunk")
            (sub / "sub.txt").write_text("submodule content\n", encoding="utf-8")
            self.git(sub, "add", "sub.txt")
            self.git(sub, "commit", "-qm", "init sub")

        project = self.root / "project"
        self.init_repo(project, "trunk")
        (project / ".opencode" / "extra").mkdir(parents=True)
        (project / ".opencode" / "opencode.json").write_text(TRACKED_OPENCODE, encoding="utf-8")
        (project / ".opencode" / "extra" / "merged.md").write_text("TRACKED INSTRUCTION\n", encoding="utf-8")
        (project / "README.md").write_text("project\n", encoding="utf-8")
        self.git(project, "add", "-A")
        self.git(project, "commit", "-qm", "initial")
        if submodule:
            self.git(project, "config", "protocol.file.allow", "always")
            self.git(project, "-c", "protocol.file.allow=always", "submodule", "add", "-q", str(sub), "sub")
            self.git(project, "commit", "-qm", "add submodule")

        origin = self.root / "origin.git"
        subprocess.run(["git", "init", "--bare", "-q", str(origin)], check=True, env=self.env)
        self.git(origin, "symbolic-ref", "HEAD", "refs/heads/trunk")
        self.git(project, "remote", "add", "origin", str(origin))
        self.git(project, "push", "-q", "-u", "origin", "trunk")
        self.git(project, "switch", "-q", "-c", "work")
        return project

    def push_to_trunk(self, project, name, content):
        updater = self.root / f"updater-{name.replace('/', '-')}"
        subprocess.run(
            ["git", "clone", "-q", str(self.root / "origin.git"), str(updater)],
            check=True,
            env=self.env,
            capture_output=True,
        )
        self.git(updater, "switch", "-q", "trunk")
        target = updater / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        self.git(updater, "add", name)
        self.git(updater, "commit", "-qm", f"update {name}")
        self.git(updater, "push", "-q", "origin", "trunk")
        return self.git(updater, "rev-parse", "HEAD").stdout.strip()

    def run_script(self, project, env=None):
        self.assertTrue(SCRIPT.exists(), f"missing {SCRIPT}")
        self.assertTrue(os.access(SCRIPT, os.X_OK), f"not executable: {SCRIPT}")
        return subprocess.run(
            [str(SCRIPT), str(project)],
            capture_output=True,
            text=True,
            env=env or self.env,
        )

    def worktree_for(self, project):
        return project.parent / f"{project.name}-wt" / "reviewer-home"

    def exclude_for(self, cwd):
        path = self.git(cwd, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude").stdout.strip()
        return Path(path)

    def test_fresh_repo_creates_detached_worktree_on_remote_default_branch_with_submodules(self):
        project = self.make_project(submodule=True)
        result = self.run_script(project)

        self.assertEqual(result.returncode, 0, result.stderr)
        worktree = self.worktree_for(project)
        self.assertTrue(worktree.is_dir(), "reviewer worktree directory was not created")
        self.assertEqual(self.git(worktree, "branch", "--show-current").stdout.strip(), "")
        remote_head = self.git(project, "rev-parse", "refs/remotes/origin/trunk").stdout.strip()
        self.assertEqual(self.git(worktree, "rev-parse", "HEAD").stdout.strip(), remote_head)
        self.assertEqual((worktree / "sub" / "sub.txt").read_text(encoding="utf-8"), "submodule content\n")
        self.assertEqual(self.git(project, "branch", "--show-current").stdout.strip(), "work")

    def test_writes_reviewer_config_files_and_excludes_them(self):
        project = self.make_project()
        result = self.run_script(project)

        self.assertEqual(result.returncode, 0, result.stderr)
        worktree = self.worktree_for(project)
        config = oi.loads_jsonc((worktree / "opencode.jsonc").read_text(encoding="utf-8"))
        self.assertEqual(config["instructions"], [".scratch/review/*.md"])
        self.assertEqual((worktree / ".opencode" / "opencode.json").read_text(encoding="utf-8"), TRACKED_OPENCODE)
        for name in ("notes.md", "review.md", "verify.md"):
            path = worktree / ".scratch" / "review" / name
            self.assertTrue(path.is_file(), f"missing {path}")
            self.assertTrue(path.read_text(encoding="utf-8").strip(), f"empty {path}")
        exclude = self.exclude_for(worktree).read_text(encoding="utf-8").splitlines()
        self.assertIn("/opencode.jsonc", exclude)
        self.assertIn("/.scratch/review/", exclude)
        status = self.git(worktree, "status", "--porcelain", "--untracked-files=all").stdout
        self.assertEqual(status, "")
        self.git(worktree, "check-ignore", "-q", "opencode.jsonc")
        self.git(worktree, "check-ignore", "-q", ".scratch/review/notes.md")

    def test_git_info_exclude_is_shared_across_the_repo_worktrees(self):
        project = self.make_project()
        result = self.run_script(project)

        self.assertEqual(result.returncode, 0, result.stderr)
        worktree = self.worktree_for(project)
        main_exclude = self.exclude_for(project)
        worktree_exclude = self.exclude_for(worktree)
        self.assertEqual(main_exclude, worktree_exclude)
        lines = main_exclude.read_text(encoding="utf-8").splitlines()
        self.assertIn("/opencode.jsonc", lines)
        self.assertIn("/.scratch/review/", lines)

    def test_keeps_existing_review_files_and_updates_to_latest_default_branch(self):
        project = self.make_project()
        first = self.run_script(project)
        self.assertEqual(first.returncode, 0, first.stderr)
        worktree = self.worktree_for(project)
        (worktree / ".scratch" / "review" / "notes.md").write_text("keep these notes\n", encoding="utf-8")
        (worktree / ".scratch" / "review" / "review.md").write_text("keep review pointers\n", encoding="utf-8")
        (worktree / ".scratch" / "review" / "verify.md").write_text("keep verify pointers\n", encoding="utf-8")
        new_head = self.push_to_trunk(project, "README.md", "updated project\n")

        second = self.run_script(project)

        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual((worktree / ".scratch" / "review" / "notes.md").read_text(encoding="utf-8"), "keep these notes\n")
        self.assertEqual((worktree / ".scratch" / "review" / "review.md").read_text(encoding="utf-8"), "keep review pointers\n")
        self.assertEqual((worktree / ".scratch" / "review" / "verify.md").read_text(encoding="utf-8"), "keep verify pointers\n")
        self.assertEqual(self.git(worktree, "rev-parse", "HEAD").stdout.strip(), new_head)
        self.assertEqual((worktree / "README.md").read_text(encoding="utf-8"), "updated project\n")
        exclude_lines = self.exclude_for(worktree).read_text(encoding="utf-8").splitlines()
        self.assertEqual(exclude_lines.count("/opencode.jsonc"), 1)
        self.assertEqual(exclude_lines.count("/.scratch/review/"), 1)

    def test_rerun_is_idempotent(self):
        project = self.make_project()
        first = self.run_script(project)
        self.assertEqual(first.returncode, 0, first.stderr)
        worktree = self.worktree_for(project)
        config = (worktree / "opencode.jsonc").read_text(encoding="utf-8")
        notes = (worktree / ".scratch" / "review" / "notes.md").read_text(encoding="utf-8")
        exclude = self.exclude_for(worktree).read_text(encoding="utf-8")

        second = self.run_script(project)

        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual((worktree / "opencode.jsonc").read_text(encoding="utf-8"), config)
        self.assertEqual((worktree / ".scratch" / "review" / "notes.md").read_text(encoding="utf-8"), notes)
        self.assertEqual(self.exclude_for(worktree).read_text(encoding="utf-8"), exclude)
        self.assertEqual(self.git(worktree, "worktree", "list", "--porcelain").stdout.count("worktree "), 2)

    def test_existing_foreign_opencode_jsonc_stops_before_writing(self):
        project = self.make_project()
        worktree = self.worktree_for(project)
        worktree.parent.mkdir(parents=True)
        self.git(project, "worktree", "add", "--quiet", "--detach", str(worktree), "origin/trunk")
        foreign = '{"instructions": [".scratch/review/*.md"], "model": "other"}\n'
        (worktree / "opencode.jsonc").write_text(foreign, encoding="utf-8")
        exclude = self.exclude_for(worktree)
        before_exclude = exclude.read_text(encoding="utf-8") if exclude.exists() else None

        result = self.run_script(project)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("opencode.jsonc", result.stderr)
        self.assertEqual((worktree / "opencode.jsonc").read_text(encoding="utf-8"), foreign)
        self.assertFalse((worktree / ".scratch" / "review").exists())
        after_exclude = exclude.read_text(encoding="utf-8") if exclude.exists() else None
        self.assertEqual(after_exclude, before_exclude)

    def test_tracked_opencode_jsonc_on_default_branch_is_a_clash_before_worktree_creation(self):
        project = self.make_project()
        self.push_to_trunk(project, "opencode.jsonc", '{"instructions":[".scratch/review/*.md"]}\n')
        exclude = self.exclude_for(project)
        before_exclude = exclude.read_text(encoding="utf-8") if exclude.exists() else None

        result = self.run_script(project)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("opencode.jsonc", result.stderr)
        self.assertFalse(self.worktree_for(project).exists())
        after_exclude = exclude.read_text(encoding="utf-8") if exclude.exists() else None
        self.assertEqual(after_exclude, before_exclude)

    def test_existing_unregistered_path_stops_before_writing(self):
        project = self.make_project()
        worktree = self.worktree_for(project)
        worktree.mkdir(parents=True)
        (worktree / "sentinel").write_text("keep\n", encoding="utf-8")
        exclude = self.exclude_for(project)
        before_exclude = exclude.read_text(encoding="utf-8") if exclude.exists() else None

        result = self.run_script(project)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not a registered worktree", result.stderr)
        self.assertEqual((worktree / "sentinel").read_text(encoding="utf-8"), "keep\n")
        self.assertFalse((worktree / "opencode.jsonc").exists())
        after_exclude = exclude.read_text(encoding="utf-8") if exclude.exists() else None
        self.assertEqual(after_exclude, before_exclude)

    def test_dirty_existing_worktree_stops_on_clash(self):
        project = self.make_project()
        first = self.run_script(project)
        self.assertEqual(first.returncode, 0, first.stderr)
        worktree = self.worktree_for(project)
        (worktree / "README.md").write_text("dirty change\n", encoding="utf-8")
        config = (worktree / "opencode.jsonc").read_text(encoding="utf-8")

        result = self.run_script(project)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("uncommitted", result.stderr)
        self.assertEqual((worktree / "README.md").read_text(encoding="utf-8"), "dirty change\n")
        self.assertEqual((worktree / "opencode.jsonc").read_text(encoding="utf-8"), config)

    def test_existing_worktree_on_a_branch_stops_on_clash(self):
        project = self.make_project()
        first = self.run_script(project)
        self.assertEqual(first.returncode, 0, first.stderr)
        worktree = self.worktree_for(project)
        self.git(worktree, "switch", "-q", "-c", "other")

        result = self.run_script(project)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("branch", result.stderr)
        self.assertEqual(self.git(worktree, "branch", "--show-current").stdout.strip(), "other")

    def test_unresolvable_exclude_path_at_write_time_exits_without_traceback(self):
        project = self.make_project()
        original = rh.exclude_path
        calls = {"count": 0}

        def flaky_exclude_path(path):
            calls["count"] += 1
            return original(path) if calls["count"] == 1 else None

        rh.exclude_path = flaky_exclude_path
        self.addCleanup(setattr, rh, "exclude_path", original)
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            code = rh.main(["reviewer-home", str(project)])

        self.assertEqual(code, 2)
        self.assertIn("info/exclude", stderr.getvalue())
        self.assertNotIn("Traceback", stderr.getvalue())

    def test_missing_git_stops_before_writing(self):
        project = self.make_project()
        empty_bin = self.root / "empty-bin"
        empty_bin.mkdir()
        env = {**self.env, "PATH": str(empty_bin)}

        result = subprocess.run(
            [sys.executable, str(SCRIPT), str(project)],
            capture_output=True,
            text=True,
            env=env,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("git", result.stderr)
        self.assertFalse(self.worktree_for(project).exists())


if __name__ == "__main__":
    unittest.main()
