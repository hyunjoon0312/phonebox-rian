#!/usr/bin/env python3
"""Assemble a private, relocatable kit from two self-contained agents and a signed Android release."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import zipfile
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
WEB = Path('android/app/src/main/assets/www')
ORCA = 'activate.m activity.py bridge.py client.c client.py completions.py configuration.py install.py runtime.cjs task-titles.cjs runtime.py widget.html README.md'.split()
PACKAGE = 'net.oxog.phonebox.deskpanel'


def run(*args, cwd=ROOT):
    return sp.check_output(args, cwd=cwd, text=True)


def digest(path):
    with path.open('rb') as f:
        h = hashlib.sha256()
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
        return h.hexdigest()


def tracked(folder):
    return [Path(p) for p in run('git', 'ls-files', '-z', '--', folder).split('\0') if p]


def copy(source, dest):
    if source.is_symlink() or not source.is_file():
        raise ValueError(f'Expected regular file: {source}')
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, dest)
    dest.chmod(0o755 if dest.suffix == '.command' or dest.name == 'PhoneBoxAgent' else 0o644)


def archive(folder, out):
    with zipfile.ZipFile(out, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=5) as z:
        for path in sorted(folder.rglob('*')):
            if path.is_symlink():
                raise ValueError(path)
            if path.is_file():
                z.write(path, path.relative_to(folder.parent))
    with zipfile.ZipFile(out) as z:
        if z.testzip() is not None:
            raise ValueError('ZIP verification failed')


def iphone(folder, out):
    for path in tracked('ios/PhoneBox') + tracked(WEB):
        copy(ROOT / path, folder / path)
    project = folder / 'ios/PhoneBox'
    run('xcodegen', 'generate', cwd=project)
    if not (project / 'PhoneBox.xcodeproj/project.pbxproj').is_file():
        raise ValueError('Missing Xcode project')
    copy(ROOT / 'LICENSE', folder / 'LICENSE')
    archive(folder, out)


def verify_apk(apk, tools):
    certs = run(tools / 'apksigner', 'verify', '--print-certs', apk)
    cert = re.search(r'certificate SHA-256 digest: ([0-9a-f]{64})', certs)
    if not cert or 'CN=Android Debug' in certs:
        raise ValueError('A release signing key is required')
    info = run(tools / 'aapt', 'dump', 'badging', apk)
    if f"package: name='{PACKAGE}'" not in info or 'application-debuggable' in info:
        raise ValueError('Use the PhoneBox release APK')
    gradle = (ROOT / 'android/app/build.gradle.kts').read_text()
    for key in ('versionCode', 'versionName'):
        expected = re.search(key + r' = "?([0-9.]+)', gradle)[1]
        if f"{key}='{expected}'" not in info:
            raise ValueError(f'APK {key} differs from source')
    with zipfile.ZipFile(apk) as z:
        names = {n for n in z.namelist() if n.startswith('assets/www/') and not n.endswith('/')}
        for path in tracked(WEB):
            name = 'assets/www/' + str(path.relative_to(WEB))
            names.remove(name)
            if z.read(name) != (ROOT / path).read_bytes():
                raise ValueError(f'Outdated APK file: {name}')
        if names:
            raise ValueError('Unexpected panel files in APK')
    return cert[1]


def defaults():
    # Never read the builder's preferences, pairing database, logs or signing keys.
    text = (ROOT / 'agent/PhoneBox.Agent/config.default.macos.json').read_text()
    data = json.loads(re.sub(r'^\s*//.*$', '', text, flags=re.M))
    data['updates'] = {'auto': False, 'repo': 'hyunjoon0312/phonebox-rian'}
    data['display'].update(language='ko', orientation='landscape', followComputerLock=False)
    work = next(page for page in data['pages'] if page.get('template') == 'work')
    work['widgets'] = [
        {'type': 'sessions', 'x': 0, 'y': 0, 'w': 7, 'h': 6},
        {'type': 'stocks', 'x': 7, 'y': 0, 'w': 5, 'h': 4,
         'options': {'mode': 'list', 'chartGrid': '2*4', 'colours': 'red-up'}},
    ]
    return data


def build(args):
    run(sys.executable, 'tools/check-release.py')
    out = args.output.resolve()
    cert = verify_apk(args.apk.resolve(), args.tools.resolve())
    with tempfile.TemporaryDirectory(prefix='PhoneBox-kit-') as tmp:
        root = Path(tmp) / out.stem
        for name in ('1-Mac.command', '2-Android.command', '3-Orca.command', 'common.sh', 'background.sh'):
            copy(HERE / name, root / name)
        copy(HERE / 'guide.md', root / 'START-HERE.txt')
        copy(ROOT / 'docs/examples/phonebox-focus-home.json', root / 'phonebox-focus-home.json')
        copy(ROOT / 'LICENSE', root / 'LICENSE')
        copy(ROOT / 'agent/PhoneBox.Agent/THIRD-PARTY-NOTICES.txt', root / 'THIRD-PARTY-NOTICES.txt')
        for arch, binary in [('arm64', args.arm64), ('x86_64', args.intel)]:
            agent = root / 'Mac' / arch / 'PhoneBoxAgent'
            copy(binary, agent)
            run('codesign', '--verify', '--strict', agent)
            if run('lipo', '-archs', agent).strip() != arch:
                raise ValueError(f'Wrong Mac architecture for {arch}')
            if os.fsencode(Path.home()) + b'/' in agent.read_bytes():
                raise ValueError('Local home path found. Publish from an isolated directory under /tmp.')
        (root / 'Mac/default.json').write_text(json.dumps(defaults(), ensure_ascii=False, indent=2) + '\n')
        (root / 'Mac/panel.sha256').write_text(''.join(
            f'{digest(ROOT / WEB / n)}  {n}\n' for n in ('main.js', 'style.css', 'i18n.js', 'locale-ko.js')))
        copy(args.apk, root / 'PhoneBox-Rian.apk')
        (root / 'Android-cert.sha256').write_text(cert + '\n')
        for name in ORCA:
            copy(ROOT / 'extras/orca-sessions' / name, root / 'Orca' / name)
        iphone(Path(tmp) / 'PhoneBox-iOS', root / 'iPhone-Xcode.zip')
        sums = ''.join(f'{digest(p)}  {p.relative_to(root)}\n' for p in sorted(root.rglob('*')) if p.is_file())
        (root / 'SHA256SUMS').write_text(sums)
        out.parent.mkdir(parents=True, exist_ok=True)
        archive(root, out)
    print(digest(out), out.name)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('arm64', 'intel', 'apk', 'tools', 'output'):
        parser.add_argument('--' + key, required=True, type=Path)
    build(parser.parse_args())
