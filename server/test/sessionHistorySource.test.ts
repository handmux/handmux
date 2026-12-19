import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { listAgentHistory } from '../src/agents/sessionHistorySource.js';
import { processStartedAt } from '../src/agent-runtime/tmuxRuntime.js';
import { defaultRun } from '../src/agents/scanUtils.js';
import { tmpHome } from './tmphome.js';

function fixture(agentId: string) {
  const home = realpathSync(tmpHome());
  const cwd = join(home, 'work dir');
  mkdirSync(cwd);
  const signal = new AbortController().signal;
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: home };
  const input = { cwd, agentId, env, signal };
  const folder = agentId === 'pi' ? join(home, '.pi/agent/sessions', '--' + cwd.slice(1).replaceAll('/', '-') + '--')
    : agentId === 'claude' ? join(home, '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    : join(home, '.codebuddy/projects', cwd.slice(1).replaceAll('/', '-'));
  mkdirSync(folder, { recursive: true });
  function write(id: string, records: unknown[], seconds = 1) {
    const file = join(folder, (agentId === 'pi' ? '2026-12-20T01-02-03-000Z_' : '') + id + '.jsonl');
    writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n') + '\n');
    utimesSync(file, seconds, seconds);
    return file;
  }
  return { input, home, cwd, folder, write };
}

it('lists only exact, durable project roots from Codex and re-reads a selected thread by id', async () => {
  const { input, home, cwd } = fixture('codex');
  const sessionId = randomUUID();
  const entry = { id: sessionId, sessionId, cwd, ephemeral: false, threadSource: 'user', updatedAt: 12,
    name: ' A \n title ', preview: 'prompt' };
  const other = randomUUID();
  const data = [entry, { ...entry, cwd: '/' }, { ...entry, sessionId: other }, { ...entry, parentThreadId: other },
    { ...entry, ephemeral: true }, { ...entry, threadSource: 'subagent' }];
  writeFileSync(join(home, 'codex'), `#!${process.execPath}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line);
  if(!id)return;
  const result=method==='initialize'?{}:
    method==='thread/list' && params.cwd===process.cwd() && params.sortDirection==='desc' && Array.isArray(params.modelProviders) && params.modelProviders.length===0?
    {data:${JSON.stringify(data)}}:
    method==='thread/read' && params.includeTurns===false?
    {thread:{...${JSON.stringify(entry)},id:params.threadId,sessionId:params.threadId}}:null;
  console.log(JSON.stringify({id,result}));
});`, { mode: 0o700 });
  expect(await listAgentHistory(input)).toEqual([{ sessionId, title: 'A title', cwd, updatedAt: 12000 }]);
  expect(await listAgentHistory({ ...input, sessionId: other })).toEqual([
    { sessionId: other, title: 'A title', cwd, updatedAt: 12000 },
  ]);
});

it('checks native rollout metadata when thread/list omits threadSource, independently of thread/read', async () => {
  const { input, home, cwd } = fixture('codex');
  const sessions = join(home, '.codex', 'sessions');
  mkdirSync(sessions, { recursive: true });
  const data = ['user', 'subagent', 'wrong cwd', 'missing', 'escaped'].map(type => {
    const id = randomUUID();
    const path = join(type === 'escaped' ? home : sessions, 'rollout-2026-12-20T01-02-03-' + id + '.jsonl');
    if (type !== 'missing') writeFileSync(path, JSON.stringify({
      type: 'session_meta',
      payload: { id, session_id: id, cwd: type === 'wrong cwd' ? '/' : cwd,
        thread_source: type === 'subagent' ? type : 'user', base_instructions: 'x'.repeat(36_000) },
    }) + '\n');
    return { id, sessionId: id, path, cwd, historyMode: 'paginated', threadSource: null, ephemeral: false,
      updatedAt: 12, preview: type };
  });
  writeFileSync(join(home, 'codex'), `#!${process.execPath}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line);
  if(id) console.log(JSON.stringify({id,result:method==='initialize'?{}:{data:${JSON.stringify(data)}}}));
});`, { mode: 0o700 });
  expect(await listAgentHistory(input)).toEqual([{ sessionId: data[0]!.id, title: 'user', cwd, updatedAt: 12000 }]);
});

it('retains the latest custom title across large Claude records, skips sidechains and verifies the original cwd', async () => {
  const { input, cwd, write } = fixture('claude');
  const sessionId = randomUUID();
  const prompt = { type: 'user', sessionId, cwd, isSidechain: false, message: { role: 'user', content: 'hello' } };
  const file = write(sessionId, [prompt, { data: 'x'.repeat(300_000) }, { sessionId, type: 'custom-title', customTitle: 'Latest' }]);
  const other = randomUUID();
  write(other, [{ ...prompt, sessionId: other, cwd: cwd.replace(' ', '-') }]);
  const side = randomUUID();
  write(side, [{ ...prompt, sessionId: side, isSidechain: true }]);
  write(randomUUID(), [prompt]);
  expect(await listAgentHistory(input)).toEqual([{ sessionId, title: 'Latest', cwd, updatedAt: 1000 }]);
  unlinkSync(file);
  expect(await listAgentHistory({ ...input, sessionId })).toEqual([]);
});

