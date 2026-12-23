import { createAgentHistory } from '../src/agent-runtime/agentHistory.js';
import { tmpHome } from './tmphome.js';
import { beforeEach, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseClaudeProcs, parsePaneMembership, findOrphans, encodeProjectDir,
  isSessionUuid, lastUserSnippet, resolveSession, scanOrphans,
  etimeToMs, takeoverSessionName, takeoverOrphan,
} from '../src/orphans.js';

const UUID = 'eeeeeeee-0000-0000-0000-000000000005';

const PS = [
  '  4717 72161 S+  02:03:04    ttys010  claude',
  ' 10368 10357 S+  01:00       ttys018  claude --continue',
  '  5572  5561 S+  05:00       ttys036  claude --continue',
  '  9999     1 S   10:00       ??       claude -p "one shot"',  // no tty → not a takeover candidate
  '  8888  1234 S+  10:00       ttys099  node build/claude.js',  // not the claude CLI → ignored
  '  7777  1234 S+  10:00       ttys098  vim claude.md',         // ignored
  '  6666 72161 T   3-04:05:06  ttys010  claude',                // Ctrl-Z suspended → dropped
  '  6667 72161 Z   00:01       ttys010  claude',                // zombie → dropped
].join('\n');

const PANES = [
  '/dev/ttys018|10357',   // pid 10368's parent shell → in tmux
  '/dev/ttys036|5561',    // pid 5572's parent shell → in tmux
  '/dev/ttys000|35089',
].join('\n');

describe('process parsing', () => {
  it('parses live claude CLI processes, dropping stopped/zombie', () => {
    const procs = parseClaudeProcs(PS);
    expect(procs.map((p) => p.pid)).toEqual([4717, 10368, 5572, 9999]); // 6666(T)/6667(Z) dropped
    expect(procs.find((p) => p.pid === 4717)).toMatchObject({ ppid: 72161, tty: 'ttys010' });
    expect(procs.find((p) => p.pid === 9999).tty).toBe(''); // '??' folded to ''
  });

  it('normalizes tmux pane ttys (/dev/ stripped) and collects pane pids', () => {
    const m = parsePaneMembership(PANES);
    expect(m.ttys.has('ttys018')).toBe(true);
    expect(m.pids.has(10357)).toBe(true);
  });

  it('finds only the tty-having claude not in any tmux pane', () => {
    const orphans = findOrphans(parseClaudeProcs(PS), parsePaneMembership(PANES));
    // 10368/5572 are in tmux (tty & ppid match); 9999 has no tty; only 4717 (cwd zxy) is an orphan.
    expect(orphans.map((o) => o.pid)).toEqual([4717]);
  });

  it('treats ppid match as in-tmux even if tty differs', () => {
    const procs = parseClaudeProcs('  111 10357 S+ 01:00 ttysXX  claude');
    const orphans = findOrphans(procs, parsePaneMembership(PANES));
    expect(orphans).toHaveLength(0); // ppid 10357 is a pane shell
  });
});

describe('encoding + validation', () => {
  it('encodes cwd to project dir folding / and _ to -', () => {
    expect(encodeProjectDir('/home/user/handmux'))
      .toBe('-home-user-handmux');
  });
  it('validates session uuids (guards shell injection on takeover)', () => {
    expect(isSessionUuid('4442e3d0-8d46-4cce-9822-b86558f69922')).toBe(true);
    expect(isSessionUuid('foo; rm -rf ~')).toBe(false);
    expect(isSessionUuid('')).toBe(false);
  });
});

describe('lastUserSnippet', () => {
  it('picks the newest user turn, ignoring meta rows, and truncates', () => {
    const tail = [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'first thing' } }),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: 'ok' } }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'the last ask' }] } }),
      JSON.stringify({ type: 'last-prompt', foo: 1 }),
      JSON.stringify({ type: 'ai-title', title: 'x' }),
    ].join('\n');
    expect(lastUserSnippet(tail)).toBe('the last ask');
  });
  it('skips a truncated leading line', () => {
    const tail = 'e":"user"}}\n' + JSON.stringify({ type: 'user', message: { role: 'user', content: 'clean' } });
    expect(lastUserSnippet(tail)).toBe('clean');
  });
});

