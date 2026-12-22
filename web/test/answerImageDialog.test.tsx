import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnswerActions } from '../src/components/AnswerActions.js';
import { OverlayProvider } from '../src/overlays/OverlayHost.js';
import { exportAnswerImage } from '../src/answerImage.js';

vi.mock('../src/answerImage.js', () => ({ exportAnswerImage: vi.fn() }));

const generate = vi.mocked(exportAnswerImage);
const answer = '**answer**';
const first = new Blob(['first'], { type: 'image/png' });
const second = new Blob(['second'], { type: 'image/png' });
const create = vi.fn((blob: Blob) => blob === first ? 'blob:first' : 'blob:second');
const revoke = vi.fn();
let initialState: unknown;

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function open(prompt?: string) {
  const view = render(<OverlayProvider>
    <AnswerActions text={answer} {...(prompt ? { prompt } : {})} info={undefined}>12:34</AnswerActions>
  </OverlayProvider>);
  click('分享会话');
  return view;
}

beforeEach(() => {
  initialState = history.state;
  generate.mockReset();
  create.mockClear();
  revoke.mockClear();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = (blob: Blob | MediaSource) => create(blob as Blob);
    static revokeObjectURL = revoke;
  });
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await waitFor(() => expect(history.state).toEqual(initialState));
});

