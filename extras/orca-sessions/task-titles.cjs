'use strict';

// Only these fixed labels may cross the helper boundary. Never interpolate
// matches, copy a prefix or fall back to a tool call / assistant message.
const platforms = [
  ['iPad', /아이패드|\bipad/i], ['갤럭시', /갤럭시|\bgalaxy/i],
  ['Mac', /맥북|맥에서|맥에|맥용|맥\s|\bmac(?:os|book)?/i],
  ['Android', /안드로이드|\bandroid/i], ['iOS', /\bios/i],
];
const subjects = [
  ['버전', /버전|\bversions?\b/i], ['릴리즈', /릴리[즈스]|\breleases?\b/i],
  ['Orca', /오르카|\borca/i], ['세션', /세션|\bsessions?/i],
  ['주식', /주식|주가|종목|시세|\bstocks?/i], ['알림', /알림|알람|notifications?/i],
  ['음량', /음량|볼륨|volume/i], ['단축키', /단축키|shortcuts?/i],
  ['시계', /시계|\bclock/i], ['잠금 화면', /잠금\s*화면|화면\s*잠금|lock screen/i],
  ['위젯', /위젯|widgets?/i], ['카드', /카드|\bcards?/i],
  ['제목', /제목|\btitles?/i], ['아이콘', /아이콘|\bicons?/i],
  ['설정', /설정|settings/i], ['레이아웃', /레이아웃|배치|layout/i],
  ['연결', /연결|페어링|pairing|connection/i], ['동기화', /동기화|\bsync/i],
  ['검색', /검색|search/i], ['로그인', /로그인|login|sign[ -]?in/i],
  ['결제', /결제|checkout|payment/i], ['대시보드', /대시보드|dashboard/i],
  ['애니메이션', /애니메이션|모션|animation/i], ['접근성', /접근성|accessibility/i],
  ['성능', /성능|지연|속도|latency|performance/i], ['화면', /화면|\bscreen/i],
  ['UI', /디자인|\b(?:ui|ux|design)/i],
  ['테스트', /테스트|\btests?/i], ['빌드', /빌드|\bbuild/i],
  ['API', /\bapi\b/i], ['데이터베이스', /데이터베이스|\bsql|database/i],
  ['문서', /문서|가이드|readme|\bdocs?/i], ['북마크', /북마크|bookmark/i],
  ['노트', /노트|옵시디언|obsidian|\bnotes?/i], ['블로그', /블로그|blog/i],
  ['이미지', /이미지|사진|images?/i], ['영상', /영상|동영상|video/i],
  ['자동화', /자동화|automation/i], ['백업', /백업|backup/i],
];
const actions = [
  ['오류 수정', /오류|에러|버그|깨져|짤리|잘려|\bbug|crash|error/i],
  ['수정', /수정|고쳐|고치|\bfix/i], ['개선', /개선|최적화|다듬|\bimprov|optimi/i],
  ['추가', /추가|\badd\b/i], ['삭제', /삭제|제거|\bremove|delete/i],
  ['업데이트', /업데이트|버전(?:을|도)?\s*올|\bupdate|\bbump/i], ['배포', /배포|deploy/i],
  ['변경', /변경|바꿔|바꾸|\bchange|rename/i], ['구현', /구현|만들|만드|개발|implement|create/i],
  ['설치', /설치|install/i],
  ['분석', /분석|원인|분류|analy[sz]/i], ['검토', /검토|리뷰|검증|점검|확인|review|check/i],
  ['정리', /정리|요약|정돈|summari[sz]/i], ['작성', /작성|써줘|write/i],
  ['적용', /적용|반영|apply/i],
];

