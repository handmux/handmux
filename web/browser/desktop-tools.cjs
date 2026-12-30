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

// A fixed child of the low-z dock can look centered but lose clicks to a pinned
// drawer or either resize handle. Check hit targets, not just bounding boxes.
async function checkDockedOverlays(page) {
  await page.setViewportSize({width:1060,height:700});
  await page.evaluate(() => {
    document.querySelector('main').className = '';
    document.body.appendChild(document.createElement('div')).id = 'overlay-root';
    localStorage.setItem('tw_git_repos',JSON.stringify({test:['/work']}));
  });
  const open = (kind,options={}) => page.evaluate(args=>window.showTool(...args),[kind,options]);
  const click = selector => page.locator(selector).first().click();
  const escape = async selector => {
    await page.keyboard.press('Escape');
    await page.locator(selector).waitFor({state:'hidden'});
  };
  const aboveNavigation = async (panel, backdrop) => {
    await page.locator(panel).waitFor();
    const misses = await page.locator(panel).evaluate((el,backdrop) => {
      const box = el.getBoundingClientRect();
      return [[box.left+16,box.top+box.height/2],[40,240],[410,240],[740,360]].filter(([x,y])=>{
        const hit=document.elementFromPoint(x,y);
        return !el.contains(hit) && !hit?.matches(backdrop);
      });
    },backdrop);
    assert.deepEqual(misses,[],panel+' or its backdrop must own pointer hits');
  };
  for (const width of [320,650]) {
    await open('doc',{width});
    await click('.doc-toolbar [aria-label=目录]');
    const outline = page.locator('.doc-toc');
    await outline.waitFor();
    assert.ok(await outline.evaluate(el=>{
      const tool = el.closest('.file-manager').getBoundingClientRect();
      const mask = document.querySelector('.doc-toc-backdrop').getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return mask.left>=tool.left && mask.right===tool.right && box.top===tool.top &&
        box.left>=tool.left && box.right<=tool.right && el.contains(document.elementFromPoint(box.left+20,box.top+30));
    }), 'the outline and its scrim stay inside the document panel');
    await escape('.doc-toc');
  }
  await open('git');
  await click('.git-tab-add');
  await aboveNavigation('.dirpick-card','.dirpick-backdrop');
  assert.ok(await page.evaluate(()=>{
    const mask = document.createElement('div');
    mask.className = 'settings-backdrop';
    document.getElementById('overlay-root').appendChild(mask);
    const hit = document.elementFromPoint(innerWidth/2,innerHeight/2);
    mask.remove();
    return hit === mask;
  }), 'an app dialog must still cover the dock dialog');
  await page.mouse.click(40,240);
  await page.locator('.dirpick-card').waitFor({state:'hidden'});
  await click('.git-branch-trigger');
  await aboveNavigation('.action-sheet','.bind-session-backdrop');
  await click('.git-fetch');
  await aboveNavigation('.git-fetch-dialog','.settings-confirm-backdrop');
  await page.locator('.git-fetch-dialog .settings-confirm-actions button:focus').waitFor();
  await page.keyboard.press('Tab');
  assert.ok(await page.locator('.git-fetch-dialog').evaluate(el=>el.contains(document.activeElement)),
    'Tab should not leave a Git confirmation');
  await escape('.git-fetch-dialog');
  assert.ok(await page.locator('.git-fetch').evaluate(el=>el===document.activeElement),
    'Escape should return focus to the fetch button');
  await escape('.action-sheet');
  assert.ok(await page.evaluate(()=>document.elementFromPoint(40,240).matches('.drawer')));

  for (const [kind,trigger] of [['files','.browse-more'],['image','.doc-image-more']]) {
    await open(kind);
    await click(trigger);
    await aboveNavigation('.action-sheet','.bind-session-backdrop');
    await open(kind,{open:false});
    await page.locator('.action-sheet').waitFor({state:'hidden'});
    await open(kind);
    await page.locator(trigger).waitFor();
    assert.equal(await page.locator('.action-sheet').count(),0,kind+' should not restore a stale menu');
  }

  // Tool details are transformed and centered. The image menu uses viewport
  // coordinates, even inside the detail dialog or a fullscreen file viewer.
  await page.evaluate(()=>Object.defineProperty(navigator,'canShare',{value:()=>false,configurable:true}));
  for (const kind of ['view_image','functions.view_image','image','diagram']) {
    const full = kind==='image';
    await page.setViewportSize({width:full ? 460 : 1580,height:900});
    await open(kind,{docked:!full});
    if (kind==='diagram') await click('.chat-mermaid-preview');
    await click('.doc-image-more');
    const sheet = page.locator('.action-sheet');
    await sheet.waitFor();
    assert.ok(await sheet.evaluate(el=>{
      const mask = document.querySelector('.bind-session-backdrop').getBoundingClientRect();
      return mask.left===0 && mask.top===0 && mask.width===innerWidth && mask.height===innerHeight &&
        [...el.querySelectorAll('button')].every(button=>{
          const {left,top,width,height}=button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(left+width/2,top+height/2));
        });
    }),kind+' image actions and backdrop must be reachable across the viewport');
    await page.keyboard.press('Tab');
    assert.ok(await sheet.evaluate(el=>el.contains(document.activeElement)),kind+' Tab remains in the child dialog');
    await sheet.locator('.sheet-action').nth(1).click();
    await sheet.locator('.settings-subtitle').waitFor();
    await sheet.locator('.sheet-cancel').click();
    await sheet.waitFor({state:'detached'});
    await click('.doc-image-more');
    await escape('.action-sheet');
    assert.ok(await page.locator(full?'.file-manager':kind==='diagram'?'.md-img-viewer':'.tool-sheet').isVisible());
    if (kind==='diagram') await escape('.md-img-viewer');
  }

  await page.setViewportSize({width:1060,height:700});
  await open('browser');
  await click('.browser-options-trigger');
  await click('.browser-options-danger');
  await aboveNavigation('.browser-profile-confirm','.browser-profile-confirm-backdrop');
  await click('.browser-profile-confirm button');
  await page.locator('.browser-options-backdrop').click({position:{x:20,y:20}});
  for (const height of [700,300]) {
    await page.setViewportSize({width:1060,height});
    await page.locator('.browser-history-more').last().click();
    const menu = page.locator('.browser-history-mode-menu');
    assert.ok(await menu.evaluate(el=>{
      const box = el.getBoundingClientRect();
      const clip = el.closest('.browser-history').getBoundingClientRect();
      return box.top>=clip.top-1 && box.bottom<=clip.bottom+1 &&
        el.contains(document.elementFromPoint(box.left+32,box.bottom-22));
    }), 'the bottom history entry must reveal its menu');
    await open('browser',{open:false});
    await menu.waitFor({state:'hidden'});
    await open('browser');
    await page.locator('.browser-history-more').last().waitFor();
    assert.equal(await menu.count(),0);
  }
  await click('.browser-options-trigger');
  await page.locator('.browser-options-action').last().click();
  assert.ok(await page.locator('.browser-profile-confirm').evaluate(el=>{
    const box=el.getBoundingClientRect();
    return box.top>=0 && box.bottom<=innerHeight && el.scrollHeight>el.clientHeight;
  }), 'browser help must scroll within a short window');
  await click('.browser-profile-confirm button');

  // Denied Clipboard API and unavailable execCommand trigger the real fallback.
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});
    document.execCommand = () => false;
  });
  await page.setViewportSize({width:460,height:700});
  for (const device of ['desktop','mobile']) {
    await open('doc',{device,docked:false});
    await click('.doc-info > button');
    await click('.doc-info-copy');
    const field = page.locator('.file-copy-text');
    await field.waitFor();
    assert.ok(await field.evaluate(el=>{
      const box = el.getBoundingClientRect();
      return el === document.elementFromPoint(box.left+30,box.top+26) &&
        el === document.activeElement && el.selectionStart===0 && el.selectionEnd===el.value.length;
    }), device+' manual copy must stay selectable above fullscreen files');
    if (device==='desktop') {
      await page.keyboard.press('Tab');
      assert.ok(await page.locator('.action-sheet').evaluate(el=>el.contains(document.activeElement)));
    }
    await click('.action-sheet .sheet-cancel');
    await field.waitFor({state:'detached'});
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
      if (path === '/api/download') return route.fulfill({
        contentType:'image/png',body:require('node:fs').readFileSync('public/icons/icon-192.png'),
      });
      const data = {
        '/api/dir':{path:'/work',home:'/work',parent:null,entries:[{name:'a.md',type:'doc'}]},
        '/api/git/worktree':{worktree:{path:'/work'}},'/api/git/worktrees':{worktrees:[]},
        '/api/git/status':{changes:[]},'/api/git/bases':{refs:[],preferred:null},'/api/git/log':{commits:[]},
        '/api/git/branches':{branches:[{name:'main',current:true}],remotes:['origin']},
      };
      if (data[path]) return route.fulfill({json:data[path]});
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
      await page.locator('.action-sheet').waitFor({state:'detached'});
      if (mode==='mobile') {
        await picture.locator('img').hover();
        await page.mouse.down();
        await page.locator('.action-sheet').waitFor();
        await page.mouse.up();
        assert.ok(await page.locator('.action-sheet').evaluate(el=>!!el.closest('.file-sheet')));
        await page.locator('.sheet-cancel').click();
        await page.locator('.action-sheet').waitFor({state:'detached'});
      }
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
    await checkDockedOverlays(page);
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
      import GitPanel from './src/components/GitPanel.tsx';
      import FileManager from './src/components/FileManager.tsx';
      import {ToolSheet} from './src/components/ConversationTool.tsx';
      import {AssistantMarkdown} from './src/components/ConversationEntry.tsx';
      import {OverlayPortal,OverlayProvider} from './src/overlays/OverlayHost.tsx';
      import {useDesktopMenuAnchor} from './src/overlays/desktopMenu.ts';
      import DocView from './src/components/DocView.tsx';
      import {GitReader} from './src/components/GitReader.tsx';
      const root = createRoot(document.querySelector('main'));
      const history = Array.from({length:12},(_,i)=>({title:'Page '+i,url:'https://example.test/'+i,visitedAt:i}));
      const directory = {owner:'demo',path:'/work'};
      function Tool({kind,open=true,device='desktop',docked=true}) {
        const desktop = device==='desktop';
        useDesktopMenuAnchor(desktop);
        const props = {desktop,docked,open,windowId:'test'};
        const tab = kind==='image' ? {key:'image',type:'image',name:'a.svg',path:'/work/a.svg',
          content:'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="120" height="170"/%3E'} :
          kind==='doc' ? {key:'doc',type:'markdown',name:'a.md',path:'/work/a.md',content:'# Heading\\n## Subheading'} :
          {key:'home',type:'home',name:'Home'};
        return <OverlayProvider device={device} chatTone="light">
          <div className={docked?'app desktop-layout':'app'} data-device={device} data-sidebar={docked?'pinned':undefined}
            style={{'--sidebar-width':'410px'}}>
            {docked && <>
              <div className="drawer open" id="session-drawer" data-desktop-mode="pinned"/>
              <div className="desktop-sidebar-divider"><div role="separator"/></div>
              <div className="desktop-tool-divider"><div role="separator"/></div>
            </>}
            {kind==='diagram' ? <AssistantMarkdown copyId="diagram" text={'~~~mermaid\\nflowchart LR\\nA --> B\\n~~~'}/> :
            kind.endsWith('view_image') ? <OverlayPortal>
              <ToolSheet tool={{name:kind,imagePath:'/local.png',input:{path:'/local.png'},isError:false}}
                copyId="preview" running={false} onClose={()=>root.render(null)}/>
            </OverlayPortal> : kind==='git' ? <GitPanel {...props}/> : kind==='browser' ?
              <BrowserSheet desktop={desktop} docked={docked} browser={{open,accessEnabled:true,tabs:[],historyActive:true,history,closeAfter:15,proxyAvailable:true}}
                staticPreview={{tabs:[]}}/> : <FileManager {...props} focusModal={!docked} projectDirectory={directory} tabs={[tab]} active={tab.key}/>}
          </div>
        </OverlayProvider>;
      }
      window.showTool = (kind,{width=320,...options}) => {
        document.documentElement.style.setProperty('--tool-visible',width+'px');
        document.documentElement.style.setProperty('--tool-top','46px');
        root.render(<Tool key={kind+options.device} kind={kind} {...options}/>);
      };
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
      build.onLoad({filter:/docInlineInput[.]ts$/},args=>args.suffix ? {loader:'text',contents:require('node:fs').readFileSync(args.path)} : undefined);
      build.onLoad({filter:/pcm-worklet[.]ts$/},()=>({contents:"export default '/unused-worker.js'"}));
    }}],
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    format:'esm',splitting:true,outdir:'dist',
  });
  for (const engine of [chromium,webkit]) await check(engine,outputFiles);
}
main().catch(e=>{console.error(e);process.exitCode=1;});
