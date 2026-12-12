import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import bridge
from activity import Activity, WINDOW_MS
from completions import Completions


class ActivityTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'private' / 'activity.json'
        self.now = 1800000000000
        self.activity = Activity(self.path, lambda: self.now)

    def row(self, number=1, state='done', **extra):
        return {'id': number, 'title': 'Private title', 'project': 'Example', 'workspace': 'main',
                'agent': 'codex', 'state': state, 'updatedAt': 0, '_handle': 'term_private', **extra}

    def test_previous_is_different_and_back_toggles_after_restart(self):
        self.activity.opened(1)
        self.assertIsNone(self.activity.navigation()['previousId'])
        self.activity.opened(2)
        self.activity.opened(2)
        self.assertEqual(self.activity.navigation()['previousId'], 1)
        restarted = Activity(self.path, lambda: self.now)
        restarted.opened(restarted.navigation()['previousId'])
        self.assertEqual(restarted.navigation()['currentId'], 1)
        self.assertEqual(restarted.navigation()['previousId'], 2)
        restarted.opened(restarted.navigation()['previousId'])
        self.assertEqual(restarted.navigation()['currentId'], 2)
        self.assertEqual(restarted.navigation()['previousId'], 1)

    def test_opening_old_done_keeps_it_recent_until_exact_four_hour_boundary(self):
        row = self.row()
        self.assertFalse(self.activity.decorate([row])[0]['recentlyUsed'])
        self.activity.opened(1)
        self.now += WINDOW_MS - 1
        restarted = Activity(self.path, lambda: self.now)
        self.assertTrue(restarted.decorate([row])[0]['recentlyUsed'])
        self.now += 1
        self.assertFalse(restarted.decorate([row])[0]['recentlyUsed'])
        restarted.observe([row])
        self.assertEqual(restarted.used, {})

    def test_actual_work_extends_window_and_review_does_not_remove_it(self):
        completions = Completions(self.path.with_name('completions.json'))
        cache = bridge.SessionCache(completions, self.activity)
        cache.update([self.row(state='working')])
        self.now += 60000
        cache.update([self.row(state='working')])
        self.now += 1000
        cache.update([self.row()])
        token = cache.snapshot()[0]['reviewId']
        self.assertTrue(completions.acknowledge(token))
        self.assertFalse(cache.snapshot()[0]['reviewPending'])
        self.assertTrue(cache.snapshot()[0]['recentlyUsed'])
        self.now += WINDOW_MS
        self.assertFalse(cache.snapshot()[0]['recentlyUsed'])

    def test_recent_reported_completion_seeds_work_but_old_unknown_and_future_do_not(self):
        rows = [self.row(1, updatedAt=self.now - 1000),
                self.row(2, updatedAt=self.now - WINDOW_MS),
                self.row(3, state='unknown', updatedAt=self.now),
                self.row(4, updatedAt=self.now + 1000)]
        self.activity.observe(rows)
        self.assertEqual([r['id'] for r in self.activity.decorate(rows) if r['recentlyUsed']], [1])
        # Repeated collection must not renew a completed session's activity.
        self.now += WINDOW_MS
        self.activity.observe(rows[:1])
        self.assertFalse(self.activity.decorate(rows[:1])[0]['recentlyUsed'])

    def test_state_is_private_and_contains_only_ids_and_timestamps(self):
        self.activity.observe([self.row(state='working')])
        self.activity.opened(1)
        stored = json.loads(self.path.read_text())
        self.assertEqual(set(stored), {'schema','currentId','previousId','revision','used'})
        self.assertNotIn('Private title', self.path.read_text())
        self.assertNotIn('term_private', self.path.read_text())
        self.assertEqual(os.stat(self.path).st_mode & 0o777, 0o600)
        self.assertEqual(os.stat(self.path.parent).st_mode & 0o777, 0o700)

    def test_work_writes_are_throttled_and_successful_opens_flush_immediately(self):
        with patch.object(self.activity, '_save', wraps=self.activity._save) as save:
            self.activity.observe([self.row(state='working')])
            for _ in range(59):
                self.now += 1000
                self.activity.observe([self.row(state='working')])
            self.assertEqual(save.call_count, 1)
            self.now += 1000
            self.activity.observe([self.row(state='working')])
            self.assertEqual(save.call_count, 2)
            self.activity.opened(2)
            self.assertEqual(save.call_count, 3)

    def test_disk_failure_keeps_navigation_in_ram_and_retries_without_focus_replay(self):
        self.activity.opened(1)
        with patch.object(self.activity, '_save', side_effect=OSError('Disk full')):
            receipt = self.activity.opened(2)
        self.assertFalse(receipt['historySaved'])
        self.assertEqual(receipt['navigation']['previousId'], 1)
        self.now += 60000
        self.activity.observe([])
        self.assertEqual(Activity(self.path).navigation()['currentId'], 2)

    def test_closed_previous_is_not_replaced_with_an_unrelated_session(self):
        self.activity.opened(1)
        self.activity.opened(2)
        self.assertEqual(self.activity.decorate([self.row(2)])[0]['id'], 2)
        self.assertEqual(self.activity.navigation()['previousId'], 1)

    @patch.object(bridge, 'controls_enabled', return_value=True)
    @patch.object(bridge.subprocess, 'run')
    @patch.object(bridge, 'request')
    @patch.object(bridge, 'orca')
    def test_only_confirmed_navigation_updates_persisted_history_and_public_payload(self, orca, request, run, enabled):
        cache = bridge.SessionCache(activity=self.activity)
        cache.update([self.row(1), self.row(2)])
        orca.return_value = {'focus': {'navigated': True}}
        self.assertTrue(bridge.select(1, cache)['ok'])
        orca.return_value = {'focus': {'navigated': False}}
        self.assertFalse(bridge.select(2, cache)['ok'])
        self.assertEqual(self.activity.navigation()['currentId'], 1)
        self.assertIsNone(self.activity.navigation()['previousId'])
        cache.update([self.row(1), self.row(2)])
        orca.return_value = {'focus': {'navigated': True}}
        receipt = bridge.select(2, cache)
        self.assertEqual(receipt['navigation']['previousId'], 1)
        self.assertTrue(receipt['activity']['recentlyUsed'])
        public = cache.payload()
        self.assertEqual(public['navigation'], receipt['navigation'])
        self.assertNotIn('_handle', str(public))
        self.assertEqual(len(public['sessions']), 2)

    @patch.object(bridge, 'controls_enabled', return_value=True)
    @patch.object(bridge, 'request')
    @patch.object(bridge, 'orca', return_value={'focus': {'navigated': True}})
    @patch.object(bridge, '_activator')
    def test_failed_activation_does_not_change_history(self, activator, orca, request, enabled):
        cache = bridge.SessionCache(activity=self.activity)
        cache.update([self.row()])
        activator.phonebox_activate_orca.return_value = False
        self.assertFalse(bridge.select(1, cache)['ok'])
        self.assertIsNone(self.activity.navigation()['currentId'])

    def test_corrupt_existing_state_is_not_silently_reset(self):
        self.path.parent.mkdir()
        self.path.write_text('{bad json')
        with self.assertRaises(ValueError):
            Activity(self.path)


if __name__ == '__main__':
    unittest.main()
