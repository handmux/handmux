import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { watchPath } from '../src/agent-runtime/pathWake.js';

it('rearms a lost watch and follows atomic file replacement without a timer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-wake-'));
  const file = path.join(root, 'state');
  const wake = vi.fn();
  const watch = vi.spyOn(fs, 'watch');
  const listener = watchPath(file, wake);
  try {
    const first = watch.mock.results[0]!.value as fs.FSWatcher;
    first.emit('error', new Error('interrupted'));
    expect(wake).not.toHaveBeenCalled();
    listener.refresh();
    const second = watch.mock.results[1]!.value as fs.FSWatcher;
    expect(second).not.toBe(first);
    wake.mockClear();
    for (let i = 0; i < 2; i++) {
      fs.writeFileSync(path.join(root, 'temp'), String(i));
      fs.renameSync(path.join(root, 'temp'), file);
      await vi.waitFor(() => expect(wake).toHaveBeenCalled());
      wake.mockClear();
    }
    listener.close();
    second.emit('error', new Error('late'));
    expect(wake).not.toHaveBeenCalled();
  } finally {
    listener.close();
    watch.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('observes content after a missing directory is created and replaced', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-wake-'));
  const dir = path.join(root, 'late', 'events');
  const wake = vi.fn();
  const listener = watchPath(dir, wake, true);
  try {
    fs.mkdirSync(dir, { recursive: true });
    await vi.waitFor(() => expect(wake).toHaveBeenCalled());
    fs.renameSync(dir, path.join(root, 'moved'));
    wake.mockClear();
    fs.mkdirSync(dir);
    await vi.waitFor(() => expect(wake).toHaveBeenCalled());
    wake.mockClear();
    fs.writeFileSync(path.join(dir, 'event'), 'event');
    await vi.waitFor(() => expect(wake).toHaveBeenCalled());
  } finally {
    listener.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
