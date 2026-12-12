import copy
import json
from pathlib import Path
import socket
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import bridge
import client
import install
from completions import Completions


class SessionsTest(unittest.TestCase):
    def setUp(self):
        enabled = patch.object(bridge, 'controls_enabled', return_value=True)
        enabled.start()
        self.addCleanup(enabled.stop)
        self.agents = [{"kind": "terminal", "orcaSessionId": "session-one", "paneKey": "tab:leaf",
                        "title": "A <script>title</script>", "repo": "project", "agent": "codex",
                        "state": "working", "updatedAt": 12, "lastAssistantMessage": "private content"}]
        self.terminals = [{"tabId": "tab", "leafId": "leaf", "handle": "term_old", "agentIdentity": "codex"}]

    def test_same_session_stable_when_handle_changes_and_never_exports_transcript(self):
        old, _ = bridge.make_sessions(self.agents, self.terminals)
        self.terminals[0]["handle"] = "term_new"
        new, _ = bridge.make_sessions(self.agents, list(reversed(self.terminals)))
        self.assertEqual(old[0]["id"], new[0]["id"])
        self.assertEqual(new[0]["_handle"], "term_new")
        public = bridge.payload(new)
        self.assertNotIn("private content", str(public))
        self.assertNotIn("_handle", str(public))

    def test_clear_conversation_changes_id_and_closed_agent_is_not_selectable(self):
        old, _ = bridge.make_sessions(self.agents, self.terminals)
        self.agents[0]["orcaSessionId"] = "new-conversation"
        new, _ = bridge.make_sessions(self.agents, self.terminals)
        self.assertNotEqual(old[0]["id"], new[0]["id"])
        self.assertEqual(bridge.make_sessions(self.agents, [])[0], [])

    @patch.object(bridge, "request")
    @patch.object(bridge, "orca")
    @patch.object(bridge, "collect")
    def test_stale_selection_never_switches(self, collect, orca, request):
        collect.return_value = ([], 0)
        self.assertFalse(bridge.select(123)["ok"])
        orca.assert_not_called()

    @patch.object(bridge.subprocess, "run")
    @patch.object(bridge, "request")
    @patch.object(bridge, "orca")
    @patch.object(bridge, "collect")
    def test_selection_uses_fresh_handle_and_requires_navigation_receipt(self, collect, orca, request, run):
        rows, _ = bridge.make_sessions(self.agents, self.terminals)
        collect.return_value = (rows, 0)
        orca.return_value = {"focus": {"navigated": False}}
        self.assertFalse(bridge.select(rows[0]["id"])["ok"])
        run.assert_not_called()
        self.terminals[0]["handle"] = "term_fresh"
        collect.return_value = bridge.make_sessions(self.agents, self.terminals)
        orca.return_value = {"focus": {"navigated": True}}
        self.assertTrue(bridge.select(rows[0]["id"])["ok"])
        orca.assert_called_with("terminal", "switch", "--terminal", "term_fresh")

    def test_unknown_live_terminal_is_not_misrepresented_as_working(self):
        rows, _ = bridge.make_sessions([], self.terminals)
        self.assertEqual(rows[0]["state"], "unknown")

    @patch.object(bridge.subprocess, "run")
    @patch.object(bridge, "request")
    @patch.object(bridge, "orca", return_value={"focus": {"navigated": True}})
    @patch.object(bridge, "collect")
    def test_recent_cache_selects_immediately_without_collecting(self, collect, orca, request, run):
        rows, _ = bridge.make_sessions(self.agents, self.terminals)
        cache = bridge.SessionCache()
        cache.update(rows)
        self.assertTrue(bridge.select(rows[0]["id"], cache)["ok"])
        collect.assert_not_called()
        orca.assert_called_once_with("terminal", "switch", "--terminal", "term_old")

    @patch.object(bridge.subprocess, "run")
    @patch.object(bridge, "request")
    @patch.object(bridge, "orca", return_value={"focus": {"navigated": True}})
    @patch.object(bridge, "collect")
    def test_expired_cache_resolves_fresh_handle(self, collect, orca, request, run):
        rows, _ = bridge.make_sessions(self.agents, self.terminals)
        cache = bridge.SessionCache()
        cache.update(rows)
        cache.updated = time.monotonic() - bridge.CACHE_MAX_AGE - 1
        self.terminals[0]["handle"] = "term_fresh"
        collect.return_value = bridge.make_sessions(self.agents, self.terminals)
        self.assertTrue(bridge.select(rows[0]["id"], cache)["ok"])
        collect.assert_called_once()
        orca.assert_called_once_with("terminal", "switch", "--terminal", "term_fresh")

    @patch.object(bridge, "request")
    @patch.object(bridge, "orca", side_effect=RuntimeError("stale handle"))
    @patch.object(bridge, "collect")
    def test_rejected_handle_invalidates_cache_without_replaying_switch(self, collect, orca, request):
        rows, _ = bridge.make_sessions(self.agents, self.terminals)
        cache = bridge.SessionCache()
        cache.update(rows)
        self.assertFalse(bridge.select(rows[0]["id"], cache)["ok"])
        self.assertIsNone(cache.read())
        orca.assert_called_once()
        collect.assert_not_called()

    @patch.object(bridge.subprocess, "run")
    @patch.object(bridge, "request")
    @patch.object(bridge, "orca", return_value={"focus": {"navigated": True}})
    @patch.object(bridge, "collect")
    def test_private_socket_client_reuses_cache_and_refuses_arbitrary_commands(self, collect, orca, request, run):
        rows, _ = bridge.make_sessions(self.agents, self.terminals)
        cache = bridge.SessionCache()
        cache.update(rows)
        # A short path also fits the macOS 104-byte Unix socket path limit.
        with tempfile.TemporaryDirectory(dir="/tmp", prefix="pb-orca-") as directory:
            path = str(Path(directory) / "test.sock")
            with bridge.CommandServer(path, cache) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    with patch.object(client, "SOCKET_PATH", path):
                        result = client.call("select", rows[0]["id"])
                    self.assertTrue(result["ok"])
                    with socket.socket(socket.AF_UNIX) as connection:
                        connection.connect(path)
                        connection.sendall(b'{"command":"send","text":"untrusted"}\n')
                        self.assertFalse(json.loads(connection.recv(8192))["ok"])
                    orca.assert_called_once()
                    collect.assert_not_called()
                finally:
                    server.shutdown()
                    thread.join(timeout=2)

    def test_install_merge_preserves_existing_pages_and_is_idempotent(self):
        settings = {"secret": "keep", "pages": [{"id": "home", "widgets": []}],
                    "shortcuts": [{"id": "files", "cmd": "open"}],
                    "phones": [{"id": "phone", "pages": ["home"]}]}
        before = copy.deepcopy(settings)
        merged = install.merge(settings, "/usr/bin/python3", "<p>Widget</p>")
        self.assertEqual(settings, before)
        self.assertEqual(merged["pages"][0], before["pages"][0])
        self.assertEqual(merged["shortcuts"][0], before["shortcuts"][0])
        self.assertEqual(merged["secret"], before["secret"])
        self.assertEqual(merged["phones"][0]["pages"], ["home", "orca-sessions"])
        self.assertEqual(install.merge(merged, "/usr/bin/python3", "<p>Widget</p>"), merged)


