#!/usr/bin/env python3
"""Install the Mac adapter without replacing PhoneBox's settings or pairings."""
import argparse
import copy
import datetime
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import time
import urllib.error

import bridge
import client
from configuration import DEFAULT_STATE, defaults, runtime_paths

HERE = Path(__file__).resolve().parent
LABEL = 'local.phonebox.orca-sessions'
OWN_SHORTCUTS = {'orca-session-select', 'orca-sessions-refresh', 'orca-session-review', 'orca-session-open-completed'}


def merge(settings, python, html, native=None):
    settings = copy.deepcopy(settings)
    page = next((p for p in settings['pages'] if p['id'] == 'orca-sessions'), None)
    if page is None:
        page = {'id': 'orca-sessions', 'title': 'Orca 세션', 'icon': '🖥️', 'enabled': True,
                'idleSec': 0, 'widgets': []}
        settings['pages'].append(page)
    widget = next((w for w in page.get('widgets', []) if w['id'] == 'orca-session-list'), None)
    if widget is None:
        widget = {'id': 'orca-session-list', 'type': 'html', 'x': 0, 'y': 0, 'w': 12, 'h': 6}
        page.setdefault('widgets', []).append(widget)
    widget.setdefault('options', {}).update(html=html, transparent=True, url='', orcaControl=True)
    for id_, command, label in [('orca-session-select', 'select {value}', 'Orca 세션 열기'),
                                ('orca-session-open-completed', 'open-completed {value}', 'Orca 완료 세션 열고 확인'),
                                ('orca-session-review', 'review {value}', 'Orca 완료 확인'),
                                ('orca-sessions-refresh', 'refresh', 'Orca 목록 새로고침')]:
        shortcut = next((s for s in settings['shortcuts'] if s['id'] == id_), None)
        if shortcut is None:
            shortcut = {'id': id_, 'label': label, 'icon': '🖥️', 'color': '#304968', 'toggle': False}
            settings['shortcuts'].append(shortcut)
        args = f'--socket "{bridge.STATE / "bridge.sock"}" {command}' if native else f'"{HERE / "client.py"}" {command}'
        shortcut.update(cmd=str(native) if native else python, args=args, cwd=str(HERE),
                        value={'min': 1, 'max': 4294967295, 'step': 1} if '{value}' in command else None)
    for phone in settings.get('phones', []):
        if phone.get('pages') and 'orca-sessions' not in phone['pages']:
            phone['pages'].append('orca-sessions')
    return settings


def private_write(path, data):
    temporary = path.with_name(path.name + '.new')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, 'wb') as output:
        output.write(data)
    temporary.replace(path)


def build_native():
    native = bridge.STATE / 'client'
    library = bridge.STATE / 'libactivate.dylib'
    for source, target, flags in [('client.c', native, []),
            ('activate.m', library, ['-dynamiclib', '-fobjc-arc', '-framework', 'AppKit',
                '-framework', 'CoreServices', '-framework', 'ApplicationServices', '-Wno-deprecated-declarations'])]:
        temporary = target.with_name(target.name + '.new')
        subprocess.run(['/usr/bin/clang', '-O2', '-Wall', '-Wextra', *flags,
                        str(HERE / source), '-o', str(temporary)], check=True)
        temporary.chmod(0o700)
        temporary.replace(target)
    if subprocess.run([str(native), 'invalid'], capture_output=True).returncode != 2:
        raise RuntimeError('Native shortcut client validation failed')
    return native


