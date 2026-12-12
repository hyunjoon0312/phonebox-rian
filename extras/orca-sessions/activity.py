"""Private navigation history and a rolling four-hour working set."""
import json
import os
from pathlib import Path
import threading
import time

WINDOW_MS = 4 * 60 * 60 * 1000
ACTIVE = {'working', 'waiting', 'blocked'}


class Activity:
    def __init__(self, path, clock=None):
        self.path = Path(path)
        self.clock = clock or (lambda: int(time.time() * 1000))
        self.lock = threading.RLock()
        self.current = None
        self.previous = None
        self.revision = 0
        self.used = {}
        self.working = set()
        self.dirty = False
        self.saved_at = 0
        try:
            stored = json.loads(self.path.read_text())
            if stored['schema'] != 1:
                raise ValueError('Unsupported activity schema')
            self.current, self.previous = stored['currentId'], stored['previousId']
            self.revision, self.used = stored['revision'], stored['used']
            ids = [self.current, self.previous] + [int(k) for k in self.used]
            if any(v is not None and (type(v) is not int or not 1 <= v <= 4294967295) for v in ids):
                raise ValueError('Invalid activity ID')
            if type(self.revision) is not int or self.revision < 0 or any(
                    type(v) is not int or v < 0 for v in self.used.values()):
                raise ValueError('Invalid activity timestamp')
        except FileNotFoundError:
            pass

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        temporary = self.path.with_suffix('.tmp')
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w') as output:
            json.dump({'schema': 1, **self.navigation(), 'used': self.used}, output)
        temporary.replace(self.path)
        self.dirty = False
        self.saved_at = self.clock()

    def _flush(self, force=False):
        if self.dirty and (force or self.clock() - self.saved_at >= 60000):
            try:
                self._save()
            except OSError:
                # A successful navigation must not be reported as failed or replayed.
                # Keep RAM history and retry on the next observation/open.
                return False
        return not self.dirty

    def navigation(self):
        with self.lock:
            return {'currentId': self.current, 'previousId': self.previous, 'revision': self.revision}

    def observe(self, rows):
        now = self.clock()
        with self.lock:
            working = {row['id'] for row in rows if row['state'] in ACTIVE}
            for row in rows:
                # Orca's reported completion timestamp can seed work from before installation.
                at = now if row['state'] in ACTIVE else row.get('updatedAt', 0) if row['state'] == 'done' else 0
                if row.get('reviewPending'):
                    at = max(at, row.get('completedAt', 0))
                key = str(row['id'])
                if now - WINDOW_MS < at <= now and at > self.used.get(key, 0):
                    self.used[key] = at
                    self.dirty = True
            expired = [key for key, at in self.used.items() if now - at >= WINDOW_MS]
            for key in expired:
                del self.used[key]
                self.dirty = True
            finished = bool(self.working - working)
            self.working = working
            self._flush(force=finished)

    def opened(self, number):
        with self.lock:
            if self.current != number:
                self.previous, self.current = self.current, number
            self.revision += 1
            self.used[str(number)] = self.clock()
            self.dirty = True
            saved = self._flush(force=True)
            return {'navigation': self.navigation(), 'activity': self.decorate([{'id': number}])[0],
                    'historySaved': saved}

    def decorate(self, rows):
        now = self.clock()
        with self.lock:
            return [{**row, 'lastActivityAt': self.used.get(str(row['id']), 0),
                     'recentUntil': self.used.get(str(row['id']), 0) + WINDOW_MS
                         if str(row['id']) in self.used else 0,
                     'recentlyUsed': 0 <= now - self.used.get(str(row['id']), -WINDOW_MS) < WINDOW_MS}
                    for row in rows]
