"""Sign only the three public assets of one Rian release. The key stays outside the kit."""
from pathlib import Path
import argparse
import hashlib
import os
import subprocess
import xml.etree.ElementTree as ET
import zipfile

root = Path(__file__).resolve().parents[2]
agent = root / 'agent/PhoneBox.Agent'
version = ET.parse(agent / 'PhoneBox.Agent.csproj').findtext('.//Version')
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('directory', type=Path)
parser.add_argument('--key', type=Path, default=Path.home() / '.config/phonebox-rian/release-signing.pem')
args = parser.parse_args()
out = args.directory.resolve()
key = args.key.resolve()
if key.is_relative_to(root) or key.is_relative_to(out) or key.stat().st_mode & 0o077:
    parser.error('Keep the signing key outside the repository and the release folder, readable only by its owner.')
if os.environ.get('RIAN_RELEASE_TAG') != 'rian-v' + version:
    parser.error('Set RIAN_RELEASE_TAG to the release being signed.')
kit = out / 'PhoneBox-Rian-Mac-Mobile.zip'
assets = [kit, out / f'PhoneBox-Rian-{version}.apk', out / f'PhoneBox-Rian-{version}-iPhone-Xcode.zip']
with zipfile.ZipFile(kit) as z:
    for asset, name in zip(assets[1:], ['PhoneBox-Rian.apk', 'iPhone-Xcode.zip']):
        if asset.read_bytes() != z.read(kit.stem + '/' + name):
            parser.error(f'{asset.name} differs from the kit.')
    for name in ['1-Mac.command', 'background.sh', 'common.sh']:
        if z.read(kit.stem + '/' + name) != (Path(__file__).parent / name).read_bytes():
            parser.error(f'Outdated installer {name}')
manifest = f'# rian-v{version}\n' + ''.join(f'{hashlib.sha256(f.read_bytes()).hexdigest()}  {f.name}\n' for f in assets)
payload = manifest.encode()
signature = subprocess.check_output(['openssl', 'dgst', '-sha256', '-sign', key], input=payload)
sums = out / 'SHA256SUMS.txt'
sig = out / 'SHA256SUMS.sig'
sig.write_bytes(signature)
subprocess.run(['openssl', 'dgst', '-sha256', '-verify', agent / 'rian-update-public.pem',
                '-signature', sig], input=payload, check=True)
sums.write_bytes(payload)
print(manifest, end='')