def preflight(config, config_path):
    if sys.platform != 'darwin':
        raise RuntimeError('The Orca adapter currently supports macOS only')
    if sys.version_info < (3, 10):
        raise RuntimeError('Python 3.10 or newer is required')
    if not config_path.is_file():
        raise RuntimeError('PhoneBox config is missing; install and start PhoneBox first')
    node, module = runtime_paths(config)
    for name, path in [('Orca CLI', Path(config['orcaCli'])), ('Orca Node runtime', node),
                       ('Orca runtime client', module)]:
        if not path.is_file():
            raise RuntimeError(f'{name} is missing; install/update Orca or set --orca-app/--orca-cli')
    if not os.access(node, os.X_OK) or not os.access(config['orcaCli'], os.X_OK):
        raise RuntimeError('Orca executables are not executable')
    compiler = subprocess.run(['/usr/bin/xcrun', '--find', 'clang'], capture_output=True, timeout=10)
    if compiler.returncode:
        raise RuntimeError('Install Xcode Command Line Tools first: xcode-select --install')
    if len(os.fsencode(bridge.STATE / 'bridge.sock')) >= 104:
        raise RuntimeError('The socket path is too long; choose a shorter --state-dir')
    settings, headers = bridge.request('/api/settings')
    version = next((v for k, v in headers.items() if k.lower() == 'x-config-version'), None)
    if not version or not isinstance(settings.get('pages'), list) or not isinstance(settings.get('shortcuts'), list):
        raise RuntimeError('Unsupported PhoneBox settings API; update PhoneBox')
    # Catch an unavailable/incompatible installed client before changing any settings.
    from runtime import Runtime
    runtime = Runtime(config)
    try:
        runtime.call('agents')
        runtime.call('terminals')
    finally:
        runtime.close()
    return settings


def verify_preserved(before, after):
    for key in before.keys() - {'pages', 'shortcuts', 'phones'}:
        if before[key] != after.get(key):
            raise RuntimeError(f'Unrelated setting changed: {key}; backup retained')
    for key, owned in [('pages', {'orca-sessions'}), ('shortcuts', OWN_SHORTCUTS)]:
        if [v for v in before[key] if v['id'] not in owned] != [v for v in after[key] if v['id'] not in owned]:
            raise RuntimeError(f'Existing {key} changed; backup retained')
    for old in before.get('phones', []):
        new = next(p for p in after.get('phones', []) if p['id'] == old['id'])
        if {k:v for k,v in old.items() if k != 'pages'} != {k:v for k,v in new.items() if k != 'pages'}:
            raise RuntimeError('An unrelated phone setting changed; backup retained')
        if [p for p in old.get('pages', []) if p != 'orca-sessions'] != [p for p in new.get('pages', []) if p != 'orca-sessions']:
            raise RuntimeError('An unrelated phone page changed; backup retained')


