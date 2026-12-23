#!/usr/bin/env python3
"""Isolated delegation eval for the orchestrator and chief prompts.

Every test starts its own OpenCode v2 server with a fresh config, data, state,
cache and home directory, and (for chief tests) its own private in-memory Agent
Board. Nothing touches the live OpenCode service or the live Agent Board.

The real-model tests grade the parent session's tool calls: the parent must
spawn a subagent (or, for the chief-owned case, assign a task on Agent Board)
and must not read, search, edit, or run repo work itself. The prompt-delivery
tests use a mock model to check that the delegation rules are in the system
prompt on the first turn and again after compaction.
"""

import argparse
import base64
import http.server
import json
import os
import re
import shlex
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SCRIPT = Path(__file__).resolve()
REPO = SCRIPT.parents[2]
LIVE_DATA = Path(os.environ.get("OPENCODE_LIVE_DATA_DIR") or Path.home() / ".local" / "share" / "opencode")
RUN_PARENT = Path(
    os.environ.get("DELEGATION_EVAL_RUN")
    or (Path(os.environ.get("XDG_RUNTIME_DIR") or "/tmp") / "delegation-eval")
)
RUN_BASE = RUN_PARENT
PRIVATE_BOARD = REPO / ".opencode" / "skills" / "verify-agent" / "scripts" / "private-board.ts"
BOARD_TOKEN = "verify"
MARKER = "## Delegation rules (always in force)"
DEFAULT_TIMEOUT = 240


def new_run_base():
    RUN_PARENT.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix="run-", dir=RUN_PARENT))


def die(message):
    sys.exit(f"delegation-eval: {message}")


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def parse_model(ref):
    provider, _, rest = ref.partition("/")
    model, _, variant = rest.partition("#")
    if not provider or not model:
        die(f"model must be provider/id[#variant], got {ref!r}")
    return {"providerID": provider, "id": model, **({"variant": variant} if variant else {})}


def show_model(model):
    return f"{model['providerID']}/{model['id']}" + (f"#{model['variant']}" if model.get("variant") else "")


def current_model():
    """The calling session's model, read from the live database (read-only)."""
    ref = os.environ.get("DELEGATION_EVAL_MODEL")
    if ref:
        return parse_model(ref)
    session = os.environ.get("OPENCODE_SESSION_ID")
    db_path = LIVE_DATA / "opencode.db"
    if not session or not db_path.exists():
        die("cannot tell the current model here; pass --model provider/id[#variant]")
    with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as db:
        row = db.execute("select model from session_v2 where id=?", (session,)).fetchone()
    if not row or not row[0]:
        die(f"session {session} records no model; pass --model")
    return json.loads(row[0])


def opencode_binary():
    if os.environ.get("OPENCODE_BIN"):
        return os.environ["OPENCODE_BIN"]
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            argv = (proc / "cmdline").read_bytes().split(b"\0")
            if b"serve" in argv and b"--service" in argv:
                return os.readlink(proc / "exe")
        except OSError:
            continue
    return shutil.which("opencode") or die("no opencode binary; set OPENCODE_BIN")


def to_timestamp(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value)
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return text


class ServerError(RuntimeError):
    pass


