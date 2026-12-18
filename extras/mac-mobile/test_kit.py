"""Mac-only installer tests. Never register services or talk to real devices."""
import hashlib
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent


@unittest.skipUnless(sys.platform == 'darwin', 'uses macOS plutil')
class InstallTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name) / '새 Mac & 테스트'
        self.kit = self.home / '설치 파일'
        self.base = self.home / 'Library/Application Support/PhoneBox'
        self.agent = self.base / 'app/PhoneBoxAgent'
        self.plist = self.home / 'Library/LaunchAgents/net.oxog.phonebox.agent.plist'
        self.bin = self.home / 'mock'
        self.bin.mkdir(parents=True)
        self.kit.mkdir()
        for path in HERE.glob('*.command'):
            (self.kit / path.name).write_text(path.read_text())
        common = (HERE / 'common.sh').read_text()
        self.assertEqual(common.count('export PATH="'), 1)
        (self.kit / 'common.sh').write_text(common.replace('export PATH="', 'export PATH="$HOME/mock:'))
        for file in ('LICENSE', 'THIRD-PARTY-NOTICES.txt', 'PhoneBox-Rian.apk', 'Mac/default.json'):
            path = self.kit / file
            path.parent.mkdir(exist_ok=True)
            path.write_text('{}')
        for arch in ['arm64', 'x86_64']:
            self.script(self.kit / 'Mac' / arch / 'PhoneBoxAgent', '''
echo "$HOME/Library/Application Support/PhoneBox/app"
echo 'port=8765' > "$3"
''')
        panel = 'main.js style.css i18n.js locale-ko.js'.split()
        (self.kit / 'Mac/panel.sha256').write_text(''.join(
            f'{hashlib.sha256(b"verified").hexdigest()}  {file}\n' for file in panel))
        self.script(self.bin / 'launchctl', '''
echo "$1" >> "$HOME/calls"
case "$1" in
  bootstrap)
    if [[ -f "$HOME/busy" ]]; then rm "$HOME/busy"; exit 5; fi
    if [[ -f "$HOME/denied" ]]; then exit 1; fi
    [[ -f $3 ]] && touch "$HOME/active" ;;
  print) test -f "$HOME/active" ;;
  bootout) rm "$HOME/active" ;;
  *) exit 1 ;;
esac
''')
        for name in ('codesign', 'open'):
            self.script(self.bin / name, 'exit 0')
        self.script(self.bin / 'curl', """
case "${!#}" in
    */status.json) printf '%s' '{"status":{"agentVersion":"1.2.3"}}' > "${!#}" ;;
    *) printf "%s" "${BODY:-verified}" > "${!#}" ;;
esac
""")
        self.script(self.home / 'Library/Android/sdk/platform-tools/adb', '''
echo "$*" >> "$HOME/adb.calls"
case "$*" in
    "-d get-serialno") [[ -z $MULTIPLE ]] && echo testPhone ;;
    "-s testPhone get-state") echo device ;;
    "-s testPhone install -r "*) [[ -z $CONFLICT ]] ;;
esac
''')
        (self.kit / 'SHA256SUMS').write_text(''.join(
            f'{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.relative_to(self.kit)}\n'
            for p in self.kit.rglob('*') if p.is_file()))

    def script(self, path, content):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('#!/bin/bash\n' + content + '\n')
        path.chmod(0o700)

    def invoke(self, step, *args, ok=True, **env):
        script = next(self.kit.glob(f'{step}-*.command'))
        result = subprocess.run(['/bin/bash', script, *args], cwd=self.home,
                                env={'HOME': str(self.home), 'PATH': '/usr/bin:/bin', **env},
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode == 0, ok, result.stdout + result.stderr)

    def test_fresh_and_upgrade(self):
        self.invoke(1, '--check')
        self.assertFalse(self.base.exists())
        self.invoke(1)
        self.assertEqual(plistlib.loads(self.plist.read_bytes())['ProgramArguments'], [str(self.agent)])
        config = self.base / 'config.json'
        self.assertEqual(config.stat().st_mode & 0o777, 0o600)
        config.write_text('{"custom":true}')
        self.invoke(1)
        self.assertEqual(config.read_text(), '{"custom":true}')
        self.assertEqual(next(self.base.glob('Backups/*/config.json')).read_bytes(), config.read_bytes())

    def test_retry_transient_bootstrap_on_upgrade(self):
        self.invoke(1)
        (self.home / 'busy').touch()
        self.invoke(1)
        self.assertEqual((self.home / 'calls').read_text().count('bootstrap'), 3)
        self.assertTrue((self.home / 'active').exists())

    def test_no_retry_on_permission_error(self):
        (self.home / 'denied').touch()
        self.invoke(1, ok=False)
        self.assertEqual((self.home / 'calls').read_text().count('bootstrap'), 1)
        self.assertFalse(self.agent.exists())

    def test_invalid_panel_rolls_back(self):
        self.invoke(1)
        self.agent.write_text('original')
        original = self.plist.read_bytes()
        self.invoke(1, BODY='wrong', ok=False)
        self.assertEqual(self.agent.read_text(), 'original')
        self.assertEqual(self.plist.read_bytes(), original)
        self.assertTrue((self.home / 'active').exists())
        self.assertFalse((self.base / '.installing').exists())

    def test_background_update(self):
        self.invoke(1, '--update', '1.2.3', ok=False)
        self.invoke(1)
        (self.base / 'updates').mkdir()
        marker = self.base / 'updates/rian-1.2.3.pending'
        marker.touch()
        for name in ('config.json', 'config.json.bak', 'lan-cert.pfx'):
            (self.base / name).write_text('keep')
        self.invoke(1, '--update', '1.2.3')
        self.assertFalse(marker.exists())
        for name in ('config.json', 'config.json.bak', 'lan-cert.pfx'):
            self.assertEqual((self.base / name).read_text(), 'keep')

    def test_wrong_version_rolls_back(self):
        self.invoke(1)
        self.agent.write_text('original')
        (self.base / 'updates').mkdir()
        marker = self.base / 'updates/rian-2.0.0.pending'
        marker.touch()
        self.invoke(1, '--update', '2.0.0', ok=False)
        self.assertTrue(marker.exists())
        self.assertEqual(self.agent.read_text(), 'original')
        self.assertTrue((self.home / 'active').exists())

    def test_corrupt_payload(self):
        (self.kit / 'Mac/default.json').write_text('changed')
        self.invoke(1, ok=False)
        self.assertFalse(self.base.exists())

    def test_android(self):
        self.invoke(2, MULTIPLE='yes', ok=False)
        log = self.home / 'adb.calls'
        self.assertNotIn('install', log.read_text())
        self.invoke(2, CONFLICT='yes', ok=False)
        self.assertNotIn('am start', log.read_text())
        self.invoke(2)
        self.assertIn('am start', log.read_text())
        self.assertNotIn('uninstall', log.read_text())


if __name__ == '__main__':
    unittest.main()
