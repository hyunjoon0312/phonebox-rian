"""Use a fake installed client; never read the test machine's live Orca state."""
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

import runtime

NODE = shutil.which('node')


@unittest.skipUnless(NODE, 'Node.js is required for the helper protocol tests')
class RuntimeProtocolTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        module = Path(self.directory.name) / 'client.cjs'
        module.write_text('''
exports.RuntimeClient = class {
  async call(method, args) {
    if (method === 'agent.list') return {result:{agents:[{kind:'terminal',title:'Title',
      paneKey:'a:b',state:'working',lastAssistantMessage:'PRIVATE_TEXT',apiKey:'PRIVATE_KEY'}]}};
    if (method === 'terminal.list') return {result:{terminals:[{handle:'term_ab12',
      tabId:'a',leafId:'b',agentIdentity:'codex',transcript:'PRIVATE_TEXT',cwd:'/private/path'}]}};
    if (method === 'terminal.focus') return {result:{focus:{navigated:true,handle:args.terminal,
      secret:'PRIVATE_KEY'}}};
    throw new Error('Unexpected RPC');
  }
};
''', encoding='utf-8')
        paths = patch.object(runtime, 'runtime_paths', return_value=(Path(NODE), module))
        paths.start()
        self.addCleanup(paths.stop)
        self.client = runtime.Runtime({'orcaCli': '/fake/orca'})
        self.addCleanup(self.client.close)

    def test_warm_process_metadata_allowlist_and_focus_allowlist(self):
        agents = self.client.call('agents')
        process = self.client.process
        terminals = self.client.call('terminals')
        focus = self.client.call('focus', 'term_ab12')
        self.assertIs(process, self.client.process)
        self.assertEqual(agents['agents'][0]['title'], 'Title')
        self.assertEqual(terminals['terminals'][0]['handle'], 'term_ab12')
        self.assertTrue(focus['focus']['navigated'])
        self.assertNotIn('PRIVATE_', str([agents, terminals, focus]))
        self.assertNotIn('/private/path', str(terminals))
        for command, target in [('shell', None), ('focus', '/tmp/path'), ('focus', 'term_ab12;command')]:
            with self.assertRaises(RuntimeError):
                self.client.call(command, target)

    def test_process_exit_recovers_on_next_explicit_request(self):
        self.client.call('agents')
        old = self.client.process
        old.kill()
        old.wait(timeout=2)
        self.assertTrue(self.client.call('terminals')['terminals'])
        self.assertIsNot(old, self.client.process)


if __name__ == '__main__':
    unittest.main()
