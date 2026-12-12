"""Machine-local paths. No account credentials or Orca authentication data."""
import json
import os
from pathlib import Path
import shutil

DEFAULT_STATE = Path.home() / 'Library/Application Support/PhoneBox/OrcaSessions'


def state_dir():
    return Path(os.environ.get('PHONEBOX_ORCA_STATE', str(DEFAULT_STATE))).expanduser().resolve()


def defaults():
    app = next((p for p in (Path('/Applications/Orca.app'), Path.home() / 'Applications/Orca.app')
                if p.is_dir()), Path('/Applications/Orca.app'))
    return {'port': 8765, 'orcaApp': str(app),
            'orcaCli': shutil.which('orca') or str(app / 'Contents/Resources/bin/orca')}


def load():
    config = defaults()
    path = state_dir() / 'adapter.json'
    if path.exists():
        config.update(json.loads(path.read_text(encoding='utf-8')))
    # The adapter can publish only to this machine, never a supplied host or URL.
    if type(config['port']) is not int or not 1 <= config['port'] <= 65535:
        raise ValueError('Invalid local PhoneBox port')
    for key in ('orcaApp', 'orcaCli'):
        if not isinstance(config[key], str) or not Path(config[key]).is_absolute():
            raise ValueError('Orca paths must be absolute')
    return config


def runtime_paths(config):
    app = Path(config['orcaApp'])
    return (app / 'Contents/Helpers/Orca Agents.app/Contents/MacOS/Orca Agents',
            app / 'Contents/Resources/app.asar.unpacked/out/cli/runtime/client.js')
