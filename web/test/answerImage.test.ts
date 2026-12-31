import { describe, expect, it, vi } from 'vitest';
import DOMPurify, { type Config } from 'dompurify';
import { domToCanvas } from 'modern-screenshot';
import { exportAnswerImage, imagePages, PAGE_OVERHEAD } from '../src/answerImage.js';

vi.mock('modern-screenshot', () => ({ domToCanvas: vi.fn() }));

describe('answer image', () => {
  it('uses one crisp PNG for short replies, reduces scale before splitting', () => {
    expect(imagePages(440, 900, [])).toEqual([{ start: 0, height: 900, scale: 3 }]);
    const [medium] = imagePages(440, 5000, []);
    expect(medium!.scale).toBeGreaterThan(2);
    expect(medium!.scale).toBeLessThan(3);
    expect(imagePages(440, 10000, [])).toHaveLength(2);
    expect(imagePages(440, 13900, [])).toHaveLength(3);
  });

  it('tiles continuously without cutting through the measured text lines', () => {
    const spans = Array.from({ length: 2000 }, (_, i) => ({ top: i * 25, bottom: i * 25 + 22 }));
    const pages = imagePages(780, 50000, spans);
    let offset = 0;
    for (const page of pages) {
      expect(page.scale).toBe(2);
      expect(page.start).toBe(offset);
      offset += page.height;
      expect(spans.some(span => span.top < offset && span.bottom > offset)).toBe(false);
      expect((page.height + PAGE_OVERHEAD) * page.scale).toBeLessThanOrEqual(14000);
      expect((page.height + PAGE_OVERHEAD) * 780 * page.scale ** 2).toBeLessThanOrEqual(10_000_000);
    }
    expect(offset).toBe(50000);
  });

  it('renders plain prompt and formatted reply only, without loading user HTML or leaving a detached surface', async () => {
    const mock = vi.mocked(domToCanvas);
    mock.mockImplementationOnce(async node => {
      if (!(node instanceof HTMLElement)) throw new Error('expected page');
      const page = node;
      const footer = page.querySelector('footer')!;
      expect(footer.previousElementSibling?.querySelector('article')).toBeTruthy();
      expect(footer.querySelector('.handmux-wordmark')?.textContent).toBe('handmux');
      expect(footer.querySelector('.answer-image-source')?.textContent).toBe('GitHub 开源免费');
      expect(footer.querySelector('small')?.textContent).toBe('随时随地，掌控你的终端和Agent');
      expect(footer.querySelector('.answer-image-credit')?.textContent).toBe('由handmux长截图功能生成');
      expect(footer.querySelector('div > span:last-child')?.textContent).toBe('handmux.com');
      expect(page.textContent).toContain('<b>my question</b>');
      expect(page.querySelector('strong')?.textContent).toBe('answer');
      expect(page.querySelector('iframe, img, svg, style, [onclick], [srcset], .evil')).toBeNull();
      expect(page.innerHTML).not.toContain('tracker.example');
      expect(page.textContent).not.toContain('private');
      expect(page.textContent).toContain('visible sibling');
      expect(page.textContent).toContain('colored');
      expect(Array.from(page.querySelectorAll('table td'), cell => cell.textContent)).toEqual(['markdown cell', 'html cell']);
      throw new Error('canvas failed');
    });
    await expect(exportAnswerImage({
      text: [
        '**answer**',
        '<span class="evil" style="background:url(https://tracker.example)">ok</span>',
        '<span hidden>private</span><span style="display:none">private</span>',
        '<section hidden><b>private</b></section>',
        '<section style="display:none">private</section>',
        '<section style="visibility:collapse">private</section>',
        '<section style="opacity:0%">private</section>',
        '<span style="font-size:0">private</span>',
        '<section style="color:transparent"><b>private</b></section>',
        '<span style="color:#1230">private</span>',
        '<span style="-webkit-text-fill-color:transparent">private</span>',
        '<section style="filter:opacity(0)"><i>private</i></section>',
        '<span style="display:inline-block;transform:scale(0)">private</span>',
        '<span style="display:inline-block;width:0;overflow:hidden">private</span>',
        '<section style="opacity:0.5">visible sibling</section>',
        '<span style="color:red;background-color:yellow;font-weight:bold">colored</span>',
        '| header |\n| :--- |\n| markdown cell |',
        '<table style="width:100%;border-collapse:collapse"><tr><td style="padding:3px">html cell</td></tr></table>',
      ].join('\n\n'),
      prompt: '<b>my question</b>', signal: new AbortController().signal,
    })).rejects.toThrow('canvas failed');
    expect(document.querySelector('.answer-image-page')).toBeNull();
  });

  it('rejects the export if the sanitizer cannot produce a safe fragment', async () => {
    const clean = DOMPurify.sanitize;
    const purifier: { sanitize(input: string | Node, config?: Config): string | null } = DOMPurify;
    const spy = vi.spyOn(purifier, 'sanitize').mockImplementation((input, config) =>
      config?.RETURN_DOM_FRAGMENT ? null : clean(input, config));
    try {
      await expect(exportAnswerImage({
        text: '**answer**', prompt: 'question', signal: new AbortController().signal,
      })).rejects.toThrow('Empty answer');
    } finally { spy.mockRestore(); }
  });

  it('does not export the question alone when all answer content was hidden', async () => {
    await expect(exportAnswerImage({
      text: '<p hidden>private</p>', prompt: 'question', signal: new AbortController().signal,
    })).rejects.toThrow('Empty answer');
  });

  it('rejects an undrawn canvas and releases its memory', async () => {
    const canvas = document.createElement('canvas');
    Object.defineProperty(canvas, 'getContext', { value: () => ({ getImageData: () => ({ data: [0, 0, 0, 0] }) }) });
    vi.mocked(domToCanvas).mockResolvedValueOnce(canvas);
    await expect(exportAnswerImage({ text: 'hello', signal: new AbortController().signal }))
      .rejects.toThrow('Empty image');
    expect(canvas.width).toBe(0);
    expect(document.querySelector('.answer-image-page')).toBeNull();
  });

  it('honors cancellation before building the image', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(exportAnswerImage({ text: 'hello', signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
  });
});
