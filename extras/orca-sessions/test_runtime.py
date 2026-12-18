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
        self.module = module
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

    def title_client(self, scenario):
        self.module.write_text("""
const base = {kind:'terminal', repo:'repo', title:'Original', paneKey:'tab:a',
              orcaSessionId:'first', updatedAt:1, state:'working'};
const second = {...base, paneKey:'tab:b', orcaSessionId:'second'};
let step = 0;
exports.RuntimeClient = class {
  async call(method) {
    if (method === 'terminal.focus') return {result:{focus:{navigated:true}}};
    if (method === 'agent.list') step++;
""" + scenario + """
    throw new Error('unexpected call');
  }
};
""", encoding='utf-8')
        return self.client

    def test_task_titles_opt_in_and_isolated_per_session(self):
        client = self.title_client("""
    if (method === 'agent.list') return {result:{agents:[{...base,updatedAt:step},second]}};
    if (method === 'worktree.ps') {
      const prompt = ['주식 위젯을 개선해 주세요 PRIVATE_ONE','좋아','아이패드 레이아웃을 수정해줘',
                      'PRIVATE_NEW_TOPIC','로그인 오류 수정 secret=PRIVATE_KEY'][step-1];
      return {result:{worktrees:[{agents:[
        {...second,prompt:'Add search to the dashboard PRIVATE_TWO'},
        {...base,prompt,updatedAt:step,toolInput:'PRIVATE_INPUT',lastAssistantMessage:'PRIVATE_MESSAGE'}
      ]}]}};
    }
""")
        self.assertEqual(client.call('agents')['agents'][0]['title'], 'Original')
        client.close()
        client.config['recentTaskTitles'] = True
        for expected in ['주식 위젯 개선', '주식 위젯 개선', 'iPad 레이아웃 수정', 'Original', 'Original']:
            result = client.call('agents')
            self.assertNotIn('PRIVATE', str(result))
            self.assertEqual([a['title'] for a in result['agents']], [expected, '검색 대시보드 추가'])
            self.assertEqual(result['agents'][0]['orcaSessionId'], 'first')

    def test_titles_skip_unchanged_rows_and_never_cross_panes_or_reused_sessions(self):
        client = self.title_client("""
    if (method === 'agent.list') return {result:{agents:[
      step < 3 ? base : {...base,orcaSessionId:'replacement'},second]}};
    if (method === 'worktree.ps') return {result:{worktrees:[{agents:[
      {...base,prompt:step === 1 ? '갤럭시에 설치해 줘' : 'API 개선'},
      {...second,paneKey:'tab:a',prompt:'API 개선'},
      {...second,updatedAt:2,prompt:'세션 카드 추가'}
    ]}]}};
""")
        client.config['recentTaskTitles'] = True
        for expected in ['갤럭시 설치', '갤럭시 설치', 'Original']:
            rows = client.call('agents')['agents']
            self.assertEqual([row['title'] for row in rows], [expected, 'Original'])

    def test_release_titles_do_not_disappear_even_as_single_words(self):
        client = self.title_client("""
    if (method === 'agent.list') return {result:{agents:[{...base,updatedAt:step}]}};
    if (method === 'worktree.ps') {
      const prompt = ['버전','릴리즈','릴리스','버전 정보를 업데이트해 줘','릴리즈 배포',
        '릴리즈 만들어 주세요','버전 올리고 릴리즈도 만들어 줘',
        '<send_user_message_question_reply>[{"answer":"네","question":"새 위젯을 추가할까요?"}]</send_user_message_question_reply>',
        '릴리즈 token=PRIVATE'][step-1];
      return {result:{worktrees:[{agents:[{...base,updatedAt:step,prompt}]}]}};
    }
""")
        client.config['recentTaskTitles'] = True
        for expected in ['버전','릴리즈','릴리스','버전 정보 업데이트','릴리즈 배포','릴리즈 생성',
                         '버전 · 릴리즈 업데이트','버전 · 릴리즈 업데이트','Original']:
            self.assertEqual(client.call('agents')['agents'][0]['title'], expected)

    def test_unchanged_session_does_not_refetch_prompt(self):
        client = self.title_client("""
    if (method === 'agent.list') return {result:{agents:[base]}};
    if (method === 'worktree.ps') {
      this.reads = (this.reads || 0) + 1;
      return {result:{worktrees:[{agents:[{...base,prompt:'세션 제목 수정해줘'}]}]}};
    }
    if (method === 'terminal.list') return {result:{terminals:[{title:String(this.reads || 0)}]}};
""")
        for enabled in (False, True):
            client.config['recentTaskTitles'] = enabled
            for _ in range(3):
                self.assertEqual(client.call('agents')['agents'][0]['title'], '세션 제목 수정' if enabled else 'Original')
            self.assertEqual(client.call('terminals')['terminals'][0]['title'], '1' if enabled else '0')
            client.close()

    def test_optional_title_rpc_failure_or_timeout_keeps_selection_available(self):
        for failure in ['return new Promise(() => {})', 'throw new Error("unsupported")']:
            client = self.title_client("""
    if (method === 'agent.list') return {result:{agents:[base]}};
    if (method === 'worktree.ps') """ + failure)
            client.config['recentTaskTitles'] = True
            self.assertEqual(client.call('agents')['agents'][0]['title'], 'Original')
            self.assertTrue(client.call('focus', 'term_ab12')['focus']['navigated'])
            client.close()

    def test_process_exit_recovers_on_next_explicit_request(self):
        self.client.call('agents')
        old = self.client.process
        old.kill()
        old.wait(timeout=2)
        self.assertTrue(self.client.call('terminals')['terminals'])
        self.assertIsNot(old, self.client.process)


if __name__ == '__main__':
    unittest.main()
