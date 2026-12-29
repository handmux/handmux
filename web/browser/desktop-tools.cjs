// Run from web/ with node browser/desktop-tools.cjs. No host or network needed.
const assert = require('node:assert/strict');
const {build} = require('esbuild');
const {chromium, webkit} = require('playwright');

// Body, toolbar, text and modal surface in the five appearance themes.
const themes = {
  classic: ['#1e1f22','#17181a','#eceef2','#25262a'],
  pure: ['#ffffff','#f5f6f8','#20232a','#ffffff'],
  ink: ['#0e0f0b','#15160f','#ece6d4','#1a1a14'],
  light: ['#f4efe1','#ece3d0','#2c2a20','#efe6d2'],
  dusk: ['#151109','#1b150c','#f6f1e7','#1b150d'],
};
const rgb = hex => 'rgb('+hex.slice(1).match(/../g).map(pair=>parseInt(pair,16)).join(', ')+')';

// A tap can synthesize a lasting hover on both Chromium and WebKit. Keep the
// controls mounted to inspect the released state, including a body-level sheet.
async function checkPointerFeedback(browser, css) {
  for (const [device,width] of [['mobile',390],['tablet',1100],['desktop',1280]]) {
    const touch = device !== 'desktop';
    const page = await browser.newPage({hasTouch:touch, isMobile:touch, viewport:{width,height:820}});
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <div class="app ${width>=1024?'desktop-layout':''}" data-chat-tone="light" data-device="${device}">
        <header class="topbar"><button class="session-name">Project</button><button class="topbar-icon">Git</button></header>
        <div class="settings-page" style="position:static">
          ${device==='mobile'?'':'<nav class="settings-index"><button>General</button></nav>'}
          <button class="settings-page-row">Settings</button>
        </div>
        <button class="inbox-row">Inbox</button>
        <div class="cc-quick"><button class="quick-cmd quick-cmd-plain">Continue</button></div>
        <div role="button" tabindex="0">Details</div>
      </div>
      <div class="overlay-layer chat-tone-surface" data-chat-tone="light">
        <div class="settings-card"><button class="sheet-action">Move</button><button class="fontbtn">Retry</button></div>
      </div>`);
    await page.addStyleTag({content:css});
    if (touch) {
      // The native tap overlay is painted separately from the CSS background.
      await page.evaluate(() => {
        document.addEventListener('touchstart', ({target}) => {
          target.dataset.tapColor = getComputedStyle(target).webkitTapHighlightColor;
        }, {capture:true, passive:true});
      });
    }
    const background = el => getComputedStyle(el).backgroundColor;
    const selectors = ['.session-name','.topbar-icon','.settings-page-row','.inbox-row','.sheet-action','.fontbtn'];
    if (device !== 'mobile') selectors.push('.settings-index button');
    if (touch) selectors.push('.quick-cmd','[role=button]');
    for (const selector of selectors) {
      const control = page.locator(selector);
      const before = await control.evaluate(background);
      if (touch) {
        await control.tap();
        assert.equal(await control.getAttribute('data-tap-color'),'rgba(0, 0, 0, 0)',device+' native tap flash on '+selector);
        // Chromium can keep painting pressed styles briefly after touchend.
        await page.waitForFunction(({selector,before}) =>
          getComputedStyle(document.querySelector(selector)).backgroundColor === before,
          {selector,before}, {timeout:1500});
      } else {
        await control.hover();
        assert.notEqual(await control.evaluate(background),before,'missing mouse hover on '+selector);
      }
    }
    const tool = page.locator('.topbar-icon');
    const cursor = await tool.evaluate(el=>getComputedStyle(el).cursor);
    assert.equal(cursor === 'pointer',!touch,'only mouse-capable devices need the pointer cursor');
    const idle = await tool.evaluate(background);
    await tool.evaluate(el => el.setAttribute('aria-pressed','true'));
    assert.notEqual(await tool.evaluate(background),idle,'selected tool must stay highlighted');
    await page.close();
  }
}

async function checkToolPanels(page) {
  await page.setViewportSize({width:320,height:640});
  await page.emulateMedia({reducedMotion:'reduce'});
  const baseline = {};
  for (const kind of ['ideas','schedule']) {
    await page.evaluate(kind => window.openPanel(kind), kind);
    const panel = page.locator('.standard-tool-panel');
    await panel.waitFor();
    for (const tone of Object.keys(themes)) {
      const values = await panel.evaluate((el,tone) => {
        el.closest('.app').dataset.chatTone = tone;
        const close = el.querySelector('.cmd-close');
        return [getComputedStyle(el).backgroundColor, getComputedStyle(el).color,
          getComputedStyle(el.querySelector('.tool-sheet-ic')).color, el.offsetHeight,
          el.querySelector('.standard-tool-head').offsetHeight, close.offsetWidth, close.offsetHeight];
      },tone);
      baseline[tone] ??= values;
      assert.deepEqual(values,baseline[tone],kind+' '+tone);
      assert.equal(values[0],rgb(themes[tone][3]));
      assert.deepEqual(values.slice(-2),[44,44]);
    }
    // A translated workspace and a portal account for the keyboard differently.
    const bounds = await panel.evaluate((el,kind) => {
      const host = el.closest('.app');
      host.style.setProperty('--form-height','340px');
      if (kind === 'ideas') host.style.transform = 'translateY(-300px)';
      else host.style.setProperty('--overlay-keyboard-inset','300px');
      const {top,bottom} = el.getBoundingClientRect();
      host.removeAttribute('style');
      return [top,bottom];
    },kind);
    assert.deepEqual(bounds,[12,340]);
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if (kind === 'ideas') {
      const input = page.locator('.idea-input');
      assert.equal(await input.evaluate(el=>getComputedStyle(el).fontSize),'16px');
      const bar = panel.locator('.idea-compose .input-wrap');
      const inline = () => bar.evaluate(el => {
        const field = el.querySelector('textarea').getBoundingClientRect();
        const mic = el.querySelector('.input-mic').getBoundingClientRect();
        const action = el.querySelector('.idea-act').getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return field.right <= mic.left && mic.right <= action.left && action.right < box.right &&
          mic.bottom === action.bottom && mic.bottom < box.bottom && field.bottom === mic.bottom;
      });
      assert.ok(await inline());
      await input.fill('long text '.repeat(40));
      assert.ok(await inline());
      await input.fill('example');
      await page.locator('.idea-act').click();
      await page.locator('.idea-text').click();
      assert.equal(await input.inputValue(),'example');
      assert.ok(await inline());
      assert.ok(await panel.evaluate(el=>[...el.querySelectorAll('button')].every(b=>b.offsetWidth>=44 && b.offsetHeight>=44)));
      await page.locator('.idea-cancel').click();
    } else {
      await page.locator('.scheduled-head-action').click();
      await page.locator('.scheduled-value-button').first().click();
      const picker = page.locator('.scheduled-picker-layer .settings-card');
      assert.equal(await picker.evaluate(el=>getComputedStyle(el).backgroundColor),baseline.dusk[0]);
      assert.match(await picker.locator('input').first().evaluate(el=>getComputedStyle(el).colorScheme),/dark/);
      assert.ok(await picker.evaluate(el=>el.contains(document.activeElement)));
      await page.keyboard.press('Shift+Tab');
      assert.ok(await picker.evaluate(el=>el.contains(document.activeElement)));
      await picker.locator('.sheet-cancel').click();
      await page.locator('.scheduled-message-card textarea').fill('draft');
      await panel.locator('.cmd-close').click();
      const confirm = page.locator('.scheduled-confirm-layer .settings-confirm');
      assert.ok(await confirm.evaluate(el=>el.contains(document.activeElement)));
      await confirm.locator('button').first().click();
      assert.equal(await page.locator('.scheduled-message-card textarea').inputValue(),'draft');
      await panel.locator('.cmd-close').click();
      await confirm.locator('button.danger').click();
      await panel.waitFor({state:'detached'});
      continue;
    }
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await panel.locator('.cmd-close').click();
    await panel.waitFor({state:'detached'});
  }
}

async function check(engine, files) {
  const browser = await engine.launch();
  try {
    await checkPointerFeedback(browser,files.find(file=>file.path.endsWith('/stdin.css')).text);
    const page = await browser.newPage({viewport:{width:320,height:380}});
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://fixture.test/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({
        contentType:'text/html',
        body:'<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/stdin.css"><main></main><script type="module" src="/stdin.js"></script>',
      });
      if (path === '/api/git/diff') return route.fulfill({json:{
        diff:'diff --git a/example b/example\n@@ -1,3 +1,2 @@\n-'+'long '.repeat(35)+'\n-deleted\n+added\n tail\n',truncated:false,
      }});
      const file = files.find(f => f.path.endsWith(path));
      return file ? route.fulfill({contentType:path.endsWith('.css') ? 'text/css' : 'text/javascript', body:Buffer.from(file.contents)}) : route.abort();
    });
    await page.addInitScript(() => {
      localStorage.setItem('tw_lang','zh');
      Object.defineProperty(window, 'speechSynthesis', {value:{
        speak() {}, cancel() {}, pause() {}, resume() {}, getVoices:()=>[], addEventListener() {}, removeEventListener() {},
      }});
      window.SpeechSynthesisUtterance = class {};
    });
    await page.goto('https://fixture.test/');
    // Change the tone on an already open portal in full-screen and docked layouts.
    const palettes = await page.evaluate(tones => {
      const portal = document.body.appendChild(document.createElement('div'));
      portal.className = 'chat-tone-surface';
      const results = [];
      for (const dock of ['', 'desktop-tool-sheet']) {
        for (const [tool, tabs, control, menu] of [
          ['file-manager','file-tabs','<button class="browse-entry"></button>','dd-menu'],
          ['git-sheet','file-tabs','<div class="git-tab active"><button class="git-tab-label"></button></div>','git-fetch-dialog settings-confirm'],
          ['browser-sheet','browser-tabs','<input class="browser-address">','browser-options-card'],
        ]) {
          portal.innerHTML = `<div class="file-sheet open ${tool} ${dock}"><div class="${tabs}"></div>
            ${control}<div class="${menu}"></div></div>`;
          for (const tone of tones) {
            portal.dataset.chatTone = tone;
            const panel = portal.firstElementChild;
            results.push({tone,tool,dock,colors:[getComputedStyle(panel).backgroundColor,
              getComputedStyle(panel.firstElementChild).backgroundColor,getComputedStyle(panel.querySelector('button,input')).color,
              getComputedStyle(panel.lastElementChild).backgroundColor]});
          }
        }
      }
      portal.remove();
      return results;
    }, Object.keys(themes));
    for (const {tone,tool,dock,colors} of palettes) {
      assert.deepEqual(colors,themes[tone].map(rgb),[tone,tool,dock].join(' '));
    }
    const device = mode => page.evaluate(mode => {
      document.querySelector('main').className = 'app';
      document.querySelector('main').dataset.device = mode;
    }, mode);
    await device('mobile');
    assert.equal(await page.locator('.browser-consent').evaluate(el=>getComputedStyle(el).paddingLeft),'22px');
    await page.locator('.browser-consent-enable').click();
    await page.locator('.doc-player').waitFor();
    for (const [tone, palette] of Object.entries(themes)) {
      assert.equal(await page.locator('.doc-md').evaluate((doc,tone)=>{
        doc.closest('.app').dataset.chatTone = tone;
        return getComputedStyle(doc).color;
      },tone),rgb(palette[2]));
    }
    assert.equal(await page.locator('.doc-player button:visible').count(),3);
    await page.locator('.doc-player button').first().click();
    await page.locator('.doc-player button').last().click();
    for (const width of [320,375,390,430]) {
      await page.setViewportSize({width,height:380});
      const {overflow, actual, singleRow, fits} = await page.locator('.doc-toolbar').evaluate(el => {
        // Compare every visible control to the original single-row mobile layout.
        const bounds = () => [...el.querySelectorAll('button')].filter(b=>b.offsetWidth)
          .map(b=>{const {x,y,width,height} = b.getBoundingClientRect(); return [x,y,width,height];});
        const actual = bounds();
        const overflow = el.scrollWidth - el.clientWidth;
        el.style.flexWrap = 'nowrap';
        el.style.justifyContent = 'normal';
        const singleRow = bounds();
        const fits = el.scrollWidth <= el.clientWidth + 1;
        el.style.removeProperty('flex-wrap');
        el.style.removeProperty('justify-content');
        return {overflow, actual, singleRow, fits};
      });
      if (width >= 375) assert.ok(fits, engine.name() + ' expected one row @' + width);
      if (fits) assert.deepEqual(actual, singleRow, engine.name() + ' mobile toolbar positions @' + width);
      assert.ok(overflow <= 1, engine.name() + ' toolbar overflow ' + overflow + ' @' + width);
    }
    await page.setViewportSize({width:320,height:460});
    await page.addStyleTag({content:'.doc-toolbar button { font-size: 28px !important; }'});
    await page.locator('.doc-info > button').click();
    await page.locator('.doc-info-download').waitFor();
    await page.setViewportSize({width:1024,height:650});
    await page.evaluate(()=>window.picture());
    const picture = page.locator('.doc-image-wrap');
    await picture.waitFor();
    assert.ok((await picture.boundingBox()).height <= 420);
    const zoom = page.locator('.doc-image-zoom');
    const more = zoom.getByRole('button',{name:'更多操作'});
    for (const mode of ['mobile','tablet']) {
      await device(mode);
      await page.setViewportSize({width:mode==='mobile' ? 320 : 1024,height:650});
      assert.equal(await more.count(),1,'screen readers can find More before focus');
      assert.equal(await zoom.evaluate(el=>[...el.querySelectorAll('button')].filter(b=>b.offsetWidth > 1).length),2);
      const plus = zoom.getByRole('button',{name:'放大'});
      await plus.focus();
      const before = await plus.boundingBox();
      // macOS WebKit uses Option-Tab for all controls without Full Keyboard Access.
      await page.keyboard.press(engine.name()==='webkit' && process.platform==='darwin' ? 'Alt+Tab' : 'Tab');
      const focus = await more.evaluate(el=>({
        focused: el === document.activeElement, visible: el.offsetWidth >= 30 && getComputedStyle(el).clipPath === 'none',
        fits: el.getBoundingClientRect().right <= window.innerWidth,
      }));
      assert.deepEqual(focus,{focused:true,visible:true,fits:true});
      assert.deepEqual(await plus.boundingBox(),before,'focusing More keeps zoom controls in place');
      await page.keyboard.press('Enter');
      await page.locator('.sheet-cancel').click();
      await plus.focus();
      assert.ok(await more.evaluate(el=>el.offsetWidth <= 1));
    }
    await device('desktop');
    assert.ok((await picture.boundingBox()).height > 500);
    assert.equal(await page.locator('.doc-image-zoom button:visible').count(),4);
    await page.evaluate(()=>window.review());
    await page.locator('.git-diff-pair').first().waitFor();
    for (const [tone, palette] of Object.entries(themes)) {
      const colors = await page.locator('.git-sheet').evaluate((sheet,tone)=>{
        sheet.closest('.app').dataset.chatTone = tone;
        return ['add','del','ctx'].map(kind=>getComputedStyle(sheet.querySelector('.git-diff-'+kind)).color);
      },tone);
      const light = tone === 'pure' || tone === 'light';
      assert.equal(colors[0],rgb(light ? '#135832' : '#69d899'));
      assert.equal(colors[1],rgb(light ? '#92271f' : tone === 'classic' ? '#ff817a' : '#ff9a80'));
      assert.equal(colors[2],rgb(palette[2]));
    }
    for (const wrap of [true,false]) {
      if (!wrap) await page.locator('.doc-wrap-toggle').click();
      await page.locator('.git-reader-content[data-wrap="'+wrap+'"]').waitFor();
      const rows = await page.locator('.git-diff-pair').evaluateAll(nodes=>nodes.map(node=>
        [...node.children].map(el => {const box = el.getBoundingClientRect();return [box.x,box.y,box.height];})));
      assert.equal(rows.length,3);
      for (const [left,right] of rows) {
        assert.equal(left[1],right[1]);
        assert.equal(left[2],right[2]);
        assert.equal(rows[0][1][0],right[0]);
      }
      const overflow = await page.locator('.git-diff').evaluate(el=>el.scrollWidth - el.clientWidth);
      assert.equal(overflow > 1,!wrap);
    }
    await page.setViewportSize({width:420,height:650});
    await page.locator('.git-review-files').waitFor({state:'detached'});
    await page.locator('.git-diff-pair').first().waitFor({state:'detached'});
    // A wide phone or tablet must still get the mobile layout. Switch modes in place.
    await page.setViewportSize({width:1024,height:650});
    for (const mode of ['desktop','mobile','tablet']) {
      await device(mode);
      await page.evaluate(mode => window.home(mode), mode);
      await page.locator('[data-mode="'+mode+'"] .project-resource-add').first().waitFor();
      const layout = await page.locator('.project-content').evaluate(home => {
        const [first,second] = home.querySelectorAll('.project-resource-section');
        return [
          getComputedStyle(home.querySelector('.project-description p')).webkitLineClamp,
          home.querySelector('.project-resource-add').offsetWidth,
          home.querySelectorAll('.project-overview-counts dd').length,
          first.offsetTop === second.offsetTop,
        ];
      });
      assert.deepEqual(layout, mode === 'desktop' ? ['1',44,0,true] : ['3',32,2,false]);
    }
    for (const desktop of [true,false]) {
      await device(desktop ? 'desktop' : 'mobile');
      await page.setViewportSize({width:desktop ? 734 : 320,height:380});
      await page.evaluate(desktop=>window.approval(desktop), desktop);
      const option = page.locator('.chat-gate-opt');
      await option.waitFor();
      await page.waitForTimeout(340);
      assert.ok(await option.evaluate(button => {
        const outer = button.closest('.chat-gate').getBoundingClientRect();
        const box = button.getBoundingClientRect();
        return box.left >= outer.left && box.right <= outer.right;
      }), 'approval controls fit the pane');
      assert.ok(await option.locator('.chat-gate-opt-desc').evaluate(el =>
        el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1), 'full approval scope is readable');
      if (desktop) {
        await page.locator('#other').focus();
        await page.locator('.inline-request .settings-title').click();
        assert.equal(await option.isVisible(),false);
        await page.locator('.inline-request .settings-title').click();
      }
      await option.click();
      assert.equal(await page.evaluate(()=>window.responses),0);
      await page.locator('.chat-gate-btn.primary').click();
      assert.equal(await page.evaluate(()=>window.responses),1);
    }
    await checkToolPanels(page);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),'passed');
  } finally { await browser.close(); }
}

async function main() {
  const entryStyles = require('node:fs').readFileSync('src/main.tsx','utf8')
    .split('\n').filter(line => /^import ['"].*\.css['"]/.test(line))
    .map(line => line.replace('./','./src/')).join('\n');
  const {outputFiles} = await build({
    stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
      import {createRoot} from 'react-dom/client';
      ${entryStyles}
      import './src/components/desktopToolContents.css';
      import AgentInteractionLayer from './src/components/AgentInteractionLayer.tsx';
      import './src/overlays/desktopPanels.css';
      import BrowserSheet from './src/components/BrowserSheet.tsx';
      import DocView from './src/components/DocView.tsx';
      import {GitReader} from './src/components/GitReader.tsx';
      const root = createRoot(document.querySelector('main'));
      import ProjectPage from './src/projectTask/ProjectPage.tsx';
      import IdeaPanel from './src/components/IdeaPanel.tsx';
      import ScheduledMessagesSheet from './src/components/ScheduledMessagesSheet.tsx';
      window.openPanel = kind => {
        const close = () => root.render(null);
        const snapshot = {serverNow:Date.now(),timeZone:'UTC',tasks:[],exceptions:[]};
        root.render(<div className="app chat-tone-surface" data-device="mobile" data-chat-tone="light">
          {kind === 'ideas' ? <IdeaPanel open window="example" session="demo" label={'long project '.repeat(10)}
            micAvailable onClose={close} onSend={()=>{}}/> :
            <ScheduledMessagesSheet scope={{tmuxSession:'demo',paneId:'%1'}} run={{agentId:'test',sessionId:'demo',paneId:'%1',runId:'run'}}
              controller={{snapshot,refresh:async()=>snapshot}} onClose={close}/>}
        </div>);
      };
      window.home = mode => root.render(<div className="project-ui" data-mode={mode}>
        <ProjectPage desktop={mode==='desktop'} projectId="demo" description={'Example '.repeat(140)}
          items={[]} repositoryRoot={null} scrollTop={0} onScrollChange={()=>{}} />
      </div>);
      window.approval = desktop => {
        window.responses = 0;
        const request = {id:'request',type:'approval',intent:'command_approval',prompt:'command',
          details:[{type:'text',kind:'reason',text:'long reason '.repeat(120)}],
          options:[{id:'grant',label:'grant',description:'example'.repeat(65),approvalScope:'session'}]};
        root.render(<div className="app" data-device={desktop?'desktop':'mobile'} data-chat-tone="dusk">
          <input id="other"/><section className="conversation-page pane-surface-page" style={{width:desktop?'50%':'100%'}}>
            <div style={{flex:1}}/>
            <AgentInteractionLayer key={String(desktop)} desktop={desktop}
              controller={{pending:[request],respond:async()=>{window.responses++}}}/>
            <textarea/>
          </section></div>);
      };
      const doc = () => root.render(<div className="file-sheet open"><div className="file-body">
        <DocView type="markdown" name="a.md" path="/a.md" content={'# A\\n## B\\n## C\\nExample'} onEdit={()=>{}} />
      </div></div>);
      window.picture = () => root.render(<div className="file-sheet open"><div className="file-body">
        <DocView type="image" name="a.svg" path="/a.svg" content="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='1700'/%3E" />
      </div></div>);
      window.review = () => root.render(<div className="file-sheet open git-sheet"><div className="git-body">
        <GitReader desktop docked entries={[{path:'example',x:'M',y:' '},{path:'b',x:'M',y:' '}]} repo="/tmp/demo" index={0} onIndex={()=>{}} />
      </div></div>);
      root.render(<BrowserSheet browser={{open:false,accessEnabled:false,tabs:[],history:[],consentOpen:true,enableAccess:doc}}
        staticPreview={{tabs:[]}} />);
    `}, external:['/icons/*.svg','/fonts/*'],loader:{'.svg':'text','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'},
    // The fixture never records audio. Supply the URL normally emitted by Vite.
    plugins:[{name:'worker-url',setup(build) {
      build.onLoad({filter:/pcm-worklet[.]ts$/},()=>({contents:"export default '/unused-worker.js'"}));
    }}],
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    format:'esm',splitting:true,outdir:'dist',
  });
  for (const engine of [chromium,webkit]) await check(engine,outputFiles);
}
main().catch(e=>{console.error(e);process.exitCode=1;});
