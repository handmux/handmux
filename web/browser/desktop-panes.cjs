// Run from web/ with node browser/desktop-panes.cjs. No server, credentials or live sessions.
const assert = require('node:assert/strict');
const { build } = require('esbuild');
const { chromium, webkit } = require('playwright');

const panes = ['%1','%2'].map((id,i) => ({
  id, left:i*101, top:0, width:100, height:24, active:i===0,
  command:i?'zsh':'fixture',agent:i?null:'fixture',
}));
const session = { id:'$7', name:'isolated', epoch:'123:456' };
const target = { id:'$8', name:'destination', epoch:session.epoch };
const other = { id:'@2',name:'another',panes:1,active:true,paneList:[{id:'%3',active:true}] };
const windows = [{ id:'@1',name:'split',panes:2,width:201,height:24,paneList:panes,active:true }];
const run = { paneId:'%1',agentId:'fixture',sessionId:'session',runId:'run' };
const view = { viewId:'view', historyVersion:'1' };
const responses = {
  '/api/panes':panes,
  '/api/agents/capabilities':{ adapters:[{ id:'fixture',label:'Fixture',capabilities:{
    inbox:false,conversation:true,interaction:false,subscriptionUsage:false,
  }}], runs:[run],health:[] },
  '/api/agents/conversation/discover':{ descriptor:{ ...view,run,
    session:{agentId:run.agentId,sessionId:run.sessionId},capabilities:{history:true,live:'poll',send:['prompt']} } },
  '/api/agents/conversation/page':{ status:'ok',page:{ ...view,sessionId:run.sessionId,hasMore:false,items:[] } },
  '/api/history':{ ansi:'',width:100,height:24,cur:{row:0,col:0,vis:true} },
  '/api/states':{},'/api/config':{},'/api/send':{ok:true},'/api/input':{ok:true},
};
async function check(engine, files, device = 'desktop') {
  const touch = device !== 'desktop';
  let transferred = false;
  const transfers = [];
  const browser = await engine.launch();
  const page = await browser.newPage({hasTouch:touch,viewport:touch ?
    {width:device==='mobile'?390:900,height:844} : {width:1820,height:740}});
  const errors=[],writes=[],opens=[],connections=new Map();
  try {
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.routeWebSocket('**/*', ws => {
      let id;
      ws.onClose(()=>{if(connections.get(id)===ws)connections.delete(id);});
      ws.onMessage(payload=>{
        const msg=JSON.parse(payload);
        if(msg.type==='probe') return ws.send(payload);
        if(msg.type!=='subscribe')return;
        id=msg.pane;
        opens.push(id);
        connections.set(id,ws);
        ws.send(JSON.stringify({type:'seed',ansi:'',width:100,height:24,historyLines:0,alt:id==='%2',mouseAware:false,mouseSgr:false}));
        ws.send(JSON.stringify({type:'ready',cur:{row:0,col:0,vis:true}}));
        ws.send(Buffer.from('seed'+id));
      });
    });
    await page.route('**/*', route => {
      const request=route.request();
      const {pathname:path,origin}=new URL(request.url());
      if(origin!=='https://fixture.test') return route.abort();
      if(path==='/')return route.fulfill({contentType:'text/html',body:
        '<meta name="theme-color" content="#1a1b1e"><link rel="stylesheet" href="/stdin.css"><div id="root"></div><div id="overlay-root"></div><script type="module" src="/stdin.js"></script>'});
      if(path==='/api/panes' && new URL(request.url()).searchParams.get('window')==='@2')
        return route.fulfill({json:[{...panes[1],id:'%3',left:0,active:true}]});
      if(path==='/api/windows/transfer'){
        transfers.push(request.postDataJSON());
        transferred=true;
        return route.fulfill({json:{id:windows[0].id}});
      }
      const destination={session:target,windows:transferred?[other,...windows]:[other]};
      const roster=transferred?[destination]:[{session,windows},destination];
      if(path==='/api/sessions')return route.fulfill({json:roster.map(row=>row.session)});
      if(path==='/api/sessions/topology')return route.fulfill({json:roster});
      if(path==='/api/windows')return route.fulfill({json:roster.find(row=>row.session.id===new URL(request.url()).searchParams.get('session'))?.windows??[]});
      if(path.startsWith('/api/')){
        if(['/api/send','/api/input','/api/keys','/api/resize','/api/agents/conversation/send'].includes(path))
          writes.push({path,...request.postDataJSON()});
        return route.fulfill({json:responses[path]??{}});
      }
      const file=files.find(f=>f.path.endsWith(path));
      return file?route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:Buffer.from(file.contents)}):route.abort();
    });
    await page.addInitScript(mode=>{
      localStorage.setItem('tw_keyboard_mode',mode);
      localStorage.setItem('tw_lang','zh');
      if(mode!=='desktop') localStorage.setItem('tw_chat_tone','light');
      localStorage.setItem('tw_bound','["isolated","destination"]');
      // Use xterm's DOM renderer to verify actual output without screenshot heuristics.
      const context=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(kind,...args){
        return kind.includes('webgl') ? null : context.call(this,kind,...args);
      };
    },device);
    await page.goto('https://fixture.test/');
    if (touch) {
      await page.locator('.app[data-device="'+device+'"]').waitFor();
      const item=page.locator('.session-window-row[data-window-id="@1"]');
      if (!await page.locator('.drawer.open').count()) await page.locator('.hamburger').first().tap();
      assert.equal(await page.locator('.drawer-bind-footer .drawer-add-session').innerText(),'添加终端会话');
      assert.equal(await page.locator('.drawer-group-add').count(),0);
      await item.locator('.session-window-menu').tap();
      assert.equal(await page.locator('.management-sheet').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(239, 230, 210)');
      const open=page.locator('.window-transfer-open');
      await open.tap();
      const destination=page.locator('.window-transfer-target');
      assert.equal(await destination.locator('small').innerText(),'1');
      await page.locator('.action-sheet .bind-sheet-back').tap();
      await open.tap();
      await destination.tap();
      await page.locator('.window-transfer-confirm button').last().tap();
      await page.waitForFunction(()=>localStorage.getItem('tw_bound')==='["destination"]');
      assert.deepEqual(transfers,[{source:session,target,window:'@1',last:true}]);
      assert.equal(await page.locator('.window-transfer-confirm').count(),0);
      assert.deepEqual(errors,[]);
      console.log(engine.name(),device,'menu transfer passed');
      return;
    }
    const cell = id => page.locator('.desktop-cell[data-pane="'+id+'"]');
    const a=cell('%1'),b=cell('%2');
    await b.locator('.terminal.desktop-input').waitFor();
    await a.locator('.terminal.desktop-input').waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('.terminal.desktop-input.terminal--stream').length===2);
    assert.deepEqual([...opens].sort(),['%1','%2']);
    const paint=async (targets,prefix)=>{
      const started=Date.now();
      for(const id of targets)connections.get(id).send(Buffer.from('\r\n'+prefix+id));
      await page.waitForFunction(({targets,prefix})=>targets.every(id=>document.querySelector(
        '.desktop-cell[data-pane="'+id+'"] .xterm-rows')?.textContent.includes(prefix+id)),{targets,prefix});
      return Date.now()-started;
    };
    const dual=await paint(['%1','%2'],'paired');
    assert.ok(!(await a.innerText()).includes('paired%2'));
    assert.ok(!(await b.innerText()).includes('paired%1'));
    for(const item of [a,b]){
      const gaps=await item.evaluate(node=>{
        const frame=node.querySelector('.terminal-wrap').getBoundingClientRect();
        const screen=node.querySelector('.xterm-screen').getBoundingClientRect();
        return [screen.left-frame.left,frame.right-screen.right,screen.top-frame.top,frame.bottom-screen.bottom];
      });
      assert.ok(gaps.every(gap=>gap>=3), 'terminal inset '+JSON.stringify(gaps));
    }
    const type=async (cell,key)=>{
      await cell.locator('.terminal.desktop-input').click();
      const start=Date.now();
      await Promise.all([page.waitForRequest('**/api/input'),page.keyboard.press(key)]);
      return Date.now()-start;
    };
    const latencies=[];
    for(const item of [a,b,a,b])latencies.push(await type(item,item===a?'a':'b'));
    assert.deepEqual(opens.sort(),['%1','%2']);
    const keyboard=a.locator('.pane-tools .pane-draft-trigger');
    const hasDraft=button=>button.evaluate(el=>getComputedStyle(el,'::after').content!=='none');
    assert.equal(await keyboard.getAttribute('aria-expanded'),'false');
    assert.equal(await hasDraft(keyboard),false);
    await keyboard.click();
    assert.equal(await keyboard.getAttribute('aria-expanded'),'true');
    assert.equal(await page.locator('.topbar [title="想法"]').count(),0);
    const idea=a.locator('.pane-draft .dock-page.chat .quick-scroll > :first-child + .idea-entry');
    await idea.click();
    await page.locator('.idea-input').fill('unsaved idea');
    await page.locator('.idea-panel .cmd-close').click();
    const editor=a.locator('.pane-draft textarea.input-text');
    const draft=a.locator('.pane-draft');
    const initial=await draft.boundingBox();
    assert.equal(initial.width,680);
    await editor.fill('line\n'.repeat(12));
    await page.waitForFunction(height=>document.querySelector('.pane-draft').offsetHeight>height+60,initial.height);
    await editor.fill('line\n'.repeat(60));
    assert.ok(await editor.evaluate(el=>el.clientHeight>60 && el.scrollHeight>el.clientHeight));
    await editor.fill('kept-by-A');
    const minimize=a.locator('.pane-draft-head button');
    await minimize.hover();
    await page.mouse.down();
    assert.ok(await editor.evaluate(el=>el===document.activeElement),'minimize must not blur the editor before click');
    await page.mouse.up();
    assert.ok(await draft.isHidden(),'first click must collapse the focused draft');
    assert.equal(await hasDraft(keyboard),true);
    assert.equal(await hasDraft(b.locator('.pane-draft-trigger')),false);
    await keyboard.click();
    assert.equal(await editor.inputValue(),'kept-by-A');
    const checkActive=async selected=>{
      for (const pane of [a,b]) {
        assert.equal(await pane.getAttribute('data-active'),pane===selected?'true':null);
        await page.waitForFunction(({id,opacity})=>{
          const cell=document.querySelector('.desktop-cell[data-pane="'+id+'"]');
          const controls=cell.querySelectorAll('.pane-tools,.term-pager');
          return controls.length && [...controls].every(el=>getComputedStyle(el).opacity===opacity);
        },{id:await pane.getAttribute('data-pane'),opacity:pane===selected?'1':'0.65'});
      }
    };
    await b.locator('.term-pager-handle').waitFor();
    const tooltip=page.getByRole('tooltip');
    const checkHint=async(button,expected)=>{
      const before=await button.boundingBox();
      await button.hover();
      await tooltip.waitFor();
      assert.match(await tooltip.innerText(),expected);
      assert.equal(await button.getAttribute('title'),null);
      assert.equal(await button.getAttribute('aria-describedby'),await tooltip.getAttribute('id'));
      assert.deepEqual(await button.boundingBox(),before);
      const box=await tooltip.boundingBox();
      assert.ok(box.x>=0 && box.x+box.width<=page.viewportSize().width);
      await page.mouse.move(0,0);
      await tooltip.waitFor({state:'hidden'});
    };
    await checkHint(b.locator('.pane-draft-trigger'),/Shift \+ Enter/);
    await checkHint(b.locator('.pane-more'),/左右分屏.*上下分屏.*关闭/);
    await checkHint(b.locator('.pane-connection'),/终端传输状态.*ms/);
    await checkActive(a);
    assert.equal(await draft.evaluate(el=>getComputedStyle(el).opacity),'1');
    assert.ok(await editor.evaluate(el=>el===document.activeElement));
    await b.locator('.terminal.desktop-input').click();
    await checkActive(b);
    assert.equal(await draft.evaluate(el=>getComputedStyle(el).opacity),'0.4');
    await page.keyboard.press('Shift+Enter');
    const second=b.locator('.pane-draft textarea.input-text');
    await second.fill('kept-by-B');
    assert.equal(await editor.inputValue(),'kept-by-A');
    await editor.press('Escape');
    await keyboard.click();
    assert.equal(await editor.inputValue(),'kept-by-A');
    const bounds=await a.boundingBox();
    const drag=async(selector,x,y)=>{
      await a.locator(selector).hover();
      await page.mouse.down();
      await page.mouse.move(x,y,{steps:8});
      await page.mouse.up();
    };
    await drag('.pane-draft-resize',bounds.x-60,bounds.y+120);
    const resized=await draft.boundingBox();
    assert.ok(resized.width>initial.width && resized.height>initial.height);
    await drag('.pane-draft-grip',bounds.x+bounds.width+100,bounds.y);
    const moved=await draft.boundingBox();
    assert.ok(moved.x>=bounds.x && moved.x+moved.width<=bounds.x+bounds.width);
    assert.ok(moved.y>=bounds.y+47 && moved.y<=bounds.y+52);
    await keyboard.click();
    assert.ok(await draft.isHidden());
    await keyboard.click();
    assert.equal(await editor.inputValue(),'kept-by-A');
    await page.setViewportSize({width:780,height:420});
    await page.waitForFunction(()=>document.querySelector('.desktop-cell').clientWidth < 420);
    const {narrow,constrained}=await a.evaluate(el=>({
      narrow:el.getBoundingClientRect().toJSON(),
      constrained:el.querySelector('.pane-draft').getBoundingClientRect().toJSON(),
    }));
    assert.ok(constrained.width<420 && constrained.width<=narrow.width && constrained.height<=narrow.height,JSON.stringify({narrow,constrained}));
    assert.ok(await a.locator('.pane-draft-head button').isVisible());
    await page.setViewportSize({width:1820,height:740});
    await b.locator('.terminal.desktop-input').click();
    await a.locator('.pane-draft .input-send').click();
    await draft.waitFor({state:'hidden'});
    assert.equal(await hasDraft(keyboard),false);
    assert.deepEqual(writes.pop(),{path:'/api/send',pane:'%1',text:'kept-by-A',enter:true,
      expected:{epoch:session.epoch,session:session.id,window:'@1'}});
    assert.equal(await b.evaluate(node=>node.contains(document.activeElement)),false);
    await Promise.all([page.waitForRequest('**/api/input'),page.keyboard.press('x')]);
    assert.deepEqual(writes.pop(),{path:'/api/input',pane:'%1',hex:'78'});
    assert.equal(await second.inputValue(),'kept-by-B');
    await second.press('Escape');
    const modes=a.locator('.pane-lens button');
    const checkMode=async index=>{
      assert.equal((await a.locator('.pane-tools').boundingBox()).height,34);
      assert.equal(await modes.nth(index).getAttribute('aria-pressed'),'true');
      assert.equal(await modes.nth(1-index).getAttribute('aria-pressed'),'false');
      for (const button of [modes.first(),modes.last()]) {
        const rect=await button.boundingBox();
        assert.equal(rect.height,30);
        assert.equal(rect.width,30);
        assert.ok(await button.locator('svg').isVisible());
        assert.equal(await button.getAttribute('title'),null);
      }
    };
    const fixedControls=async()=>a.evaluate(cell=>{
      const saved=cell.style.width;
      try {
        return [saved,'190px','140px'].map(width=>{
          cell.style.width=width;
          return [...cell.querySelectorAll('.pane-lens button,.pane-max,.pane-more')].map(button=>{
            const {x,y,width,height}=button.getBoundingClientRect();
            return [x,y,width,height];
          });
        });
      } finally {cell.style.width=saved;}
    });
    await checkMode(0);
    await checkHint(modes.first(),/当前模式.*终端/);
    await checkHint(modes.last(),/切换到对话视图/);
    await modes.first().focus();
    // WebKit uses Option+Tab to include buttons in keyboard navigation.
    await page.keyboard.press(engine===webkit ? 'Alt+Tab' : 'Tab');
    assert.ok(await modes.last().evaluate(el=>el===document.activeElement),await page.evaluate(()=>document.activeElement.outerHTML.slice(0,150)));
    await tooltip.waitFor();
    assert.match(await tooltip.innerText(),/切换到对话视图/);
    await checkHint(a.locator('.pane-max'),/最大化窗格/);
    const positions=await fixedControls();
    for(const controls of positions) assert.ok(controls[0][2]>0 && controls[1][2]>0);
    assert.ok((await keyboard.boundingBox()).x < (await modes.first().boundingBox()).x);
    await modes.last().click();
    await checkMode(1);
    assert.deepEqual(await fixedControls(),positions);
    assert.equal(await keyboard.count(),0);
    await a.locator('.cc-text').fill('private-conversation');
    latencies.push(await type(b,'c'));
    assert.equal(await a.locator('.cc-text').inputValue(),'private-conversation');
    const mixed=await paint(['%2'],'mixed');
    assert.deepEqual([...connections.keys()],['%2']);
    assert.deepEqual(writes,[['%1','61'],['%2','62'],['%1','61'],['%2','62'],['%2','63']].map(([pane,hex])=>({path:'/api/input',pane,hex})));
    const checkModal=async()=>{
      const panel=page.locator('.management-sheet');
      await panel.waitFor();
      for (const node of await panel.locator('button').all()) {
        assert.equal(await node.evaluate(el=>getComputedStyle(el).cursor),await node.isDisabled()?'default':'pointer');
      }
      const box=await panel.boundingBox();
      const {width,height}=page.viewportSize();
      assert.ok(Math.abs(box.x+box.width/2-width/2)<1,JSON.stringify(box));
      assert.ok(Math.abs(box.y+box.height/2-height/2)<1,JSON.stringify(box));
      assert.ok(await panel.evaluate(node=>node.contains(document.activeElement)));
    };
    // Right-clicking a different pane must not redirect the next keystroke to it.
    const activeEditor=a.locator('.cc-text');
    await activeEditor.focus();
    await b.click({button:'right',position:{x:30,y:2}});
    await checkModal();
    for(const cancel of ['click','escape']) {
      await page.locator('.pane-menu .sheet-action.danger').click();
      const dialog=page.locator('.auth-logout-dialog');
      await dialog.waitFor();
      if(cancel==='click') await dialog.locator('button').first().click();
      else await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      await checkModal();
    }
    await page.keyboard.press('Escape');
    await page.locator('.pane-menu').waitFor({state:'hidden'});
    await checkActive(a);
    assert.ok(await activeEditor.evaluate(el=>el===document.activeElement));
    assert.equal(await activeEditor.inputValue(),'private-conversation');
    for (const width of [780,1820]) {
      await page.setViewportSize({width,height:740});
      assert.equal(await b.locator('.pane-tools .pane-split').count(),0);
      await b.locator('.pane-more').click();
      await checkModal();
      for (const name of ['左右分屏','上下分屏']) {
        assert.ok(await page.locator('.pane-menu').getByRole('button',{name}).isVisible());
      }
      await page.keyboard.press('Escape');
      await page.locator('.pane-menu').waitFor({state:'hidden'});
    }
    const picker=page.locator('.window-picker-trigger');
    await picker.hover();
    await page.waitForTimeout(300);
    assert.equal(await picker.getAttribute('aria-expanded'),'false');
    await picker.click();
    await checkActive(null);
    await page.mouse.move(0,0);
    await page.waitForTimeout(300);
    assert.equal(await picker.getAttribute('aria-expanded'),'true');
    await page.keyboard.press('Escape');
    assert.equal(await picker.getAttribute('aria-expanded'),'false');
    await paint(['%2'],'after-picker');

    // Move the selected split as a unit and verify that cancelling is side-effect free.
    const row=page.locator('.session-window-row[data-window-id="@1"]');
    // A drawer press clears local selection before the navigation click.
    // Reselecting the same row must restore only the remembered pane.
    const selectRow = () => row.locator('.session-window-label').click();
    await b.locator('.terminal.desktop-input').click();
    await selectRow();
    await b.locator('.xterm-helper-textarea:focus').waitFor({state:'attached'});
    assert.equal(await b.locator('.pane-draft:visible').count(),0);
    await a.locator('.cc-text').click();
    await selectRow();
    await a.locator('.cc-text:focus').waitFor();
    await page.keyboard.press('z');
    assert.equal(await a.locator('.cc-text').inputValue(),'private-conversationz',
      await page.evaluate(()=>document.activeElement.outerHTML.slice(0,200)));
    await page.keyboard.press('Backspace');
    const dest=page.locator('section[data-session-name="destination"]');
    await dest.locator('.session-section-header').hover();
    await dest.locator('.session-section-menu').click();
    await checkModal();
    await page.keyboard.press('Escape');
    await page.locator('.management-sheet').waitFor({state:'hidden'});
    await row.hover();
    await row.locator('.session-window-menu').click();
    await checkModal();
    await page.locator('.window-transfer-open').click();
    await page.locator('.window-transfer-target').first().click();
    const confirm=page.locator('.window-transfer-confirm');
    await confirm.locator('button').first().click();
    assert.equal(transfers.length,0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.mouse.move(0,0);
    await row.dragTo(dest.locator('.session-section-header'));
    await confirm.locator('button').last().click();
    await dest.locator('.session-window-row.is-current[data-window-id="@1"]').waitFor();
    assert.deepEqual(transfers,[{source:session,target,window:'@1',last:true}]);
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('tw_bound'))),['destination']);
    await a.locator('.cc-text').waitFor();
    assert.equal(await a.locator('.cc-text').inputValue(),'private-conversation');
    await a.locator('.cc-quick .idea-entry').click();
    assert.equal(await page.locator('.idea-input').inputValue(),'unsaved idea');
    await page.locator('.idea-panel .cmd-close').click();
    await b.locator('.pane-draft-trigger').click();
    assert.equal(await b.locator('.pane-draft textarea.input-text').inputValue(),'kept-by-B');
    await b.locator('.pane-draft-trigger').click();
    await type(b,'d');
    assert.deepEqual(writes.at(-1),{path:'/api/input',pane:'%2',hex:'64'});
    assert.deepEqual(errors,[]);
    const checkCursor=async (selector,expected='pointer')=>{
      const element=page.locator(selector).first();
      assert.equal(await element.evaluate(node=>getComputedStyle(node).cursor),expected,selector);
    };
    for (const selector of ['.desktop-sidebar-toggle','.drawer-settings','.drawer-add-session',
      '.session-section-title','.session-window-row','.window-picker-trigger','.pane-more','.topbar-icon']) {
      await checkCursor(selector);
    }
    await checkCursor('.desktop-sidebar-divider [role=separator]','col-resize');
    const sidebar=page.getByRole('separator',{name:'调整左侧栏宽度'});
    const checkSidebar=async width=>{
      await page.waitForFunction(w=>document.querySelector('#session-drawer').offsetWidth===w &&
        document.querySelector('.app > .topbar').getBoundingClientRect().left===w,width);
      assert.equal(await sidebar.getAttribute('aria-valuenow'),String(width));
    };
    const add=page.getByRole('button',{name:'添加终端会话'});
    const section=page.locator('.drawer-section-heading').filter({has:add});
    const counter=section.locator('.drawer-section-count');
    const opacity=button=>button.evaluate(el=>getComputedStyle(el).opacity);
    await page.mouse.move(700,400);
    assert.equal(await page.locator('.drawer-bind-footer').count(),0);
    assert.equal(await opacity(page.locator('.drawer-add-project')),'1');
    assert.equal(await opacity(add),'0');
    const initialCountBox=await counter.boundingBox();
    await section.hover();
    assert.equal(await opacity(add),'1');
    assert.deepEqual(await counter.boundingBox(),initialCountBox);
    await page.mouse.move(700,400);
    await add.focus();
    assert.equal(await opacity(add),'1');
    await checkSidebar(310);
    await sidebar.hover();
    await page.mouse.down();
    await page.mouse.move(600,350,{steps:5});
    await page.mouse.up();
    await checkSidebar(480);
    // A visible panel can still be occluded, or let clicks reach a resize handle underneath.
    await page.setViewportSize({width:1120,height:660});
    await checkSidebar(480);
    const assertFront=async (selector,x,y)=>{
      const hit=await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.outerHTML.slice(0,160),{x,y});
      assert.ok(await page.evaluate(({selector,x,y})=>!!document.elementFromPoint(x,y)?.closest(selector),
        {selector,x,y}),selector+' obscured at '+x+','+y+': '+hit);
    };
    const checkFocus=async node=>assert.ok(await node.evaluate(el=>el.contains(document.activeElement)),
      'Unexpected focus: '+await page.evaluate(()=>document.activeElement?.outerHTML.slice(0,140)));
    const close=async selector=>{
      await page.keyboard.press('Escape');
      await page.locator(selector).waitFor({state:'hidden'});
    };
    for (const button of [page.locator('.drawer-add-project'),add]) {
      await button.focus();
      await button.press('Enter');
      const panel=page.locator('.bind-session-sheet:has(.bind-sheet-page-picker)');
      await panel.waitFor();
      await assertFront('.bind-session-sheet',310,330);
      await assertFront('.bind-session-backdrop',480,10);
      await checkFocus(panel);
      await panel.locator('.bind-session-create').last().focus();
      await page.keyboard.press('Tab');
      await checkFocus(panel.locator('.settings-close'));
      await panel.locator('.bind-session-create').first().click();
      const form=page.locator('.bind-session-sheet:has(.bind-sheet-form-body)');
      await form.locator('input.bind-input:focus').first().waitFor();
      const directory=form.locator('.cwd-field').first();
      await directory.focus();
      await directory.press('Enter');
      const picker=page.locator('.dirpick-card');
      await picker.waitFor();
      await assertFront('.dirpick-card',350,330);
      await assertFront('.dirpick-backdrop',480,10);
      await checkFocus(picker);
      await page.keyboard.press('Shift+Tab');
      await checkFocus(picker);
      await close('.dirpick-card');
      await checkFocus(directory);
      await form.locator('.bind-sheet-back').click();
      await checkFocus(panel);
      if (button===add) {
        await page.evaluate(()=>window.dispatchEvent(new Event('handmux:server-version')));
        await checkFocus(panel);
        assert.equal(await page.locator('.server-reload-dialog').count(),0);
      }
      await close('.bind-session-sheet');
    }
    const notice=page.locator('.server-reload-dialog');
    await notice.waitFor();
    await assertFront('.server-reload-dialog',435,330);
    await assertFront('.server-reload-dialog-backdrop',480,10);
    await checkFocus(notice);
    await page.keyboard.press('Shift+Tab');
    await checkFocus(notice);
    await notice.locator('button').first().click();
    for (const [trigger,selector,backdrop] of [
      ['.inbox-btn','.inbox-panel','.inbox-backdrop'],
      ['.usage-entry','.usage-card','.usage-backdrop'],
    ]) {
      const button=page.locator(trigger);
      await button.focus();
      await button.press('Enter');
      const panel=page.locator(selector);
      await panel.waitFor();
      const box=await panel.boundingBox();
      assert.ok(box.x>480 && box.y>=46 && box.y<80 && box.x+box.width<=1120,JSON.stringify(box));
      await assertFront(backdrop,480,10);
      await checkFocus(panel);
      await page.keyboard.press('Shift+Tab');
      await checkFocus(panel);
      await close(selector);
      await checkFocus(button);
    }
    // The menu must cover a temporary drawer, too, without pinning it.
    const toggle=page.locator('.desktop-sidebar-toggle');
    await toggle.click();
    await page.mouse.move(650,120);
    await toggle.hover();
    await page.locator('[data-sidebar="peek"]').waitFor();
    await page.locator('.drawer-add-project').click();
    await page.locator('.bind-session-sheet').waitFor();
    await assertFront('.bind-session-sheet',310,330);
    await assertFront('.bind-session-backdrop',20,330);
    await close('.bind-session-sheet');
    await toggle.click();
    await checkSidebar(480);
    await page.setViewportSize({width:1024,height:740});
    await checkSidebar(384);
    await page.setViewportSize({width:1820,height:740});
    await checkSidebar(480);
    await sidebar.press('Home');
    await checkSidebar(268);
    await sidebar.press('ArrowRight');
    await checkSidebar(284);
    await sidebar.dblclick();
    await checkSidebar(310);
    assert.equal(await page.evaluate(()=>localStorage.getItem('tw_desktop_sidebar_width')),null);
    // Recolour an already open conversation and terminal without replacing the editor.
    await page.locator('.drawer-settings').click();
    await page.locator('.settings-dismiss').focus();
    await page.keyboard.press('Tab');
    await checkFocus(page.locator('.settings-page'));
    await page.getByRole('button',{name:/外观主题/}).click();
    await page.keyboard.press('Tab');
    await checkFocus(page.locator('.settings-page'));
    const themes=page.getByRole('group',{name:'外观主题'});
    const bg=locator=>locator.evaluate(node=>getComputedStyle(node).backgroundColor);
    const canvas=b.locator('.terminal-wrap');
    const terminalNode=await b.locator('.xterm-helper-textarea').elementHandle();
    for(const [name,tone,base,bar,terminal=base] of [
      ['石墨深色','classic','30, 31, 34','23, 24, 26','26, 27, 30'],
      ['纯净浅色','pure','255, 255, 255','245, 246, 248'],
      ['暖金','ink','14, 15, 11','21, 22, 15'],
      ['暖夜','dusk','21, 17, 9','27, 21, 12'],
      ['暖黄','light','244, 239, 225','236, 227, 208'],
    ]) {
      await themes.getByRole('button',{name}).click();
      await page.locator('.app[data-chat-tone="'+tone+'"]').waitFor();
      assert.equal(await bg(canvas),'rgb('+terminal+')');
      assert.equal(await bg(a.locator('.chat-view')),'rgb('+base+')');
      assert.equal(await bg(page.locator('.app > .topbar')),'rgb('+bar+')');
      for (const selector of ['#session-drawer', '.drawer-fixed-header']) {
        assert.equal(await bg(page.locator(selector)),'rgb('+bar+')',tone+' '+selector);
      }
      assert.equal(await page.locator('.desktop-sidebar-toggle').evaluate(node=>getComputedStyle(node).boxShadow),'none');
      assert.equal(await page.evaluate(()=>localStorage.getItem('tw_chat_tone')),tone);
    }
    assert.equal(await page.locator('meta[name=theme-color]').getAttribute('content'),'#ece3d0');
    await page.locator('.theme-terminal-option label').click();
    assert.equal(await bg(canvas),'rgb(26, 27, 30)');
    assert.equal(await bg(a.locator('.chat-view')),'rgb(244, 239, 225)');
    assert.ok(await terminalNode.evaluate(el=>el.isConnected));
    const textColor=locator=>locator.evaluate(node=>getComputedStyle(node).color);
    await page.locator('.settings-page-back:not(.settings-dismiss)').click();
    await page.getByRole('button',{name:/终端字体大小/}).click();
    assert.equal(await textColor(page.locator('.settings-font-value')),'rgb(44, 42, 32)');
    await page.locator('.settings-dismiss').click();
    await section.hover();
    await add.click();
    const create=page.locator('.bind-session-create').first();
    assert.equal(await bg(create),'rgb(255, 253, 246)');
    assert.equal(await textColor(create),'rgb(44, 42, 32)');
    await page.locator('.bind-session-sheet:has(.bind-sheet-page-picker) .settings-close').click();
    await b.locator('.pane-more').click();
    await checkModal();
    assert.equal(await bg(page.locator('.management-sheet')),'rgb(239, 230, 210)');
    assert.equal(await page.locator('.management-sheet .settings-title').evaluate(el=>getComputedStyle(el).color),'rgb(44, 42, 32)');
    await page.keyboard.press('Escape');
    // A browser tab has no native PWA controls. Exercise the overlay CSS with a reserved right inset.
    await page.evaluate(()=>{
      const bar=document.querySelector('.desktop-layout > .topbar');
      if (getComputedStyle(bar,'::after').content!=='none') throw Error('Unexpected divider in browser tab');
      for(const sheet of document.styleSheets) for(const rule of sheet.cssRules)
        if(rule instanceof CSSMediaRule && rule.conditionText.includes('window-controls-overlay')) rule.media.mediaText='all';
      bar.style.setProperty('--caption-right','120px');
      bar.style.setProperty('--caption-height','36px');
      const line=getComputedStyle(bar,'::after');
      const right=bar.querySelector('.browser-entry').getBoundingClientRect().right;
      if(line.borderRightWidth!=='1px'||parseFloat(line.height)!==18||right>=innerWidth-120)
        throw Error('Titlebar divider or Chrome control inset missing');
    });
    assert.deepEqual(errors,[]);
    await page.setViewportSize({width:1140,height:405});
    await add.focus();
    await add.press('Enter');
    await page.locator('.bind-session-create').first().click();
    const lowWindow=await page.locator('.bind-session-sheet').boundingBox();
    assert.ok(lowWindow.y>=46 && lowWindow.y+lowWindow.height<=405,JSON.stringify(lowWindow));
    await page.locator('.bind-session-sheet .settings-close').click();
    await page.setViewportSize({width:1820,height:740});
    // Switch from the conversation to a single terminal and back to a mixed window.
    await a.locator('.cc-text').click();
    await dest.locator('.session-window-row[data-window-id="@2"] .session-window-label').click();
    await page.locator('.app > .terminal-page .xterm-helper-textarea:focus').waitFor({state:'attached'});
    await selectRow();
    await a.locator('.cc-text:focus').waitFor();
    assert.equal(await a.locator('.cc-text').inputValue(),'private-conversation');
    assert.deepEqual(errors,[]);
    console.log(engine.name(),{dualOutputMs:dual,mixedOutputMs:mixed,keyRequestMs:latencies,opens});
  } catch (error) {
    console.error({engine:engine.name(),state:await page.locator('.terminal.desktop-input').evaluateAll(nodes=>nodes.map(node=>[node.className,node.clientWidth,node.clientHeight])),errors,opens,writes,body:(await page.locator('body').innerText()).slice(0,400)});
    throw error;
  } finally { await browser.close(); }
}

async function main(){
  const {outputFiles}=await build({
    stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
      import {createRoot} from 'react-dom/client';
      import {applyAuthStatus} from './src/authSession.ts';
      import App from './src/App.tsx';
      import './src/styles.css';
      import './src/desktopLayout.css';
      import './src/shellTheme.css';
      import './src/overlays/appearance.css';
      applyAuthStatus({ mode:'trusted-device',authenticated:true,currentDeviceId:null,tokenEnabled:true,serverTime:Date.now() });
      createRoot(document.getElementById('root')).render(<App/>);
    `}, external:['/icons/*.svg','/fonts/*'],loader:{'.wasm':'dataurl','.svg':'text','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'},
    plugins:[{name:'viteText',setup(build){
      build.onLoad({filter:/[.]ts$/},args=>args.suffix ? {loader:'text',contents:require('node:fs').readFileSync(args.path)} : undefined);
    }}],
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    format:'esm',splitting:true,outdir:'dist',
  });
  for(const engine of [chromium,webkit]) {
    await check(engine,outputFiles);
    await check(engine,outputFiles,'mobile');
    await check(engine,outputFiles,'tablet');
  }
}
main().catch(e=>{ console.error(e);process.exitCode=1; });
