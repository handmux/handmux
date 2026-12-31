import { realpathSync } from 'node:fs';
import { tmpHome } from './tmphome.js';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFile as _execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  isPaneId, isWindowId, isSessionId, isValidSessionName,
  listSessions, listWindows, listPanes, listPaneIds, capturePane,
  paneInfo, paneLocation, sendText, sendHexInput, sendEnter, sendKey,
  openPaneOutputCapture,
  resizeWindow, resizePane, restoreWindowSize, newSession, paneCurrentPath, newWindow,
  renameSession, renameWindow, sessionWindowCount, killWindow, transferWindow, swapWindows, wheelSeq, sendWheel,
  splitPane, windowPaneCount, killPane, runPaneCommand, listAllPanes,
} from '../src/tmux/commands.js';
import { codexExitNoticeSessionId } from '../src/agents/codexExitNotice.js';

const execFile = promisify(_execFile);
const SES = `twtest_${process.pid}`;
let hasTmux = true;

beforeAll(async () => {
  try { await execFile('tmux', ['-V']); } catch { hasTmux = false; return; }
  await execFile('tmux', ['new-session', '-d', '-s', SES, '-x', '80', '-y', '24']);
});
afterAll(async () => {
  if (hasTmux) { try { await execFile('tmux', ['kill-session', '-t', SES]); } catch {} }
});

describe('id validators', () => {
  it('validates ids', () => {
    expect(isPaneId('%1')).toBe(true);
    expect(isPaneId('1')).toBe(false);
    expect(isWindowId('@3')).toBe(true);
    expect(isSessionId('$0')).toBe(true);
    expect(isSessionId('main')).toBe(false);
  });
});

