import { describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { defaultShellName, listWindows } from '../src/tmux/commands.js';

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

it('reads inherited options for windows and never exposes paths or custom startup commands', async () => {
  const read = vi.mocked(execFile);
  for (const [session, flags, output, expected] of [
    [undefined, ['-gv'], '/bin/zsh\n\n', 'zsh'],
    ['$3', ['-Av', '-t', '$3'], '/usr/local/bin/fish\n\n', 'fish'],
    ['$4', ['-Av', '-t', '$4'], '/bin/bash\nexec other\n', null],
    [undefined, ['-gv'], '/bin/zsh\n', null],
  ]) {
    read.mockImplementationOnce((_file, _args, _options, callback) => callback(null, output, ''));
    await expect(defaultShellName(session)).resolves.toBe(expected);
    expect(read).toHaveBeenLastCalledWith('tmux', ['-u', 'show-options', ...flags, 'default-shell',
      ';', 'show-options', ...flags, 'default-command'], expect.objectContaining({ timeout: 2500 }), expect.any(Function));
  }
});
