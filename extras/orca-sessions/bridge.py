#!/usr/bin/env python3
"""PhoneBox push adapter for Orca. No terminal input or conversation content."""
from __future__ import annotations

import argparse
import concurrent.futures
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import socketserver
import subprocess
import sys
import threading
import time
import urllib.request

from client import SOCKET_PATH
from completions import Completions
from activity import Activity
from runtime import Runtime
from configuration import load, state_dir

CONFIG = load()
BASE = f"http://127.0.0.1:{CONFIG['port']}"
ORCA = CONFIG['orcaCli']
STATE = state_dir()
ACTIVE = {"working", "waiting", "blocked"}
_last_error = None
CACHE_MAX_AGE = 8
_runtime = None
_activator = None


class SessionCache:
    """A recent immutable snapshot; selection never waits for an in-flight poll."""
    def __init__(self, completions=None, activity=None):
        self.lock = threading.Lock()
        self.selection_lock = threading.RLock()
        self.rows = None
        self.updated = 0
        self.sample_started = 0
        self.completions = completions
        self.activity = activity

    def update(self, rows, observed_at=None):
        observed_at = time.monotonic() if observed_at is None else observed_at
        with self.lock:
            if observed_at < self.sample_started:
                return
            self.rows = rows
            self.updated = time.monotonic()
            self.sample_started = observed_at
            if self.completions:
                self.completions.observe(rows)
            if self.activity:
                self.activity.observe(self.completions.decorate(rows) if self.completions else rows)

    def _decorate(self, rows):
        rows = self.completions.decorate(rows) if self.completions else rows
        return self.activity.decorate(rows) if self.activity else rows

    def read(self):
        with self.lock:
            if self.rows is None or time.monotonic() - self.updated > CACHE_MAX_AGE:
                return None
            return self._decorate(self.rows)

    def snapshot(self):
        with self.lock:
            rows = self.rows or []
            return self._decorate(rows)

    def payload(self, unsupported=0):
        # Keep navigation and activity from the same successful selection snapshot.
        with self.selection_lock:
            data = payload(self.snapshot(), unsupported)
            if self.activity:
                data['navigation'] = self.activity.navigation()
            return data

    def invalidate(self):
        with self.lock:
            self.rows = None