def launch(python):
    plist = Path.home() / 'Library/LaunchAgents' / (LABEL + '.plist')
    plist.parent.mkdir(parents=True, exist_ok=True)
    if plist.exists():
        backup = bridge.STATE / ('service-before-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.plist')
        private_write(backup, plist.read_bytes())
    content = {'Label': LABEL, 'ProgramArguments': [python, str(HERE / 'bridge.py'), 'daemon'],
        'WorkingDirectory': str(HERE), 'RunAtLoad': True, 'KeepAlive': True, 'ThrottleInterval': 10,
        'ProcessType': 'Interactive', 'StandardOutPath': str(bridge.STATE / 'bridge.log'),
        'StandardErrorPath': str(bridge.STATE / 'bridge-error.log'),
        'EnvironmentVariables': {'PATH': '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin',
            'PYTHONUNBUFFERED': '1', 'PHONEBOX_ORCA_STATE': str(bridge.STATE)}}
    service = f'gui/{os.getuid()}/{LABEL}'
    if subprocess.run(['launchctl', 'print', service], capture_output=True).returncode == 0:
        subprocess.run(['launchctl', 'bootout', service], check=True, capture_output=True)
        for attempt in range(30):
            if subprocess.run(['launchctl', 'print', service], capture_output=True).returncode != 0:
                break
            if attempt == 29:
                raise RuntimeError('launchd has not released the previous adapter')
            time.sleep(0.1)
    private_write(plist, plistlib.dumps(content))
    for attempt in range(10):
        loaded = subprocess.run(['launchctl', 'bootstrap', f'gui/{os.getuid()}', str(plist)], capture_output=True)
        if loaded.returncode == 0:
            break
        if attempt == 9:
            loaded.check_returncode()
        time.sleep(0.2)
    return plist


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Check dependencies and connectivity; change nothing')
    parser.add_argument('--dry-run', action='store_true', help='Check and summarize the settings merge; change nothing')
    parser.add_argument('--port', type=int, default=8765, help='PhoneBox loopback port')
    parser.add_argument('--config', type=Path, default=DEFAULT_STATE.parent / 'config.json')
    parser.add_argument('--state-dir', type=Path, default=DEFAULT_STATE)
    parser.add_argument('--orca-app', type=Path)
    parser.add_argument('--orca-cli', type=Path)
    parser.add_argument('--recent-titles', action=argparse.BooleanOptionalAction, default=None,
                        help='Classify recent requests locally and show short task labels on paired devices')
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error('--port must be in 1..65535')
    config = defaults()
    config['port'] = args.port
    if args.orca_app:
        config['orcaApp'] = str(args.orca_app.expanduser().resolve())
        if not args.orca_cli:
            config['orcaCli'] = str(Path(config['orcaApp']) / 'Contents/Resources/bin/orca')
    if args.orca_cli:
        config['orcaCli'] = str(args.orca_cli.expanduser().absolute())
    bridge.STATE = args.state_dir.expanduser().resolve()
    previous = bridge.STATE / 'adapter.json'
    enabled = args.recent_titles
    if enabled is None and previous.is_file():
        enabled = json.loads(previous.read_text(encoding='utf-8')).get('recentTaskTitles') is True
    config['recentTaskTitles'] = bool(enabled)
    bridge.CONFIG, bridge.ORCA = config, config['orcaCli']
    bridge.BASE = f'http://127.0.0.1:{args.port}'
    client.SOCKET_PATH = str(bridge.STATE / 'bridge.sock')
    config_path = args.config.expanduser().resolve()
    settings = preflight(config, config_path)
    python = str(Path(sys.executable).resolve())
    if args.check or args.dry_run:
        proposed = merge(settings, python, (HERE / 'widget.html').read_text(encoding='utf-8'), bridge.STATE / 'client')
        print(json.dumps({'ready': True, 'changed': False, 'platform': 'macOS',
            'page': 'orca-sessions', 'pagesAdded': len(proposed['pages']) - len(settings['pages']),
            'shortcutsAdded': len(proposed['shortcuts']) - len(settings['shortcuts'])}))
        return
    bridge.STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    bridge.STATE.chmod(0o700)
    native = build_native()
    backup = bridge.STATE / ('config-before-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.json')
    private_write(backup, config_path.read_bytes())
    for attempt in range(3):
        settings, headers = bridge.request('/api/settings')
        version = next(v for k, v in headers.items() if k.lower() == 'x-config-version')
        proposed = merge(settings, python, (HERE / 'widget.html').read_text(encoding='utf-8'), native)
        try:
            bridge.request('/api/settings', proposed, 'PUT', {'X-Config-Version': version})
            break
        except urllib.error.HTTPError as error:
            if error.code != 409 or attempt == 2:
                raise
    verify_preserved(json.loads(backup.read_text(encoding='utf-8')), json.loads(config_path.read_text(encoding='utf-8')))
    private_write(bridge.STATE / 'adapter.json', json.dumps(config).encode())
    plist = launch(python)
    for attempt in range(30):
        try:
            healthy = client.call('refresh').get('ok') is True
            if healthy:
                break
        except (OSError, ValueError):
            pass
        time.sleep(0.2)
    else:
        raise RuntimeError('Adapter did not become ready; check its local error log')
    print(json.dumps({'installed': True, 'otherSettingsPreserved': True,
                      'backup': str(backup), 'service': str(plist)}))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f'Installation failed: {error}', file=sys.stderr)
        sys.exit(1)