function seed(projectsDir, cwd, sessionId, { cwdField = cwd, lastUser = 'hi', mtime } = {}) {
  const dir = path.join(projectsDir, encodeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'attachment', cwd: cwdField }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: lastUser } }),
  ].join('\n') + '\n');
  if (mtime) fs.utimesSync(file, mtime / 1000, mtime / 1000);
  return file;
}

describe('resolveSession', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orph-'));
  const projectsDir = path.join(home, 'projects');

  it('resolves newest matching-cwd jsonl → sessionId/snippet/state', async () => {
    const cwd = '/Users/x/proj';
    seed(projectsDir, cwd, 'aaaaaaaa-0000-0000-0000-000000000001', { lastUser: 'old', mtime: 1_000_000 });
    seed(projectsDir, cwd, 'bbbbbbbb-0000-0000-0000-000000000002', { lastUser: 'newest ask', mtime: 5_000_000 });
    const out = await resolveSession(projectsDir, cwd, { now: () => 5_000_000 + 100_000 });
    expect(out.sessionId).toBe('bbbbbbbb-0000-0000-0000-000000000002');
    expect(out.snippet).toBe('newest ask');
    expect(out.state).toBe('idle'); // 100s > busyMs
  });

  it('marks busy when mtime is fresh', async () => {
    const cwd = '/Users/x/fresh';
    seed(projectsDir, cwd, 'cccccccc-0000-0000-0000-000000000003', { mtime: 9_000_000 });
    const out = await resolveSession(projectsDir, cwd, { now: () => 9_000_000 + 2_000 });
    expect(out.state).toBe('busy');
  });

  it('skips a jsonl whose recorded cwd collided onto the same dir', async () => {
    // '/a/b' and '/a-b' both encode to '-a-b'; only the one whose cwd field matches wins.
    seed(projectsDir, '/a-b', 'dddddddd-0000-0000-0000-000000000004', { cwdField: '/a-b', lastUser: 'wrong' });
    const out = await resolveSession(projectsDir, '/a/b', {});
    expect(out.sessionId).toBeUndefined(); // no jsonl records cwd '/a/b'
  });

  it('returns {} when the project dir does not exist', async () => {
    expect(await resolveSession(projectsDir, '/nope/nope', {})).toEqual({});
  });
});

describe('scanOrphans (injected run)', () => {
  it('uses the shared tmux membership for display and skips scans without drivers', async () => {
    const calls = [];
    const run = async cmd => { calls.push(cmd); return cmd === 'ps' ? PS : ''; };
    expect(await scanOrphans({ agents: [], run })).toEqual([]);
    expect(calls).toEqual([]);
    const rows = await scanOrphans({
      run, tmuxMembership: async () => [['/dev/ttys010', '1'], ['', '10357'], ['/dev/ttys036', '0']],
    });
    expect(rows).toEqual([]);
    expect(calls).toEqual(['ps']);
  });

  it('requires positive process and terminal evidence, including every configured backend', async () => {
    const fail = async () => { throw new Error('unavailable'); };
    const run = async cmd => cmd === 'ps' ? PS : cmd === 'tmux' ? PANES : '';
    await expect(scanOrphans({ run, listManagedPanes: fail })).rejects.toThrow();
    await expect(scanOrphans({ run, listManagedPanes: async () => [{ availability: 'unknown' }] })).rejects.toThrow();
    await expect(scanOrphans({ run: async cmd => cmd === 'ps' ? '' : PANES })).rejects.toThrow();
    await expect(scanOrphans({ run, tmuxMembership: fail })).rejects.toThrow();
    await expect(scanOrphans({ run: async (cmd, args) => args.includes('-S') ? fail() : run(cmd),
      tmuxSockets: ['/other'] })).rejects.toThrow();
    const absent = async () => { throw new Error('no server running on /tmp/tmux-501/default'); };
    expect((await scanOrphans({ run, tmuxMembership: absent })).map(row => row.pid)).toEqual([4717, 10368, 5572]);
    expect((await scanOrphans({ run: async cmd => cmd === 'tmux' ? absent() : run(cmd) }))
      .map(row => row.pid)).toEqual([4717, 10368, 5572]);
  });

  it('wires ps+tmux+lsof+jsonl into one orphan row', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orph2-'));
    const projectsDir = path.join(home, 'projects');
    const cwd = '/home/user/zxy';
    seed(projectsDir, cwd, 'eeeeeeee-0000-0000-0000-000000000005', { lastUser: 'refactor parser', mtime: 2_000_000 });
    const calls = [];
    const run = async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'ps') return PS;
      if (cmd === 'tmux') return PANES;
      if (cmd === 'lsof' && args.includes('4717')) return `p4717\nfcwd\nn${cwd}\n`;
      return '';
    };
    const NOW = 2_500_000;
    const rows = await scanOrphans({ run, projectsDir, now: () => NOW });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      pid: 4717, cwd, cwdLabel: 'zxy', state: 'idle',
      sessionId: UUID, snippet: 'refactor parser', suggestedName: 'cc-zxy-1',
    });
    // startedAt = now - etime (4717's etime '02:03:04' = 7384s)
    expect(rows[0].startedAt).toBe(NOW - 7384 * 1000);
    expect(calls).toContainEqual(['tmux', ['list-panes', '-a', '-F', '#{q:pane_tty}|#{q:pane_pid}']]);
  });

  it('excludes a running Agent in a freshly identified local terminal', async () => {
    const run = async (cmd) => cmd === 'ps' ? PS : cmd === 'tmux' ? PANES : '';
    const rows = await scanOrphans({
      run,
      listManagedPanes: async () => [{ foregroundPid: 4717 }],
    });
    expect(rows).toEqual([]);
  });
});

