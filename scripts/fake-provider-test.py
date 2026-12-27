#!/usr/bin/env python3
"""Tests for fake-provider: replay, streaming, record, and secret-free fixtures.

Run with:
    python3 scripts/fake-provider-test.py
"""

import http.server
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

SCRIPT = Path(__file__).resolve().with_name("fake-provider")
FIXTURE = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "fake-provider-chat-completion.json"
FAKE_KEY = "test-upstream-token"
SENSITIVE = {"authorization", "api_key", "account_id", "headers"}
NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def sensitive_values(value):
    found = []
    if isinstance(value, dict):
        for key, item in value.items():
            normalized = str(key).lower().replace("-", "_")
            if normalized in SENSITIVE:
                found.append(str(key))
            found.extend(sensitive_values(item))
    elif isinstance(value, list):
        for item in value:
            found.extend(sensitive_values(item))
    return found


class UpstreamHandler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        self.server.seen = {
            "path": self.path,
            "auth": self.headers.get("Authorization"),
            "body": json.loads(raw.decode()),
        }
        status, payload = self.server.response
        if isinstance(payload, str):
            body = payload.encode()
            content_type = "text/plain"
        else:
            body = json.dumps(payload).encode()
            content_type = "application/json"
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Upstream:
    def __init__(self, status, payload):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), UpstreamHandler)
        self.server.daemon_threads = True
        self.server.response = (status, payload)
        self.server.seen = None
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *args):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    @property
    def url(self):
        port = self.server.server_address[1]
        return f"http://127.0.0.1:{port}/v1"


class FakeProviderTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.home = self.tmp / "home"
        self.home.mkdir()
        self.roots = []

    def tearDown(self):
        for root in self.roots:
            self.run_command([str(SCRIPT), "stop", "--root", str(root)])
        shutil.rmtree(self.tmp, ignore_errors=True)

    def env(self, extra=None):
        environment = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": str(self.home),
            "XDG_CONFIG_HOME": str(self.home / "config"),
            "XDG_DATA_HOME": str(self.home / "data"),
            "XDG_RUNTIME_DIR": str(self.home / "run"),
            "LANG": "C.UTF-8",
        }
        if extra:
            environment.update(extra)
        return environment

    def run_command(self, args, env=None, cwd=None):
        return subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=30,
            env=env or self.env(),
            cwd=cwd or self.tmp,
        )

    def start(self, root, *extra):
        self.roots.append(root)
        result = self.run_command([str(SCRIPT), "start", "--root", str(root), *extra])
        self.assertEqual(result.returncode, 0, result.stderr)
        return result, result.stdout.splitlines()

    def stop(self, root):
        result = self.run_command([str(SCRIPT), "stop", "--root", str(root)])
        self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def post_chat(self, base, key, payload):
        request = urllib.request.Request(
            f"{base}/chat/completions",
            data=json.dumps(payload).encode(),
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            method="POST",
        )
        with NO_PROXY_OPENER.open(request, timeout=10) as response:
            return response.status, json.loads(response.read().decode())

    def test_help_is_short_and_names_commands(self):
        result = self.run_command([str(SCRIPT), "--help"])
        self.assertEqual(result.returncode, 0)
        self.assertIn("start", result.stdout)
        self.assertIn("record", result.stdout)
        self.assertLessEqual(len(result.stdout.splitlines()), 16)

    def test_start_prints_only_baseurl_and_key_and_replays_offline(self):
        root = self.tmp / "root"
        result, lines = self.start(root)
        self.assertEqual(len(lines), 2, lines)
        match = re.fullmatch(r"baseURL=http://127\.0\.0\.1:(\d+)/v1", lines[0])
        self.assertIsNotNone(match, lines[0])
        self.assertEqual(lines[1], "key=dummy-key")
        base = f"http://127.0.0.1:{match.group(1)}/v1"
        self.assertEqual(result.stderr, "")

        status, payload = self.post_chat(
            base,
            "dummy-key",
            {"model": "fake-model", "messages": [{"role": "user", "content": "ping"}], "stream": False},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload, json.loads(FIXTURE.read_text()))
        self.assertEqual(payload["choices"][0]["message"]["content"], "pong")

        with NO_PROXY_OPENER.open(f"{base}/models", timeout=10) as response:
            models = json.loads(response.read().decode())
        self.assertEqual([model["id"] for model in models["data"]], ["fake-model"])

        stopped = self.stop(root)
        self.assertIn("stopped PID", stopped.stdout)
        self.assertFalse(root.exists())

    def test_stream_replays_fixture_content(self):
        root = self.tmp / "root-stream"
        _, lines = self.start(root)
        base = lines[0].split("=", 1)[1]
        request = urllib.request.Request(
            f"{base}/chat/completions",
            data=json.dumps(
                {"model": "fake-model", "messages": [{"role": "user", "content": "ping"}], "stream": True}
            ).encode(),
            headers={"Authorization": "Bearer dummy-key", "Content-Type": "application/json"},
            method="POST",
        )
        with NO_PROXY_OPENER.open(request, timeout=10) as response:
            self.assertIn("text/event-stream", response.headers["Content-Type"])
            raw = response.read().decode()
        events = [line[6:] for line in raw.splitlines() if line.startswith("data: ")]
        self.assertEqual(events[-1], "[DONE]")
        chunks = [json.loads(event) for event in events[:-1]]
        content = "".join(
            chunk["choices"][0]["delta"].get("content", "") for chunk in chunks
        )
        self.assertEqual(content, "pong")
        self.assertEqual(chunks[-1]["choices"][0]["finish_reason"], "stop")

    def test_installed_copy_uses_built_in_sample_without_repo_fixture(self):
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        copied = bin_dir / "fake-provider"
        shutil.copy2(SCRIPT, copied)
        work = self.tmp / "empty"
        work.mkdir()
        root = self.tmp / "root-copy"
        self.roots.append(root)
        result = self.run_command([str(copied), "start", "--root", str(root)], cwd=work)
        self.assertEqual(result.returncode, 0, result.stderr)
        lines = result.stdout.splitlines()
        self.assertEqual(len(lines), 2, lines)
        base = lines[0].split("=", 1)[1]
        status, payload = self.post_chat(
            base,
            "dummy-key",
            {"model": "fake-model", "messages": [{"role": "user", "content": "ping"}], "stream": False},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["choices"][0]["message"]["content"], "pong")
        self.stop(root)

    def test_record_keeps_only_response_payload_and_replay_serves_it(self):
        raw_response = {
            "id": "chatcmpl-upstream",
            "object": "chat.completion",
            "created": 1800000000,
            "model": "mock-model",
            "choices": [
                {
                    "index": 0,
                    "message": {
                        "role": "assistant",
                        "content": "pong",
                        "api_key": FAKE_KEY,
                    },
                    "finish_reason": "stop",
                }
            ],
            "usage": {"prompt_tokens": 8, "completion_tokens": 1, "total_tokens": 9},
            "headers": {"Authorization": f"Bearer {FAKE_KEY}"},
            "authorization": f"Bearer {FAKE_KEY}",
            "account_id": "acct-test-0001",
        }
        out = self.tmp / "recorded.json"
        with Upstream(200, raw_response) as upstream:
            result = self.run_command(
                [
                    str(SCRIPT),
                    "record",
                    "--upstream",
                    upstream.url,
                    "--model",
                    "mock-model",
                    "--out",
                    str(out),
                ],
                env=self.env({"FAKE_PROVIDER_UPSTREAM_KEY": FAKE_KEY}),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            seen = upstream.server.seen
        self.assertEqual(result.stdout.strip(), f"recorded {out}")
        self.assertEqual(seen["path"], "/v1/chat/completions")
        self.assertEqual(seen["auth"], f"Bearer {FAKE_KEY}")
        self.assertEqual(seen["body"]["model"], "mock-model")
        self.assertFalse(seen["body"]["stream"])

        text = out.read_text()
        fixture = json.loads(text)
        self.assertEqual(set(fixture), {"id", "object", "created", "model", "choices", "usage"})
        self.assertEqual(sensitive_values(fixture), [])
        self.assertNotIn(FAKE_KEY, text)
        self.assertNotIn("acct-test-0001", text)
        self.assertNotIn("Bearer", text)
        self.assertEqual(fixture["choices"][0]["message"], {"role": "assistant", "content": "pong"})

        root = self.tmp / "root-recorded"
        _, lines = self.start(root, "--fixture", str(out))
        base = lines[0].split("=", 1)[1]
        status, payload = self.post_chat(
            base,
            "dummy-key",
            {"model": "mock-model", "messages": [{"role": "user", "content": "ping"}], "stream": False},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["model"], "mock-model")
        self.assertEqual(payload["choices"][0]["message"]["content"], "pong")
        self.stop(root)

    def test_record_failure_writes_nothing_and_redacts_key(self):
        out = self.tmp / "failed.json"
        response = {"error": {"type": "auth_error", "message": f"denied for {FAKE_KEY}"}}
        with Upstream(401, response) as upstream:
            result = self.run_command(
                [
                    str(SCRIPT),
                    "record",
                    "--upstream",
                    upstream.url,
                    "--model",
                    "mock-model",
                    "--out",
                    str(out),
                ],
                env=self.env({"FAKE_PROVIDER_UPSTREAM_KEY": FAKE_KEY}),
            )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("upstream returned HTTP 401", result.stderr)
        self.assertIn("<redacted>", result.stderr)
        self.assertNotIn(FAKE_KEY, result.stderr)
        self.assertFalse(out.exists())

    def test_fixture_with_secret_field_is_refused_without_leaking_it(self):
        bad = self.tmp / "bad.json"
        fixture = json.loads(FIXTURE.read_text())
        fixture["authorization"] = f"Bearer {FAKE_KEY}"
        bad.write_text(json.dumps(fixture))
        result = self.run_command([str(SCRIPT), "serve", "--fixture", str(bad), "--port", str(free_port())])
        self.assertEqual(result.returncode, 1)
        self.assertIn("sensitive field", result.stderr)
        self.assertNotIn(FAKE_KEY, result.stderr)

    def test_record_refuses_fixture_that_echoes_key(self):
        raw_response = json.loads(FIXTURE.read_text())
        raw_response["choices"][0]["message"]["content"] = f"echo {FAKE_KEY}"
        out = self.tmp / "echo.json"
        with Upstream(200, raw_response) as upstream:
            result = self.run_command(
                [
                    str(SCRIPT),
                    "record",
                    "--upstream",
                    upstream.url,
                    "--model",
                    "fake-model",
                    "--out",
                    str(out),
                ],
                env=self.env({"FAKE_PROVIDER_UPSTREAM_KEY": FAKE_KEY}),
            )
        self.assertEqual(result.returncode, 1)
        self.assertIn("echoes the key", result.stderr)
        self.assertNotIn(FAKE_KEY, result.stderr)
        self.assertFalse(out.exists())

    def test_start_succeeds_with_http_proxy_environment(self):
        root = self.tmp / "root-proxy"
        self.roots.append(root)
        env = self.env(
            {
                "HTTP_PROXY": "http://127.0.0.1:9",
                "http_proxy": "http://127.0.0.1:9",
                "NO_PROXY": "",
                "no_proxy": "",
            }
        )
        result = self.run_command([str(SCRIPT), "start", "--root", str(root)], env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        lines = result.stdout.splitlines()
        self.assertEqual(len(lines), 2, lines)
        base = lines[0].split("=", 1)[1]
        status, payload = self.post_chat(
            base,
            "dummy-key",
            {"model": "fake-model", "messages": [{"role": "user", "content": "ping"}], "stream": False},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["choices"][0]["message"]["content"], "pong")
        self.stop(root)

    def test_start_honors_fake_provider_key_override(self):
        root = self.tmp / "root-key"
        self.roots.append(root)
        result = self.run_command(
            [str(SCRIPT), "start", "--root", str(root)],
            env=self.env({"FAKE_PROVIDER_KEY": "custom-key"}),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        lines = result.stdout.splitlines()
        self.assertEqual(lines[1], "key=custom-key")
        base = lines[0].split("=", 1)[1]
        status, payload = self.post_chat(
            base,
            "custom-key",
            {"model": "fake-model", "messages": [{"role": "user", "content": "ping"}], "stream": False},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["choices"][0]["message"]["content"], "pong")
        self.stop(root)

    def test_start_rejects_root_that_is_a_file(self):
        root_file = self.tmp / "not-a-dir"
        root_file.write_text("file")
        result = self.run_command([str(SCRIPT), "start", "--root", str(root_file)])
        self.assertEqual(result.returncode, 1)
        self.assertIn("is not a directory", result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_start_does_not_pass_upstream_key_to_serve_child(self):
        root = self.tmp / "root-env"
        self.roots.append(root)
        result = self.run_command(
            [str(SCRIPT), "start", "--root", str(root)],
            env=self.env({"FAKE_PROVIDER_UPSTREAM_KEY": FAKE_KEY}),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        service = json.loads((root / "service.json").read_text())
        environ = Path(f"/proc/{service['pid']}/environ").read_bytes().split(b"\0")
        self.assertFalse(
            any(part.startswith(b"FAKE_PROVIDER_UPSTREAM_KEY=") for part in environ),
            environ,
        )
        self.assertTrue(any(part.startswith(b"FAKE_PROVIDER_ROOT=") for part in environ))
        self.stop(root)

    def test_stop_rejects_mismatched_service_root(self):
        root = self.tmp / "bad-root"
        root.mkdir()
        service = {
            "port": 1,
            "key": "dummy-key",
            "fixture": "",
            "root": str(self.tmp / "elsewhere"),
            "pid": 1,
        }
        (root / "service.json").write_text(json.dumps(service))
        result = self.run_command([str(SCRIPT), "stop", "--root", str(root)])
        self.assertEqual(result.returncode, 1)
        self.assertIn("does not match", result.stderr)
        self.assertTrue(root.exists())
        self.assertTrue((root / "service.json").exists())

    def test_record_failure_redacts_secret_patterns_in_upstream_error(self):
        sk_value = "sk-1234567890abcdef"
        bearer_value = "Bearer abcdefgh12345678"
        cases = [
            {"error": {"message": f"bad token {sk_value} and {bearer_value}"}},
            f"unauthorized: {bearer_value} {sk_value}",
        ]
        for index, payload in enumerate(cases):
            out = self.tmp / f"pattern-{index}.json"
            with Upstream(401, payload) as upstream:
                result = self.run_command(
                    [
                        str(SCRIPT),
                        "record",
                        "--upstream",
                        upstream.url,
                        "--model",
                        "mock-model",
                        "--out",
                        str(out),
                    ],
                    env=self.env({"FAKE_PROVIDER_UPSTREAM_KEY": "other-key"}),
                )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("upstream returned HTTP 401", result.stderr)
            self.assertIn("<redacted>", result.stderr)
            self.assertNotIn(sk_value, result.stderr)
            self.assertNotIn(bearer_value, result.stderr)
            self.assertNotIn("abcdefgh12345678", result.stderr)
            self.assertNotIn("Bearer", result.stderr)
            self.assertFalse(out.exists())

    def test_record_keeps_logprobs_token_fields(self):
        raw_response = json.loads(FIXTURE.read_text())
        raw_response["choices"][0]["logprobs"] = {
            "content": [
                {
                    "token": "pong",
                    "logprob": -0.1,
                    "top_logprobs": [{"token": "ping", "logprob": -1.0}],
                }
            ]
        }
        out = self.tmp / "logprobs.json"
        with Upstream(200, raw_response) as upstream:
            result = self.run_command(
                [
                    str(SCRIPT),
                    "record",
                    "--upstream",
                    upstream.url,
                    "--model",
                    "fake-model",
                    "--out",
                    str(out),
                ],
                env=self.env(),
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        fixture = json.loads(out.read_text())
        content = fixture["choices"][0]["logprobs"]["content"]
        self.assertEqual(content[0]["token"], "pong")
        self.assertEqual(content[0]["top_logprobs"][0]["token"], "ping")


if __name__ == "__main__":
    unittest.main(verbosity=2)
