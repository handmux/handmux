import { describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { listWindows } from '../src/tmux/commands.js';

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal(),
  execFile: vi.fn(),
}));

describe('tmux UTF-8 output', () => {
  it('preserves a window title when the tmux client starts without a UTF-8 locale', async () => {
    vi.mocked(execFile).mockImplementation((_file, args, _options, callback) => {
      // On tmux 3.8 under an unset locale, the global -u flag prevents this substitution.
      const name = args[0] === '-u' ? '窗口一' : '______';
      callback(null, `@1|${name}|1|1|80|24|%0\n`, '');
    });

    await expect(listWindows('$1')).resolves.toEqual([
      { id: '@1', name: '窗口一', active: true, panes: 1, width: 80, height: 24, activePaneId: '%0' },
    ]);
    expect(execFile).toHaveBeenCalledWith(
      'tmux',
      ['-u', 'list-windows', '-t', '$1', '-F', expect.any(String)],
      { maxBuffer: 32 * 1024 * 1024 },
      expect.any(Function),
    );
  });
});
