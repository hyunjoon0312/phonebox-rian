"""Multiplex requests to the installed Orca CLI client, without per-tap startup."""
import json
import os
from pathlib import Path
import subprocess
import threading
from configuration import load, runtime_paths



class Runtime:
    def __init__(self, config=None):
        self.config = config or load()
        self.lock = threading.Lock()
        self.process = None
        self.reader = None
        self.pending = {}
        self.sequence = 0

    def _read(self, process):
        try:
            for line in process.stdout:
                reply = json.loads(line)
                with self.lock:
                    item = self.pending.get(reply.get('id'))
                    if item and item['process'] is process:
                        item['reply'] = reply
                        item['event'].set()
        except (ValueError, OSError):
            pass
        finally:
            with self.lock:
                if process.poll() is None:
                    try:
                        process.kill()
                    except ProcessLookupError:
                        pass
                try:
                    process.stdin.close()
                except OSError:
                    pass
                for item in self.pending.values():
                    if item['process'] is process:
                        item['event'].set()
            process.stdout.close()

    def call(self, command, terminal=None):
        with self.lock:
            if self.process is None or self.process.poll() is not None:
                env = {'HOME':str(Path.home()), 'USER':Path.home().name,
                       'PATH':'/usr/local/bin:/usr/bin:/bin'}
                node, module = runtime_paths(self.config)
                self.process = subprocess.Popen([str(node), str(Path(__file__).with_name('runtime.cjs')),
                    str(module), self.config['orcaCli'],
                    *(['--recent-titles'] if self.config.get('recentTaskTitles') is True else [])],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                    text=True, bufsize=1, env=env)
                self.reader = threading.Thread(target=self._read,args=(self.process,),daemon=True)
                self.reader.start()
            process = self.process
            self.sequence += 1
            number = self.sequence
            item = {'process':process,'event':threading.Event()}
            self.pending[number] = item
            try:
                process.stdin.write(json.dumps({'id':number,'command':command,'terminal':terminal})+'\n')
                process.stdin.flush()
            except OSError:
                self.pending.pop(number, None)
                raise RuntimeError('Orca runtime unavailable') from None
        ready = item['event'].wait(7)
        with self.lock:
            self.pending.pop(number, None)
            reply = item.get('reply')
            if not ready and process.poll() is None:
                process.kill()
        # Do not retry an ambiguous focus request. A later user action may reconnect.
        if not reply or not reply.get('ok'):
            raise RuntimeError('Orca runtime request failed')
        return reply['result']

    def close(self):
        with self.lock:
            if self.process and self.process.poll() is None:
                self.process.terminate()
                try:
                    self.process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    self.process.wait(timeout=2)
            reader = self.reader
        if reader is not None:
            reader.join(timeout=3)