def request(path, data=None, method=None, headers=None):
    body = None if data is None else json.dumps(data, ensure_ascii=False).encode()
    req = urllib.request.Request(BASE + path, data=body, method=method,
                                 headers={"Content-Type": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=8) as response:
        raw = response.read()
        return (json.loads(raw) if raw else None), dict(response.headers)


def orca(*args):
    if _runtime is not None:
        if args == ("agent", "list"):
            return _runtime.call("agents")
        if args == ("terminal", "list"):
            return _runtime.call("terminals")
        if len(args) == 4 and args[:3] == ("terminal", "switch", "--terminal"):
            return _runtime.call("focus", args[3])
        raise ValueError("Unsupported Orca command")
    # Do not inherit the terminal/host selection of the installer or another app.
    env = {"HOME": str(Path.home()), "USER": Path.home().name,
           "PATH": "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"}
    result = subprocess.run([ORCA, *args, "--environment", "local", "--json"],
                            capture_output=True, text=True, timeout=12, env=env)
    if result.returncode:
        raise RuntimeError("Orca CLI에 연결할 수 없습니다")
    parsed = json.loads(result.stdout)
    if not parsed.get("ok", True):
        raise RuntimeError("Orca가 요청을 처리하지 못했습니다")
    return parsed.get("result", parsed)


def session_id(identity):
    return int.from_bytes(hashlib.sha256(identity.encode()).digest()[:4], "big") or 1


def text(value, fallback="", limit=160):
    return (str(value or fallback).replace("\x00", ""))[:limit]


def make_sessions(agents, terminals):
    """Exact pane join only. Never infer a target from a title or a row number."""
    by_pane = {f"{t.get('tabId')}:{t.get('leafId')}": t for t in terminals}
    rows, seen, unsupported = [], set(), 0
    for a in sorted(agents, key=lambda a: a.get("updatedAt") or 0, reverse=True):
        if a.get("kind") != "terminal":
            unsupported += 1
            continue
        pane = a.get("paneKey")
        t = by_pane.get(pane)
        if not t or not t.get("handle") or pane in seen:
            continue  # Sleeping/historical agents have no live terminal to focus.
        seen.add(pane)
        identity = f"{a.get('orcaSessionId') or 'pane'}:{pane}"
        state = a.get("state") if a.get("state") in ACTIVE | {"done"} else "unknown"
        rows.append({"id": session_id(identity), "title": text(a.get("title"), t.get("title") or "이름 없는 세션"),
                     "project": text(a.get("repo"), "Orca", 70),
                     "workspace": text(a.get("workspace"), "", 70),
                     "agent": text(a.get("agent"), t.get("agentIdentity") or "AI", 30),
                     "state": state, "updatedAt": a.get("updatedAt") or 0,
                     "_handle": t["handle"]})
    # Live agent terminals that have not reported (or whose legacy pane ids differ)
    # remain selectable, explicitly with unknown state rather than guessed activity.
    for pane, t in by_pane.items():
        if pane in seen or not t.get("agentIdentity") or not t.get("handle"):
            continue
        path = str(t.get("worktreeId") or "").split("::", 1)[-1]
        rows.append({"id": session_id("unreported:" + pane), "title": text(t.get("title"), "Orca 세션"),
                     "project": text(Path(path).name, "Orca", 70), "workspace": "",
                     "agent": text(t.get("agentIdentity"), "AI", 30), "state": "unknown",
                     "updatedAt": 0, "_handle": t["handle"]})
    ids = [r["id"] for r in rows]
    if len(set(ids)) != len(ids):
        raise RuntimeError("세션 식별자가 충돌했습니다. 목록을 다시 불러오세요")
    rank = {"blocked": 0, "waiting": 0, "working": 1, "done": 2, "unknown": 3}
    rows.sort(key=lambda r: (rank[r["state"]], r["project"], r["title"], r["id"]))
    return rows, unsupported


def collect():
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        af = pool.submit(orca, "agent", "list")
        tf = pool.submit(orca, "terminal", "list")
        a, t = af.result(), tf.result()
    if a.get("truncated") or t.get("truncated"):
        raise RuntimeError("Orca 목록이 일부만 반환되어 새로고침이 필요합니다")
    return make_sessions(a.get("agents", []), t.get("terminals", []))


def payload(rows, unsupported=0, error=None):
    return {"schema": 1, "updatedAt": int(time.time() * 1000), "ok": error is None,
            "error": error, "unsupportedChats": unsupported,
            "sessions": [{k: v for k, v in r.items() if not k.startswith("_")} for r in rows]}


def publish(data):
    request("/api/push/orca-sessions?ttl=45", data, "POST")


def controls_enabled():
    """Removing or hiding the installed page/widget also stops its adapter controls."""
    settings, _ = request('/api/settings')
    return any(page.get('enabled', True) and any(
        widget.get('id') == 'orca-session-list' and widget.get('type') == 'html'
        and widget.get('options', {}).get('orcaControl') is True
        for widget in page.get('widgets', []))
        for page in settings.get('pages', []) if page.get('id') == 'orca-sessions')


def refresh(cache=None):
    global _last_error
    try:
        if not controls_enabled():
            if cache is not None:
                cache.invalidate()
            data = payload([])
            data['disabled'] = True
            publish(data)
            return data
        observed_at = time.monotonic()
        rows, unsupported = collect()
        if cache is not None:
            cache.update(rows, observed_at)
            rows = cache.snapshot()
        data = cache.payload(unsupported) if cache is not None else payload(rows, unsupported)
        _last_error = None
    except Exception as error:
        if cache is not None:
            cache.invalidate()
        diagnostic = f"{type(error).__name__}: {error}"
        if diagnostic != _last_error:
            print("Orca collection failed: " + diagnostic, file=sys.stderr, flush=True)
            _last_error = diagnostic
        data = payload([], error="Orca에 연결할 수 없습니다. Mac에서 Orca를 열어주세요.")
    publish(data)
    return data


def select(number, cache=None, publish_result=True):
    started = time.monotonic()
    receipt = {"id": number, "at": int(time.time() * 1000), "ok": False}
    try:
        if not controls_enabled():
            raise PermissionError('Orca controls are disabled')
        rows = cache.read() if cache is not None else None
        if rows is None:
            observed_at = time.monotonic()
            rows, _ = collect()
            if cache is not None:
                cache.update(rows, observed_at)
                rows = cache.read() or []
        row = next((r for r in rows if r["id"] == number), None)
        if row is None or not row.get("_handle"):
            receipt["message"] = "종료되거나 바뀐 세션입니다. 새로고침해 주세요."
        else:
            switch_started = time.monotonic()
            switched = orca("terminal", "switch", "--terminal", row["_handle"])
            receipt["switchMs"] = round((time.monotonic()-switch_started)*1000)
            if switched.get("focus", switched).get("navigated") is True:
                activate_started = time.monotonic()
                if _activator is not None:
                    if not _activator.phonebox_activate_orca():
                        raise RuntimeError("Orca activation refused")
                    deadline = time.monotonic()+0.4
                    while not _activator.phonebox_orca_is_frontmost():
                        if time.monotonic() >= deadline:
                            raise RuntimeError("Orca did not become frontmost")
                        time.sleep(.002)
                else:
                    subprocess.run(["/usr/bin/open", "-a", "Orca"], capture_output=True, timeout=5, check=True)
                receipt["activateMs"] = round((time.monotonic()-activate_started)*1000)
                receipt.update(ok=True, message="Mac에서 열었습니다", title=row["title"])
                if cache is not None and cache.activity:
                    receipt.update(cache.activity.opened(number))
                    if not receipt['historySaved']:
                        receipt['message'] += ' · 최근 세션 기록은 저장 재시도 중입니다'
            else:
                if cache is not None:
                    cache.invalidate()
                receipt["message"] = "Orca가 화면 이동을 확인하지 못했습니다. 다시 눌러주세요."
    except PermissionError:
        receipt['message'] = 'PhoneBox 설정에서 Orca 제어가 꺼져 있습니다.'
    except Exception:
        if cache is not None:
            cache.invalidate()
        receipt["message"] = "Mac의 Orca에 연결할 수 없습니다. 다시 눌러주세요."
    receipt["elapsedMs"] = round((time.monotonic() - started) * 1000)
    if publish_result:
        request("/api/push/orca-session-result?ttl=30", receipt, "POST")
    return receipt


def open_completed(token, cache):
    """Acknowledge only the completion the user saw, after a successful focus."""
    started = time.monotonic()
    receipt = {'reviewId': token, 'at': int(time.time()*1000), 'ok': False, 'reviewed': False}
    try:
        if not controls_enabled():
            raise PermissionError('Orca controls are disabled')
        rows = cache.read()
        if rows is None:
            observed_at = time.monotonic()
            rows, _ = collect()
            cache.update(rows, observed_at)
            rows = cache.read() or []
        row = next((r for r in rows if r.get('reviewPending') and r.get('reviewId') == token), None)
        if row is None:
            receipt['message'] = '이미 확인했거나 다시 시작한 작업입니다.'
        else:
            receipt.update(id=row['id'], title=row['title'])
            closed = row.get('canOpen') is False
            if closed:
                receipt.update(closed=True, message='창이 닫혀 있어 세션을 열 수 없습니다. 완료 표시는 유지합니다.')
            else:
                receipt.update(select(row['id'], cache, publish_result=False))
            if receipt['ok']:
                reviewed = bool(cache.completions and cache.completions.acknowledge(token))
                receipt.update(reviewed=reviewed, closed=False)
                receipt['message'] = 'Mac에서 열고 완료를 확인했습니다.' if reviewed else \
                    '작업 상태가 바뀌었습니다. 새 완료를 확인 처리하지 않았습니다.'
                # Polling can republish a locally saved confirmation if this push fails.
                try:
                    publish(cache.payload())
                except OSError:
                    pass
    except PermissionError:
        receipt['message'] = 'PhoneBox 설정에서 Orca 제어가 꺼져 있습니다.'
    except Exception:
        receipt.update(ok=False, message='완료 확인을 저장하지 못했습니다. 다시 눌러주세요.')
    receipt['elapsedMs'] = round((time.monotonic() - started)*1000)
    request('/api/push/orca-session-result?ttl=30', receipt, 'POST')
    return receipt


class CommandServer(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True

    def __init__(self, path, cache):
        self.cache = cache
        super().__init__(path, CommandHandler)


class CommandHandler(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(3)
        try:
            line = self.rfile.readline(256)
            if not line.endswith(b"\n"):
                raise ValueError("Invalid request")
            message = json.loads(line)
            command = message.get("command")
            if command in {"select", "open-completed"}:
                number = message.get("id")
                if type(number) is not int or not 1 <= number <= 4294967295:
                    raise ValueError("Invalid session number")
                # Serialize selections across devices without blocking background collection.
                with self.server.cache.selection_lock:
                    result = (open_completed(number, self.server.cache) if command == 'open-completed'
                              else select(number, self.server.cache))
            elif command == "refresh":
                data = refresh(self.server.cache)
                result = {"ok": data["ok"]}
            elif command == "review":
                if not controls_enabled():
                    raise ValueError('Orca controls are disabled')
                token = message.get("id")
                if type(token) is not int or not 1 <= token <= 4294967295:
                    raise ValueError("Invalid completion number")
                tracker = self.server.cache.completions
                error = None
                try:
                    ok = bool(tracker and tracker.acknowledge(token))
                except OSError:
                    ok = False
                    error = '완료 확인을 저장하지 못했습니다. 완료 표시는 유지합니다.'
                try:
                    publish(self.server.cache.payload())
                except OSError:
                    pass
                result = {"ok":ok,"id":token,"at":int(time.time()*1000)}
                if error:
                    result['message'] = error
                request("/api/push/orca-review-result?ttl=30", result, "POST")
            else:
                raise ValueError("Invalid command")
        except (ValueError, OSError, AttributeError):
            result = {"ok": False, "message": "연결 요청을 처리할 수 없습니다"}
        try:
            self.wfile.write(json.dumps(result, ensure_ascii=False).encode() + b"\n")
        except OSError:
            pass  # A disconnected client must not stop the adapter or replay a tap.


def daemon():
    global _runtime, _activator
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (STATE / "daemon.lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        cache = SessionCache(Completions(STATE / "completions.json"), Activity(STATE / "activity.json"))
        _runtime = Runtime(CONFIG)
        _activator = ctypes.CDLL(str(STATE / "libactivate.dylib"))
        _activator.phonebox_activate_orca.restype = ctypes.c_int
        _activator.phonebox_orca_is_frontmost.restype = ctypes.c_int
        _activator.phonebox_orca_is_frontmost()  # Warm AppKit without activating anything.
        socket_path = Path(SOCKET_PATH)
        if socket_path.is_socket():
            socket_path.unlink()
        with CommandServer(str(socket_path), cache) as server:
            os.chmod(socket_path, 0o600)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            failed = False
            try:
                while True:
                    try:
                        refresh(cache)
                        failed = False
                    except Exception:
                        if not failed:
                            print("PhoneBox agent unavailable; retrying automatically", file=sys.stderr, flush=True)
                        failed = True
                    time.sleep(1)
            finally:
                _runtime.close()
                server.shutdown()
                socket_path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["daemon", "refresh", "select", "inspect"])
    parser.add_argument("id", nargs="?", type=int)
    args = parser.parse_args()
    if args.command == "daemon":
        daemon()
        return
    # Keep one-off inspections and refreshes consistent with daemon titles.
    if CONFIG.get("recentTaskTitles") is True:
        global _runtime
        _runtime = Runtime(CONFIG)
    try:
        result = run_command(args, parser)
    finally:
        if _runtime is not None:
            _runtime.close()
            _runtime = None
    print(json.dumps(result, ensure_ascii=False))
    if result.get("ok") is False:
        sys.exit(1)


def run_command(args, parser):
    if args.command == "inspect":
        rows, unsupported = collect()
        return payload(rows, unsupported)
    if args.command == "select":
        if args.id is None or not 1 <= args.id <= 4294967295:
            parser.error("select requires a session number in 1..4294967295")
        return select(args.id)
    return refresh()


if __name__ == "__main__":
    main()