class CompletionTest(unittest.TestCase):
    def setUp(self):
        enabled = patch.object(bridge, 'controls_enabled', return_value=True)
        enabled.start()
        self.addCleanup(enabled.stop)
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'completions.json'
        self.tracker = Completions(self.path)
        self.row = {'id':123,'title':'Session','project':'Test','workspace':'main',
                    'agent':'codex','state':'working','updatedAt':1,'_handle':'term_private'}

    def test_initial_historical_done_is_not_new_completion(self):
        self.row['state'] = 'done'
        self.assertFalse(self.tracker.observe([self.row])[0]['reviewPending'])
        self.assertEqual(self.tracker.pending, {})

    def test_active_done_survives_restart_until_explicit_review(self):
        self.tracker.observe([self.row], now=1000)
        self.row['state'] = 'done'
        done = self.tracker.observe([self.row], now=2000)[0]
        self.assertTrue(done['reviewPending'])
        self.assertEqual(done['completedAt'],2000)
        self.assertNotIn('_handle', self.path.read_text())
        restarted = Completions(self.path)
        self.assertEqual(restarted.observe([self.row], now=3000)[0]['reviewId'], done['reviewId'])
        self.assertTrue(restarted.acknowledge(done['reviewId']))
        self.assertFalse(Completions(self.path).observe([self.row], now=4000)[0]['reviewPending'])
        self.assertFalse(restarted.acknowledge(done['reviewId']))

    def test_missing_or_unknown_is_not_completion_and_closed_completion_remains(self):
        self.tracker.observe([self.row], now=1000)
        self.assertEqual(self.tracker.observe([], now=2000), [])
        self.row['state'] = 'unknown'
        self.assertFalse(self.tracker.observe([self.row], now=3000)[0]['reviewPending'])
        self.row['state'] = 'done'
        done = self.tracker.observe([self.row], now=4000)[0]
        closed = self.tracker.observe([], now=5000)[0]
        self.assertTrue(closed['reviewPending'])
        self.assertFalse(closed['canOpen'])
        self.assertNotIn('_handle', closed)
        self.assertTrue(self.tracker.acknowledge(done['reviewId']))
        self.assertEqual(self.tracker.decorate([]), [])

    def test_resumed_task_requires_new_review_token_and_waiting_is_not_done(self):
        self.tracker.observe([self.row])
        self.row['state'] = 'waiting'
        self.assertFalse(self.tracker.observe([self.row])[0]['reviewPending'])
        self.row['state'] = 'done'
        old = self.tracker.observe([self.row])[0]['reviewId']
        self.row['state'] = 'working'
        self.assertFalse(self.tracker.observe([self.row])[0]['reviewPending'])
        self.assertFalse(self.tracker.acknowledge(old))
        self.row['state'] = 'done'
        new = self.tracker.observe([self.row])[0]['reviewId']
        self.assertNotEqual(old,new)
        self.assertFalse(self.tracker.acknowledge(old))
        self.assertTrue(self.tracker.acknowledge(new))

    def test_slow_old_poll_cannot_overwrite_new_completion(self):
        cache = bridge.SessionCache(self.tracker)
        cache.update([dict(self.row)], observed_at=1)
        working = dict(self.row)
        self.row['state'] = 'done'
        cache.update([dict(self.row)], observed_at=3)
        cache.update([working], observed_at=2)
        self.assertEqual(cache.read()[0]['state'],'done')
        self.assertTrue(cache.read()[0]['reviewPending'])

    @patch.object(bridge, 'request')
    def test_review_socket_saves_confirmation_and_rejects_old_token(self, request):
        cache = bridge.SessionCache(self.tracker)
        cache.update([dict(self.row)])
        self.row['state'] = 'done'
        cache.update([dict(self.row)])
        token = cache.read()[0]['reviewId']
        with tempfile.TemporaryDirectory(dir='/tmp',prefix='pb-review-') as directory:
            path = str(Path(directory)/'test.sock')
            with bridge.CommandServer(path,cache) as server:
                thread = threading.Thread(target=server.serve_forever,daemon=True)
                thread.start()
                try:
                    with patch.object(client,'SOCKET_PATH',path):
                        self.assertTrue(client.call('review',token)['ok'])
                        self.assertFalse(client.call('review',token)['ok'])
                    self.assertFalse(cache.snapshot()[0]['reviewPending'])
                    self.assertFalse(Completions(self.path).pending)
                finally:
                    server.shutdown()
                    thread.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