describe('tmux commands (integration)', () => {
  it('captures only post-interrupt output from non-current inline and alternate-screen windows', async () => {
    if (!hasTmux) return;
    const session = (await listSessions()).find((candidate) => candidate.name === SES);
    const window = (await listWindows(session.id))[0];
    const activePane = window.activePaneId;
    for (const mode of ['inline', 'alternate']) {
      const id = mode === 'inline'
        ? '11111111-1111-1111-1111-111111111111'
        : '22222222-2222-2222-2222-222222222222';
      const { stdout } = await execFile('tmux', [
        'new-window', '-d', '-P', '-F', '#{pane_id}', '-t', session.id,
      ]);
      const pane = stdout.trim();
      const source = [
        `const alt=${mode === 'alternate'};`,
        "if(alt)process.stdout.write('\\x1b[?1049h');",
        "process.stdout.write('CONTROL_READY\\n');",
        'process.stdin.setRawMode(true);process.stdin.resume();',
        "process.stdin.on('data',data=>{if(!data.includes(3))return;process.stdout.write((alt?'\\x1b[?1049l':'')",
        `+'Token usage: total=10 input=9 output=1\\r\\nTo continue this session, run codex resume, then select Test (${id})\\r\\n');`,
        'process.exit(0)});setInterval(()=>{},1000)',
      ].join('');
      const command = `node -e "eval(Buffer.from('${Buffer.from(source).toString('base64')}',`
        + "'base64').toString())\"";
      try {
        await sendText(pane, command);
        await sendEnter(pane);
        let ready = false;
        for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          const info = await paneInfo(pane);
          ready = info.altScreen === (mode === 'alternate');
          if (mode === 'inline') {
            ready = ready && (await capturePane(pane, 10)).includes('CONTROL_READY');
          }
        }
        expect(ready).toBe(true);

        const output = await openPaneOutputCapture(pane);
        try {
          await output.sendKey('C-c');
          let sessionId = null;
          for (let attempt = 0; attempt < 50 && !sessionId; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            sessionId = codexExitNoticeSessionId(output.outputFrames());
          }
          expect(sessionId, output.output()?.toString('utf8') || 'no fresh output').toBe(id);
        } finally {
          output.close();
        }
        const currentWindow = (await listWindows(session.id)).find((item) => item.active);
        expect(currentWindow?.id).toBe(window.id);
        expect(currentWindow?.activePaneId).toBe(activePane);
      } finally {
        try { await execFile('tmux', ['kill-pane', '-t', pane]); } catch {}
      }
    }
  }, 20_000);

  it('lists the test session, its window and pane', async () => {
    if (!hasTmux) return;
    const sessions = await listSessions();
    const s = sessions.find((x) => x.name === SES);
    expect(s).toBeTruthy();
    expect(isSessionId(s.id)).toBe(true);

    const windows = await listWindows(s.id);
    expect(windows.length).toBeGreaterThan(0);
    expect(isWindowId(windows[0].id)).toBe(true);
    expect(windows[0].width).toBe(80);
    expect(windows[0].height).toBe(24);

    const panes = await listPanes(windows[0].id);
    expect(panes.length).toBeGreaterThan(0);
    expect(isPaneId(panes[0].id)).toBe(true);
    expect(panes[0].width).toBe(80);
    expect(windows[0].activePaneId).toBe(panes.find((pane) => pane.active).id);
  });

  it('listPanes includes an absolute cwd for each pane', async () => {
    if (!hasTmux) return;
    const sessions = await listSessions();
    const s = sessions.find((x) => x.name === SES);
    const windows = await listWindows(s.id);
    const panes = await listPanes(windows[0].id);
    expect(panes.length).toBeGreaterThan(0);
    expect(typeof panes[0].cwd).toBe('string');
    expect(panes[0].cwd.startsWith('/')).toBe(true);
  });

  it('listAllPanes can scope the tmux read to one session', async () => {
    if (!hasTmux) return;
    const session = (await listSessions()).find((candidate) => candidate.name === SES);
    const windows = await listWindows(session.id);
    const scoped = await listAllPanes(session.id);
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.every((pane) => windows.some((window) => window.id === pane.windowId))).toBe(true);
    // The no-target form remains the reconciliation form and includes the scoped rows.
    const all = await listAllPanes();
    expect(all).toEqual(expect.arrayContaining(scoped));
  });

  it('listPanes includes each pane left/top so a split can be reconstructed', async () => {
    if (!hasTmux) return;
    const s = (await listSessions()).find((x) => x.name === SES);
    const w0 = (await listWindows(s.id))[0];
    const anchor = (await listPanes(w0.id))[0].id;
    try {
      // -h = side-by-side, so the second pane starts at a non-zero left.
      await execFile('tmux', ['split-window', '-h', '-d', '-t', anchor]);
      const panes = await listPanes(w0.id);
      expect(panes.length).toBe(2);
      for (const p of panes) {
        expect(Number.isInteger(p.left)).toBe(true);
        expect(Number.isInteger(p.top)).toBe(true);
      }
      // one pane hugs the left edge, the other is pushed right
      expect(Math.min(...panes.map((p) => p.left))).toBe(0);
      expect(Math.max(...panes.map((p) => p.left))).toBeGreaterThan(0);
    } finally {
      // kill every pane we added, leaving the window single-pane for other tests
      const extra = (await listPanes(w0.id)).filter((p) => p.id !== anchor);
      for (const p of extra) { try { await execFile('tmux', ['kill-pane', '-t', p.id]); } catch {} }
    }
  });

  it('captures history and round-trips send-keys', async () => {
    if (!hasTmux) return;
    const s = (await listSessions()).find((x) => x.name === SES);
    const w = (await listWindows(s.id))[0];
    const pane = (await listPanes(w.id))[0].id;

    await sendText(pane, 'echo HELLO_TWTEST');
    await sendEnter(pane);
    await new Promise((r) => setTimeout(r, 400));

    const ansi = await capturePane(pane, 100);
    expect(ansi).toContain('HELLO_TWTEST');

    const outLine = ansi.split('\n').find((l) => l.includes('HELLO_TWTEST')).replace(/\x1b\[[0-9;]*m/g, '');
    expect(outLine.replace(/\s+$/, '')).toContain('HELLO_TWTEST');

    const info = await paneInfo(pane);
    expect(info.width).toBe(80);
    expect(info.height).toBe(24);
    expect(info.altScreen).toBe(false); // a plain shell isn't on the alternate screen…
    expect(info.mouseAware).toBe(false); // …nor is it reporting mouse
  });

  it('sendText uses an explicit bracketed-paste boundary when the pane requests it', async () => {
    if (!hasTmux) return;
    const s = (await listSessions()).find((x) => x.name === SES);
    const w = (await listWindows(s.id))[0];
    const recorderSource = "process.stdout.write('\\x1b[?2004hRECORDER_ACTIVE\\n');let b=Buffer.alloc(0),t;process.stdin.on('data',d=>{b=Buffer.concat([b,d]);clearTimeout(t);t=setTimeout(()=>{process.stdout.write('INPUTHEX:'+b.toString('hex')+'\\n\\x1b[?2004l',()=>process.exit())},100)})";
    const recorder = `node -e "eval(Buffer.from('${Buffer.from(recorderSource).toString('base64')}','base64').toString())"; sleep 5`;
    const { stdout } = await execFile('tmux', [
      'split-window', '-d', '-P', '-F', '#{pane_id}', '-t', w.id, recorder,
    ]);
    const pane = stdout.trim();
    try {
      let ansi = '';
      for (let i = 0; i < 30 && !ansi.includes('RECORDER_ACTIVE'); i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        ansi = await capturePane(pane, 20);
      }
      expect(ansi).toContain('RECORDER_ACTIVE');

      await sendText(pane, 'PASTE_BOUNDARY');
      await sendEnter(pane);
      for (let i = 0; i < 30 && !ansi.includes('INPUTHEX:'); i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        ansi = await capturePane(pane, 20);
      }
      expect(ansi).toContain(
        `INPUTHEX:${Buffer.from('\u001b[200~PASTE_BOUNDARY\u001b[201~').toString('hex')}`,
      );
    } finally {
      try { await execFile('tmux', ['kill-pane', '-t', pane]); } catch {}
    }
  });

  it('sendHexInput writes UTF-8 and control bytes in order', async () => {
    if (!hasTmux) return;
    const s = (await listSessions()).find((x) => x.name === SES);
    const w = (await listWindows(s.id))[0];
    const pane = (await listPanes(w.id))[0].id;

    await sendText(
      pane,
      "stty raw -echo; node -e \"process.stdout.write(String.fromCharCode(84,87,72,69,88,95,82,69,65,68,89,10));process.stdin.once('data',d=>{console.log(d.toString('hex'));process.stdin.pause()})\"; stty sane",
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    await sendEnter(pane);
    let output = '';
    for (let i = 0; i < 50 && !output.includes('TWHEX_READY'); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      output = await capturePane(pane, 20);
    }
    expect(output).toContain('TWHEX_READY');
    await sendHexInput(pane, 'e4bda0e5a5bd0d');
    for (let i = 0; i < 50 && !output.includes('e4bda0e5a5bd0d'); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      output = await capturePane(pane, 20);
    }
    expect(output).toContain('e4bda0e5a5bd0d');
  }, 15_000);

  it('sendHexInput lets interactive programs handle navigation and edit keys', async () => {
    if (!hasTmux) return;
    const session = (await listSessions()).find((candidate) => candidate.name === SES);
    const window = (await listWindows(session.id))[0];
    const { stdout } = await execFile('tmux', [
      'split-window', '-d', '-P', '-F', '#{pane_id}', '-t', window.id,
      'env PS1=KEYTEST: bash --noprofile --norc -i',
    ]);
    const pane = stdout.trim();
    try {
      let screen = '';
      for (let attempt = 0; attempt < 30 && !screen.includes('KEYTEST:'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        screen = await capturePane(pane, 20);
      }
      expect(screen).toContain('KEYTEST:');

      await sendHexInput(pane, '616263'); // abc
      await sendHexInput(pane, '1b5b44'); // Left
      await sendHexInput(pane, '7f'); // Backspace removes b, leaving ac
      for (let attempt = 0; attempt < 30 && !screen.includes('KEYTEST:ac'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        screen = await capturePane(pane, 20);
      }
      expect(screen).toContain('KEYTEST:ac');
      expect(screen).not.toContain('^[[D^?');

      await sendHexInput(pane, '1b5b337e'); // Delete removes c, leaving a
      for (let attempt = 0; attempt < 30 && !screen.includes('KEYTEST:a '); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        screen = await capturePane(pane, 20);
      }
      expect(screen).toContain('KEYTEST:a ');

      await sendHexInput(pane, '6263'); // append bc
      await sendKey(pane, 'Home');
      await sendHexInput(pane, '58'); // X at beginning
      for (let attempt = 0; attempt < 30 && !screen.includes('KEYTEST:Xabc'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        screen = await capturePane(pane, 20);
      }
      expect(screen).toContain('KEYTEST:Xabc');

      await sendKey(pane, 'End');
      await sendHexInput(pane, '59'); // Y at end
      for (let attempt = 0; attempt < 30 && !screen.includes('KEYTEST:XabcY'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        screen = await capturePane(pane, 20);
      }
      expect(screen).toContain('KEYTEST:XabcY');
    } finally {
      try { await execFile('tmux', ['kill-pane', '-t', pane]); } catch {}
    }
  }, 10_000);

  it('preserves common navigation sequences through tmux', async () => {
    if (!hasTmux) return;
    const session = (await listSessions()).find((candidate) => candidate.name === SES);
    const window = (await listWindows(session.id))[0];
    const sequences = [
      { hex: '1b5b317e', key: 'Home' }, { hex: '1b5b347e', key: 'End' },
      { hex: '1b5b357e' }, { hex: '1b5b367e' }, // PageUp, PageDown
      { hex: '1b5b327e' }, { hex: '1b5b337e' }, // Insert, Delete
      { hex: '1b5b41' }, { hex: '1b5b42' }, { hex: '1b5b43' }, { hex: '1b5b44' }, // arrows
      { hex: '7f' }, { hex: '09' }, { hex: '1b' }, // Backspace, Tab, Escape
    ];
    const expected = sequences.map(({ hex }) => hex).join('');
    const recorderSource = [
      'process.stdin.setRawMode(true);process.stdin.resume();',
      'process.stdout.write("NAV_READY\\n");',
      'const parts=[];let length=0;',
      'process.stdin.on("data",data=>{parts.push(data);length+=data.length;',
      `if(length>=${expected.length / 2}){process.stdout.write("NAV_OK:"+(Buffer.concat(parts).toString("hex")==="${expected}")+"\\n");`,
      'process.stdin.pause();setInterval(()=>{},1000)}});',
    ].join('');
    const command = `node -e "eval(Buffer.from('${Buffer.from(recorderSource).toString('base64')}',`
      + "'base64').toString())\"";
    const { stdout } = await execFile('tmux', [
      'split-window', '-d', '-P', '-F', '#{pane_id}', '-t', window.id, command,
    ]);
    const pane = stdout.trim();
    try {
      let screen = '';
      for (let attempt = 0; attempt < 30 && !screen.includes('NAV_READY'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        screen = await capturePane(pane, 20);
      }
      expect(screen).toContain('NAV_READY');
      for (const { hex, key } of sequences) {
        if (key) await sendKey(pane, key);
        else await sendHexInput(pane, hex);
      }
      for (let attempt = 0; attempt < 30 && !screen.includes('NAV_OK:'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        screen = await capturePane(pane, 20);
      }
      expect(screen).toContain('NAV_OK:true');
    } finally {
      try { await execFile('tmux', ['kill-pane', '-t', pane]); } catch {}
    }
  }, 10_000);

  it('sendHexInput keeps large desktop input on the buffer transport', async () => {
    if (!hasTmux) return;
    const session = (await listSessions()).find((candidate) => candidate.name === SES);
    const window = (await listWindows(session.id))[0];
    const payload = Buffer.alloc(8_000, 0x78);
    const recorderSource = [
      'process.stdin.setRawMode(true);process.stdin.resume();',
      'process.stdout.write("BULK_READY\\n");',
      'let length=0,valid=true;',
      'process.stdin.on("data",data=>{length+=data.length;',
      'valid=valid&&data.every(byte=>byte===120);',
      'if(length>=8000){process.stdout.write(`BULK_OK:${valid&&length===8000}\\n`);',
      'process.stdin.pause();setInterval(()=>{},1000)}});',
    ].join('');
    const command = `node -e "eval(Buffer.from('${Buffer.from(recorderSource).toString('base64')}',`
      + "'base64').toString())\"";
    const { stdout } = await execFile('tmux', [
      'split-window', '-d', '-P', '-F', '#{pane_id}', '-t', window.id, command,
    ]);
    const pane = stdout.trim();
    try {
      let screen = '';
      for (let attempt = 0; attempt < 30 && !screen.includes('BULK_READY'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        screen = await capturePane(pane, 20);
      }
      expect(screen).toContain('BULK_READY');
      await sendHexInput(pane, payload.toString('hex'));
      for (let attempt = 0; attempt < 50 && !screen.includes('BULK_OK:'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        screen = await capturePane(pane, 20);
      }
      expect(screen).toContain('BULK_OK:true');
    } finally {
      try { await execFile('tmux', ['kill-pane', '-t', pane]); } catch {}
    }
  }, 10_000);

  // Named guard for the tmux capture behaviours the terminal rendering depends on (CLAUDE.md). If a tmux
  // version changes these, this fails loudly here instead of as a mysterious mobile-render glitch. Deep
  // scroll/BCE/shaded-bg behaviour is covered separately by web/test/terminalRefresh.test.js (real bytes).
  it('capture-pane keeps SGR (-e) and trailing whitespace (-N) — rendering depends on these', async () => {
    if (!hasTmux) return;
    const pane = (await listPanes((await listWindows((await listSessions()).find((x) => x.name === SES).id))[0].id))[0].id;

    // -e: a coloured run keeps its SGR escape in the capture (not stripped to plain text).
    await sendText(pane, "printf '\\033[42mTWSGR\\033[0m\\n'");
    await sendEnter(pane);
    // Poll rather than a fixed sleep so this stays green under heavy parallel test load.
    let ansi = '';
    for (let i = 0; i < 30 && !ansi.includes('TWSGR'); i++) {
      await new Promise((r) => setTimeout(r, 100));
      ansi = await capturePane(pane, 100);
    }
    expect(ansi).toContain('TWSGR');
    expect(/\x1b\[[0-9;]*m/.test(ansi)).toBe(true);

    // -N: at least one captured line carries trailing whitespace (kept, not trimmed at end-of-text).
    const hasTrailing = ansi.split('\n').some((l) => {
      const plain = l.replace(/\x1b\[[0-9;]*m/g, '');
      return plain.length > 0 && plain.length > plain.replace(/\s+$/, '').length;
    });
    expect(hasTrailing).toBe(true);
  }, 10_000);

  it('resizes the window so the pane reflows to the new grid', async () => {
    if (!hasTmux) return;
    const s = (await listSessions()).find((x) => x.name === SES);
    const w = (await listWindows(s.id))[0];

    await resizeWindow(w.id, 50, 20);
    const small = await paneInfo((await listPanes(w.id))[0].id);
    expect(small.width).toBe(50);
    expect(small.height).toBe(20);

    await restoreWindowSize(w.id); // hand sizing back so we don't leave the window pinned
  });

  it('resizes a pane height independently inside a top/bottom split', async () => {
    if (!hasTmux) return;
    const s = (await listSessions()).find((candidate) => candidate.name === SES);
    const w = (await listWindows(s.id))[0];
    const pane = (await listPanes(w.id))[0];
    const siblingId = await splitPane(pane.id, 'v');
    try {
      await resizePane(pane.id, null, 8);
      expect((await paneInfo(pane.id)).height).toBe(8);
    } finally {
      await killPane(siblingId);
    }
  });

  it('paneLocation resolves the current pane to a session + window', async () => {
    const pane = process.env.TMUX_PANE;
    if (!pane) return; // 仅在 tmux 内运行时有意义
    const loc = await paneLocation(pane);
    expect(typeof loc.session).toBe('string');
    expect(loc.session.length).toBeGreaterThan(0);
    expect(loc.window).toMatch(/^@\d+$/);
    expect(typeof loc.windowName).toBe('string');
  });

  it('listPaneIds includes the test session pane', async () => {
    if (!hasTmux) return;
    const ids = await listPaneIds();
    expect(Array.isArray(ids)).toBe(true);
    expect(ids.every((p) => isPaneId(p))).toBe(true);
    // the test session created in beforeAll has at least one pane
    const panes = await listWindows(SES).then((ws) => listPanes(ws[0].id));
    expect(ids).toContain(panes[0].id);
  });
});

describe('isValidSessionName', () => {
  it('accepts letters, digits and hyphens up to 16 chars', () => {
    expect(isValidSessionName('my-session')).toBe(true);
    expect(isValidSessionName('abc123')).toBe(true);
    expect(isValidSessionName('a')).toBe(true);
    expect(isValidSessionName('a'.repeat(16))).toBe(true);
  });
  it('rejects empty, too long, spaces, dots, colons, CJK, control chars and non-strings', () => {
    expect(isValidSessionName('')).toBe(false);
    expect(isValidSessionName('a'.repeat(17))).toBe(false);
    expect(isValidSessionName('my session')).toBe(false);
    expect(isValidSessionName('a.b')).toBe(false);
    expect(isValidSessionName('a:b')).toBe(false);
    expect(isValidSessionName('会话')).toBe(false);
    expect(isValidSessionName('a\tb')).toBe(false);
    expect(isValidSessionName(123)).toBe(false);
  });
});

describe('newSession (integration)', () => {
  it('creates a detached session that shows up in listSessions', async () => {
    if (!hasTmux) return;
    const name = `twnew${process.pid}`.slice(0, 16); // letters+digits, ≤16 chars
    let id;
    try {
      id = (await newSession(name)).id;
      expect(isSessionId(id)).toBe(true);
      const s = (await listSessions()).find((x) => x.name === name);
      expect(s).toBeTruthy();
      expect(s.id).toBe(id);
    } finally {
      if (id) { try { await execFile('tmux', ['kill-session', '-t', name]); } catch {} }
    }
  });
});

describe('newWindow / paneCurrentPath (integration)', () => {
  it('reads a pane path and creates a new window in the session', async () => {
    if (!hasTmux) return;
    const s = await windowOwner(SES);
    const w0 = (await listWindows(s.id))[0];
    const pane = (await listPanes(w0.id))[0].id;

    const path = await paneCurrentPath(pane);
    expect(typeof path).toBe('string');
    expect(path.length).toBeGreaterThan(0);

    const before = (await listWindows(s.id)).length;
    let wid;
    try {
      wid = (await newWindow(s, path)).id;
      expect(isWindowId(wid)).toBe(true);
      const after = await listWindows(s.id);
      expect(after.length).toBe(before + 1);
      expect(after.some((w) => w.id === wid)).toBe(true);
      // the new window actually opened in the dir we passed (proves -c is wired, not just window creation)
      const newPane = (await listPanes(wid))[0].id;
      expect(await paneCurrentPath(newPane)).toBe(path);
    } finally {
      if (wid) { try { await execFile('tmux', ['kill-window', '-t', wid]); } catch {} }
    }
  });

  it('names the new window when a name is given', async () => {
    if (!hasTmux) return;
    const s = await windowOwner(SES);
    let wid;
    try {
      wid = (await newWindow(s, null, 'build-1')).id;
      const w = (await listWindows(s.id)).find((x) => x.id === wid);
      expect(w.name).toBe('build-1');
    } finally {
      if (wid) { try { await execFile('tmux', ['kill-window', '-t', wid]); } catch {} }
    }
  });

  it('rejects a replaced session and returns the exact created target when dispatch fails', async () => {
    if (!hasTmux) return;
    const target = await windowOwner(SES);
    const before = await listWindows(target.id);
    await expect(newWindow({ ...target, epoch: '1:1' })).rejects.toThrow('Session target changed');
    expect(await listWindows(target.id)).toHaveLength(before.length);
    const fail = () => { throw new Error('dispatch unavailable'); };
    const name = `ack-${process.pid}`;
    const created = await newSession(name, null, 'echo first', fail);
    try {
      expect(created).toEqual({ id: (await windowOwner(name)).id, startupUnconfirmed: true });
      const owner = await windowOwner(name);
      const other = await newWindow(owner, null, 'second', 'echo second', fail);
      expect(other.startupUnconfirmed).toBe(true);
      expect((await listWindows(owner.id)).map(row => row.id)).toContain(other.id);
      const [pane] = await listPaneIds(other.id);
      await expect(paneCurrentPath(pane, target)).rejects.toThrow('Session target changed');
    } finally { await execFile('tmux', ['kill-session', '-t', created.id]); }
  });

  it('reads the selected session when a pane belongs to two sessions', async () => {
    if (!hasTmux) return;
    const owner = await windowOwner(SES);
    const name = `link-${process.pid}`;
    const {id} = await newSession(name);
    try {
      const other = await windowOwner(name);
      const [window] = await listWindows(owner.id);
      const [pane] = await listPaneIds(window.id);
      await execFile('tmux', ['link-window', '-d', '-s', window.id, '-t', id + ':']);
      const cwd = await paneCurrentPath(pane);
      expect(await paneCurrentPath(pane, owner)).toBe(cwd);
      expect(await paneCurrentPath(pane, other)).toBe(cwd);
    } finally { await execFile('tmux', ['kill-session', '-t', id]); }
  });

  it('confirms startup in a detached window shared across a session group', async () => {
    if (!hasTmux) return;
    const name = `group-${process.pid}`;
    const {id} = await newSession(name);
    const other = name + '-other';
    try {
      await execFile('tmux', ['new-session', '-d', '-s', other, '-t', id]);
      const owner = await windowOwner(name);
      const result = await newWindow(owner, null, 'detached', 'printf GROUP_READY');
      expect(result.startupUnconfirmed).toBeUndefined();
      const [pane] = await listPaneIds(result.id);
      expect(await paneCurrentPath(pane, owner)).toBeTruthy();
      expect(await paneCurrentPath(pane, await windowOwner(other))).toBeTruthy();
      await vi.waitFor(async () => expect(await capturePane(pane, 20)).toContain('GROUP_READY'));
    } finally {
      await execFile('tmux', ['kill-session', '-t', id]);
      await execFile('tmux', ['kill-session', '-t', other]);
    }
  });

  it('keeps tmux format characters literal in session, window and split working directories', async () => {
    if (!hasTmux) return;
    const cwd = realpathSync(tmpHome('hm #S #{session_name} ##-'));
    const session = (await newSession(`cwd-${process.pid}`, cwd)).id;
    try {
      const [first] = await listWindows(session);
      const [pane] = await listPaneIds(first.id);
      const window = (await newWindow(await windowOwner(`cwd-${process.pid}`), cwd)).id;
      const [next] = await listPaneIds(window);
      const split = await splitPane(next, 'h', cwd);
      expect(await Promise.all([pane, next, split].map(id => paneCurrentPath(id)))).toEqual([cwd, cwd, cwd]);
    } finally {
      await execFile('tmux', ['kill-session', '-t', session]);
    }
  });

  it('newSession honours an explicit start dir', async () => {
    if (!hasTmux) return;
    const s = await windowOwner(SES);
    const w0 = (await listWindows(s.id))[0];
    const pane0 = (await listPanes(w0.id))[0].id;
    // use the test session's pane cwd as our reference dir (already an absolute realpath via tmux)
    const dir = await paneCurrentPath(pane0);
    const sid = (await newSession(`cwd-sess-${Date.now()}`.slice(0, 16), dir)).id;
    try {
      const pane = (await listPanes((await listWindows(sid))[0].id))[0];
      expect(pane.cwd).toBe(dir);
    } finally {
      try { await execFile('tmux', ['kill-session', '-t', sid]); } catch {}
    }
  });

  it('types a validated command into an existing shell pane', async () => {
    if (!hasTmux) return;
    const s = await windowOwner(SES);
    let wid;
    try {
      const created = (await newWindow(s)).id;
      wid = created;
      const pane = (await listPanes(wid))[0].id;
      await runPaneCommand(pane, 'printf HANDMUX_RUN_READY');
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(await capturePane(pane, 20)).toContain('HANDMUX_RUN_READY');
    } finally {
      if (wid) { try { await execFile('tmux', ['kill-window', '-t', wid]); } catch {} }
    }
  });
});

describe('renameSession (integration)', () => {
  it('renames a session in place — the id is unchanged', async () => {
    if (!hasTmux) return;
    const a = `twren${process.pid}`.slice(0, 16);
    const b = `twren2${process.pid}`.slice(0, 16);
    let id, current = a;
    try {
      id = (await newSession(a)).id;
      await renameSession(id, b);
      current = b;
      const s = (await listSessions()).find((x) => x.name === b);
      expect(s).toBeTruthy();
      expect(s.id).toBe(id); // rename-session keeps the same $id
      expect((await listSessions()).some((x) => x.name === a)).toBe(false);
    } finally {
      try { await execFile('tmux', ['kill-session', '-t', current]); } catch {}
    }
  });
});

async function windowOwner(name) {
  const { stdout } = await execFile('tmux', ['display-message', '-p', '-t', '=' + name + ':', '#{session_id} #{pid}:#{start_time}']);
  const [id, epoch] = stdout.trim().split(' ');
  expect(isSessionId(id)).toBe(true);
  return { name, id, epoch };
}

// tmux 3.3a stores a literal backslash before $test. Use the actual name
// from the creation receipt, just as Handmux does from the live roster.
async function createWindowOwner(name) {
  // Without -u a client with no UTF-8 locale changes the tab separators to underscores.
  const { stdout } = await execFile('tmux', [
    '-u', 'new-session', '-d', '-s', name, '-P', '-F', '#{session_id}\t#{pid}:#{start_time}\t#{session_name}',
  ]);
  const [id, epoch, storedName] = stdout.trimEnd().split('\t');
  expect(isSessionId(id)).toBe(true);
  return { id, epoch, name: storedName };
}

describe('renameWindow / sessionWindowCount / killWindow (integration)', () => {
  it('transfers a live split before an anchor or after the last window with both sessions guarded', async () => {
    if (!hasTmux) return;
    const source = await createWindowOwner(SES + '_from');
    let target;
    try {
      target = await createWindowOwner(SES + "_to ' $test");
      expect((await listSessions()).find(row => row.id === target.id)?.name).toBe(target.name);
      const [{id}] = await listWindows(source.id);
      const [{id: before}] = await listWindows(target.id);
      await execFile('tmux', ['split-window', '-d', '-t', id]);
      const pids = async () => (await execFile('tmux', ['list-panes', '-t', id, '-F', '#{pane_id}:#{pane_pid}'])).stdout;
      const original = await pids();
      const other = (await newWindow(source)).id;
      expect(await transferWindow(id, source, target, before, true)).toBe('stale');
      expect(await transferWindow(id, source, { ...target, epoch: '1:1' }, before, false)).toBe('stale');
      expect(await transferWindow(id, { ...source, epoch: '1:1' }, target, before, false)).toBe('stale');
      expect(await transferWindow(id, source, target, '@9999999', false)).toBe('stale');
      expect(await transferWindow(before, source, target, undefined, false)).toBe('stale');
      await execFile('tmux', ['link-window', '-d', '-s', id, '-t', SES + ':']);
      expect(await transferWindow(id, source, target, before, false)).toBe('linked');
      await execFile('tmux', ['unlink-window', '-t', SES + ':' + id]);
      expect(await transferWindow(id, source, target, before, false)).toBe('moved');
      expect(await pids()).toBe(original);
      expect(await transferWindow(other, source, target, undefined, false)).toBe('stale');
      expect(await transferWindow(other, source, target, undefined, true)).toBe('moved');
      const windows = await listWindows(target.id);
      expect(windows.map(w => w.id)).toEqual([id, before, other]);
      expect(windows.find(w => w.active).id).toBe(before);
      expect((await listSessions()).some(row => row.id === source.id)).toBe(false);
    } finally {
      for (const owner of [source, target]) if (owner) await execFile('tmux', ['kill-session', '-t', owner.id]).catch(() => {});
    }
  });

  it('refuses transfers into a grouped tmux destination without modifying its peers', async () => {
    if (!hasTmux) return;
    const from = await windowOwner(SES);
    const name = SES + '_group';
    const peer = name + '_peer';
    await execFile('tmux', ['new-session', '-d', '-s', name]);
    try {
      const target = await windowOwner(name);
      await execFile('tmux', ['new-session', '-d', '-s', peer, '-t', name]);
      const windows = await listWindows(from.id);
      expect(await transferWindow(windows[0].id, from, target, undefined, windows.length === 1)).toBe('stale');
      expect((await listWindows(target.id)).length).toBe(1);
    } finally {
      for (const id of [peer, name]) await execFile('tmux', ['kill-session', '-t', '=' + id]).catch(() => {});
    }
  });

  it('checks the original server, session, window and scope at deletion time', async () => {
    if (!hasTmux) return;
    const name = SES + '_delete';
    const owner = await windowOwner(SES);
    await execFile('tmux', ['new-session', '-d', '-s', name]);
    try {
      const expected = await windowOwner(name);
      const [{ id }] = await listWindows(expected.id);
      const other = (await newWindow(expected)).id;
      expect(await killWindow(id, expected, 'session')).toBe('stale');
      expect(await killWindow(id, { ...expected, epoch: '1:1' }, 'window')).toBe('stale');
      expect(await killWindow(id, { ...expected, id: owner.id }, 'window')).toBe('stale');
      expect(await killWindow(id, { ...expected, name: owner.name }, 'window')).toBe('stale');
      expect(await killWindow(id, owner, 'window')).toBe('stale');
      expect(await killWindow('@99999999', expected, 'window')).toBe('stale');
      await execFile('tmux', ['link-window', '-d', '-s', id, '-t', SES + ':']);
      expect(await killWindow(id, expected, 'window')).toBe('linked');
      await execFile('tmux', ['unlink-window', '-t', SES + ':' + id]);
      expect(await killWindow(other, expected, 'window')).toBe('deleted');
      expect(await killWindow(id, expected, 'window')).toBe('stale');
      expect((await listWindows(expected.id)).map(w => w.id)).toEqual([id]);
      expect(await killWindow(id, expected, 'session')).toBe('deleted');
      expect((await listSessions()).some(row => row.name === name)).toBe(false);
    } finally {
      await execFile('tmux', ['kill-session', '-t', '=' + name]).catch(() => {});
    }
  });

  it('renames a window, counts windows, and kills a window', async () => {
    if (!hasTmux) return;
    const s = await windowOwner(SES);
    const before = await sessionWindowCount((await listWindows(s.id))[0].id);

    const wid = (await newWindow(s, null, 'tmp-win')).id;
    expect(await sessionWindowCount(wid)).toBe(before + 1); // session_windows counts the whole session

    await renameWindow(wid, 'renamed-win');
    expect((await listWindows(s.id)).find((w) => w.id === wid).name).toBe('renamed-win');

    expect(await killWindow(wid, await windowOwner(SES), 'window')).toBe('deleted');
    expect((await listWindows(s.id)).some((w) => w.id === wid)).toBe(false);
    expect(await sessionWindowCount((await listWindows(s.id))[0].id)).toBe(before);
  });
});

describe('swapWindows (integration)', () => {
  it('does not exchange windows across sessions after another client transfers either one', async () => {
    if (!hasTmux) return;
    const from = SES + '_swap_from', to = SES + '_swap_to';
    await execFile('tmux', ['new-session', '-d', '-s', from]);
    try {
      await execFile('tmux', ['new-session', '-d', '-s', to]);
      const source = await windowOwner(from);
      const target = await windowOwner(to);
      const [{id: a}] = await listWindows(source.id);
      const {id: b} = await newWindow(source);
      const ids = async session => (await listWindows(session.id)).map(w => w.id);
      const original = await ids(target);
      expect(await transferWindow(a, source, target, undefined, false)).toBe('moved');
      for (const [left, right] of [[a, b], [b, a]]) {
        const result = await swapWindows(left, right, source);
        expect(await ids(source)).toEqual([b]);
        expect(await ids(target)).toEqual([...original, a]);
        expect(result).toBe('stale');
      }
      const {id: c} = await newWindow(source);
      expect(await transferWindow(b, source, target, undefined, false)).toBe('moved');
      expect(await swapWindows(a, b, source)).toBe('stale');
      expect(await ids(source)).toEqual([c]);
      expect(await ids(target)).toEqual([...original, a, b]);
    } finally {
      for (const name of [from, to]) await execFile('tmux', ['kill-session', '-t', '=' + name]).catch(() => {});
    }
  });

  it('guards session generation and ordered adjacency across gaps in window indices', async () => {
    if (!hasTmux) return;
    const owner = await createWindowOwner(SES + "_swap ' $test");
    try {
      expect((await listSessions()).find(row => row.id === owner.id)?.name).toBe(owner.name);
      for (const index of [20, 30]) await execFile('tmux', ['new-window', '-d', '-t', owner.id + ':' + index]);
      const [{id: a}, {id: b}, {id: c}] = await listWindows(owner.id);
      expect(await swapWindows(a, b, { ...owner, epoch: '1:1' })).toBe('stale');
      expect(await swapWindows(a, b, { ...owner, id: (await windowOwner(SES)).id })).toBe('stale');
      expect(await swapWindows(a, b, { ...owner, name: SES })).toBe('stale');
      expect(await swapWindows(a, c, owner)).toBe('stale');
      expect(await swapWindows(a, b, owner)).toBe('swapped');
      expect(await swapWindows(a, b, owner)).toBe('stale');
      expect(await swapWindows(a, c, owner)).toBe('swapped');
      expect((await listWindows(owner.id)).map(w => w.id)).toEqual([b, c, a]);
    } finally {
      await execFile('tmux', ['kill-session', '-t', owner.id]).catch(() => {});
    }
  });

  it('leaves shared links and grouped session order unchanged', async () => {
    if (!hasTmux) return;
    const name = SES + '_swap_shared', peer = name + '_peer';
    await execFile('tmux', ['new-session', '-d', '-s', name]);
    try {
      const owner = await windowOwner(name);
      const [{id: a}] = await listWindows(owner.id);
      const {id: b} = await newWindow(owner);
      for (const id of [a, b]) {
        await execFile('tmux', ['link-window', '-d', '-s', id, '-t', SES + ':']);
        expect(await swapWindows(a, b, owner)).toBe('stale');
        await execFile('tmux', ['unlink-window', '-t', SES + ':' + id]);
      }
      await execFile('tmux', ['new-session', '-d', '-s', peer, '-t', owner.id]);
      expect(await swapWindows(a, b, owner)).toBe('stale');
      expect((await listWindows(peer)).map(w => w.id)).toEqual([a, b]);
    } finally {
      for (const id of [peer, name]) await execFile('tmux', ['kill-session', '-t', '=' + id]).catch(() => {});
    }
  });
});

describe('splitPane / windowPaneCount / killPane (integration)', () => {
  it('splits a pane, counts panes, then kills the new pane', async () => {
    if (!hasTmux) return;
    const wid = (await newWindow(await windowOwner(SES), null, 'split-tmp')).id;
    const [base] = await listPaneIds(wid);
    expect(await windowPaneCount(base)).toBe(1);

    const right = await splitPane(base, 'h'); // left|right
    expect(isPaneId(right)).toBe(true);
    expect(right).not.toBe(base);
    expect(await windowPaneCount(base)).toBe(2);

    const bottom = await splitPane(base, 'v'); // top/bottom of the base pane
    expect(await windowPaneCount(base)).toBe(3);

    await killPane(bottom);
    expect(await windowPaneCount(base)).toBe(2);
    expect(await killWindow(wid, await windowOwner(SES), 'window')).toBe('deleted');
  });

  it('splitPane -c opens the new pane in the given cwd', async () => {
    if (!hasTmux) return;
    const wid = (await newWindow(await windowOwner(SES), null, 'split-cwd')).id;
    const [base] = await listPaneIds(wid);
    const tmpPath = process.platform === 'darwin' ? '/private/tmp' : '/tmp';
    const p = await splitPane(base, 'h', tmpPath);
    expect(await paneCurrentPath(p)).toBe(tmpPath);
    expect(await killWindow(wid, await windowOwner(SES), 'window')).toBe('deleted');
  });
});

describe('name self-guard', () => {
  it('renameSession/renameWindow reject an invalid name without calling tmux', async () => {
    await expect(renameSession('$0', 'bad name')).rejects.toThrow(/invalid/);
    await expect(renameWindow('@0', '会话')).rejects.toThrow(/invalid/);
  });
});

describe('wheelSeq (mouse-wheel byte encoding)', () => {
  const ESC = '\x1b';
  it('SGR: wheel-up is button 64, down is 65, at the given 1-based position', () => {
    expect(wheelSeq('up', 1, { sgr: true, col: 40, row: 12 })).toBe(`${ESC}[<64;40;12M`);
    expect(wheelSeq('down', 1, { sgr: true, col: 40, row: 12 })).toBe(`${ESC}[<65;40;12M`);
  });
  it('repeats the escape run once per notch (count clamped to 1..60)', () => {
    expect(wheelSeq('down', 3, { sgr: true, col: 1, row: 1 })).toBe(`${ESC}[<65;1;1M`.repeat(3));
    expect(wheelSeq('down', 0, { sgr: true }).match(/M/g)).toHaveLength(1);   // 0 → 1
    expect(wheelSeq('down', 999, { sgr: true }).match(/M/g)).toHaveLength(60); // capped
  });
  it('legacy X10: ESC [ M with button/coords offset by 32, coords capped at 223', () => {
    // wheel-down = 65 (+32 = 97); col 40 (+32 = 72); row 12 (+32 = 44)
    expect(wheelSeq('down', 1, { sgr: false, col: 40, row: 12 }))
      .toBe(`${ESC}[M` + String.fromCharCode(97, 72, 44));
    const capped = wheelSeq('up', 1, { sgr: false, col: 500, row: 500 });
    expect(capped).toBe(`${ESC}[M` + String.fromCharCode(64 + 32, 223 + 32, 223 + 32));
  });
  it('clamps a non-positive position to 1', () => {
    expect(wheelSeq('up', 1, { sgr: true, col: 0, row: -5 })).toBe(`${ESC}[<64;1;1M`);
  });
  it('delivers high legacy X10 coordinate bytes intact to a real pane', async () => {
    if (!hasTmux) return;
    const source = [
      'process.stdin.setRawMode(true);process.stdin.resume();',
      'process.stdout.write("\\x1b[?1049h\\x1b[?1000hWHEEL_READY\\n");',
      'let input=Buffer.alloc(0);process.stdin.on("data",data=>{input=Buffer.concat([input,data]);',
      'if(input.length>=6)process.stdout.write("WHEEL_HEX:"+input.toString("hex")+"\\n")});',
    ].join('');
    const command = `node -e "eval(Buffer.from('${Buffer.from(source).toString('base64')}', 'base64').toString())"`;
    const { stdout } = await execFile('tmux', ['new-window', '-dP', '-F', '#{pane_id}', '-t', SES, command]);
    const pane = stdout.trim();
    const readUntil = async (marker) => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const screen = await capturePane(pane, 24);
        if (screen.includes(marker)) return screen;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error(`did not see ${marker}`);
    };
    try {
      await readUntil('WHEEL_READY');
      await sendWheel(pane, 'up', 1, { sgr: false, col: 100, row: 12 });
      expect(await readUntil('WHEEL_HEX:')).toContain('WHEEL_HEX:1b5b4d60842c');
    } finally { await killPane(pane); }
  });
});
