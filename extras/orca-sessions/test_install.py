import copy
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import bridge
import configuration
import install


class InstallationTests(unittest.TestCase):
    def setUp(self):
        self.settings = {'secret': 'private-test-value', 'pages': [{'id': 'home', 'widgets': []}],
                         'shortcuts': [], 'phones': [{'id': 'phone', 'pages': ['home'], 'key': 'keep'}]}

    def test_disabled_or_removed_widget_stops_control(self):
        enabled = install.merge(self.settings, '/python', '<p>Widget</p>')
        with patch.object(bridge, 'request', return_value=(enabled, {})):
            self.assertTrue(bridge.controls_enabled())
            enabled['pages'][-1]['enabled'] = False
            self.assertFalse(bridge.controls_enabled())
            enabled['pages'][-1]['enabled'] = True
            enabled['pages'][-1]['widgets'][0]['options']['orcaControl'] = False
            self.assertFalse(bridge.controls_enabled())
            enabled['pages'][-1]['widgets'] = []
            self.assertFalse(bridge.controls_enabled())

    def test_disabled_selection_does_not_contact_orca_and_returns_receipt(self):
        with patch.object(bridge, 'controls_enabled', return_value=False), \
                patch.object(bridge, 'orca') as orca, patch.object(bridge, 'request') as request:
            self.assertFalse(bridge.select(1)['ok'])
            orca.assert_not_called()
            self.assertEqual(request.call_args.args[0], '/api/push/orca-session-result?ttl=30')

    def test_hidden_widget_stops_collection_without_losing_completion_history(self):
        cache = bridge.SessionCache()
        cache.update([{'id': 1}])
        with patch.object(bridge, 'controls_enabled', return_value=False), \
                patch.object(bridge, 'collect') as collect, patch.object(bridge, 'request'):
            self.assertTrue(bridge.refresh(cache)['disabled'])
            collect.assert_not_called()
            self.assertIsNone(cache.read())

    def test_merge_keeps_layout_secrets_phone_permissions_and_previous_disabled_page(self):
        merged = install.merge(self.settings, '/python', '<p>Widget</p>')
        install.verify_preserved(self.settings, merged)
        merged['pages'][-1]['enabled'] = False
        updated = install.merge(merged, '/python', '<p>Updated</p>')
        self.assertFalse(updated['pages'][-1]['enabled'])
        self.assertEqual(updated['secret'], 'private-test-value')
        broken = copy.deepcopy(updated)
        broken['phones'][0]['pages'].remove('home')
        with self.assertRaisesRegex(RuntimeError, 'phone page'):
            install.verify_preserved(self.settings, broken)

    def test_check_and_dry_run_write_nothing_and_print_no_settings(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / 'not-created'
            for option in ['--check', '--dry-run']:
                output = io.StringIO()
                with patch('sys.argv', ['install.py', option, '--state-dir', str(state)]), \
                        patch.object(install, 'preflight', return_value=self.settings), \
                        patch.object(install, 'launch') as launch, \
                        patch.object(bridge, 'STATE', bridge.STATE), \
                        patch.object(install.client, 'SOCKET_PATH', install.client.SOCKET_PATH), \
                        patch('sys.stdout', output):
                    install.main()
                launch.assert_not_called()
                self.assertFalse(state.exists())
                self.assertFalse(json.loads(output.getvalue())['changed'])
                self.assertNotIn('private-test-value', output.getvalue())

    def test_recent_titles_require_opt_in_and_survive_reinstall(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(bridge, 'STATE', bridge.STATE), \
                patch.object(bridge, 'CONFIG', bridge.CONFIG), patch.object(bridge, 'BASE', bridge.BASE), \
                patch.object(bridge, 'ORCA', bridge.ORCA), patch.object(install.client, 'SOCKET_PATH', install.client.SOCKET_PATH):
            path = Path(directory) / 'adapter.json'
            for previous, args, enabled in [(None, [], False), (False, ['--recent-titles'], True),
                                            (True, [], True), (True, ['--no-recent-titles'], False),
                                            ('yes', [], False)]:
                if previous is not None:
                    path.write_text(json.dumps({'recentTaskTitles': previous}))
                with patch('sys.argv', ['install.py', '--check', '--state-dir', directory, *args]), \
                        patch.object(install, 'preflight', return_value=self.settings) as check, \
                        patch('sys.stdout', io.StringIO()):
                    install.main()
                self.assertIs(check.call_args.args[0]['recentTaskTitles'], enabled)

    def test_private_backups_and_adapter_files_are_never_world_readable(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'adapter.json'
            path.write_text('old')
            path.chmod(0o644)
            install.private_write(path, b'new')
            self.assertEqual(path.read_bytes(), b'new')
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_configuration_refuses_remote_hosts_via_port_and_relative_executables(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(configuration, 'state_dir', return_value=Path(directory)):
            path = Path(directory) / 'adapter.json'
            for config in [{'port': True}, {'port': 0}, {'port': 'http://remote'}, {'orcaCli': 'relative'}]:
                path.write_text(json.dumps(config))
                with self.assertRaises(ValueError):
                    configuration.load()


class NativeClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(dir='/tmp', prefix='pb-native-')
        cls.binary = Path(cls.directory.name) / 'client'
        subprocess.run(['cc', '-O2', '-Wall', '-Wextra', '-Werror', str(install.HERE / 'client.c'),
                        '-o', str(cls.binary)], check=True, capture_output=True)

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def test_arbitrary_commands_malformed_and_out_of_range_ids_are_rejected(self):
        for args in [[], ['send', 'text'], ['select', '0'], ['select', '-1'], ['select', '4294967296'],
                     ['select', '1;echo'], ['review', 'nan'], ['open-completed', '0'], ['refresh', '1'],
                     ['--socket', 'relative', 'refresh'], ['--socket', '/' + 'x' * 104, 'refresh']]:
            result = subprocess.run([str(self.binary), *args], capture_output=True)
            self.assertEqual(result.returncode, 2, args)

    def test_native_client_uses_installed_socket_path_and_numeric_protocol(self):
        import socket
        import threading
        path = str(Path(self.directory.name) / 'test.sock')
        received = []
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(path)
            server.listen(2)
            def reply():
                for _ in range(2):
                    connection, _ = server.accept()
                    with connection:
                        received.append(json.loads(connection.recv(256)))
                        connection.sendall(b'{"ok": true}\n')
            thread = threading.Thread(target=reply, daemon=True)
            thread.start()
            for command in ['select', 'open-completed']:
                result = subprocess.run([str(self.binary), '--socket', path, command, '4294967295'],
                                        capture_output=True, timeout=3)
                self.assertEqual(result.returncode, 0)
            thread.join(timeout=3)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(received, [{'command': c, 'id': 4294967295} for c in ['select', 'open-completed']])


if __name__ == '__main__':
    unittest.main()
