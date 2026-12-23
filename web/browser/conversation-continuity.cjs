// Run from web/ with Playwright and its Chromium and WebKit browsers installed.
// Exercise the real SSE parser, conversation hook and view with a local memory stream.
const assert = require('node:assert/strict');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium, webkit } = require('playwright');

async function check(engine, files) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 820 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://fixture.test/**', route => {
      const pathname = new URL(route.request().url()).pathname;
      if (/^\/icons\/[\w-]+\.svg$/.test(pathname)) {
        return route.fulfill({ path: path.join(__dirname, '../public', pathname) });
      }
      if (pathname === '/') return route.fulfill({
        contentType: 'text/html',
        body: '<meta name="viewport" content="width=device-width"><main style="display:flex;flex-direction:column;height:400px"></main><script type="module" src="/stdin.js"></script>',
      });
      const file = files.find(entry => entry.path.endsWith(pathname));
      return file ? route.fulfill({ contentType: 'text/javascript', body: Buffer.from(file.contents) }) : route.abort();
    });
    await page.addInitScript(() => {
      const base = { viewId: 'view', historyVersion: 'v1' };
      const run = window.run = { agentId: 'example', sessionId: 's', paneId: '%1', runId: 'r' };
      const prompt = { id: 'prompt', sessionId: 's', status: 'complete', kind: 'message', role: 'user',
        content: [{ type: 'text', text: 'Question' }] };
      const streams = window.streams = [];
      const fetchAsset = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (new URL(url, location.href).pathname.startsWith('/icons/')) return fetchAsset(url, init);
        const body = init?.body ? JSON.parse(init.body) : {};
        const active = body.run ?? body.target;
        if (url.endsWith('/discover')) return Response.json({ descriptor: {
          ...base, session: active, run: active, capabilities: { history: true, live: 'delta' },
        } });
        if (url.endsWith('/page')) return Response.json({ status: 'ok', page: {
          ...base, sessionId: active.sessionId, hasMore: false,
          items: active.sessionId === 's' ? [prompt] : [{ ...prompt, sessionId: active.sessionId,
            content: [{ type: 'text', text: 'Another question' }] }],
        } });
        if (!url.includes('/live?')) throw new Error('Unexpected request ' + url);
        return new Response(new ReadableStream({
          start(controller) {
            const send = data => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n'));
            streams.push({
              ready: replayThroughSequence => send({ type: 'ready', checkpoint: {
                ...base, streamSequence: 0, replayThroughSequence,
              } }),
              event: event => send({ type: 'event', event }),
              close: () => controller.close(),
            });
          },
        }));
      };
    });
    await page.goto('https://fixture.test/');
    await page.addStyleTag({ path: 'src/styles.css' });
    await page.waitForFunction(() => window.streams.length === 1);
    await page.evaluate(() => {
      const stream = window.streams[0];
      stream.ready();
      window.openReply = (connection, text) => connection.event({
        type: 'item.opened', sequence: 1, provisionalId: 'answer',
        draft: { kind: 'message', role: 'assistant', content: [{ type: 'text', text }] },
      });
      window.append = (connection, sequence, text) => connection.event({
        type: 'item.delta', sequence, provisionalId: 'answer',
        delta: { op: 'text.append', target: 'message.content', blockIndex: 0, text },
      });
      window.answer = 'Start\n\n```mermaid\nflowchart TD\nA["业务数据<br/>source_table"]-->B-->C-->D\n```\n\n'
        + Array.from({ length: 60 }, (_, i) => '- row ' + i + ' 这是一条较长的多行列表内容，用于检查阅读位置。\n').join('');
      window.openReply(stream, window.answer);
    });
    await page.waitForSelector('.chat-mermaid-preview img');
    await page.evaluate(async () => {
      const img = document.querySelector('.chat-mermaid-preview img');
      await img.decode();
      const scroll = document.querySelector('.chat-scroll');
      const row = () => scroll.querySelector('li:nth-child(22)');
      const y = () => row()?.getBoundingClientRect().top;
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      scroll.scrollTop += y() - scroll.getBoundingClientRect().top + 10;
      await frame();
      await frame();
      const stream = window.streams[0];
      for (let i = 0; i < 12; i++) {
        scroll.scrollTop += i < 6 ? -42 : 42;
        const before = y();
        window.append(stream, i + 2, '\nMore ' + i + '\n');
        await frame();
        await frame();
        if (Math.abs(y() - before) > 1 || !img.isConnected) throw new Error('Reading position changed during append');
      }
      const expected = y();
      window.drift = [];
      function observe() {
        if (!row() || Math.abs(y() - expected) > 1 || !img.isConnected) window.drift.push(y());
        window.watch = requestAnimationFrame(observe);
      }
      observe();
      stream.event({ type: 'stream.gap', sequence: 14, afterSequence: 13 });
      stream.close();
    });
    await page.waitForFunction(() => window.streams.length === 2);
    await page.evaluate(async () => {
      const stream = window.streams[1];
      const pause = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      stream.ready(33);
      await pause();
      window.openReply(stream, 'Start');
      await pause();
      window.append(stream, 33, window.answer.slice(5) + '\nRecovered');
    });
    await page.waitForFunction(() => document.querySelector('.chat-scroll').textContent.includes('Recovered'));
    assert.deepEqual(await page.evaluate(() => {
      cancelAnimationFrame(window.watch);
      return window.drift;
    }), []);
    await page.locator('.new-output').click();
    await page.evaluate(() => window.append(window.streams[1], 34, '\n\nMore after reconnect'));
    await page.waitForFunction(() => {
      const el = document.querySelector('.chat-scroll');
      return el.textContent.includes('More after reconnect') && Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) <= 1;
    });
    // Switch identities while streaming, then resume the first session.
    await page.evaluate(() => window.showRun({ ...window.run, sessionId: 'other', runId: 'other' }));
    await page.waitForFunction(() => window.streams.length === 3);
    await page.evaluate(() => window.streams[2].ready());
    await page.getByText('Another question').waitFor();
    assert.match(await page.locator('.chat-scroll').innerText(), /Another question/);
    assert.equal(await page.locator('.chat-scroll li').count(), 0);
    await page.evaluate(() => window.showRun(window.run));
    await page.waitForFunction(() => window.streams.length === 4);
    await page.evaluate(() => {
      const stream = window.streams[3];
      stream.ready(42);
      window.openReply(stream, 'Start');
      window.append(stream, 42, window.answer.slice(5) + '\nRecovered');
      window.append(stream, 43, '\nLive after switch');
    });
    await page.waitForFunction(() => document.querySelector('.chat-scroll')?.textContent.includes('Live after switch'));
    assert.equal(await page.locator('.chat-scroll li').count(), 60);
    // jsdom cannot resolve calc() or CSS variables. Inspect the actual export DOM before capture.
    assert.equal(await page.evaluate(async () => {
      const { exportAnswerImage } = await window.loadAnswerImage();
      const controller = new AbortController();
      const text = '<span style="opacity:calc(0)">private</span>'
        + '<span style="--alpha:0"><b style="opacity:var(--alpha)">private</b></span>'
        + '<span style="font-size:0">private</span><span style="color:transparent">private</span>'
        + '<span style="filter:opacity(0)">private</span>'
        + '<span style="display:inline-block;transform:scale(0)">private</span>'
        + '<span style="display:inline-block;width:0;overflow:hidden">private</span>'
        + '<span style="opacity:calc(0.5);color:red;font-weight:bold">visible</span>';
      const pending = exportAnswerImage({ text, signal: controller.signal });
      const content = document.querySelector('.answer-image-page article')?.textContent.trim();
      controller.abort();
      await pending.catch(error => { if (error.name !== 'AbortError') throw error; });
      return content;
    }), 'visible');
    // Check the exported pixels: a solid substitute or lost text clipping must fail.
    await page.addStyleTag({ path: 'src/answerImage.css' });
    const gradient = await page.evaluate(async () => {
      const { exportAnswerImage } = await window.loadAnswerImage();
      const pending = exportAnswerImage({ text: 'test', signal: new AbortController().signal });
      const box = document.querySelector('.answer-image-page .handmux-wordmark span').getBoundingClientRect();
      const mark = document.querySelector('.answer-image-page .handmux-wordmark').getBoundingClientRect();
      const width = document.querySelector('.answer-image-page').offsetWidth;
      const [blob] = await pending;
      const image = new Image();
      image.src = URL.createObjectURL(blob);
      await image.decode();
      URL.revokeObjectURL(image.src);
      const scale = image.width / width;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(box.width * scale);
      canvas.height = Math.round(box.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, -Math.round(box.x * scale), -Math.round(box.y * scale));
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const greens = [];
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 1] - pixels[i] > 100) greens.push(pixels[i + 1]);
      }
      ctx.drawImage(image, -Math.round(mark.x * scale), -Math.round(mark.y * scale));
      const hand = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let light = 0;
      for (let i = 0; i < hand.length; i += 4) {
        if (hand[i] > 225 && hand[i + 1] > 225 && hand[i + 2] > 225) light++;
      }
      ctx.drawImage(image, 0, canvas.height - image.height);
      const background = Array.from(ctx.getImageData(1, canvas.height - 2, 1, 1).data);
      return [greens.length, Math.min(...greens), Math.max(...greens), light, background];
    });
    assert.ok(gradient[0] > 20 && gradient[1] < 225 && gradient[2] > 232, JSON.stringify(gradient));
    assert.ok(gradient[3] > 20, 'Expected light hand lettering');
    assert.deepEqual(gradient[4], [34, 35, 42, 255]);
    assert.deepEqual(errors, []);
    console.log(engine.name(), 'passed');
  } finally {
    await browser.close();
  }
}

async function main() {
  const { outputFiles } = await build({
    stdin: { contents: `
      import { createRoot } from 'react-dom/client';
      import View from './src/components/AgentConversationView.tsx';
      import { useAgentConversation } from './src/hooks/useAgentConversation.ts';
      window.loadAnswerImage = () => import('./src/answerImage.ts');
      function App({ run }) { return <View conversation={useAgentConversation(run)} /> }
      const root = createRoot(document.querySelector('main'));
      window.showRun = run => root.render(<App run={run} />);
      window.showRun(window.run);
    `, loader: 'tsx', resolveDir: process.cwd() },
    // Vite serves public icons at the root. Keep imported ?raw SVGs as text.
    external: ['/icons/*.svg'],
    loader: { '.svg': 'text', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl' },
    bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    format: 'esm', splitting: true, outdir: 'dist',
  });
  for (const engine of [chromium, webkit]) await check(engine, outputFiles);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
