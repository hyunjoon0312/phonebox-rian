"""Persist observed active-to-done transitions until explicitly reviewed."""
import json
import os
from pathlib import Path
import secrets
import threading
import time

ACTIVE = {'working', 'waiting', 'blocked'}
PUBLIC = ('id','title','project','workspace','agent','state','updatedAt')


class Completions:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.RLock()
        self.seen = {}
        self.pending = {}
        try:
            stored = json.loads(self.path.read_text())
            if stored.get('schema') == 1:
                self.seen = stored['seen']
                self.pending = stored['pending']
        except FileNotFoundError:
            pass
        # Malformed existing state must not silently erase unreviewed completions.

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        temporary = self.path.with_suffix('.tmp')
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as output:
            json.dump({'schema':1,'seen':self.seen,'pending':self.pending}, output, ensure_ascii=False)
        temporary.replace(self.path)

    def observe(self, rows, now=None):
        now = int(time.time()*1000) if now is None else now
        with self.lock:
            changed = False
            for row in rows:
                key = str(row['id'])
                state = row['state']
                old = self.seen.get(key)
                if state == 'done' and old and old['state'] in ACTIVE:
                    token = secrets.randbelow(4294967295)+1
                    while any(p['reviewId'] == token for p in self.pending.values()):
                        token = secrets.randbelow(4294967295)+1
                    self.pending[key] = {**{k:row[k] for k in PUBLIC},
                                         'completedAt':now,'reviewId':token}
                    changed = True
                if state in ACTIVE and key in self.pending:
                    del self.pending[key]
                    changed = True
                # Unknown state or a temporarily absent row is not proof of completion.
                if state != 'unknown' and (not old or old['state'] != state):
                    self.seen[key] = {'state':state,'at':now}
                    changed = True
            # Bound ordinary history; keep unreviewed items until the user reviews them.
            expired = [k for k,v in self.seen.items() if now-v['at'] > 30*86400000 and k not in self.pending
                       and k not in {str(r['id']) for r in rows}]
            for key in expired:
                del self.seen[key]
                changed = True
            if changed:
                self._save()
            return self.decorate(rows)

    def decorate(self, rows):
        with self.lock:
            result = []
            present = set()
            for row in rows:
                key = str(row['id'])
                present.add(key)
                completion = self.pending.get(key, {})
                result.append({**row,'reviewPending':bool(completion),'canOpen':True,
                    **{k:completion[k] for k in ('completedAt','reviewId') if k in completion}})
            for key, item in self.pending.items():
                if key not in present:
                    result.append({**item,'reviewPending':True,'canOpen':False})
            return result

    def acknowledge(self, token):
        with self.lock:
            key = next((k for k,v in self.pending.items() if v['reviewId'] == token), None)
            if key is None:
                return False
            item = self.pending.pop(key)
            try:
                self._save()
            except OSError:
                self.pending[key] = item
                raise
            return True