function taskTitle(prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) return null;
  const text = prompt.slice(0, 1600).trim();
  // Structured replies include the original question. Neither the question
  // nor a confirmation should replace the task that prompted it.
  if (text.startsWith('<send_user_message_question_reply>')) return null;
  if (/^(?:<|# |\/|\$ )|\x00|\x1b|<system|\x60\x60\x60|password|secret|token|api[_ -]?key|비밀번호|인증키|토큰|암호/i.test(text)) return '';
  const clean = text.replace(/(?:https?:\/\/|\S+@|\/)[^\s]+/gi, ' ');
  const labels = rules => rules.filter(([, pattern]) => pattern.test(clean))
    .sort((a,b) => clean.search(a[1]) - clean.search(b[1])).map(([label]) => label);
  const device = labels(platforms)[0];
  const topics = labels(subjects).filter(t => t !== '화면' || !/잠금/.test(clean));
  const action = actions.find(([, pattern]) => pattern.test(clean))?.[0];
  // Keep explicit release subjects even in a one-word request.
  if (topics.includes('버전') || topics.includes('릴리즈')) {
    const version = /버전\s*정보/i.test(clean) ? '버전 정보' : '버전';
    const release = /릴리스/.test(clean) ? '릴리스' : '릴리즈';
    const topic = topics.includes('릴리즈') && topics.includes('버전')
      ? '버전 · ' + release : topics.includes('버전') ? version : release;
    const verb = action === '구현' && topics.includes('릴리즈') ? '생성' : action;
    return [device, topic, verb].filter(Boolean).join(' ');
  }
  if (!topics.length && !device) {
    if (/커밋|\bcommit/i.test(clean)) return /푸시|푸쉬|\bpush/i.test(clean) ? '커밋 및 푸시' : '코드 커밋';
    if (action === '배포') return '버전 배포';
    // Acknowledgements keep the last useful title. Unrecognized new topics
    // return to Orca's own title instead of reusing a stale description.
    return /^(?:네|응|좋아|진행|계속|추천|그렇게|이렇게|적용|반영|해줘|ok\b|yes\b|go ahead)/i.test(clean) ? null : '';
  }
  if (!topics.length && !action) return '';
  const parts = [device, ...topics.slice(0, device ? 2 : 3), action].filter(Boolean);
  if (parts.length < 2) return '';
  return parts.join(' ');
}

// Join independently sampled status and metadata by exact identity. Cache
// only canonical labels while the same session remains in the agent list.
function recentTitles(client) {
  let previous = new Map(), retryAfter = 0;
  const key = a => a.orcaSessionId && a.paneKey && JSON.stringify([a.orcaSessionId, a.paneKey]);
  async function read(wanted) {
    const {result} = await client.call('worktree.ps', {});
    const summaries = new Map();
    for (const worktree of result.worktrees) {
      for (const a of worktree.agents || []) {
        const id = key(a);
        if (wanted.has(id) && wanted.get(id) === a.updatedAt) summaries.set(id, taskTitle(a.prompt));
      }
    }
    return summaries;
  }
  return async agents => {
    const live = agents.filter(a => a.kind === 'terminal' && key(a));
    const changed = new Map();
    for (const a of live) {
      const id = key(a);
      if (Number.isFinite(a.updatedAt) && previous.get(id)?.at !== a.updatedAt) changed.set(id, a.updatedAt);
    }
    let snapshot, timer;
    if (changed.size && Date.now() >= retryAfter) {
      try {
        snapshot = await Promise.race([read(changed), new Promise(resolve => { timer = setTimeout(resolve, 250); })]);
      } catch { /* Older Orca versions may lack worktree.ps. Keep navigation available. */ }
      finally { clearTimeout(timer); }
      if (!snapshot) retryAfter = Date.now() + 15000;
    }
    const next = new Map();
    for (const a of live) {
      const id = key(a);
      let entry = previous.get(id);
      if (snapshot?.has(id)) {
        entry = {at:a.updatedAt, label:snapshot.get(id) ?? entry?.label};
      }
      if (entry) next.set(id, entry);
      if (entry?.label) a.title = entry.label;
    }
    previous = next;
  };
}

module.exports = {recentTitles, taskTitle};
