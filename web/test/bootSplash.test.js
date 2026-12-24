import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const bootScript = [...indexHtml.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .map((match) => match[1])
  .find((script) => script.includes('window.__hideBootSplash'));

describe('boot splash', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete window.__bootStart;
    delete window.__hideBootSplash;
    document.body.innerHTML = '';
  });

  it('stays visible until the app reports that it has painted', () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="boot-splash"></div><div id="root"></div>';

    new Function('window', 'document', 'setTimeout', bootScript)(
      window,
      document,
      setTimeout,
    );

    vi.advanceTimersByTime(30_000);
    expect(document.getElementById('boot-splash')).not.toBeNull();

    window.__hideBootSplash();
    vi.advanceTimersByTime(1_200);
    expect(document.getElementById('boot-splash')).toBeNull();
  });
});

describe('self-contained startup recovery', () => {
  afterEach(() => {
    window.__hideBootSplash?.();
    delete window.__hideBootSplash;
    localStorage.setItem('tw_lang', 'zh');
    document.documentElement.lang = 'zh';
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  const start = () => {
    vi.useFakeTimers();
    document.body.innerHTML = indexHtml.match(/<body>([\s\S]*?)<script>/)[1];
    const reload = vi.fn();
    new Function('window', 'document', 'location', bootScript)(window, document, {reload});
    return reload;
  };
  it.each(['script', 'link'])('offers reload on %s failure even before React can render', kind => {
    const reload = start();
    const resource = document.createElement(kind);
    if (kind === 'script') resource.type = 'module';
    else resource.rel = 'stylesheet';
    document.body.append(resource);
    resource.dispatchEvent(new Event('error'));
    const recovery = document.querySelector('#boot-recovery');
    expect(recovery.hidden).toBe(false);
    expect(recovery.textContent).toContain('资源加载失败');
    recovery.querySelector('button').click();
    expect(reload).toHaveBeenCalledOnce();
  });
  it('recovers a slow startup once the bundle finishes without requiring reload', () => {
    localStorage.setItem('tw_lang','zh-TW');
    const reload = start();
    vi.advanceTimersByTime(12_000);
    expect(document.querySelector('#boot-recovery').textContent).toContain('啟動時間較長');
    window.__hideBootSplash();
    vi.advanceTimersByTime(501);
    expect(document.querySelector('#boot-splash')).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
  it('recognizes a CSS failure recorded before the inline script ran', () => {
    const css = document.createElement('link');
    css.dataset.bootError = 'true';
    document.head.append(css);
    try {
      start();
      expect(document.querySelector('#boot-recovery').hidden).toBe(false);
    } finally { css.remove(); }
  });

  it.each([['zh','立即重试'],['zh-TW','立即重試'],['ja','今すぐ再試行'],['ko','지금 다시 시도'],['en','Retry now']])(
    'keeps an offline manual retry and auto-reloads once the host recovers in %s', async (code, label) => {
      vi.useFakeTimers();
      localStorage.setItem('tw_lang',code);
      const page = readFileSync(resolve(process.cwd(), 'public/offline.html'), 'utf8');
      const doc = new DOMParser().parseFromString(page,'text/html');
      Object.defineProperty(doc, 'hidden', {value:false});
      const online = vi.fn();
      const reload = vi.fn();
      const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ok:true});
      new Function('document','addEventListener','location','fetch',doc.querySelector('script').textContent)(doc,online,{reload},fetch);
      await vi.advanceTimersByTimeAsync(1);
      expect(doc.documentElement.lang).toBe(code);
      expect(doc.querySelector('button').textContent).toBe(label);
      doc.querySelector('button').onclick();
      expect(reload).toHaveBeenCalledOnce();
      online.mock.calls[0][1]();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(reload).toHaveBeenCalledTimes(2);
    });
});
