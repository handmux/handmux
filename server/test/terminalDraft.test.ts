import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import * as commands from '../src/tmux/commands.js';
import { serializePaneInput } from '../src/paneInput.js';
import { terminalRoutes } from '../src/routes/terminal.js';
import { tmuxPaneBackend } from '../src/terminalBackends.js';
import { tmpHome } from './tmphome.js';

const exec = promisify(execFile);

it('guards desktop paste, copy mode and delayed Enter on the actual tmux target', async () => {
  try { await exec('tmux', ['-V']); } catch { return; }
  const socket = join(tmpHome('hm-draft-'), 's');
  const run = async (...args: string[]) => (await exec('tmux', ['-S',socket,'-f','/dev/null',...args])).stdout.trim();
  try {
    const fields = '#{session_id} #{window_id} #{pane_id} #{pid}:#{start_time}';
    const ids = await run('new-session','-d','-P','-F',fields,'/bin/cat');
    const [session,window,pane,epoch] = ids.split(' ') as [string,string,string,string];
    vi.stubEnv('TMUX',socket+',0,0');
    expect((await commands.runTmux(['display-message','-p','#{socket_path}'])).trim()).toBe(socket);
    const app = express();
    const move = (destination: string) => run('move-window','-s',window,'-t',destination+':');
    let moveAfterPaste = false;
    app.use(express.json(), terminalRoutes({commands:{...commands,sendText: async (...args) => {
      await commands.sendText(...args);
      if (moveAfterPaste) await move('other');
    }}}));
    const expected = {epoch,session,window};
    const send = (target:unknown,text:string,enter = true) => request(app).post('/send')
      .send({pane,text,enter,expected:target});
    await run('copy-mode','-t',pane);
    await send({...expected,epoch:'1:1'},'wrong').expect(409);
    await send({...expected,window:'@99'},'').expect(409);
    await send({...expected,session:'$99'},'wrong',false).expect(409);
    await send({...expected,epoch:'invalid'},'wrong').expect(400);
    expect(await run('display-message','-p','-t',pane,'#{pane_in_mode}')).toBe('1');
    expect(await run('capture-pane','-p','-t',pane)).toBe('');
    await send(expected,'accepted').expect(200);
    const screen = () => run('capture-pane','-p','-t',pane);
    await vi.waitFor(async () => expect(await screen()).toBe('accepted\naccepted'));
    await run('new-window','-d','-t',session,'/bin/cat');
    await run('new-session','-d','-s','other','/bin/cat');

    // A send can wait behind another client. Resolve the target inside the queue.
    const moving = serializePaneInput(pane, () => move('other'));
    const queued = tmuxPaneBackend(commands,pane).send('queued',true,express.response,expected);
    await Promise.all([moving, expect(queued).rejects.toBeInstanceOf(commands.TmuxDraftTargetChanged)]);
    await move(session);
    // load-buffer consumes stdin asynchronously. A move here must stop the paste.
    await expect(commands.sendText(pane,'not pasted',async () => { await move('other'); },expected))
      .rejects.toBeInstanceOf(commands.TmuxDraftTargetChanged);
    expect(await run('list-buffers')).toBe('');
    expect(await screen()).toBe('accepted\naccepted');
    await move(session);

    // Move after the paste but before Enter. Only the tty echo should be visible.
    moveAfterPaste = true;
    const reply = await send(expected,'pending').expect(409);
    expect(reply.body.code).toBe('TMUX_TOPOLOGY_CHANGED');
    expect((await screen()).split('\n').filter(line => line === 'pending')).toHaveLength(1);
  } finally {
    vi.unstubAllEnvs();
    await run('kill-server').catch(() => {});
  }
});
