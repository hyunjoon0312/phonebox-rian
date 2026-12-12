import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

import bridge
import client
from completions import Completions


class OpenCompletedTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(dir='/tmp', prefix='pb-complete-')
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'completions.json'
        self.tracker = Completions(self.path)
        self.cache = bridge.SessionCache(self.tracker)
        self.row = {'id':123, 'title':'Session', 'project':'Test', 'workspace':'main',
                    'agent':'codex', 'state':'working', 'updatedAt':1, '_handle':'term_ab12'}
        self.cache.update([dict(self.row)])
        self.row['state'] = 'done'
        self.cache.update([dict(self.row)])
        self.token = self.cache.read()[0]['reviewId']
        for name, value in [('controls_enabled', True), ('request', (None, {})),
                            ('orca', {'focus': {'navigated': True}})]:
            mock = patch.object(bridge, name, return_value=value)
            setattr(self, name, mock.start())
            self.addCleanup(mock.stop)
        run = patch.object(bridge.subprocess, 'run')
        run.start()
        self.addCleanup(run.stop)

    def test_successful_focus_acknowledges_exact_completion_and_publishes_one_final_receipt(self):
        result = bridge.open_completed(self.token, self.cache)
        self.assertTrue(result['ok'])
        self.assertTrue(result['reviewed'])
        self.assertEqual(result['reviewId'], self.token)
        self.assertFalse(self.cache.snapshot()[0]['reviewPending'])
        self.assertFalse(Completions(self.path).pending)
        receipts = [c for c in self.request.call_args_list if c.args[0].startswith('/api/push/orca-session-result')]
        self.assertEqual(len(receipts), 1)
        self.assertTrue(receipts[0].args[1]['reviewed'])
        self.orca.assert_called_once_with('terminal', 'switch', '--terminal', 'term_ab12')

    def test_failed_navigation_keeps_completion_and_does_not_replay_focus(self):
        self.orca.return_value = {'focus': {'navigated': False}}
        result = bridge.open_completed(self.token, self.cache)
        self.assertFalse(result['ok'])
        self.assertFalse(result['reviewed'])
        self.assertIn('123', Completions(self.path).pending)
        self.orca.assert_called_once()

    def test_failed_activation_keeps_completion(self):
        with patch.object(bridge, '_activator') as activator:
            activator.phonebox_activate_orca.return_value = 0
            self.assertFalse(bridge.open_completed(self.token, self.cache)['ok'])
        self.assertIn('123', self.tracker.pending)

    def test_old_completion_token_cannot_open_or_acknowledge_new_completion(self):
        self.row['state'] = 'working'
        self.cache.update([dict(self.row)])
        self.row['state'] = 'done'
        self.cache.update([dict(self.row)])
        new_token = self.cache.read()[0]['reviewId']
        self.assertNotEqual(new_token, self.token)
        self.assertFalse(bridge.open_completed(self.token, self.cache)['ok'])
        self.assertEqual(self.tracker.pending['123']['reviewId'], new_token)
        self.orca.assert_not_called()

    def test_closed_completion_cannot_be_silently_acknowledged_without_navigation(self):
        self.cache.update([])
        result = bridge.open_completed(self.token, self.cache)
        self.assertFalse(result['ok'])
        self.assertTrue(result['closed'])
        self.assertFalse(result['reviewed'])
        self.assertTrue(self.cache.snapshot()[0]['reviewPending'])
        self.orca.assert_not_called()

    def test_task_resuming_and_completing_during_focus_keeps_new_completion(self):
        def changed(*args):
            self.row['state'] = 'working'
            self.cache.update([dict(self.row)])
            self.row['state'] = 'done'
            self.cache.update([dict(self.row)])
            return {'focus': {'navigated': True}}
        self.orca.side_effect = changed
        result = bridge.open_completed(self.token, self.cache)
        self.assertTrue(result['ok'])
        self.assertFalse(result['reviewed'])
        self.assertNotEqual(self.tracker.pending['123']['reviewId'], self.token)

    def test_confirmation_write_failure_retains_pending_completion_for_retry(self):
        with patch.object(self.tracker, '_save', side_effect=OSError('Disk unavailable')):
            result = bridge.open_completed(self.token, self.cache)
        self.assertFalse(result['ok'])
        self.assertIn('123', self.tracker.pending)
        self.assertIn('123', Completions(self.path).pending)

    def test_disabled_controls_do_not_focus_or_acknowledge(self):
        self.controls_enabled.return_value = False
        self.assertFalse(bridge.open_completed(self.token, self.cache)['ok'])
        self.assertIn('123', self.tracker.pending)
        self.orca.assert_not_called()

    def test_review_save_failure_publishes_a_retryable_result_and_retains_completion(self):
        path = str(Path(self.directory.name) / 'bridge.sock')
        with bridge.CommandServer(path, self.cache) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.object(client, 'SOCKET_PATH', path), \
                        patch.object(self.tracker, '_save', side_effect=OSError('Disk unavailable')):
                    result = client.call('review', self.token)
                self.assertFalse(result['ok'])
                self.assertIn('저장하지 못했습니다', result['message'])
                self.assertIn('123', self.tracker.pending)
                self.assertEqual(self.request.call_args.args[0], '/api/push/orca-review-result?ttl=30')
                self.orca.assert_not_called()
            finally:
                server.shutdown()
                thread.join(timeout=2)

    def test_private_socket_combined_command_and_duplicate_request(self):
        path = str(Path(self.directory.name) / 'bridge.sock')
        with bridge.CommandServer(path, self.cache) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.object(client, 'SOCKET_PATH', path):
                    self.assertTrue(client.call('open-completed', self.token)['reviewed'])
                    self.assertFalse(client.call('open-completed', self.token)['ok'])
                    with self.assertRaises(ValueError):
                        client.call('open-completed', True)
                self.orca.assert_called_once()
            finally:
                server.shutdown()
                thread.join(timeout=2)


if __name__ == '__main__':
    unittest.main()