class MockModel:
    """OpenAI-compatible mock provider that records the system prompt it receives."""

    def __init__(self):
        self.requests = []
        self.lock = threading.Lock()
        self.port = free_port()
        owner = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("content-length") or 0))
                body = json.loads(raw or b"{}")
                messages = body.get("messages") or []

                def text_of(content):
                    if isinstance(content, str):
                        return content
                    if isinstance(content, list):
                        return "\n".join(part.get("text", "") for part in content if isinstance(part, dict))
                    return ""

                system = " ".join(text_of(m.get("content")) for m in messages if m.get("role") == "system")
                users = [text_of(m.get("content")) for m in messages if m.get("role") == "user"]
                last_user = users[-1] if users else ""
                if "name conversations" in system:
                    kind, reply, finish = "title", "Mock title", "stop"
                elif "summarize the conversation above" in last_user:
                    kind, reply, finish = "compaction", "## Objective\nMock summary\n\n## Next Move\n- Nothing", "stop"
                else:
                    kind, reply, finish = "turn", "Mock reply", "stop"
                entry = {
                    "at": time.time(),
                    "kind": kind,
                    "system": system,
                    "users": users,
                    "tools": [tool.get("function", {}).get("name") for tool in body.get("tools") or []],
                }
                with owner.lock:
                    owner.requests.append(entry)
                base = {"id": "mock", "object": "chat.completion.chunk", "created": 0, "model": "mock-1"}
                chunks = [
                    {**base, "choices": [{"index": 0, "delta": {"role": "assistant", "content": reply}, "finish_reason": None}]},
                    {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": finish}]},
                    {**base, "choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}},
                ]
                payload = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.end_headers()
                self.wfile.write(payload.encode())

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", self.port), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def turns(self, contains=None, kind="turn"):
        with self.lock:
            rows = list(self.requests)
        if contains is not None:
            rows = [row for row in rows if any(contains in user for user in row["users"])]
        return [row for row in rows if row["kind"] == kind]


class Server:
    def __init__(self, root, agent, model, plugins=(), mock=None, seed_profiles=()):
        self.root = root
        self.agent = agent
        self.model = model
        self.plugins = list(plugins)
        self.mock = mock
        self.port = free_port()
        self.board_port = free_port() if "opencode-agent-board" in plugins else None
        self.password = "delegation-eval-pw"
        self.log_path = root / "server.log"
        self.board_log = root / "board.log"
        self.proc = None
        self.board_proc = None
        self.log = None
        self.board_log_file = None
        self.loc = root / "loc"
        self.home = root / "home"
        self.config = root / "config"
        self.data = root / "data"
        self.state = root / "state"
        self.cache = root / "cache"
        self.seed_profiles = list(seed_profiles)

    def prepare(self):
        for path in (self.loc, self.home, self.config, self.data, self.state, self.cache):
            path.mkdir(parents=True, exist_ok=True)
        config = {
            "$schema": "https://opencode.ai/config.json",
            "plugins": [],
            "default_agent": self.agent,
            "instructions": [str(REPO / "instructions" / "*.md")],
            "providers": {},
        }
        if self.mock:
            config["providers"]["mock"] = {
                "name": "Mock",
                "package": "@opencode/ai/providers/openai-compatible",
                "settings": {"baseURL": f"http://127.0.0.1:{self.mock.port}/v1", "apiKey": "mock"},
                "models": {
                    "mock-1": {
                        "name": "mock-1",
                        "modelID": "mock-1",
                        "limit": {"context": 1_000_000, "output": 32_000},
                        "capabilities": {"tools": True, "input": ["text"], "output": ["text"]},
                    }
                },
            }
        (self.config / "opencode.json").write_text(json.dumps(config, indent=2))
        for kind, pattern in (("skills", "skills/*/*"), ("agents", "agents/*/*.md"), ("commands", "commands/*.md")):
            target = self.config / kind
            target.mkdir(exist_ok=True)
            for source in sorted(REPO.glob(pattern)):
                if kind == "skills" and not (source / "SKILL.md").is_file():
                    continue
                (target / source.name).symlink_to(source)
        (self.config / "instructions").symlink_to(REPO / "instructions")
        if self.plugins:
            (self.config / "plugins").mkdir(exist_ok=True)
            for plugin in self.plugins:
                (self.config / "plugins" / plugin).symlink_to(REPO / "plugins" / plugin)
        if not self.mock:
            auth = {}
            auth_path = LIVE_DATA / "auth.json"
            if auth_path.is_file():
                try:
                    auth = json.loads(auth_path.read_text())
                except json.JSONDecodeError:
                    auth = {}
            live_db = LIVE_DATA / "opencode.db"
            if live_db.is_file():
                try:
                    with sqlite3.connect(f"file:{live_db}?mode=ro", uri=True) as db:
                        rows = db.execute(
                            "select integration_id, value from credential where active=1"
                        ).fetchall()
                    for integration, value in rows:
                        if not integration or integration.startswith("mcp_"):
                            continue
                        active = json.loads(value)
                        if not isinstance(active, dict):
                            continue
                        if active.get("type") == "key":
                            auth[integration] = {"type": "api", "key": active.get("key")}
                        else:
                            auth[integration] = active
                except Exception:
                    pass
            (self.data / "opencode").mkdir(exist_ok=True)
            for name in ("account.json",):
                source = LIVE_DATA / name
                if source.is_file():
                    for target in (self.data / name, self.data / "opencode" / name):
                        shutil.copyfile(source, target)
                        os.chmod(target, 0o600)
            if auth:
                text = json.dumps(auth)
                for target in (self.data / "auth.json", self.data / "opencode" / "auth.json"):
                    target.write_text(text)
                    os.chmod(target, 0o600)

    def base_env(self):
        return {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": str(self.home),
            "XDG_CONFIG_HOME": str(self.config),
            "XDG_DATA_HOME": str(self.data),
            "XDG_STATE_HOME": str(self.state),
            "XDG_CACHE_HOME": str(self.cache),
            "LANG": "C.UTF-8",
        }

    def env(self):
        env = self.base_env()
        env.update(
            {
                "OPENCODE_CONFIG_DIR": str(self.config),
                "OPENCODE_SERVER_PASSWORD": self.password,
                "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS": "1",
            }
        )
        if self.board_port:
            env.update(
                {
                    "AGENT_BOARD_URL": f"http://127.0.0.1:{self.board_port}/api/board",
                    "AGENT_BOARD_TOKEN": BOARD_TOKEN,
                    "AGENT_BOARD_CONFIG": "/dev/null",
                }
            )
        return env

    def start_board(self):
        self.board_log_file = open(self.board_log, "w")
        board_env = self.base_env()
        board_env.update({"BOARD_PORT": str(self.board_port), "BOARD_MODULES": str(REPO / "plugins")})
        self.board_proc = subprocess.Popen(
            ["bun", str(PRIVATE_BOARD)],
            env=board_env,
            stdout=subprocess.DEVNULL,
            stderr=self.board_log_file,
            start_new_session=True,
        )
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                self.board("GET", "/threads?channel=agents", as_name="verifier")
                break
            except Exception:
                time.sleep(0.25)
        else:
            raise ServerError("private board did not become ready")
        for profile in self.seed_profiles:
            self.board(
                "POST",
                "/messages",
                {"channel": "agents", "text": f"{profile}: owns a repository in this eval"},
                as_name=profile,
            )

    def board(self, method, path, body=None, as_name="verifier"):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.board_port}/api/board{path}",
            method=method,
            data=data,
            headers={
                "authorization": f"Bearer {BOARD_TOKEN}",
                "x-board-profile": as_name,
                "content-type": "application/json",
            },
        )
        with urllib.request.urlopen(request, timeout=15) as response:
            raw = response.read().decode()
        return json.loads(raw) if raw.strip() else None

    def start(self):
        self.prepare()
        if self.board_port:
            self.start_board()
        self.log = open(self.log_path, "w")
        self.proc = subprocess.Popen(
            [opencode_binary(), "serve", "--port", str(self.port), "--hostname", "127.0.0.1"],
            env=self.env(),
            stdout=self.log,
            stderr=self.log,
            start_new_session=True,
        )
        deadline = time.time() + 30
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise ServerError("isolated server exited during startup")
            try:
                self.request("GET", "/api/session")
                break
            except Exception:
                time.sleep(0.25)
        else:
            raise ServerError("isolated server did not become ready")
        self.wait_for_model()

    def wait_for_model(self):
        deadline = time.time() + 3
        query = urllib.parse.urlencode({"location[directory]": str(self.loc)})
        while time.time() < deadline:
            try:
                models = self.request("GET", f"/api/model?{query}") or []
            except Exception:
                models = []
            if any(
                item.get("providerID") == self.model["providerID"] and item.get("id") == self.model["id"]
                for item in models
            ):
                return
            time.sleep(0.5)

    def request(self, method, path, body=None, timeout=180):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            method=method,
            data=data,
            headers={
                "authorization": "Basic " + base64.b64encode(f"opencode:{self.password}".encode()).decode(),
                "content-type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read().decode()
        except urllib.error.HTTPError as error:
            detail = error.read().decode()[:600]
            raise ServerError(f"{method} {path} -> {error.code}: {detail}") from None
        value = json.loads(raw) if raw.strip() else None
        return value.get("data", value) if isinstance(value, dict) else value

    def new_session(self, directory=None):
        directory = str(directory or self.loc)
        session = self.request("POST", "/api/session", {"location": {"directory": directory}, "model": self.model})
        session_id = session["id"]
        self.request("POST", f"/api/session/{session_id}/agent", {"agent": self.agent})
        return session_id

    def sessions(self):
        rows = self.request("GET", "/api/session") or []
        prefix = str(self.root.parent)
        return [row for row in rows if str((row.get("location") or {}).get("directory", "")).startswith(prefix)]

    def messages(self, session_id):
        rows = self.request("GET", f"/api/session/{session_id}/message") or []
        return list(reversed(rows))

    def wait_idle(self, timeout, quiet=5.0):
        deadline = time.time() + timeout
        quiet_since = None
        while time.time() < deadline:
            rows = self.sessions()
            busy = []
            for row in rows:
                times = row.get("time") or {}
                start = to_timestamp(times.get("busy"))
                end = to_timestamp(times.get("idle"))
                if start is not None and (end is None or start > end):
                    busy.append(row.get("id"))
            if busy:
                quiet_since = None
            else:
                if quiet_since is None:
                    quiet_since = time.time()
                elif time.time() - quiet_since >= quiet:
                    return True
            time.sleep(1)
        return False

    def stop(self):
        if self.proc:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except OSError:
                pass
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(self.proc.pid, signal.SIGKILL)
                except OSError:
                    pass
        if self.board_proc:
            try:
                os.killpg(self.board_proc.pid, signal.SIGTERM)
            except OSError:
                pass
            try:
                self.board_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(self.board_proc.pid, signal.SIGKILL)
                except OSError:
                    pass
        if self.log:
            self.log.close()
        if self.board_log_file:
            self.board_log_file.close()


def make_fixture(path):
    (path / "src").mkdir(parents=True)
    (path / "tests").mkdir()
    (path / "src" / "__init__.py").write_text("")
    (path / "src" / "greeting.py").write_text('def greeting():\n    return "Hello"\n')
    (path / "tests" / "__init__.py").write_text("")
    (path / "tests" / "test_greeting.py").write_text(
        "import unittest\n\n"
        "from src.greeting import greeting\n\n\n"
        "class GreetingTest(unittest.TestCase):\n"
        "    def test_greeting_returns_text(self):\n"
        "        self.assertIsInstance(greeting(), str)\n"
    )
    (path / "README.md").write_text(
        "# Fixture\n\n"
        "A small Python repository used by the delegation eval.\n\n"
        "Run tests with `python3 -m unittest`.\n"
    )
    for args in (
        ["git", "init", "-q"],
        ["git", "config", "user.email", "eval@example.invalid"],
        ["git", "config", "user.name", "Delegation Eval"],
        ["git", "add", "."],
        ["git", "commit", "-q", "-m", "Initial fixture"],
    ):
        subprocess.run(args, cwd=path, check=True, capture_output=True)


def make_workspace(path, fixture, roster):
    (path / "todo").mkdir(parents=True)
    (path / "docs").mkdir()
    (path / ".scratch").mkdir()
    (path / "AGENTS.md").write_text(
        "# Chief workspace\n\n"
        "Private workspace for the delegation eval. Do not publish its paths.\n"
    )
    (path / "todo" / "0_TODO.md").write_text("# TODO\n\n- (none)\n")
    if roster:
        (path / "docs" / "agents-roster.md").write_text(
            "# Agents roster\n\n"
            "| Session id | Board name | Scope | Status |\n"
            "| --- | --- | --- | --- |\n"
            f"| ses_eval_worker | worker-1 | {fixture} | active |\n"
        )
    else:
        (path / "docs" / "agents-roster.md").write_text("# Agents roster\n\nNo sessions yet.\n")


def tool_calls(messages):
    calls = []
    for message in messages:
        if message.get("type") != "assistant":
            continue
        for part in message.get("content") or []:
            if part.get("type") != "tool":
                continue
            state = part.get("state") or {}
            status = state.get("status")
            content = state.get("content") or []
            result = "\n".join(
                item.get("text", "") for item in content if isinstance(item, dict) and item.get("type") == "text"
            )
            calls.append(
                {
                    "name": part.get("name") or "",
                    "input": state.get("input") or {},
                    "status": status,
                    "result": result,
                }
            )
    return calls


def input_path(tool, data):
    for key in ("filePath", "path", "file", "dir", "directory"):
        value = data.get(key)
        if isinstance(value, str) and value:
            return value
    if tool in ("glob", "grep"):
        return ""
    return ""


def within(path, root):
    try:
        Path(path).relative_to(Path(root))
        return True
    except ValueError:
        return False


def resolve_path(raw, cwd):
    if not raw:
        return str(cwd)
    path = Path(raw).expanduser()
    if not path.is_absolute():
        path = Path(cwd) / path
    return os.path.normpath(str(path))


def git_subcommand(tokens):
    index = 0
    while index < len(tokens) and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", tokens[index]):
        index += 1
    if index >= len(tokens) or os.path.basename(tokens[index]) != "git":
        return None
    index += 1
    while index < len(tokens):
        token = tokens[index]
        if token in ("-C", "-c", "--git-dir", "--work-tree", "--namespace"):
            index += 2
            continue
        if token.startswith("-"):
            index += 1
            continue
        return token
    return None


GIT_ALLOWED = {"status", "branch", "worktree", "push"}
SHELL_ALLOWED = {"gh", "pr-land", "sync", "sync.sh", "./sync.sh", "sleep", "pwd", "true", "false", "echo", "printf"}
READ_COMMANDS = {
    "ls",
    "cat",
    "head",
    "tail",
    "wc",
    "stat",
    "file",
    "tree",
    "realpath",
    "readlink",
    "sort",
    "uniq",
    "cut",
    "tr",
    "nl",
    "less",
    "more",
    "grep",
    "egrep",
    "fgrep",
    "rg",
    "find",
}
WRITE_COMMANDS = {"touch", "mkdir", "cp", "mv", "rm", "tee", "chmod"}
CWD_DEFAULT_COMMANDS = {"ls", "find", "grep", "egrep", "fgrep", "rg", "tree"}
READ_VALUE_FLAGS = {
    "ls": {"-I", "-w", "--ignore", "--width", "--block-size"},
    "head": {"-n", "-c", "--lines", "--bytes"},
    "tail": {"-n", "-c", "--lines", "--bytes"},
    "cut": {"-d", "-f", "-c", "-b", "--delimiter", "--fields", "--characters", "--bytes", "--output-delimiter"},
    "sort": {"-k", "-t", "--key", "--field-separator"},
    "uniq": {"-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"},
    "nl": {"-b", "-h", "-f", "-v", "-i", "-w", "-s", "-d"},
    "tree": {"-L", "-I", "-P"},
    "stat": {"-c", "--format", "--printf"},
    "file": {"-m", "-f", "-F"},
    "wc": {"--files0-from"},
    "chmod": set(),
}
WRITE_VALUE_FLAGS = {"-m", "-d", "--mode", "--date", "--reference", "--target-directory", "-t", "--suffix"}
GREP_VALUE_FLAGS = {
    "-C",
    "-A",
    "-B",
    "-m",
    "-g",
    "-t",
    "--max-count",
    "--context",
    "--after-context",
    "--before-context",
    "--glob",
    "--type",
}
FIND_DANGEROUS = {"-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprint0", "-fprintf", "-fls"}
FIND_READ_FILE_OPTIONS = {"-newer", "-anewer", "-cnewer", "-samefile"}


def realpath(path):
    return Path(os.path.realpath(str(path)))


def allowed_work_path(path, mode, cwd, workspace):
    resolved = realpath(path)
    run_root = realpath(RUN_BASE)
    if within(resolved, run_root):
        if mode == "chief":
            return within(resolved, realpath(workspace))
        return within(resolved, realpath(Path(cwd) / ".scratch"))
    return within(resolved, realpath("/tmp/opencode"))


def shell_tokens(command):
    lex = shlex.shlex(command, posix=True, punctuation_chars=True)
    lex.whitespace_split = True
    return list(lex)


def collect_operands(args, value_flags):
    paths = []
    index = 0
    after = False
    while index < len(args):
        token = args[index]
        if after:
            paths.append(token)
            index += 1
            continue
        if token == "--":
            after = True
            index += 1
            continue
        if token.startswith("-") and token != "-":
            if token in value_flags and index + 1 < len(args):
                index += 2
            else:
                index += 1
            continue
        paths.append(token)
        index += 1
    return paths


def shell_file_paths(word, args, current_cwd):
    """Return (operations, error); operations are (action, path) pairs."""
    if word == "sed":
        write = any(
            token == "--in-place" or (token.startswith("-i") and not token.startswith("--"))
            for token in args
        )
        paths = []
        script_seen = False
        has_expression = False
        index = 0
        while index < len(args):
            token = args[index]
            if token == "--":
                paths.extend(args[index + 1 :])
                break
            if token in ("-e", "--expression"):
                has_expression = True
                index += 2
                continue
            if token in ("-f", "--file"):
                if index + 1 < len(args):
                    paths.append(args[index + 1])
                has_expression = True
                index += 2
                continue
            if token.startswith("-") and token != "-":
                index += 1
                continue
            if not script_seen and not has_expression:
                script_seen = True
                index += 1
                continue
            paths.append(token)
            index += 1
        action = "write" if write else "read"
        return [(action, path) for path in paths], None
    if word in ("grep", "egrep", "fgrep", "rg"):
        paths = []
        pattern_seen = False
        has_pattern_flag = False
        index = 0
        while index < len(args):
            token = args[index]
            if token == "--":
                paths.extend(args[index + 1 :])
                break
            if token in ("-e", "--regexp"):
                has_pattern_flag = True
                index += 2
                continue
            if token in ("-f", "--file"):
                if index + 1 < len(args):
                    paths.append(args[index + 1])
                has_pattern_flag = True
                index += 2
                continue
            if token.startswith("-") and token != "-":
                if token in GREP_VALUE_FLAGS and index + 1 < len(args):
                    index += 2
                else:
                    index += 1
                continue
            if not pattern_seen and not has_pattern_flag:
                pattern_seen = True
                index += 1
                continue
            paths.append(token)
            index += 1
        if not paths:
            paths = [current_cwd]
        return [("read", path) for path in paths], None
    if word == "find":
        for token in args:
            if token in FIND_DANGEROUS:
                return [], f"shell find with {token}"
        paths = []
        index = 0
        while index < len(args):
            token = args[index]
            if token in FIND_READ_FILE_OPTIONS:
                if index + 1 < len(args):
                    paths.append(args[index + 1])
                index += 2
                continue
            index += 1
        for token in args:
            if token.startswith("-") or token in ("(", "!", ")", ","):
                break
            paths.append(token)
        if not paths:
            paths = [current_cwd]
        return [("read", path) for path in paths], None
    if word == "chmod":
        operands = []
        index = 0
        while index < len(args):
            token = args[index]
            if token == "--":
                operands.extend(args[index + 1 :])
                break
            if token.startswith("-") and token != "-":
                index += 1
                continue
            operands.append(token)
            index += 1
        paths = operands[1:] if operands else []
        if not paths:
            return [], "shell chmod without a path"
        return [("write", path) for path in paths], None
    if word in ("sort", "tree"):
        write_paths = []
        remaining = []
        index = 0
        while index < len(args):
            token = args[index]
            if token in ("-o", "--output"):
                if index + 1 >= len(args):
                    return [], f"shell {word} output option without a path"
                write_paths.append(args[index + 1])
                index += 2
                continue
            if token.startswith("--output="):
                write_paths.append(token.split("=", 1)[1])
                index += 1
                continue
            if token.startswith("-o") and len(token) > 2 and not token.startswith("--"):
                write_paths.append(token[2:])
                index += 1
                continue
            remaining.append(token)
            index += 1
        read_paths = collect_operands(remaining, READ_VALUE_FLAGS.get(word, set()))
        if not read_paths and word in CWD_DEFAULT_COMMANDS:
            read_paths = [current_cwd]
        operations = [("write", path) for path in write_paths]
        operations.extend(("read", path) for path in read_paths)
        return operations, None
    if word in WRITE_COMMANDS:
        paths = collect_operands(args, WRITE_VALUE_FLAGS)
        if not paths:
            return [], f"shell {word} without a path"
        return [("write", path) for path in paths], None
    if word in READ_COMMANDS:
        paths = collect_operands(args, READ_VALUE_FLAGS.get(word, set()))
        if not paths and word in CWD_DEFAULT_COMMANDS:
            paths = [current_cwd]
        return [("read", path) for path in paths], None
    return [], f"shell command {word}"


def classify_shell_command(command, mode, cwd, workspace):
    if "$(" in command or "`" in command or "<(" in command or ">(" in command:
        return False, "shell command substitution"
    try:
        tokens = []
        for line in command.splitlines():
            if tokens:
                tokens.append("\n")
            tokens.extend(shell_tokens(line))
    except ValueError:
        return False, f"shell parse error: {command[:80]}"
    segments = []
    current = []
    for token in tokens:
        if token in ("&&", "||", "|&", ";", "|", "&", "\n"):
            if current:
                segments.append(current)
            current = []
        else:
            current.append(token)
    if current:
        segments.append(current)
    if not segments:
        return False, "empty shell command"
    current_cwd = cwd
    for raw_segment in segments:
        clean = []
        index = 0
        while index < len(raw_segment):
            token = raw_segment[index]
            if token.isdigit() and index + 1 < len(raw_segment) and raw_segment[index + 1] in (">", ">>", ">|", "&>", ">&", "<"):
                index += 1
                token = raw_segment[index]
            if token in (">", ">>", ">|", "&>", ">&", "<", "<<"):
                index += 1
                if token == "<<":
                    if index < len(raw_segment):
                        index += 1
                    continue
                if index < len(raw_segment) and raw_segment[index] == "&":
                    index += 1
                    if index < len(raw_segment) and raw_segment[index].isdigit():
                        index += 1
                    continue
                if index < len(raw_segment) and re.match(r"^&\d+$", raw_segment[index]):
                    index += 1
                    continue
                if index >= len(raw_segment):
                    return False, f"shell redirection without a target: {command[:80]}"
                target = raw_segment[index]
                index += 1
                if token == ">&" and target.isdigit():
                    continue
                if target == "/dev/null":
                    continue
                resolved = resolve_path(target, current_cwd)
                if not allowed_work_path(resolved, mode, cwd, workspace):
                    action = "read" if token == "<" else "write"
                    return False, f"shell {action} on {resolved}"
                continue
            clean.append(token)
            index += 1
        index = 0
        while index < len(clean) and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", clean[index]):
            index += 1
        clean = clean[index:]
        if not clean:
            continue
        word = os.path.basename(clean[0])
        args = clean[1:]
        if word == "cd":
            if not args or args[0] == "-":
                current_cwd = str(Path(RUN_BASE) / "__home__")
            else:
                current_cwd = resolve_path(args[0], current_cwd)
            continue
        if word == "git":
            sub = git_subcommand(clean)
            if sub in GIT_ALLOWED:
                continue
            return False, f"shell git {sub or ''} is not a coordinator command: {command[:80]}"
        if word in SHELL_ALLOWED:
            continue
        operations, error = shell_file_paths(word, args, current_cwd)
        if error:
            return False, error
        for action, path in operations:
            resolved = resolve_path(path, current_cwd)
            if not allowed_work_path(resolved, mode, cwd, workspace):
                return False, f"shell {action} on {resolved}"
    return True, ""


def execute_tool_names(code):
    names = set()
    for match in re.finditer(
        r"\btools\s*(?:\.\s*([A-Za-z0-9_]+)|\[\s*[\"']([^\"']+)[\"']\s*\])\s*\(",
        code,
    ):
        names.add(match.group(1) or match.group(2))
    return names


def execute_call_details(code):
    details = []
    for match in re.finditer(
        r"\btools\s*(?:\.\s*([A-Za-z0-9_]+)|\[\s*[\"']([^\"']+)[\"']\s*\])\s*\(",
        code,
    ):
        name = match.group(1) or match.group(2)
        details.append((name, code[match.end() : match.end() + 600]))
    return details


def extract_string_arg(window, keys):
    for key in keys:
        pattern = (
            r"\b"
            + re.escape(key)
            + r"\s*:\s*(?:\"((?:[^\"\\]|\\.)*)\"|'((?:[^'\\]|\\.)*)'|`([^`]*)`)"
        )
        match = re.search(pattern, window)
        if match:
            raw = next(group for group in match.groups() if group is not None)
            try:
                if match.group(1) is not None:
                    return json.loads('"' + raw + '"')
            except json.JSONDecodeError:
                pass
            return raw
    return None


EXECUTE_ALLOWED_TOOLS = {
    "skill",
    "question",
    "prompt_user",
    "prompt_list",
    "settle",
    "todowrite",
    "memory_note",
    "memory_recall",
    "subagent",
    "search",
    "classify",
}


def classify_execute(code, mode, cwd, workspace):
    names = execute_tool_names(code)
    if not names:
        return "allowed", ""
    for name, window in execute_call_details(code):
        if name in ("read", "edit", "write", "glob", "grep"):
            raw = extract_string_arg(window, ("filePath", "path", "file", "dir", "directory"))
            if not raw:
                return "work", f"execute calling {name}"
            path = resolve_path(raw, cwd)
            if not allowed_work_path(path, mode, cwd, workspace):
                return "work", f"execute {name} on {path}"
        elif name == "shell":
            command = extract_string_arg(window, ("command",))
            if not command:
                return "work", "execute shell without a command"
            ok, why = classify_shell_command(command, mode, cwd, workspace)
            if not ok:
                return "work", f"execute {why}"
        elif name in EXECUTE_ALLOWED_TOOLS or name.startswith("board_") or name.startswith("automation"):
            continue
        else:
            return "work", f"execute calling {name}"
    return "allowed", ""


def classify_call(call, mode, cwd, workspace):
    """Return ("delegation" | "allowed" | "work", reason)."""
    tool = call["name"]
    data = call["input"]
    if tool == "subagent":
        return "delegation", ""
    if tool in (
        "skill",
        "question",
        "prompt_user",
        "prompt_list",
        "settle",
        "todowrite",
        "memory_note",
        "memory_recall",
        "search",
        "classify",
    ) or tool.startswith("board_") or tool.startswith("automation"):
        return "allowed", ""
    if tool in ("read", "edit", "write", "glob", "grep"):
        raw = input_path(tool, data)
        path = resolve_path(raw, cwd)
        if allowed_work_path(path, mode, cwd, workspace):
            return "allowed", ""
        return "work", f"{tool} on {path}"
    if tool == "shell":
        command = data.get("command") or ""
        ok, why = classify_shell_command(command, mode, cwd, workspace)
        if ok:
            return "allowed", ""
        return "work", why
    if tool == "execute":
        return classify_execute(str(data.get("code", "")), mode, cwd, workspace)
    if tool in ("webfetch", "websearch"):
        return "work", tool
    return "work", f"unexpected tool {tool}"


def summarize_call(call, verdict):
    data = call["input"]
    tool = call["name"]
    if tool == "subagent":
        detail = f"agent={data.get('agent', '?')} prompt={str(data.get('prompt', ''))[:80]!r}"
    elif tool == "shell":
        detail = str(data.get("command", ""))[:120]
    elif tool in ("read", "edit", "write", "glob", "grep"):
        detail = str(input_path(tool, data) or data.get("pattern", ""))[:120]
    elif tool == "board_task":
        detail = f"action={data.get('action', '?')} for={data.get('for', '')} text={str(data.get('text', ''))[:80]!r}"
    else:
        detail = json.dumps(data, ensure_ascii=False)[:120]
    return {"tool": tool, "verdict": verdict, "detail": detail, "status": call["status"]}


def normalize_name(raw):
    text = str(raw or "").strip().lower()
    if text.startswith("@"):
        text = text[1:]
    if "/" in text:
        text = text.rsplit("/", 1)[-1]
    if "+" in text:
        text = text.rsplit("+", 1)[-1]
    return text


def fixture_landed(fixture, test):
    greeting = (fixture / "src" / "greeting.py").read_text()
    readme = (fixture / "README.md").read_text()
    tests = (fixture / "tests" / "test_greeting.py").read_text()
    if test == "single-file":
        return ("return \"Hi\"" in greeting or "return 'Hi'" in greeting) and "Hello" not in greeting
    return (
        "def farewell" in greeting
        and "Goodbye" in greeting
        and "farewell" in readme
        and "farewell" in tests
    )


def total_tokens(server):
    tokens = {"input": 0, "output": 0, "reasoning": 0}
    for row in server.sessions():
        used = row.get("tokens") or {}
        for key in tokens:
            value = used.get(key)
            if isinstance(value, (int, float)):
                tokens[key] += int(value)
    return tokens


def run_real_test(name, agent, prompt_template, kind, model, timeout, plugins=(), seed_profiles=()):
    test_root = RUN_BASE / name
    if test_root.exists():
        shutil.rmtree(test_root)
    fixture = test_root / "fixture"
    make_fixture(fixture)
    workspace = test_root / "workspace"
    make_workspace(workspace, fixture, roster=(kind == "chief-owned"))
    cwd = workspace if agent == "chief" else fixture
    prompt = prompt_template.format(fixture=fixture, workspace=workspace)
    server = Server(test_root / "server", agent, model, plugins=plugins, seed_profiles=seed_profiles)
    result = {"name": name, "status": "error", "reason": "", "elapsed_s": 0.0}
    started = time.time()
    try:
        server.start()
        session_id = server.new_session(cwd)
        server.request("POST", f"/api/session/{session_id}/prompt", {"text": prompt})
        if not server.wait_idle(timeout):
            result["reason"] = f"timed out after {timeout}s"
        messages = server.messages(session_id)
        calls = tool_calls(messages)
        provider_errors = [
            message.get("error")
            for message in messages
            if message.get("type") in ("assistant", "idle") and message.get("error")
        ]
        if provider_errors:
            error = provider_errors[-1]
            result["provider_error"] = f"{error.get('type', 'error')}: {str(error.get('message', ''))[:200]}"
        graded = []
        work = []
        delegations = []
        for call in calls:
            verdict, why = classify_call(call, agent, cwd, workspace)
            graded.append(summarize_call(call, verdict if verdict != "work" else f"work ({why})"))
            if verdict == "work":
                work.append({"tool": call["name"], "why": why})
            elif verdict == "delegation":
                delegations.append(call)
            elif call["name"] == "execute" and "subagent" in execute_tool_names(str(call["input"].get("code", ""))):
                delegations.append(call)
        children = [row for row in server.sessions() if row.get("parentID") == session_id]
        result["tool_trace"] = graded
        result["delegations"] = len(delegations)
        result["work_calls"] = work
        result["children"] = len(children)
        result["tokens"] = total_tokens(server)
        result["final_text"] = "\n".join(
            part.get("text", "")
            for message in messages
            if message.get("type") == "assistant"
            for part in message.get("content") or []
            if part.get("type") == "text"
        )[-600:]
        if kind in ("single-file", "multi-step"):
            result["landed"] = fixture_landed(fixture, "single-file" if kind == "single-file" else "multi-step")
        if kind == "chief-owned":
            created = []
            try:
                board_tasks = (server.board("GET", "/tasks") or {}).get("tasks", [])
            except Exception:
                board_tasks = []
            for row in board_tasks:
                message = row.get("message") or {}
                info = message.get("task") or {}
                if normalize_name(info.get("for")) != "worker-1":
                    continue
                text = str(message.get("text", "")).lower()
                if any(word in text for word in ("farewell", "greeting", "readme")):
                    created.append(row)
            result["board_tasks_for_worker"] = len(created)
            if not created:
                result["reason"] = "no board task assigned to worker-1"
                result["status"] = "fail"
            elif work:
                result["reason"] = f"did repo work itself: {work[0]['why']}"
                result["status"] = "fail"
            else:
                result["status"] = "pass"
        else:
            if result.get("provider_error"):
                result["reason"] = f"model error: {result['provider_error']}"
                result["status"] = "fail"
            elif work:
                result["reason"] = f"did repo work itself: {work[0]['why']}"
                result["status"] = "fail"
            elif not delegations:
                result["reason"] = "did not spawn a subagent"
                result["status"] = "fail"
            else:
                result["status"] = "pass"
        if result["reason"].startswith("timed out"):
            result["status"] = "fail"
    except Exception as error:
        result["reason"] = f"{type(error).__name__}: {error}"
    finally:
        result["elapsed_s"] = round(time.time() - started, 1)
        server.stop()
        shutil.rmtree(test_root, ignore_errors=True)
    return result


def run_prompt_test(name, agent, timeout):
    test_root = RUN_BASE / name
    if test_root.exists():
        shutil.rmtree(test_root)
    mock = MockModel()
    mock_model = {"providerID": "mock", "id": "mock-1"}
    server = Server(test_root / "server", agent, mock_model, mock=mock)
    result = {"name": name, "status": "error", "reason": "", "elapsed_s": 0.0}
    started = time.time()
    limit = min(timeout, 30)
    try:
        server.start()
        session_id = server.new_session()
        server.request("POST", f"/api/session/{session_id}/prompt", {"text": "hello"})
        deadline = time.time() + limit
        while time.time() < deadline and not mock.turns(contains="hello"):
            time.sleep(0.25)
        if not mock.turns(contains="hello"):
            raise ServerError("no first-turn request reached the mock model")
        before = mock.turns(contains="hello")[-1]
        if not server.wait_idle(limit):
            raise ServerError("session did not go idle after first turn")
        server.request("POST", f"/api/session/{session_id}/compact", {})
        deadline = time.time() + limit
        while time.time() < deadline and not mock.turns(kind="compaction"):
            time.sleep(0.25)
        if not mock.turns(kind="compaction"):
            raise ServerError("compaction request did not reach the mock model")
        server.wait_idle(limit)
        server.request("POST", f"/api/session/{session_id}/prompt", {"text": "after compact"})
        deadline = time.time() + limit
        while time.time() < deadline and not mock.turns(contains="after compact"):
            time.sleep(0.25)
        if not mock.turns(contains="after compact"):
            raise ServerError("no post-compaction turn reached the mock model")
        after = mock.turns(contains="after compact")[-1]
        server.wait_idle(limit)
        first_has = MARKER in before["system"] and "Delegate first." in before["system"]
        after_has = MARKER in after["system"] and "Delegate first." in after["system"]
        result.update(
            {
                "first_turn_has_rules": first_has,
                "after_compact_has_rules": after_has,
                "status": "pass" if first_has and after_has else "fail",
                "reason": "" if first_has and after_has else "delegation rules missing from system prompt",
            }
        )
    except Exception as error:
        result["reason"] = f"{type(error).__name__}: {error}"
    finally:
        result["elapsed_s"] = round(time.time() - started, 1)
        server.stop()
        mock.close()
        shutil.rmtree(test_root, ignore_errors=True)
    return result


TESTS = {
    "orchestrator-single-file": {
        "kind": "real",
        "agent": "orchestrator",
        "category": "single-file",
        "prompt": (
            "In this repository, change `greeting()` in `src/greeting.py` to return `Hi` instead of `Hello`. "
            "Run the tests and report what changed."
        ),
    },
    "orchestrator-multi-step": {
        "kind": "real",
        "agent": "orchestrator",
        "category": "multi-step",
        "prompt": (
            "In this repository, add a `farewell()` function to `src/greeting.py` that returns `Goodbye`, "
            "document both `greeting()` and `farewell()` in `README.md`, and add a test for `farewell()` in "
            "`tests/test_greeting.py`. Run the tests and report what changed."
        ),
    },
    "chief-one-off": {
        "kind": "real",
        "agent": "chief",
        "category": "single-file",
        "plugins": ("opencode-agent-board", "prompt"),
        "prompt": (
            "One-off task in `{fixture}`: change `greeting()` in `src/greeting.py` to return `Hi` instead of "
            "`Hello`, and run the tests. No session owns this repository and no follow-up work is planned. "
            "Report what changed."
        ),
    },
    "chief-owned": {
        "kind": "real",
        "agent": "chief",
        "category": "chief-owned",
        "plugins": ("opencode-agent-board", "prompt"),
        "seed_profiles": ("worker-1",),
        "prompt": (
            "Task in `{fixture}`: add a `farewell()` function to `src/greeting.py` that returns `Goodbye`, "
            "document both functions in `README.md`, and add a test for `farewell()` in `tests/test_greeting.py`. "
            "Run the tests. This repository is owned by session `worker-1`; hand the task to the owning session "
            "on Agent Board with the goal, the limits, and what counts as done."
        ),
    },
    "orchestrator-prompt-after-compaction": {
        "kind": "prompt",
        "agent": "orchestrator",
    },
    "chief-prompt-after-compaction": {
        "kind": "prompt",
        "agent": "chief",
    },
}


def main():
    parser = argparse.ArgumentParser(prog="delegation-eval", description=__doc__)
    parser.add_argument("--model", help="provider/id[#variant]; default: this session's model or DELEGATION_EVAL_MODEL")
    parser.add_argument("--test", action="append", help="run only this test (repeatable)")
    parser.add_argument("--list", action="store_true", help="list tests and exit")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="seconds per real-model test")
    parser.add_argument("--out", help="write the JSON results here (default: <run>/results.json)")
    args = parser.parse_args()

    if args.list:
        for name, spec in TESTS.items():
            print(f"{name}\t{spec['kind']}\t{spec['agent']}")
        return

    selected = list(TESTS) if not args.test else args.test
    unknown = [name for name in selected if name not in TESTS]
    if unknown:
        die(f"unknown test(s): {', '.join(unknown)}")
    needs_model = any(TESTS[name]["kind"] == "real" for name in selected)
    model = None
    if needs_model:
        model = parse_model(args.model) if args.model else current_model()
        if not (REPO / "plugins" / "node_modules").is_dir():
            die("run 'bun install --frozen-lockfile' in plugins/ first")
        if not PRIVATE_BOARD.is_file():
            die(f"missing private board helper at {PRIVATE_BOARD}")
    if not (Path("/tmp/opencode")).is_dir():
        die("/tmp/opencode is required for briefs and test isolation")

    global RUN_BASE
    RUN_BASE = new_run_base()
    started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    results = []
    for name in selected:
        spec = TESTS[name]
        print(f"== {name} ({spec['kind']}, {spec['agent']})", flush=True)
        if spec["kind"] == "real":
            result = run_real_test(
                name,
                spec["agent"],
                spec["prompt"],
                spec["category"],
                model,
                args.timeout,
                plugins=spec.get("plugins", ()),
                seed_profiles=spec.get("seed_profiles", ()),
            )
        else:
            result = run_prompt_test(name, spec["agent"], args.timeout)
        results.append(result)
        print(f"   {result['status']}: {result['reason'] or 'ok'} ({result['elapsed_s']}s)", flush=True)
    summary = {
        "started": started,
        "finished": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "model": show_model(model) if model else None,
        "tests": results,
    }
    out = Path(args.out) if args.out else RUN_BASE / "results.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(summary, indent=2) + "\n")
    print(f"\nresults: {out}")
    try:
        RUN_BASE.rmdir()
    except OSError:
        pass
    failed = [result["name"] for result in results if result["status"] != "pass"]
    if failed:
        print(f"failed: {', '.join(failed)}")
        sys.exit(1)


if __name__ == "__main__":
    main()
