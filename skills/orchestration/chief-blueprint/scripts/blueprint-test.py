#!/usr/bin/env python3
"""Tests for blueprint, on throwaway directories with a fake optmem-mcp."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("blueprint")


class Blueprint(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name).resolve()
        self.bin = self.temp / "bin"
        self.bin.mkdir()
        (self.bin / "git").symlink_to(shutil.which("git"))
        self.optmem = self.bin / "optmem-mcp"
        self.optmem.write_text("#!/bin/sh\n")
        self.optmem.chmod(0o755)
        self.root = self.temp / 'my "chief" [1]'

    def run_it(self, *args):
        env = {**os.environ, "PATH": str(self.bin), "GIT_CONFIG_GLOBAL": os.devnull}
        return subprocess.run([sys.executable, str(SCRIPT), *args], env=env, capture_output=True, text=True)

    def files(self):
        return {str(p.relative_to(self.root)): p.read_text() for p in self.root.rglob("*") if p.is_file() and ".git" not in p.parts}

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), *args], check=True, capture_output=True, text=True).stdout

    def test_creates_the_skeleton_and_a_second_run_changes_nothing(self):
        done = self.run_it(str(self.root))
        self.assertEqual(done.returncode, 0, done.stderr)
        first = self.files()
        names = {name.replace(name[5:15], "DATE") if name.endswith("_DONE.md") else name for name in first}
        self.assertEqual(names, {
            "AGENTS.md", "todo/0_TODO.md", "todo/DATE_DONE.md", "docs/agents-roster.md",
            ".opencode/opencode.json", ".opencode/optmem/config.toml",
        })
        self.assertTrue((self.root / ".scratch").is_dir())
        self.assertNotIn("{{", "".join(first.values()))
        self.assertEqual(json.loads(first[".opencode/opencode.json"])["mcp"]["optmem"]["command"], [str(self.optmem), "--init"])
        self.assertEqual(tomllib.loads(first[".opencode/optmem/config.toml"])["storage_dir"], str(self.root / ".opencode/optmem/memory"))
        self.assertNotIn("create", self.run_it(str(self.root)).stdout)
        self.assertEqual(self.files(), first)

    def test_keeps_what_exists(self):
        (self.root / "todo").mkdir(parents=True)
        (self.root / "AGENTS.md").write_text("mine")
        (self.root / "todo/2020-01-01_DONE.md").write_text("old")
        self.run_it(str(self.root))
        self.assertEqual((self.root / "AGENTS.md").read_text(), "mine")
        self.assertEqual([p.name for p in self.root.glob("todo/*_DONE.md")], ["2020-01-01_DONE.md"])

    def test_reports_a_config_without_memory(self):
        (self.root / ".opencode").mkdir(parents=True)
        (self.root / ".opencode/opencode.json").write_text("{}")
        self.assertIn("has no optmem server", self.run_it(str(self.root)).stdout)
        self.assertEqual((self.root / ".opencode/opencode.json").read_text(), "{}")

    def test_without_optmem_the_memory_comes_with_a_later_run(self):
        self.optmem.rename(self.temp / "away")
        self.assertIn("not on PATH", self.run_it(str(self.root)).stdout)
        self.assertFalse((self.root / ".opencode").exists())
        (self.temp / "away").rename(self.optmem)
        self.run_it(str(self.root))
        self.assertTrue((self.root / ".opencode/opencode.json").exists())

    def test_git_does_not_see_the_workspace(self):
        repo = self.root
        self.root = repo / "sub dir [x]"
        self.root.mkdir(parents=True)
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        self.run_it(str(self.root))
        self.run_it(str(self.root))
        (self.root / ".opencode/optmem/MEMORY.md").write_text("private")
        self.assertEqual(self.git("status", "--porcelain", "-uall"), "")
        lines = (repo / ".git/info/exclude").read_text().splitlines()
        self.assertEqual(len([line for line in lines if line.endswith("AGENTS.md")]), 1)

    def test_warns_about_files_git_already_tracks(self):
        self.root.mkdir()
        self.git("init", "-q")
        (self.root / "AGENTS.md").write_text("mine")
        self.git("add", "AGENTS.md")
        self.assertIn("already tracks these, so they can still be committed:\n  AGENTS.md", self.run_it(str(self.root)).stdout)

    def test_help_and_bad_arguments_write_nothing(self):
        self.assertEqual(self.run_it("--help").returncode, 0)
        self.assertEqual(self.run_it("--force").returncode, 2)
        self.assertFalse(self.root.exists())


if __name__ == "__main__":
    unittest.main()