describe('answer image dialog', () => {
  it('isolates preview gestures and traps focus across confirmation, preview and return', async () => {
    generate.mockResolvedValue([first]);
    const transcript = vi.fn();
    render(<OverlayProvider>
      <div onPointerDown={transcript} onPointerMove={transcript} onPointerUp={transcript}
        onPointerCancel={transcript} onPointerLeave={transcript} onWheel={transcript} onClick={transcript}>
        <AnswerActions text={answer} prompt="question" info={undefined}>12:34</AnswerActions>
      </div>
    </OverlayProvider>);
    const trigger = screen.getByRole('button', { name: '分享会话' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('heading', { name: '分享会话' })).toBeTruthy();
    expect(screen.getByText('将生成长截图，预览后可保存或分享。')).toBeTruthy();
    transcript.mockClear();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' })));
    fireEvent.wheel(screen.getByRole('dialog'), { deltaY: -10 });
    click('生成长截图');
    const img = await screen.findByRole('img');
    const close = screen.getByRole('button', { name: '关闭' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '分享图片' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.pointerDown(img);
    fireEvent.pointerMove(img);
    fireEvent.pointerUp(img);
    fireEvent.pointerCancel(img);
    fireEvent.pointerOut(img);
    fireEvent.wheel(img, { deltaY: -60 });
    fireEvent.click(close);
    expect(transcript).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it('includes the question by default, previews one readable page at a time and releases its URL', async () => {
    generate.mockResolvedValue([first, second]);
    const share = vi.fn(async () => {});
    vi.stubGlobal('navigator', { canShare: () => true, share });
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    open('question');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '包含我的提问' }).checked).toBe(true);
    expect(generate).not.toHaveBeenCalled();
    click('生成长截图');
    const image = await screen.findByRole('img');
    expect(image.getAttribute('src')).toBe('blob:first');
    expect(generate).toHaveBeenCalledWith({ prompt: 'question', text: answer, signal: expect.any(AbortSignal) });
    expect(create).toHaveBeenCalledOnce();
    const scroll = image.parentElement!;
    scroll.scrollTop = 900;
    click('下一张');
    expect(screen.getByRole('img').parentElement?.scrollTop).toBe(0);
    expect(screen.getByRole('img').getAttribute('src')).toBe('blob:second');
    expect(revoke).toHaveBeenCalledWith('blob:first');
    click('保存图片');
    expect(save.mock.contexts[0]).toMatchObject({ download: 'handmux-2.png', href: 'blob:second' });
    await act(async () => click('分享图片'));
    expect(share).toHaveBeenCalledWith({ files: [expect.objectContaining({ name: 'handmux-2.png', type: 'image/png' })] });
    click('关闭');
    expect(revoke).toHaveBeenLastCalledWith('blob:second');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('excludes the question on request, handles retry and keeps saving available without sharing support', async () => {
    generate.mockRejectedValueOnce(new Error('private details')).mockResolvedValueOnce([first]);
    open('question');
    fireEvent.click(screen.getByRole('checkbox'));
    click('生成长截图');
    expect((await screen.findByRole('alert')).textContent).toContain('无法生成长截图');
    expect(screen.queryByText('private details')).toBeNull();
    click('重试');
    await screen.findByRole('img');
    expect(generate).toHaveBeenCalledTimes(2);
    for (const [options] of generate.mock.calls) expect(options).not.toHaveProperty('prompt');
    expect(screen.queryByRole('button', { name: '下一张' })).toBeNull();
    click('分享图片');
    expect((await screen.findByRole('alert')).textContent).toContain('请先保存图片');
    expect(screen.getByRole('button', { name: '保存图片' })).toBeTruthy();
    act(() => history.back());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(revoke).toHaveBeenCalledWith('blob:first');
  });

  it('closes the previous preview if its answer changes in place', async () => {
    generate.mockResolvedValue([first]);
    const view = open('question');
    click('生成长截图');
    await screen.findByRole('img');
    view.rerender(<OverlayProvider>
      <AnswerActions text="new answer" prompt="another question" info={undefined}>12:35</AnswerActions>
    </OverlayProvider>);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:first');
  });

  it.each(['cancel', 'unmount'])('defaults to including a prompt and ignores late results on %s', async action => {
    let finish!: (pages: Blob[]) => void;
    generate.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const view = open();
    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
    expect(screen.queryByText(/仅生成回答图片/)).toBeNull();
    click('生成长截图');
    expect(screen.getByRole('status').textContent).toContain('正在生成长截图');
    await waitFor(() => expect(generate).toHaveBeenCalledOnce());
    const [request] = generate.mock.calls[0]!;
    expect(request).not.toHaveProperty('prompt');
    if (action === 'cancel') click('取消');
    else view.unmount();
    expect(request.signal.aborted).toBe(true);
    await act(async () => finish([first]));
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

it('resolves earlier questions only after confirmation and cancels on close', async () => {
  let done!: (value: string) => void;
  const lookup = vi.fn((_signal: AbortSignal) => new Promise<string>(resolve => { done = resolve; }));
  generate.mockResolvedValue([first]);
  render(<OverlayProvider><AnswerActions text={answer} prompt={lookup} info={undefined}>12:34</AnswerActions></OverlayProvider>);
  expect(lookup).not.toHaveBeenCalled();
  click('分享会话');
  expect(lookup).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
  click('生成长截图');
  expect(screen.getByRole('status').textContent).toContain('正在生成长截图');
  expect(screen.queryByText(/仅生成回答图片/)).toBeNull();
  click('取消');
  expect(lookup.mock.calls[0]![0].aborted).toBe(true);
  click('分享会话');
  click('生成长截图');
  await act(async () => done('go on'));
  await screen.findByRole('img');
  expect(generate).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'go on' }));
});

it('drops a resolved question if history now pairs the same answer with different text', async () => {
  const view = render(<OverlayProvider>
    <AnswerActions text={answer} prompt={async () => 'old question'} info={undefined}>12:34</AnswerActions>
  </OverlayProvider>);
  click('分享会话');
  generate.mockResolvedValue([first]);
  click('生成长截图');
  await screen.findByRole('img');
  view.rerender(<OverlayProvider>
    <AnswerActions text={answer} prompt="new question" info={undefined}>12:34</AnswerActions>
  </OverlayProvider>);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('skips history entirely when unchecked and keeps the same title after rendering', async () => {
  const lookup = vi.fn(async () => 'question');
  generate.mockResolvedValue([first]);
  render(<OverlayProvider><AnswerActions text={answer} prompt={lookup} info={undefined}>12:34</AnswerActions></OverlayProvider>);
  click('分享会话');
  fireEvent.click(screen.getByRole('checkbox'));
  click('生成长截图');
  await screen.findByRole('img');
  expect(screen.getByRole('dialog', { name: '分享会话' })).toBeTruthy();
  expect(lookup).not.toHaveBeenCalled();
  expect(generate.mock.calls[0]![0]).not.toHaveProperty('prompt');
});
