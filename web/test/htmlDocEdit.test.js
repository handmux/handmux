import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildHtmlDocEdit, encodeHtmlDocEdit } from '../src/htmlDocEdit';

const marker = '[data-html-doc-edit]';
const inlineInput = 'input[data-doc-inline-input]';
const parseDoc = (srcDoc) => new DOMParser().parseFromString(srcDoc, 'text/html');

function runBridge(doc, frame = new EventTarget(), host = { postMessage: vi.fn() }) {
  const script = doc.querySelector('script');
  Object.defineProperty(doc, 'currentScript', { value: script });
  new Function('document', 'window', 'parent', 'getComputedStyle', script.textContent)(
    doc, frame, host, window.getComputedStyle.bind(window),
  );
  return host.postMessage;
}

describe('HTML document inline edit', () => {
  it.each([true, false])('fits a fixed canvas only in a collapsed absolute stack (collapsed: %s)', (collapsed) => {
    const doc = parseDoc(buildHtmlDocEdit(`<header>Toolbar</header><main><section><article>
      <div><figure>Editable text</figure></div>
    </article></section></main><script>throw Error('Source script')</script>`, 'session').srcDoc);
    const [viewport, extent, stack, shell, canvas] = ['main', 'section', 'article', 'div', 'figure']
      .map(tag => doc.querySelector(tag));
    Object.assign(viewport.style, { overflowY: 'auto' });
    Object.assign(extent.style, { position: 'relative' });
    Object.assign(stack.style, { position: 'absolute', top: '0px', left: '0px' });
    Object.assign(shell.style, { position: 'relative' });
    Object.assign(canvas.style, { transform: 'matrix(1, 0, 0, 1, 0, 0)', transformOrigin: '0px 0px' });
    for (const [element, width, height] of [[extent, 390, collapsed ? 0 : 540], [shell, 374, 540], [canvas, 960, 540]]) {
      Object.defineProperties(element, { offsetWidth: { value: width }, offsetHeight: { value: height } });
    }
    const frame = Object.assign(new EventTarget(), { CSS: { supports: () => true } });
    runBridge(doc, frame);
    expect(stack.style.position).toBe(collapsed ? 'relative' : 'absolute');
    expect(shell.style.aspectRatio).toBe(collapsed ? '960 / 540' : '');
    expect(canvas.style.transform).toContain(collapsed ? '100cqw' : 'matrix(1, 0, 0, 1, 0, 0)');
    expect(doc.querySelector('header').style.cssText).toBe('');
    expect(doc.querySelectorAll('script')).toHaveLength(1);
  });

  it('keeps the original button and text in flow while editing in a growing single-line input', () => {
    const doc = parseDoc(buildHtmlDocEdit('<button>Send</button><p>Below</p>', 'session').srcDoc);
    runBridge(doc);
    const button = doc.querySelector('button');
    const target = button.querySelector(marker);
    Object.defineProperty(doc.documentElement, 'clientWidth', { value: 160 });
    vi.spyOn(target, 'getClientRects').mockReturnValue([{ left: 25, top: 10, height: 16 }, { left: 5, top: 26, height: 16 }]);
    target.click();
    const input = doc.querySelector(inlineInput);
    expect(input?.value).toBe('Send');
    expect(input.style.position).toBe('fixed');
    expect(input.closest('button')).toBeNull();
    expect(target.parentElement).toBe(button);
    expect(target.textContent).toBe('Send');
    expect(input.style.left).toBe('25px');
    expect(input.style.top).toBe('10px');
    expect(input.style.height).toBe('16px');
    const measure = input.previousElementSibling;
    vi.spyOn(measure, 'getBoundingClientRect').mockImplementation(() => ({ width: measure.textContent.length * 10 }));
    input.value = 'Sending';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(input.style.width).toBe('73px');
    input.value = 'Send a much longer message';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(input.style.width).toBe('135px');
    expect(target.textContent).toBe('Send');
    input.dispatchEvent(new Event('blur'));
    expect(target.textContent).toBe('Send a much longer message');
  });

  it('maps duplicate and nested text to distinct UTF-16 source spans without reserializing the file', () => {
    const source = '<!DOCTYPE html>\r\n<p class="a">🧪 &amp; text <b>same</b> same</p><p>same</p>';
    const { srcDoc, targets } = buildHtmlDocEdit(source, 'session');
    const entries = [...targets];
    expect(entries.map(([, { start, end, text }]) => [source.slice(start, end), text])).toEqual([
      ['🧪 &amp; text', '🧪 & text'], ['same', 'same'], ['same', 'same'], ['same', 'same'],
    ]);
    const [id, target] = entries[1];
    expect(parseDoc(srcDoc).querySelector(`b > ${marker}`)?.getAttribute('data-html-doc-edit')).toBe(id);
    const saved = source.slice(0, target.start) + encodeHtmlDocEdit('<new> &\r\n') + source.slice(target.end);
    expect(saved).toBe(source.replace('<b>same</b>', '<b>&lt;new&gt; &amp;&#13;\n</b>'));
    expect(parseDoc(saved).querySelector('b')?.textContent).toBe('<new> &\r\n');
  });

  it('keeps ASCII formatting whitespace out of the replacement and highlighted span', () => {
    const source = '<p>\r\n\t  Read &amp; edit \t\r\n</p>';
    const { srcDoc, targets } = buildHtmlDocEdit(source, 'session');
    const [target] = targets.values();
    expect(target.text).toBe('Read & edit');
    expect(source.slice(target.start, target.end)).toBe('Read &amp; edit');
    const doc = parseDoc(srcDoc);
    const spot = doc.querySelector(marker);
    expect(spot.textContent).toBe('Read & edit');
    expect(spot.previousSibling.nodeValue).toBe('\n\t  ');
    expect(spot.nextSibling.nodeValue).toBe(' \t\n');
    expect(doc.querySelector('style').textContent).toContain(`${marker}{background: #68a9ff20`);
    expect(source.slice(0, target.start) + encodeHtmlDocEdit('New') + source.slice(target.end))
      .toBe('<p>\r\n\t  New \t\r\n</p>');
  });

  it('skips hidden and nonordinary text, raw text, and merged or relocated table text', () => {
    const source = `<title>Title</title><style>p::before { content: 'Generated' }</style>
      <script>void 'Script'</script><template><p>Template</p></template><noscript>No script</noscript>
      <svg><text>SVG</text></svg><textarea>Textarea</textarea><select><option>Option</option></select>
      <div hidden><p>Hidden</p></div><table>Relocated<tr><td>Cell</td></tr>Relocated</table>
      <table>Also relocated<tr><td>Cell 2</td></tr></table><pre>\nCode</pre><p>Visible</p>`;
    const { srcDoc, targets } = buildHtmlDocEdit(source, 'session');
    expect([...targets.values()].map(({ text }) => text)).toEqual(['Cell', 'Cell 2', 'Code', 'Visible']);
    expect(parseDoc(srcDoc).querySelectorAll(marker)).toHaveLength(targets.size);
  });

  it('allows safe presentation but strips source scripts, capabilities, and marker attributes', () => {
    const source = `<html lang="zh"><head><base href="/elsewhere">
      <meta http-equiv="refresh" content="0; url=/elsewhere"><link rel="stylesheet" href="/sheet.css">
      <style>.notice { color: red }</style></head><body class="report">
      <a class="notice" style="font-weight: bold" href="/next" target="_top" ping="/ping"
         onclick="return false" data-html-doc-edit="forged">Read</a>
      <form action="/send"><button type="submit" class="primary" style="color: red" form="remote"
        formaction="/other" formtarget="_top" name="submit" value="go" popovertarget="menu">Send</button>
        <input autofocus name="field"></form>
      <img src="/image"><iframe src="/frame"></iframe><script>void 'source script'</script>`;
    const { srcDoc, targets } = buildHtmlDocEdit(source, 'session');
    const doc = parseDoc(srcDoc);
    const scripts = doc.querySelectorAll('script');
    expect(scripts).toHaveLength(1);
    expect(doc.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    const policy = doc.head.firstElementChild?.getAttribute('content');
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).toContain("base-uri 'none'");
    const hash = createHash('sha256').update(scripts[0].textContent).digest('base64');
    expect(policy).toContain(`script-src 'sha256-${hash}';`);
    expect(buildHtmlDocEdit(source, 'session').srcDoc).toBe(srcDoc);
    expect(doc.querySelector('base, link, form, input, img[src], iframe, [href], [target], [ping], [onclick], [formaction]'))
      .toBeNull();
    expect(doc.querySelector('style')?.textContent).toBe('.notice { color: red }');
    expect(doc.querySelector('a')?.outerHTML).toContain('class="notice" style="font-weight: bold"');
    const button = doc.querySelector('button');
    expect(button?.getAttribute('type')).toBe('button');
    expect(button?.getAttributeNames().sort()).toEqual(['class', 'style', 'type']);
    expect(button?.className).toBe('primary');
    expect(button?.style.color).toBe('red');
    expect(doc.documentElement.lang).toBe('zh');
    expect(doc.body.className).toBe('report');
    expect([...targets.values()].map(({ text }) => text)).toEqual(['Read', 'Send']);
    expect([...doc.querySelectorAll(marker)].map(node => node.getAttribute('data-html-doc-edit')))
      .toEqual([...targets.keys()]);
  });

  it('retains the viewport, embedded artwork, and layout selectors without granting network access', () => {
    const embedded = 'data:image/png;base64,iVBORw0KGgo=';
    const { srcDoc, targets } = buildHtmlDocEdit(`<head>
      <meta name="viewport" content="width=device-width,initial-scale=1" onclick="ignored()">
      <style>@media (max-width: 600px) { [data-layout="grid"] { width: 100% } }</style>
      </head><body><main data-layout="grid" aria-label="Report" data-doc-inline-input="forged">
      <img src="${embedded}" srcset="https://example.test/image.png 2x" alt="Cover" width="160" height="90">
      <img src="https://example.test/image.png" width="20" height="10">
      <svg width="24" height="24" viewBox="0 0 24 24" onload="ignored()">
        <defs><path id="icon" d="M0 0h24v24z"/></defs><use href="#icon"/><use href="https://example.test/icon.svg#icon"/>
        <text>Chart label</text><script>ignored()</script><foreignObject><div>Excluded</div></foreignObject>
      </svg><details open><summary>Notes</summary><p>Editable text</p></details></main></body>`, 'session');
    const doc = parseDoc(srcDoc);
    expect(doc.querySelector('meta[name="viewport"]')?.getAttribute('content')).toBe('width=device-width,initial-scale=1');
    expect(doc.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain('img-src data:');
    expect(doc.querySelector('main[data-layout="grid"][aria-label="Report"]')).not.toBeNull();
    expect(doc.querySelector('main[data-doc-inline-input], [onclick], [onload], [srcset], foreignObject')).toBeNull();
    expect(doc.querySelector('img')?.getAttribute('src')).toBe(embedded);
    expect(doc.querySelector('img[width="20"][height="10"]')?.hasAttribute('src')).toBe(false);
    expect(doc.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(doc.querySelector('svg use')?.getAttribute('href')).toBe('#icon');
    expect(doc.querySelectorAll('svg use')[1]?.hasAttribute('href')).toBe(false);
    expect(doc.querySelector('svg text')?.textContent).toBe('Chart label');
    expect(doc.querySelector('details[open] > summary')).not.toBeNull();
    expect(doc.querySelectorAll('script')).toHaveLength(1);
    expect([...targets.values()].map(({ text }) => text)).toEqual(['Notes', 'Editable text']);
  });

  it('edits only the clicked text, emits plain updates, and preserves drafts on blur and reopen', () => {
    const source = '<p>First <b>Second</b></p><p style="display: none">Hidden by CSS</p>';
    const channel = '"<&\r\n\u0000';
    const { srcDoc, targets } = buildHtmlDocEdit(source, channel);
    const doc = parseDoc(srcDoc);
    const postMessage = runBridge(doc);
    const [first, second, hidden] = doc.querySelectorAll(marker);
    hidden?.click();
    expect(doc.querySelector(inlineInput)).toBeNull();
    second?.click();
    const editor = doc.querySelector(inlineInput);
    expect(editor?.value).toBe('Second');
    expect(first?.textContent).toBe('First');
    expect(postMessage).not.toHaveBeenCalled();
    editor.value = '<b>Draft</b> next';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    const id = [...targets.keys()][1];
    expect(postMessage.mock.calls).toEqual([[{ channel, id, text: '<b>Draft</b> next', revision: 0 }, '*']]);
    editor.dispatchEvent(new Event('blur'));
    expect(second?.textContent).toBe('<b>Draft</b> next');
    expect(second?.querySelector('b')).toBeNull();
    second?.click();
    expect(doc.querySelector(inlineInput)?.value).toBe('<b>Draft</b> next');
    first?.click();
    expect(second?.textContent).toBe('<b>Draft</b> next');
    expect(doc.querySelector(inlineInput)?.value).toBe('First');
  });

  it.each(['caretPositionFromPoint', 'caretRangeFromPoint'])('uses %s for in-range taps and ignores clicks outside the text', (method) => {
    const { srcDoc } = buildHtmlDocEdit('<p>Actual text</p><hr>', 'session');
    const doc = parseDoc(srcDoc);
    Object.defineProperty(doc, 'createRange', {
      value: () => ({
        selectNodeContents: vi.fn(),
        getClientRects: () => [{ left: 30, right: 100, top: 10, bottom: 20 }],
      }),
    });
    const postMessage = runBridge(doc);
    const node = doc.querySelector(marker);
    Object.defineProperty(doc, method, {
      value: () => method === 'caretPositionFromPoint'
        ? { offsetNode: node.firstChild, offset: 2 } : { startContainer: node.firstChild, startOffset: 2 },
    });
    const clickAt = (clientX) => node.dispatchEvent(new MouseEvent('click', {
      bubbles: true, detail: 1, clientX, clientY: 15,
    }));
    doc.querySelector('hr')?.click();
    clickAt(20);
    expect(doc.querySelector(inlineInput)).toBeNull();
    clickAt(35);
    expect(doc.querySelector(inlineInput)?.value).toBe('Actual text');
    expect(doc.querySelector(inlineInput)?.selectionStart).toBe(2);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('snapshots streamed and pending edits and freezes until the validated parent resumes', () => {
    const source = '<p>First</p><p>Second</p><p>Third</p>';
    const [firstId, secondId, thirdId] = [...buildHtmlDocEdit(source, 'session').targets.keys()];
    const doc = parseDoc(buildHtmlDocEdit(source, 'session', { [thirdId]: 'Mounted draft' }).srcDoc);
    const frame = new EventTarget();
    const host = { postMessage: vi.fn() };
    const postMessage = runBridge(doc, frame, host);
    const send = (data, source = host) => {
      const event = new Event('message');
      Object.defineProperties(event, { data: { value: data }, source: { value: source } });
      frame.dispatchEvent(event);
    };
    const [first, second, third] = doc.querySelectorAll(marker);
    first.click();
    const firstInput = doc.querySelector(inlineInput);
    firstInput.value = 'Streamed';
    firstInput.dispatchEvent(new Event('input', { bubbles: true }));
    second.click();
    const secondInput = doc.querySelector(inlineInput);
    secondInput.value = 'Pending';

    const request = { channel: 'session', request: 'snapshot', requestId: 'save-1', freeze: true };
    send(request, {});
    send({ ...request, channel: 'other' });
    expect(doc.body.hasAttribute('inert')).toBe(false);
    expect(postMessage.mock.calls).toEqual([[{ channel: 'session', id: firstId, text: 'Streamed', revision: 0 }, '*']]);
    send(request);
    expect(postMessage.mock.calls[1]).toEqual([{
      channel: 'session', requestId: 'save-1', changes: { [firstId]: 'Streamed', [secondId]: 'Pending' },
    }, '*']);
    expect(doc.body.hasAttribute('inert')).toBe(true);
    expect(second.textContent).toBe('Pending');
    expect(third.textContent).toBe('Mounted draft');
    send({ channel: 'session', request: 'resume' }, {});
    send({ channel: 'other', request: 'resume' });
    second.click();
    expect(doc.querySelector(inlineInput)).toBeNull();

    send({ channel: 'session', request: 'resume' });
    expect(doc.body.hasAttribute('inert')).toBe(false);
    second.click();
    const resumedInput = doc.querySelector(inlineInput);
    expect(resumedInput?.value).toBe('Pending');
    resumedInput.value = 'Pending again';
    send({ ...request, requestId: 'check', freeze: false });
    expect(postMessage.mock.calls[2]).toEqual([{
      channel: 'session', requestId: 'check', changes: { [firstId]: 'Streamed', [secondId]: 'Pending again' },
    }, '*']);
    expect(doc.querySelector(inlineInput)).toBe(resumedInput);
  });

  it('opens with keyboard activation and uses Enter to leave without inserting a line break', () => {
    const doc = parseDoc(buildHtmlDocEdit('<p>First</p><button>Send</button>', 'session').srcDoc);
    const postMessage = runBridge(doc);
    const [first, second] = doc.querySelectorAll(marker);
    expect(first.tabIndex).toBe(0);
    const press = (node, key) => node.dispatchEvent(new KeyboardEvent('keydown', {
      key, bubbles: true, cancelable: true,
    }));
    expect(press(first, ' ')).toBe(false);
    const input = doc.querySelector(inlineInput);
    expect(input?.value).toBe('First');
    expect(input.dispatchEvent(new InputEvent('beforeinput', {
      inputType: 'insertLineBreak', bubbles: true, cancelable: true,
    }))).toBe(false);
    expect(press(input, 'Enter')).toBe(false);
    expect(first.textContent).toBe('First');
    const button = second.closest('button');
    button.click();
    const buttonInput = doc.querySelector(inlineInput);
    expect(buttonInput?.value).toBe('Send');
    expect(buttonInput?.closest('button')).toBeNull();
    expect(press(buttonInput, 'Enter')).toBe(false);
    expect(second.closest('button')).toBe(button);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('restores text from the validated parent and includes it in the next save snapshot', () => {
    const { srcDoc, targets } = buildHtmlDocEdit('<button>Send</button>', 'session');
    const [id] = targets.keys();
    const doc = parseDoc(srcDoc);
    const frame = new EventTarget();
    const host = { postMessage: vi.fn() };
    const postMessage = runBridge(doc, frame, host);
    const send = (data, source = host) => frame.dispatchEvent(new MessageEvent('message', {
      data: { channel: 'session', ...data }, source,
    }));
    const target = doc.querySelector(marker);
    target.click();
    const input = doc.querySelector(inlineInput);
    input.value = '发';
    input.dispatchEvent(new InputEvent('input', { isComposing: true }));
    expect(postMessage).not.toHaveBeenCalled();
    input.value = '发送';
    input.dispatchEvent(new CompositionEvent('compositionend'));
    expect(postMessage).toHaveBeenLastCalledWith({ channel: 'session', id, text: '发送', revision: 0 }, '*');
    const undo = { request: 'restore', id, text: 'Send', revision: 1 };
    send(undo, window);
    expect(doc.querySelector(inlineInput)).toBe(input);
    send(undo);
    expect(doc.querySelector(inlineInput)).toBeNull();
    send({ ...undo, text: 'Stale restore' });
    expect(target.textContent).toBe('Send');
    send({ ...undo, text: '发送', revision: 2 });
    expect(target.textContent).toBe('发送');
    send({ request: 'snapshot', requestId: 1, freeze: true });
    expect(postMessage).toHaveBeenLastCalledWith({ channel: 'session', requestId: 1, changes: { [id]: '发送' } }, '*');
  });

  it('rehydrates only known IDs as plain text, including empty drafts', () => {
    const source = '<p>First <b>Second</b></p>';
    const [firstId, secondId] = [...buildHtmlDocEdit(source, 'old').targets.keys()];
    const { srcDoc, targets } = buildHtmlDocEdit(source, 'new', {
      [firstId]: '</span><strong>draft</strong>', [secondId]: '', unknown: 'ignored',
    });
    const doc = parseDoc(srcDoc);
    expect(doc.querySelector('strong')).toBeNull();
    const [first, second] = doc.querySelectorAll(marker);
    expect(first?.textContent).toBe('</span><strong>draft</strong>');
    runBridge(doc);
    second?.click();
    expect(doc.querySelector(inlineInput)?.value).toBe('');
    expect([...targets.values()].map(({ text }) => text)).toEqual(['First', 'Second']);
    expect(srcDoc).not.toContain('ignored');
  });
});
