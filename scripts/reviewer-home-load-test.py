#!/usr/bin/env python3
"""Private-server tests for reviewer worktree instruction loading.

Drives an isolated OpenCode server that loads this checkout's agents, against a
reviewer worktree made by reviewer-home. Skips when opencode or the isolated
service tools are not installed.
"""

import base64
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
REVIEWER_HOME = REPO / "scripts" / "reviewer-home"
ISOLATED = REPO / "scripts" / "isolated-service"
FAKE = REPO / "scripts" / "fake-provider"
EXPECTED = {"notes.md", "review.md", "verify.md", "merged.md"}


def find_opencode():
    candidates = [
        os.environ.get("OPENCODE_BIN"),
        shutil.which("opencode"),
        str(Path.home() / ".opencode" / "bin" / "opencode"),
        str(Path.home() / ".local" / "bin" / "opencode"),
    ]
    for candidate in candidates:
        if candidate and os.access(candidate, os.X_OK):
            return candidate
    return None


class ReviewerHomeLoadTest(unittest.TestCase):
    def setUp(self):
        self.opencode = find_opencode()
        if not self.opencode:
            raise unittest.SkipTest("opencode binary not found")
        missing = [tool for tool in ("git", "jq", "curl", "ss") if not shutil.which(tool)]
        if missing:
            raise unittest.SkipTest("missing tools: " + " ".join(missing))

        base = Path("/tmp/opencode")
        self.tmp = tempfile.TemporaryDirectory(prefix="reviewer-home-load-", dir=base if base.is_dir() else None)
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.home = self.root / "home"
        self.home.mkdir()
        self.env = {
            **os.environ,
            "HOME": str(self.home),
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.com",
        }
        self.project = self.make_project()
        result = subprocess.run(
            [str(REVIEWER_HOME), str(self.project)],
            capture_output=True,
            text=True,
            env=self.env,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.worktree = self.project.parent / f"{self.project.name}-wt" / "reviewer-home"

        fake_root = self.root / "fake"
        self.fake_root = fake_root
        started = subprocess.run(
            [str(FAKE), "start", "--root", str(fake_root)],
            capture_output=True,
            text=True,
            env=self.env,
        )
        self.assertEqual(started.returncode, 0, started.stderr)
        self.addCleanup(self.stop_fake)
        lines = started.stdout.splitlines()
        base_url = next(line[len("baseURL="):] for line in lines if line.startswith("baseURL="))
        key = next(line[len("key="):] for line in lines if line.startswith("key="))

        live = self.root / "live"
        data = self.root / "data"
        live.mkdir()
        data.mkdir()
        (live / "opencode.json").write_text(
            json.dumps(
                {
                    "providers": {
                        "fixture": {
                            "name": "Fixture",
                            "package": "@ai-sdk/openai-compatible",
                            "settings": {"baseURL": base_url},
                            "models": {"fake-model": {"name": "Fake model"}},
                        }
                    }
                }
            ),
            encoding="utf-8",
        )
        (data / "auth.json").write_text(json.dumps({"fixture": {"type": "api", "key": key}}), encoding="utf-8")
        os.chmod(data / "auth.json", 0o600)

        self.server_root = self.root / "server"
        self.port = self.free_port()
        env = {
            **self.env,
            "OPENCODE_BIN": self.opencode,
            "OPENCODE_LIVE_CONFIG_DIR": str(live),
            "OPENCODE_LIVE_DATA_DIR": str(data),
            "ISOLATED_SERVICE_PLUGINS": " ",
            "ISOLATED_SERVICE_LIBS": " ",
        }
        started = subprocess.run(
            [str(ISOLATED), "start", "--root", str(self.server_root), "--port", str(self.port)],
            capture_output=True,
            text=True,
            env=env,
            cwd=self.worktree,
        )
        self.assertEqual(started.returncode, 0, started.stderr)
        self.addCleanup(self.stop_server)
        self.password = json.loads((self.server_root / "service.json").read_text(encoding="utf-8"))["password"]

        agents = self.server_root / "config" / "agents"
        agents.mkdir(parents=True)
        for source in sorted((REPO / "agents").glob("*/*.md")):
            (agents / source.name).symlink_to(source)
        self.wait_for(lambda: "review" in self.agent_ids(), 20, "agents did not load")

    def make_project(self):
        project = self.root / "project"
        project.mkdir()
        self.git(project, "init", "-q")
        self.git(project, "symbolic-ref", "HEAD", "refs/heads/trunk")
        (project / ".opencode" / "extra").mkdir(parents=True)
        (project / ".opencode" / "opencode.json").write_text(
            '{\n  "instructions": [".opencode/extra/*.md"],\n  "experimental": {"subagent_depth": 2}\n}\n',
            encoding="utf-8",
        )
        (project / ".opencode" / "extra" / "merged.md").write_text("TRACKED INSTRUCTION\n", encoding="utf-8")
        (project / "README.md").write_text("project\n", encoding="utf-8")
        self.git(project, "add", "-A")
        self.git(project, "commit", "-qm", "initial")
        origin = self.root / "origin.git"
        subprocess.run(["git", "init", "--bare", "-q", str(origin)], check=True, env=self.env)
        self.git(origin, "symbolic-ref", "HEAD", "refs/heads/trunk")
        self.git(project, "remote", "add", "origin", str(origin))
        self.git(project, "push", "-q", "-u", "origin", "trunk")
        return project

    def git(self, cwd, *args, check=True):
        return subprocess.run(
            ["git", "-C", str(cwd), *args],
            check=check,
            capture_output=True,
            text=True,
            env=self.env,
        )

    def stop_fake(self):
        if self.fake_root.exists():
            subprocess.run([str(FAKE), "stop", "--root", str(self.fake_root)], capture_output=True, env=self.env)

    def stop_server(self):
        if self.server_root.exists():
            subprocess.run(
                [str(ISOLATED), "stop", "--root", str(self.server_root)],
                capture_output=True,
                env=self.env,
            )

    @staticmethod
    def free_port():
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            return sock.getsockname()[1]

    def request(self, method, path, body=None):
        url = f"http://127.0.0.1:{self.port}{path}"
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {
            "authorization": "Basic " + base64.b64encode(f"opencode:{self.password}".encode()).decode(),
            "content-type": "application/json",
        }
        req = urllib.request.Request(url, method=method, data=data, headers=headers)
        with urllib.request.urlopen(req, timeout=120) as response:
            raw = response.read().decode("utf-8")
        return json.loads(raw) if raw.strip() else None

    def agent_ids(self):
        query = f"?location%5Bdirectory%5D={self.worktree}"
        response = self.request("GET", "/api/agent" + query)
        return {row["id"] for row in response.get("data", [])}

    def wait_for(self, check, seconds, message):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            value = check()
            if value:
                return value
            time.sleep(0.25)
        self.fail(message)

    def create_session(self, agent="build", parent=None):
        body = {"agent": agent, "model": {"providerID": "fixture", "id": "fake-model"}}
        if parent is None:
            body["location"] = {"directory": str(self.worktree)}
        else:
            body["parentID"] = parent
        return self.request("POST", "/api/session", body)["data"]

    def instructions_loaded(self, session_id):
        raw = self.request("GET", f"/api/experimental/session/{session_id}/context/raw")["data"]
        names = {
            Path(part["title"]).name
            for part in raw.get("parts", [])
            if part.get("category") == "agents_local"
        }
        return EXPECTED <= names

    def wait_for_instructions(self, session_id):
        self.wait_for(
            lambda: self.instructions_loaded(session_id),
            seconds=15,
            message="reviewer instructions did not load: "
            + json.dumps(
                self.request("GET", f"/api/experimental/session/{session_id}/context/raw")["data"].get("parts", []),
                indent=1,
            ),
        )

    def test_relative_instructions_load_and_merge_with_tracked_dot_opencode_json(self):
        session = self.create_session()

        self.wait_for_instructions(session["id"])
        self.assertIn(".scratch/review/*.md", (self.worktree / "opencode.jsonc").read_text(encoding="utf-8"))

    def test_relative_instructions_still_load_after_compaction(self):
        session = self.create_session()
        self.wait_for_instructions(session["id"])
        self.request("POST", f"/api/session/{session['id']}/prompt", {"text": "Reply with one word: pong."})
        self.request("POST", f"/api/experimental/session/{session['id']}/wait")
        compact = self.request("POST", f"/api/session/{session['id']}/compact", {})
        self.assertEqual(compact["data"]["type"], "compaction")
        self.request("POST", f"/api/experimental/session/{session['id']}/wait")

        self.wait_for_instructions(session["id"])

    def test_relative_instructions_load_in_review_subagent(self):
        parent = self.create_session()
        self.wait_for_instructions(parent["id"])
        child = self.create_session(agent="review", parent=parent["id"])

        self.assertEqual(child.get("agent"), "review")
        self.assertEqual(child.get("parentID"), parent["id"])
        self.wait_for_instructions(child["id"])


if __name__ == "__main__":
    unittest.main()
