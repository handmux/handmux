import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/push.js', () => ({
  notifyEnabled: () => false, enableNotifications: vi.fn(), disableNotifications: vi.fn(),
  pushSupported: () => false, getScriptPushKey: vi.fn(),
}));

import Settings from '../src/components/Settings.jsx';
import { collectDiagnostics } from '../src/diagnostics.js';
import { copyText } from '../src/clipboard.js';
import { CLIENT_VERSION } from '../src/serverVersion.js';

vi.mock('../src/diagnostics.js', () => ({ collectDiagnostics: vi.fn() }));
vi.mock('../src/clipboard.js', () => ({ copyText: vi.fn() }));

let container;
let root;
const termRef = { current: { getFontSize: () => ({ size: 14, auto: false }) } };

beforeEach(() => {
  localStorage.setItem('tw_lang', 'zh');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

const row = (label) => [...container.querySelectorAll('.settings-page-row')]
  .find((item) => item.querySelector('.settings-page-row-label')?.textContent === label);

describe('Settings full-screen navigation', () => {
  it('checks the environment on entry, copies the visible snapshot and refreshes on reentry', async () => {
    const report = {
      os: 'Android 14', browser: 'Via 5.2', engine: 'Chromium 120.0', screen: '390 × 844',
      standalone: false, secure: true, uuid: 'missing', websocket: true, clipboard: true,
      storage: false, errors: ['2026-12-14T09:00:00Z TypeError\n12:34'],
    };
    collectDiagnostics.mockReturnValueOnce(report).mockReturnValueOnce({ ...report, errors: [], uuid: 'ok' });
    copyText.mockResolvedValueOnce(true);
    act(() => root.render(<Settings open onClose={vi.fn()} termRef={termRef} updateInfo={{ current: '0.38.2' }} />));
    expect(collectDiagnostics).not.toHaveBeenCalled();
    const body = container.querySelector('.settings-page-body');
    body.scrollTop = 680;
    act(() => row('诊断信息').click());
    expect(body.scrollTop).toBe(0);
    expect(container.querySelector('h1').textContent).toBe('诊断信息');
    expect(row('crypto.randomUUID').textContent).toContain('不可用');
    expect(container.textContent).toContain(report.errors[0]);
    await act(async () => row('复制诊断信息').click());
    const [text] = copyText.mock.calls[0];
    for (const value of [CLIENT_VERSION, '0.38.2', ...report.errors, report.os, report.browser, report.engine, report.screen]) {
      expect(text).toContain(value);
    }
    expect(container.textContent).toContain('已复制');
    expect(collectDiagnostics).toHaveBeenCalledOnce();
    act(() => container.querySelector('.settings-page-back').click());
    expect(body.scrollTop).toBe(680);
    act(() => row('诊断信息').click());
    expect(row('crypto.randomUUID').textContent).toBe('crypto.randomUUID可用');
    expect(container.textContent).toContain('暂未记录到异常');
    expect(container.textContent).not.toContain('已复制');
  });

  it('provides selectable diagnostics when automatic copying fails and excludes untrusted server text', async () => {
    collectDiagnostics.mockReturnValueOnce({
      os: 'Android', browser: 'Chrome', engine: 'Chromium', screen: '360 × 740',
      standalone: true, secure: false, uuid: 'failed', websocket: true, clipboard: false,
      storage: true, errors: [], keyboardLayouts: ['terminal visible=405 inset=439'],
    });
    copyText.mockResolvedValueOnce(false);
    act(() => root.render(<Settings open onClose={vi.fn()} termRef={termRef}
      updateInfo={{current: '1.0.0 /secret/path'}} />));
    act(() => row('诊断信息').click());
    await act(async () => row('复制诊断信息').click());
    const manual = container.querySelector('textarea');
    expect(manual.readOnly).toBe(true);
    expect(manual.value).toBe(copyText.mock.calls[0][0]);
    expect(manual.value).not.toContain('secret');
    expect(manual.value).toContain('调用失败');
    expect(manual.value).toContain('PWA');
    expect(container.textContent).toContain('最近的键盘布局');
    expect(manual.value).toContain('terminal visible=405 inset=439');
  });

  it('uses a full-screen grouped page instead of the centered settings modal', () => {
    act(() => root.render(<Settings open onClose={() => {}} termRef={termRef} />));
    expect(container.querySelector('.settings-page')).toBeTruthy();
    expect(container.querySelector('.settings-card')).toBeNull();
    expect(container.querySelector('.settings-backdrop')).toBeNull();
    expect(row('项目任务 Beta')).toBeUndefined();
    expect([...container.querySelectorAll('.settings-page-group > h2')].map((heading) => heading.textContent))
      .toEqual(['通用', '终端', '对话', 'Agent 集成', '通知', '语音转文字', '关于']);
  });

  it('returns from a detail page before closing Settings and restores the root scroll position', () => {
    const onClose = vi.fn();
    act(() => root.render(<Settings open onClose={onClose} termRef={termRef} />));
    const body = container.querySelector('.settings-page-body');
    body.scrollTop = 180;

    act(() => row('设备模式').click());
    expect(container.querySelector('.settings-page-head h1').textContent).toBe('设备模式');
    expect(onClose).not.toHaveBeenCalled();

    act(() => container.querySelector('.settings-page-back').click());
    expect(container.querySelector('.settings-page-head h1').textContent).toBe('设置');
    expect(body.scrollTop).toBe(180);
    expect(onClose).not.toHaveBeenCalled();

    act(() => container.querySelector('.settings-page-back').click());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('starts from the top whenever Settings is reopened from the main screen', () => {
    const render = (open) => act(() => root.render(
      <Settings open={open} onClose={() => {}} termRef={termRef} />,
    ));
    render(true);
    container.querySelector('.settings-page-body').scrollTop = 240;

    render(false);
    render(true);
    expect(container.querySelector('.settings-page-body').scrollTop).toBe(0);
  });
});

it('indexes the continuous settings list on desktop and keeps the same settings page on tablet', () => {
  const close = vi.fn();
  const show = deviceMode => act(() => root.render(<Settings open deviceMode={deviceMode} onClose={close} termRef={termRef} />));
  show('desktop');
  const body = container.querySelector('.settings-page-body');
  const sections = body.querySelectorAll('.settings-page-group');
  const links = container.querySelectorAll('.settings-index button');
  expect(links.length).toBe(7);
  const target = sections[2];
  target.scrollIntoView = vi.fn();
  act(() => links[2].click());
  expect(target.scrollIntoView).toHaveBeenCalledOnce();
  expect(row('诊断信息')).toBeTruthy();
  show('tablet');
  expect(container.querySelector('.settings-page-body')).toBe(body);
  expect(container.querySelector('.settings-index')).toBeTruthy();
  show('mobile');
  expect(container.querySelector('.settings-index')).toBeNull();
});

it('allows three persisted navigation densities only in desktop mode', () => {
  const key = 'handmux.desktop.navigation.density';
  localStorage.removeItem(key);
  const show = mode => act(() => root.render(<Settings open deviceMode={mode} onClose={vi.fn()} termRef={termRef} />));
  show('desktop');
  act(() => row('设备模式').click());
  expect(row('标准').getAttribute('aria-pressed')).toBe('true');
  act(() => row('紧凑').click());
  expect(localStorage.getItem(key)).toBe('compact');
  act(() => row('宽松').click());
  expect(localStorage.getItem(key)).toBe('relaxed');
  show('tablet');
  expect(row('宽松')).toBeUndefined();
  show('desktop');
  expect(row('宽松').getAttribute('aria-pressed')).toBe('true');
  localStorage.removeItem(key);
});

it('shields the workspace, wraps desktop Tab and restores focus after dismissal', () => {
  const opener = document.createElement('button');
  document.body.append(opener);
  try {
    opener.focus();
    const close = vi.fn();
    const show = open => act(() => root.render(<Settings open={open} deviceMode="desktop" onClose={close} termRef={termRef} />));
    show(true);
    const dismiss = container.querySelector('.settings-dismiss');
    expect(document.activeElement).toBe(dismiss);
    dismiss.dispatchEvent(new KeyboardEvent('keydown', {key:'Tab', bubbles:true, cancelable:true}));
    expect(document.activeElement).toBe(container.querySelector('.settings-index button'));
    dismiss.focus();
    dismiss.dispatchEvent(new KeyboardEvent('keydown', { key:'Tab', shiftKey:true, bubbles:true, cancelable:true }));
    expect(document.activeElement).toBe([...container.querySelectorAll('button:not(:disabled), a[href]')].at(-1));
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key:'Tab', bubbles:true, cancelable:true }));
    expect(document.activeElement).toBe(dismiss);
    act(() => container.querySelector('.settings-page-shield').click());
    expect(close).toHaveBeenCalledOnce();
    show(false);
    expect(document.activeElement).toBe(opener);
  } finally { opener.remove(); }
});