it('reads only top-level CodeBuddy conversations and orders by activity, with no gateway', async () => {
  const { input, cwd, write, folder } = fixture('codebuddy');
  const first = 'custom:id_1';
  const second = randomUUID();
  const prompt = { type: 'message', role: 'user', sessionId: first, cwd, content: [{ type: 'input_text', text: 'question' }] };
  write(first, [prompt, { type: 'ai-title', aiTitle: 'Topic', sessionId: first }]);
  write(second, [{ ...prompt, sessionId: second }], 2);
  write(randomUUID(), [{ type: 'summary', summary: 'private' }], 3);
  mkdirSync(join(folder, 'subagents'));
  writeFileSync(join(folder, 'subagents', first + '.jsonl'), JSON.stringify(prompt));
  expect(await listAgentHistory(input)).toEqual([
    { sessionId: second, title: 'question', cwd, updatedAt: 2000 },
    { sessionId: first, title: 'Topic', cwd, updatedAt: 1000 },
  ]);
  expect(await listAgentHistory({ ...input, sessionId: first })).toHaveLength(1);
  expect(await listAgentHistory({ ...input, sessionId: '../' + first })).toEqual([]);
});

it('selects one matching Pi session file, rejecting mismatched headers, symlinks and ambiguous ids', async () => {
  const { input, cwd, write, folder } = fixture('pi');
  const sessionId = randomUUID();
  const header = { type: 'session', id: sessionId, cwd };
  const question = { type: 'message', message: { role: 'user', content: 'Sample' } };
  const file = write(sessionId, [header, question, { type: 'session_info', name: 'Name' }]);
  write(randomUUID(), [header, question]);
  const key = { ...input, sessionId };
  expect(await listAgentHistory(key)).toEqual([{ cwd, title: 'Name', sessionId, updatedAt: 1000 }]);
  const dup = join(folder, sessionId + '.jsonl');
  writeFileSync(dup, JSON.stringify(header) + '\n' + JSON.stringify(question));
  expect(await listAgentHistory(key)).toEqual([]);
  unlinkSync(file);
  unlinkSync(dup);
  const external = join(cwd, 'external.jsonl');
  writeFileSync(external, JSON.stringify(header) + '\n' + JSON.stringify(question));
  symlinkSync(external, file);
  expect(await listAgentHistory(key)).toEqual([]);
});

it('limits recent entries and still verifies an older selection', async () => {
  const { input, cwd, write } = fixture('claude');
  const ids = Array.from({length:101}, () => randomUUID());
  ids.forEach((sessionId, i) => write(sessionId, [{ sessionId, cwd, type: 'user', message: { content: 'hello' }}], i+1));
  const recent = await listAgentHistory(input);
  expect(recent).toHaveLength(100);
  expect(recent[0]?.sessionId).toBe(ids[100]);
  const old = ids[0]!;
  expect(await listAgentHistory({ ...input, sessionId: old })).toEqual([
    { sessionId: old, title: 'hello', updatedAt: 1000, cwd },
  ]);
});

it('does not traverse substituted directories or continue a cancelled request', async () => {
  const { input, cwd, folder, home } = fixture('claude');
  const alt = join(home, 'alt');
  mkdirSync(join(alt, 'projects'), { recursive: true });
  symlinkSync(folder, join(alt, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-')));
  input.env.CLAUDE_CONFIG_DIR = alt;
  await expect(listAgentHistory(input)).rejects.toThrow('Unexpected Agent history location');
  await expect(listAgentHistory({ ...input, signal: AbortSignal.abort() })).rejects.toThrow();
  await expect(listAgentHistory({ ...input, agentId: 'unknown' })).rejects.toThrow('Unsupported');
});

it.each(['claude', 'codebuddy'])('checks live %s registrations on both listing and selection, rejecting stale PID reuse', async agentId => {
  const { input, home, cwd, write } = fixture(agentId);
  const sessionId = randomUUID();
  write(sessionId, [agentId === 'claude' ? { sessionId, cwd, type: 'user', message: { content: 'hello' } }
    : { sessionId, cwd, type: 'message', role: 'user', content: 'hello' }]);
  const directory = join(home, '.' + agentId, 'sessions');
  mkdirSync(directory);
  const file = join(directory, process.pid + '.json');
  const started = await processStartedAt(defaultRun, process.pid);
  expect(started).toBeDefined();
  const registration = (start: number) => ({ pid: process.pid, sessionId, cwd, kind: 'interactive',
    ...(agentId === 'claude' ? { procStart: process.platform === 'linux' ? String(start) : new Date(start).toUTCString().replace(' GMT', '') }
      : { processIdentity: { procStartTicks: String(start), procStart: new Date(start + 500).toISOString() } }) });
  writeFileSync(file, JSON.stringify(registration(started!)));
  expect(await listAgentHistory(input)).toMatchObject([{ sessionId, running: true }]);
  expect(await listAgentHistory({ ...input, sessionId })).toMatchObject([{ sessionId, running: true }]);
  for (const invalid of [registration(started! + 10000), { ...registration(started!), cwd: '/' },
    { ...registration(started!), pid: 0 }, { ...registration(started!), sessionId: randomUUID() },
    { pid: process.pid, sessionId, cwd, lastHeartbeat: Date.now() }]) {
    writeFileSync(file, JSON.stringify(invalid));
    expect((await listAgentHistory({ ...input, sessionId }))[0]?.running).toBeUndefined();
  }
});
