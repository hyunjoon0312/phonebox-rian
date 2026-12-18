"""Advance the Rian app versions together, including both store build numbers."""
import argparse
from datetime import date
from pathlib import Path
import re

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('version', help='Next major.minor.patch')
parser.add_argument('--note', required=True, help='One-line release summary')
args = parser.parse_args()
files = {p: (root / p).read_text() for p in (
    'agent/PhoneBox.Agent/PhoneBox.Agent.csproj', 'android/app/build.gradle.kts',
    'ios/PhoneBox/project.yml', 'README.md', 'CHANGELOG.md')}
agent, android, ios, readme, changes = files
current = re.search(r'<Version>([0-9.]+)</Version>', files[agent])[1]
version = args.version
if not re.fullmatch(r'(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}', version) or (
        tuple(map(int, version.split('.'))) <= tuple(map(int, current.split('.')))):
    parser.error(f'Expected a release newer than {current}')
if not args.note.strip() or len(args.note.splitlines()) != 1:
    parser.error('Expected one line of release notes')
code = 1 + max(int(re.search(r'versionCode = (\d+)', files[android])[1]),
               int(re.search(r'CURRENT_PROJECT_VERSION: "(\d+)"', files[ios])[1]))


def change(path, pattern, value):
    files[path], count = re.subn(pattern, lambda m: value, files[path], flags=re.M)
    if count != 1:
        parser.error(f'Expected one {pattern} in {path}')


change(agent, r'<Version>[0-9.]+</Version>', f'<Version>{version}</Version>')
change(android, r'versionName = "[0-9.]+"', f'versionName = "{version}"')
change(android, r'versionCode = \d+', f'versionCode = {code}')
change(ios, r'MARKETING_VERSION: "[0-9.]+"', f'MARKETING_VERSION: "{version}"')
change(ios, r'CURRENT_PROJECT_VERSION: "\d+"', f'CURRENT_PROJECT_VERSION: "{code}"')
change(readme, r'^# Rian PhoneBox(?: [0-9.]+)?$', f'# Rian PhoneBox {version}')
change(changes, '^## Unreleased$', f'## Unreleased\n\n## {version} — {date.today()}\n\n- {args.note.strip()}')
for path, content in files.items():
    (root / path).write_text(content)
print(f'rian-v{version} (build {code})')