describe('etimeToMs', () => {
  it('parses MM:SS, HH:MM:SS, DD-HH:MM:SS', () => {
    expect(etimeToMs('01:00')).toBe(60_000);
    expect(etimeToMs('02:03:04')).toBe(7384_000);
    expect(etimeToMs('3-04:05:06')).toBe((3 * 86400 + 4 * 3600 + 5 * 60 + 6) * 1000);
    expect(etimeToMs('')).toBe(0);
  });
});

describe('takeoverSessionName', () => {
  it('produces a valid tmux session name within 16 chars', () => {
    expect(takeoverSessionName('zxy', 1)).toBe('cc-zxy-1');
    expect(takeoverSessionName('a-very-long-basename', 2)).toMatch(/^cc-[A-Za-z0-9]{1,8}-2$/);
    expect(takeoverSessionName('', 1)).toBe('cc-cc-1');
    expect(takeoverSessionName('!!!', 1)).toBe('cc-cc-1'); // non-alnum stripped
  });
});

describe('takeoverOrphan', () => {
  it('joins only the fixed driver resume arguments for the legacy startup string path', async () => {
    const commands = fakeCommands({ paneCmds: ['claude'] });
    let startup;
    const launch = commands.launchAgentPane;
    commands.launchAgentPane = async (...args) => { startup = args; return launch(...args); };
    await takeoverOrphan({ commands, scanOpts: { home }, processContext, scanFn: async () => [orphan], delay: async () => {}, pollTries: 1 }, {
      pid: orphan.pid, sessionId: orphan.sessionId, kill: false,
    });
    expect(startup).toEqual([expect.any(String), orphan.cwd, 'claude', `claude --resume ${orphan.sessionId}`]);
  });

  const orphan = { pid: 4717, sessionId: UUID, cwd: '/home/user/zxy', cwdLabel: 'zxy' };
  const nap = () => Promise.resolve();
  let home;
  const register = (pid, sessionId, procStart = '12') => {
    const folder = path.join(home, '.claude', 'sessions');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, pid + '.json'), JSON.stringify({
      pid, sessionId, cwd: orphan.cwd, kind: 'interactive', procStart,
    }));
  };
  beforeEach(() => {
    home = tmpHome('orphan-source-');
    seed(path.join(home, '.claude', 'projects'), orphan.cwd, UUID, { mtime: 2_000_000 });
    register(orphan.pid, UUID);
    register(11, UUID);
  });
  const inspectProcess = async pid => ({ pid, startedAt: 12 });
  const processContext = { inspectProcess, inspectForegroundFresh: async () => ({ pid: 11, startedAt: 12, tty: '/dev/pts/11' }) };

  function fakeCommands({ paneCmds, existing = [{ id: '$1', name: 'jly' }], created }) {
    let poll = 0;
    return {
      listSessions: async () => existing,
      launchAgentPane: async name => {
        created?.push(name);
        return { session: '$9', window: '@9', pane: '%9', name, epoch: '1:1' };
      },
      readAgentLaunchPane: async () => {
        const command = paneCmds[Math.min(poll++, paneCmds.length - 1)];
        return command ? { command, tty: '' } : null;
      },
    };
  }

  describe('manual handoff', () => {
    const row = { ...orphan, agent: 'claude', tty: 'ttys010' };
    const request = { ...row, manual: true, kill: true, processStart: 12, name: 'chosen' };
    function fixture() {
      fs.unlinkSync(path.join(home, '.claude', 'sessions', orphan.pid + '.json'));
      const killed = [], launched = [], reads = [];
      const commands = fakeCommands({ paneCmds: ['claude'] });
      const foreground = { pid: orphan.pid, startedAt: 12, tty: row.tty, commandLine: 'claude', executable: '/bin/claude' };
      const users = [];
      const agentHistory = createAgentHistory({
        supports: () => true, active: () => [], bound: () => users,
        read: async input => { reads.push(input); return [{ sessionId: UUID, cwd: row.cwd, title: 'history', updatedAt: 1 }]; },
        terminalCommand: entry => 'verified ' + entry.sessionId,
      });
      const options = {
        agentHistory, scanOpts: { home }, scanFn: async () => [row],
        processContext: { ...processContext, inspectForegroundGroupFresh: async () => [foreground] },
        commands: { ...commands, launchAgentPane: async (...args) => {
          launched.push(args.slice(0, 4));
          const receipt = await commands.launchAgentPane(...args);
          args[5]?.();
          return receipt;
        } },
        delay: nap, pollTries: 1, killProc: pid => killed.push(pid),
      };
      return { options, users, killed, launched, reads, foreground };
    }
    it('requires an explicit choice, a verified interactive source and no conflicting registration', async () => {
      const { options, launched, killed, foreground } = fixture();
      for (const change of [{ kill: false }, { kill: undefined }, { processStart: undefined }, { processStart: 13 },
        { agent: 'codex' }, { cwd: '/other' }, { manual: false }]) {
        expect((await takeoverOrphan(options, { ...request, ...change })).status).toBeGreaterThanOrEqual(400);
      }
      foreground.commandLine = 'claude --print';
      expect((await takeoverOrphan(options, request)).status).toBe(409);
      foreground.commandLine = 'claude';
      for (const start of ['12', '14']) {
        register(orphan.pid, UUID, start);
        expect((await takeoverOrphan(options, request)).status).toBe(409);
      }
      expect(launched).toEqual([]);
      expect(killed).toEqual([]);
    });
    it('checks history for the actual destination and only terminates after exact confirmation', async () => {
      const { options, launched, killed, reads, users } = fixture();
      const session = { id: '$1', epoch: '1:1', name: 'work' };
      options.sessionForWrite = async () => session;
      const target = { mode: 'window', session: '$1', expected: session };
      users.push({ agentId: 'claude', sessionId: UUID });
      await expect(takeoverOrphan(options, { ...request, target })).rejects.toMatchObject({ code: 'AGENT_HISTORY_CONFLICT' });
      expect(launched).toEqual([]);
      users.pop();
      options.delay = async () => expect(killed).toEqual([]);
      expect(await takeoverOrphan(options, { ...request, target })).toMatchObject({ killed: true, agentUp: true });
      expect(launched).toEqual([[session, row.cwd, 'claude', 'verified ' + UUID]]);
      expect(reads.at(-1)).toMatchObject({ target: { tmuxSession: '$1' }, cwd: row.cwd, sessionId: UUID });
      expect(killed).toEqual([orphan.pid]);
    });
    it('releases the reservation after a definite name collision and retries an automatic name', async () => {
      const { options, launched } = fixture();
      const create = options.commands.launchAgentPane;
      options.commands.launchAgentPane = async (...args) => {
        if (args[0] === 'cc-zxy-1') throw new Error('duplicate session: cc-zxy-1');
        return create(...args);
      };
      expect(await takeoverOrphan(options, { ...request, name: '' })).toMatchObject({ killed: true });
      expect(launched[0][0]).toBe('cc-zxy-2');
    });
    it.each(['switched', 'wrong target', 'aborted', 'managed', 'reused'])('retains source after launch if %s', async reason => {
      const { options, launched, killed, foreground } = fixture();
      const abort = new AbortController();
      options.signal = abort.signal;
      let managed = false;
      options.scanFn = async () => managed ? [] : [row];
      options.delay = async () => {
        if (reason === 'switched') register(orphan.pid, UUID);
        if (reason === 'wrong target') register(11, '11111111-2222-3333-4444-555555555555');
        if (reason === 'aborted') abort.abort();
        if (reason === 'managed') managed = true;
        if (reason === 'reused') foreground.startedAt++;
      };
      expect(await takeoverOrphan(options, request)).toMatchObject({ killed: false });
      expect(launched[0][0]).toBe('chosen');
      expect(killed).toEqual([]);
    });
  });

  it('never launches or kills without a fresh complete scan, even when display evidence is supplied', async () => {
    const created = [], killed = [];
    const projectsDir = path.join(home, '.claude', 'projects');
    try {
      seed(projectsDir, orphan.cwd, UUID, { lastUser: 'hello', mtime: 2_000_000 });
      let verified = false, reads = 0;
      const options = {
        processContext, commands: fakeCommands({ paneCmds: ['claude'], created }),
        scanOpts: {
          projectsDir,
          tmuxMembership: async () => { throw new Error('stale display accessed'); },
          run: async command => command === 'tmux' ? PANES : command === 'ps' ? PS : 'n' + orphan.cwd,
          listManagedPanes: async () => {
            reads++;
            if (!verified) throw new Error('unavailable');
            verified = false;
            return [];
          },
        },
        delay: nap, killProc: pid => killed.push(pid),
      };
      await expect(takeoverOrphan(options, orphan)).resolves.toMatchObject({ status: 503 });
      expect(created).toEqual([]);
      verified = true;
      await expect(takeoverOrphan(options, orphan)).resolves.toMatchObject({ killed: false, agentUp: true });
      expect(created).toHaveLength(1);
      expect(reads).toBe(3);
      expect(killed).toEqual([]);
    } finally { fs.rmSync(projectsDir, { recursive: true, force: true }); }
  });

  it('checks the exact file for activity immediately before launch but not after the destination can write', async () => {
    const created = [], killed = [];
    const projects = path.join(home, '.claude', 'projects');
    const touch = () => seed(projects, orphan.cwd, UUID);
    const options = {
      scanOpts: { home }, processContext, commands: fakeCommands({ paneCmds: ['claude'], created }),
      scanFn: async () => [orphan], delay: async () => touch(), killProc: pid => killed.push(pid),
    };
    touch();
    expect(await takeoverOrphan(options, orphan)).toMatchObject({ status: 409, code: 'ORPHAN_SOURCE_UNVERIFIED' });
    expect(created).toEqual([]);
    seed(projects, orphan.cwd, UUID, { mtime: 2_000_000 });
    expect(await takeoverOrphan(options, orphan)).toMatchObject({ killed: true });
    expect(killed).toEqual([orphan.pid]);
  });

  it('spawns a new session, confirms claude up, then SIGTERMs the original', async () => {
    const killed = [];
    const out = await takeoverOrphan({
      scanOpts: { home },
      processContext, commands: fakeCommands({ paneCmds: ['zsh', 'zsh', 'claude'] }), // shell → shell → claude up
      scanFn: async () => [orphan],
      killProc: (pid, sig) => killed.push([pid, sig]),
      delay: nap,
    }, { pid: 4717, sessionId: UUID, kill: true });
    expect(out).toMatchObject({ session: '$9', name: 'cc-zxy-1', window: '@9', pane: '%9', claudeUp: true, killed: true });
    expect(killed).toEqual([[4717, 'SIGTERM']]);
  });

  it('does not start another writer for an unverified directory match, even with kill disabled', async () => {
    for (const mismatch of [{ session: '11111111-2222-3333-4444-555555555555' }, { session: UUID, start: '14' }]) {
      register(orphan.pid, mismatch.session, mismatch.start);
      const created = [];
      const result = await takeoverOrphan({
        scanOpts: { home }, processContext, commands: fakeCommands({ paneCmds: ['claude'], created }),
        scanFn: async () => [orphan], delay: nap, pollTries: 1,
      }, { ...orphan, kill: false });
      expect(result).toMatchObject({ status: 409, code: 'ORPHAN_SOURCE_UNVERIFIED' });
      expect(created).toEqual([]);
    }
  });

  it('preserves a created destination and never signals the source after a stalled recheck is cancelled', async () => {
    const abort = new AbortController();
    const killed = [];
    let reads = 0;
    let release;
    const target = await processContext.inspectForegroundFresh();
    const out = await takeoverOrphan({
      scanOpts: { home }, commands: fakeCommands({ paneCmds: ['claude'] }),
      processContext: { inspectProcess, inspectForegroundFresh: async () => {
        if (++reads === 1) return target;
        abort.abort();
        return new Promise(resolve => { release = resolve; });
      } },
      signal: abort.signal, scanFn: async () => [orphan], delay: nap, killProc: pid => killed.push(pid),
    }, orphan);
    expect(out).toMatchObject({ pane: '%9', killed: false });
    release(target);
    await new Promise(resolve => setImmediate(resolve));
    expect(killed).toEqual([]);
  });

  it('keeps the source when it switches conversations during launch', async () => {
    const killed = [];
    const result = await takeoverOrphan({
      scanOpts: { home }, processContext, commands: fakeCommands({ paneCmds: ['claude'] }),
      scanFn: async () => [orphan], delay: async () => register(orphan.pid, '11111111-2222-3333-4444-555555555555'),
      pollTries: 1, killProc: pid => killed.push(pid),
    }, orphan);
    expect(result).toMatchObject({ killed: false, agentUp: true });
    expect(killed).toEqual([]);
  });

  it('keeps the source when the destination runs the expected agent but another conversation', async () => {
    register(11, '11111111-2222-3333-4444-555555555555');
    const killed = [];
    const result = await takeoverOrphan({
      scanOpts: { home },
      commands: fakeCommands({ paneCmds: ['claude'] }),
      processContext: { inspectProcess, inspectForegroundFresh: async () => ({
        pid: 11, startedAt: 12, tty: '/dev/pts/11', commandLine: 'claude --resume 11111111-2222-3333-4444-555555555555',
      }) },
      scanFn: async () => [orphan], delay: nap, pollTries: 1, killProc: pid => killed.push(pid),
    }, orphan);
    expect(result).toMatchObject({ killed: false, agentUp: false });
    expect(killed).toEqual([]);
  });

  it('does NOT kill when the resumed claude never comes up', async () => {
    const killed = [];
    const out = await takeoverOrphan({
      scanOpts: { home },
      processContext, commands: fakeCommands({ paneCmds: ['zsh'] }), // stays a shell forever
      scanFn: async () => [orphan],
      killProc: (pid, sig) => killed.push([pid, sig]),
      delay: nap, pollTries: 3,
    }, { pid: 4717, sessionId: UUID, kill: true });
    expect(out.claudeUp).toBe(false);
    expect(out.killed).toBe(false);
    expect(killed).toEqual([]);
  });

  it.each([['vim', 'vim'], ['node', 'node'], ['codex', 'codex'], ['claude', null], ['claude', 'vim']])(
    'preserves the original when the target cannot be verified (%s then %s)', async (first, second) => {
      const killed = [];
      const result = await takeoverOrphan({
        scanOpts: { home },
        processContext, commands: fakeCommands({ paneCmds: [first, second] }),
        scanFn: async () => [orphan], pollTries: 1, delay: nap, killProc: pid => killed.push(pid),
      }, { ...orphan, target: { mode: 'new' } });
      if (second === null) expect(result.code).toBe('ORPHAN_TARGET_INVALID');
      else expect(result.killed).toBe(false);
      expect(killed).toEqual([]);
    });

  it.each([{ pid: 12 }, { startedAt: 14 }, { startedAt: undefined }])(
    'preserves the original when the same Agent changes process generation (%j)', async replacement => {
      const killed = [];
      let probes = 0;
      const result = await takeoverOrphan({
        scanOpts: { home },
        commands: fakeCommands({ paneCmds: ['claude'] }),
        processContext: { inspectProcess, inspectForegroundFresh: async () => ({ pid: 11, startedAt: 12, ...(probes++ ? replacement : {}) }) },
        scanFn: async () => [orphan], pollTries: 1, delay: nap, killProc: pid => killed.push(pid),
      }, orphan);
      expect(result).toMatchObject({ agentUp: true, killed: false });
      expect(killed).toEqual([]);
    });

  it('respects kill:false (takeover without killing)', async () => {
    const killed = [];
    const out = await takeoverOrphan({
      scanOpts: { home },
      processContext, commands: fakeCommands({ paneCmds: ['claude'] }),
      scanFn: async () => [orphan],
      killProc: (pid, sig) => killed.push([pid, sig]),
      delay: nap,
    }, { pid: 4717, sessionId: UUID, kill: false });
    expect(out.claudeUp).toBe(true);
    expect(out.killed).toBe(false);
    expect(killed).toEqual([]);
  });

  it('preserves an explicit name including repeated and trailing hyphens', async () => {
    const created = [];
    const out = await takeoverOrphan({
      scanOpts: { home },
      processContext, commands: fakeCommands({ paneCmds: ['claude'], created }),
      scanFn: async () => [orphan], delay: nap,
    }, { ...orphan, kill: false, name: 'My--Work-' });
    expect(created).toEqual(['My--Work-']);
    expect(out).toMatchObject({ name: 'My--Work-' });
  });

  it.each(['My Work!!', ' work', 'work ', ' ', 'a'.repeat(17), 42, null])('rejects invalid names without launching (%j)', async name => {
    const out = await takeoverOrphan({ commands: {}, scanFn: async () => [orphan] }, { ...orphan, name });
    expect(out).toMatchObject({ status: 400, code: 'ORPHAN_NAME_INVALID' });
  });

  it('does not rename or launch when a typed name is taken', async () => {
    const created = [];
    const out = await takeoverOrphan({
      scanOpts: { home },
      processContext, commands: fakeCommands({ paneCmds: ['claude'], created }),
      scanFn: async () => [orphan], delay: nap,
    }, { ...orphan, kill: false, name: 'jly' });
    expect(created).toEqual([]);
    expect(out).toMatchObject({ status: 409, code: 'ORPHAN_NAME_TAKEN' });
  });

  it.each(['', 'cc-zxy-2'])('only retries an automatic name after a creation race (%j)', async name => {
    const attempts = [];
    const commands = fakeCommands({ paneCmds: ['claude'], existing: [{ name: 'cc-zxy-1' }] });
    const launch = commands.launchAgentPane;
    commands.launchAgentPane = async candidate => {
      attempts.push(candidate);
      if (attempts.length === 1) throw new Error('duplicate session: ' + candidate + '\n');
      return launch(candidate);
    };
    const out = await takeoverOrphan({
      scanOpts: { home },
      processContext, commands, scanFn: async () => [orphan], delay: nap,
    }, { ...orphan, kill: false, name });
    expect(attempts).toEqual(name ? ['cc-zxy-2'] : ['cc-zxy-2', 'cc-zxy-3']);
    expect(out).toMatchObject(name ? { status: 409, code: 'ORPHAN_NAME_TAKEN' } : { name: 'cc-zxy-3' });
  });

  it('falls back to the generated name when no name is sent', async () => {
    const created = [];
    await takeoverOrphan({
      scanOpts: { home }, processContext, commands: fakeCommands({ paneCmds: ['claude'], created }),
      scanFn: async () => [orphan], delay: nap,
    }, { pid: 4717, sessionId: UUID, kill: false });
    expect(created).toEqual(['cc-zxy-1']);
  });

  it('rejects a non-UUID sessionId (shell-injection guard)', async () => {
    const out = await takeoverOrphan({ commands: {}, scanFn: async () => [] },
      { pid: 4717, sessionId: 'x; rm -rf ~', kill: true });
    expect(out).toMatchObject({ status: 400 });
  });

  it('409s when the pid is no longer an orphan', async () => {
    const out = await takeoverOrphan({ commands: {}, scanFn: async () => [] },
      { pid: 4717, sessionId: UUID, kill: true });
    expect(out).toMatchObject({ status: 409 });
  });

  it('409s when the pid now maps to a different session', async () => {
    register(orphan.pid, 'ffffffff-0000-0000-0000-000000000000');
    const out = await takeoverOrphan({ commands: fakeCommands({ paneCmds: [] }), scanOpts: {home}, processContext, scanFn: async () => [orphan] },
      { pid: 4717, sessionId: UUID, kill: true });
    expect(out).toMatchObject({ status: 409 });
  });

  it('keeps absent legacy agent as Claude but rejects an explicit unknown agent id', async () => {
    const commands = fakeCommands({ paneCmds: ['claude'] });
    const out = await takeoverOrphan({
      scanOpts: { home },
      commands,
      scanFn: async () => [{ ...orphan, agent: 'future-agent' }],
      delay: nap,
    }, { pid: 4717, sessionId: UUID, kill: false });
    expect(out).toEqual({ error: 'unknown agent', status: 409 });
  });
});
