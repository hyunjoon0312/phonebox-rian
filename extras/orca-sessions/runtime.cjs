/* Reuse this installed Orca CLI's authenticated local client in a warm process.
 * Never expose a general RPC bridge or return conversation text. */
'use strict';
const readline = require('node:readline');
// Paths come from the local installer, never from the phone or an RPC frame.
const {RuntimeClient} = require(process.argv[2]);
const client = new RuntimeClient(undefined, 5000, null, null, process.argv[3]);
const updateTitles = process.argv[4] === '--recent-titles' ? require('./task-titles.cjs').recentTitles(client) : null;
const pick = (row, keys) => Object.fromEntries(keys.filter(k => row[k] !== undefined).map(k => [k, row[k]]));
const agentKeys = ['kind','orcaSessionId','paneKey','title','repo','workspace','agent','state','updatedAt'];
const terminalKeys = ['tabId','leafId','handle','agentIdentity','title','worktreeId'];
async function handle(message) {
  if (message.command === 'agents') {
    const {result} = await client.call('agent.list', {});
    const agents = result.agents.map(row => pick(row, agentKeys));
    if (updateTitles && !result.truncated) await updateTitles(agents);
    return {agents,truncated:!!result.truncated};
  }
  if (message.command === 'terminals') {
    const {result} = await client.call('terminal.list', {includeVisualLayouts:false});
    return {terminals:result.terminals.map(row => pick(row, terminalKeys)),truncated:!!result.truncated};
  }
  if (message.command === 'focus' && typeof message.terminal === 'string' && /^term_[a-f0-9-]+$/i.test(message.terminal)) {
    const {result} = await client.call('terminal.focus', {terminal:message.terminal,navigation:'host'});
    return {focus:pick(result.focus,['handle','tabId','navigated'])};
  }
  throw new Error('Unsupported request');
}
readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line', async line => {
  let message;
  try {
    if (line.length > 512) throw new Error('Invalid frame');
    message = JSON.parse(line);
    if (!Number.isSafeInteger(message.id)) throw new Error('Invalid request');
    const result = await handle(message);
    process.stdout.write(JSON.stringify({id:message.id,ok:true,result})+'\n');
  } catch (_) {
    process.stdout.write(JSON.stringify({id:message?.id,ok:false})+'\n');
  }
});
