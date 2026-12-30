// Run from web/ with node browser/desktop-dialogs.cjs. No Handmux server or session needed.
const assert = require('node:assert/strict');
const {build} = require('esbuild');
const {chromium, webkit} = require('playwright');

const fixture = `
  import {createRoot} from 'react-dom/client';
  import {useState} from 'react';
  import {OverlayPortal, OverlayProvider} from './src/overlays/OverlayHost.tsx';
  import {useDesktopMenuAnchor} from './src/overlays/desktopMenu.ts';
  import AgentConversationView from './src/components/AgentConversationView.tsx';
  import {AgentConversationMilestoneControls} from './src/components/AgentConversationCapabilityControls.tsx';
  import FavDrawer from './src/components/FavDrawer.tsx';
  import CmdFavEditor from './src/components/CmdFavEditor.tsx';
  import ScheduledMessagesSheet from './src/components/ScheduledMessagesSheet.tsx';
  import CompactionDetail from './src/components/CompactionDetail.tsx';
  import DeviceManagement from './src/components/DeviceManagement.tsx';
  import Changelog from './src/components/Changelog.tsx';
  import InboxPage from './src/components/InboxPage.tsx';
  import WorkspaceRestoreDialog from './src/components/WorkspaceRestoreDialog.tsx';
  import './src/features/panes/desktopPanes.css';
  import './src/features/panes/desktopDraft.css';
  import './src/overlays/desktopPanels.css';
  import './src/styles.css';
  import './src/desktopLayout.css';
  import './src/shellTheme.css';
  import './src/overlays/appearance.css';
  const root = createRoot(document.getElementById('root'));
  const close = () => root.render(null);
  const row = (key, item) => ({key,provisional:false,item:{id:key,sessionId:'demo',status:'complete',...item}});
  const conversation = {
    descriptor:{session:{agentId:'example',sessionId:'demo'},capabilities:{history:true}},
    status:'ready',canonicalReady:true,hasMore:false,items:[
      row('tool',{kind:'tool_call',name:'read',callId:'read',
        extensions:{'conversation.tool':{name:'read',input:{},isError:false,result:'Example output',outcome:'success'}}}),
      row('goal',{kind:'notice',code:'goal_updated',level:'info',message:'Goal',
        extensions:{'conversation.goal':{objective:'Goal',status:'complete'},'conversation.goalEvent':'complete'}}),
      row('plan',{kind:'notice',code:'plan_updated',level:'info',message:'Plan',correlationId:'turn',
        extensions:{'conversation.plan':[{step:'First',status:'completed'}]}}),
      row('answer',{kind:'message',role:'assistant',correlationId:'turn',content:[{type:'text',text:'Result'}]}),
    ],
  };
  const questions = {...conversation,
    descriptor:{...conversation.descriptor,capabilities:{history:true,send:['prompt']}},
    items:[row('questions',{kind:'message',role:'assistant',content:[],questions:[
      {id:'which',prompt:'Which?',answered:true},{id:'where',prompt:'Where?'},
    ]})],
  };
  const snapshot = {serverNow:Date.now(),timeZone:'UTC',tasks:[],exceptions:[]};
  function Application({device,children}) {
    useDesktopMenuAnchor(device==='desktop');
    return <OverlayProvider device={device} chatTone="light">{children}</OverlayProvider>;
  }
  function Notifications() {
    const [detail,setDetail] = useState(null);
    return <InboxPage open items={[{id:'a',title:'Test',body:'Message',ts:Date.now()}]}
      detailId={detail} onOpenDetail={setDetail} onCloseDetail={()=>setDetail(null)} onClose={close}/>;
  }
  window.show = ([kind,device]) => {
    const desktop = device==='desktop';
    window.selected = 'second';
    const content = kind==='changelog' ? <Changelog open onClose={close}/>
      : kind==='restore' ? <WorkspaceRestoreDialog open readError checkpoints={[{id:'old',status:'ok'}]} onClose={close}/>
      : kind==='notifications' ? <Notifications/>
      : kind==='chat' ? <AgentConversationView conversation={conversation} desktop={desktop}/>
      : kind==='questions' ? <AgentConversationView conversation={questions} desktop={desktop}/>
      : kind==='live' ? <AgentConversationMilestoneControls chatTone="light"
          controller={{snapshot:{goal:{objective:'Goal',status:'active'},goalActions:['clear']}}}/>
      : kind==='schedule' ? <OverlayPortal><ScheduledMessagesSheet onClose={close}
          scope={{tmuxSession:'demo',paneId:'%1'}} run={{agentId:'test',sessionId:'demo',paneId:'%1',runId:'run'}}
          controller={{snapshot,refresh:async()=>snapshot}}/></OverlayPortal>
      : kind==='compact' ? <CompactionDetail value={{summary:'Summary'}} onClose={close}/>
      : <div className={desktop?'pane-draft-area':''}><div className={desktop?'pane-draft':''}><div className="bottom-dock">
          {kind==='editor' ? <CmdFavEditor onClose={close} windowId="demo"/>
            : <FavDrawer open mode="command" historyOnly recent={['example']} onDelete={()=>{}} onClose={close}/>}
        </div></div></div>;
    root.render(<Application device={device}>
      <div className="app" data-device={device} data-chat-tone="light" key={kind+device}>
        {desktop && <aside className="drawer open" style={{width:400,maxWidth:'45vw'}}/>}
        {kind==='device' ? <OverlayPortal><section className="settings-page" data-device={device}>
          <DeviceManagement onLoggedOut={()=>{}}/></section></OverlayPortal>
          : <div className="desktop-grid pane-surface-page">
              <div className="desktop-cell pane-surface-page conversation-page" style={{inset:desktop?'0 0 0 55%':'0'}}
                onPointerDownCapture={e=>{if(e.currentTarget.contains(e.target)) window.selected='first';}}>
                {content}
              </div>
            </div>}
      </div>
    </Application>);
  };
`;

async function check(engine,files) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({viewport:{width:960,height:660}});
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const path = new URL(route.request().url()).pathname;
      if (path==='/') return route.fulfill({contentType:'text/html',body:
        '<!doctype html><link rel="stylesheet" href="/stdin.css"><div id="root"></div><div id="overlay-root"></div><script type="module" src="/stdin.js"></script>'});
      if (path==='/api/auth/devices') return route.fulfill({json:{serverTime:Date.now(),trustedOriginEnabled:false,devices:[
        {id:'1',name:'Example',browser_summary:'Browser',status:'active',revoked_at:null,authorized_at:Date.now(),last_used_at:Date.now(),expires_at:null}]}});
      const file = files.find(f=>f.path.endsWith(path));
      return file ? route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:Buffer.from(file.contents)}) : route.abort();
    });
    await page.goto('https://fixture.test/');
    const show = (kind,device='desktop') => page.evaluate(args=>window.show(args),[kind,device]);
    const dialog = async (selector,backdrop) => {
      const box = page.locator(selector);
      await box.waitFor();
      const result = await box.evaluate((el,backdrop)=>{
        const {left,right,top,bottom} = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const caption = parseFloat(style.getPropertyValue('--system-height')) || 0;
        return {
          centered:Math.abs(left+right-innerWidth)<2 && Math.abs(top+bottom-innerHeight-caption)<2,
          contained:left>=7 && top>=caption+7 && right<=innerWidth-7 && bottom<=innerHeight-7,
          visible:el.contains(document.elementFromPoint(left+12,innerHeight/2)),
          backdrop:!!document.elementFromPoint(3,innerHeight/2)?.closest(backdrop),
          portal:!!el.closest('#overlay-root [data-chat-tone=light]'),
          grip:!!el.querySelector('.tool-sheet-grip')?.offsetHeight,
          animation:style.animationName,
        };
      },backdrop);
      assert.deepEqual(result,{centered:true,contained:true,visible:true,backdrop:true,portal:true,grip:false,animation:'none'},selector);
      await page.waitForFunction(selector=>document.querySelector(selector)?.contains(document.activeElement),selector);
      await page.keyboard.press('Shift+Tab');
      assert.ok(await box.evaluate(el=>el.contains(document.activeElement)),selector+' must retain focus');
    };
    await show('history');
    await dialog('.cmd-panel.history','.cmd-backdrop');
    await page.locator('.cmd-del').click();
    await dialog('.item-delete .settings-confirm','.item-delete');
    await page.locator('.item-delete button').first().click();
    await page.locator('.cmd-close').click();
    assert.equal(await page.evaluate(()=>window.selected),'second');
    await show('editor');
    await dialog('.cmd-editor','.cmd-backdrop');
    await page.locator('.cmd-add-open').click();
    await dialog('.cmd-addcard','.cmd-add-backdrop');
    await page.keyboard.press('Escape');
    await page.locator('.cmd-addcard').waitFor({state:'detached'});
    assert.ok(await page.locator('.cmd-add-open').evaluate(el=>el===document.activeElement));
    await page.locator('.cmd-editor .cmd-close').click();
    await show('chat');
    for (const [trigger,selector,backdrop] of [
      ['.chat-tool-head','.tool-sheet','.tool-sheet-backdrop'],
      ['.chat-goal-card','.conversation-goal-menu','.conversation-goal-backdrop'],
      ['.chat-plan-summary','.conversation-plan-sheet','.conversation-plan-backdrop'],
    ]) {
      await page.locator(trigger).click();
      await dialog(selector,backdrop);
      if (selector==='.tool-sheet') {
        const output = page.locator('.tool-sheet .chat-tool-body');
        await output.hover();
        await output.evaluate(el=>{
          const text = document.createRange();
          text.selectNodeContents(el);
          const {left,top,height} = text.getBoundingClientRect();
          el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch',pointerId:7,
            clientX:left+12,clientY:top+height/2}));
        });
        await page.locator('.chat-copy-callout').waitFor();
        await output.dispatchEvent('pointerup',{pointerType:'touch',pointerId:7});
        await output.dispatchEvent('click');
        await page.keyboard.press('Escape');
        await page.locator('.chat-copy-callout').waitFor({state:'detached'});
        assert.ok(await page.locator(selector).isVisible());
      }
      await page.mouse.click(3,300);
      await page.locator(selector).waitFor({state:'detached'});
    }
    await show('questions');
    for (const label of ['Which?','Where?']) {
      const trigger = page.locator('.chat-gate-btn[aria-label*="'+label+'"]');
      await trigger.click();
      await dialog('.chat-gate','.chat-gate-backdrop');
      if (label==='Where?') await page.locator('.chat-answer-text').fill('Draft');
      await page.locator('.chat-gate .settings-close').click();
      await page.locator('.chat-gate').waitFor({state:'detached'});
      assert.ok(await trigger.evaluate(el=>el===document.activeElement));
    }
    await page.locator('.chat-gate-btn[aria-label*="Where?"]').click();
    assert.equal(await page.locator('.chat-answer-text').inputValue(),'Draft');
    await page.keyboard.press('Escape');
    await page.locator('.chat-gate').waitFor({state:'detached'});
    await show('live');
    await page.locator('.cc-goal-bar').click();
    await dialog('.conversation-goal-menu','.conversation-goal-backdrop');
    await page.locator('.conversation-goal-actions .destructive').click();
    await dialog('.conversation-goal-confirm-backdrop .settings-confirm','.conversation-goal-confirm-backdrop');
    await page.keyboard.press('Escape');
    await page.locator('.conversation-goal-confirm-backdrop').waitFor({state:'detached'});
    await page.locator('.conversation-goal-sheet-x').click();
    await show('compact');
    await dialog('.compaction-detail-sheet','.compaction-detail-backdrop');
    await show('schedule');
    await dialog('.scheduled-sheet','.tool-sheet-backdrop');
    await page.locator('.scheduled-head-action').click();
    await page.locator('.scheduled-value-button').first().click();
    await dialog('.scheduled-picker-layer .settings-card','.scheduled-picker-layer .settings-backdrop');
    await show('device');
    await page.locator('.device-policy-enable').click();
    await dialog('.settings-confirm','.settings-confirm-backdrop');
    await page.keyboard.press('Escape');
    await page.locator('.settings-confirm').waitFor({state:'detached'});
    await page.locator('.device-row').click();
    await dialog('.device-sheet','.device-sheet-layer .settings-backdrop');
    await page.locator('.device-detail-actions .device-danger').click();
    await page.locator('.auth-logout-actions button').first().click();
    await page.setViewportSize({width:390,height:450});
    await page.evaluate(()=>document.documentElement.style.setProperty('--system-height','46px'));
    await dialog('.device-sheet','.device-sheet-layer .settings-backdrop');
    await show('editor');
    await dialog('.cmd-editor','.cmd-backdrop');
    await page.locator('.cmd-add-open').click();
    await page.locator('.cmd-modetab').last().click();
    await page.locator('.cmd-dd-btn').first().click();
    await page.locator('.cmd-dd-opt').nth(1).click();
    await page.locator('.cmd-dd-btn').last().click();
    const dropdown = page.locator('.cmd-dd-menu');
    assert.ok(await dropdown.evaluate(el=>{
      const {top,bottom,left} = el.getBoundingClientRect();
      return top>=46 && bottom<=innerHeight && el.contains(document.elementFromPoint(left+10,bottom-10));
    }),'shortcut picker must fit a short PWA window');
    await dropdown.locator('button').last().click();
    await page.locator('.cmd-submit').click();
    await page.locator('.cmd-addcard').waitFor({state:'detached'});
    await page.setViewportSize({width:1140,height:680});
    for (const [kind,selector] of [
      ['changelog','.changelog-page'], ['restore','.workspace-restore-dialog'], ['notifications','.push-inbox-sheet'],
    ]) {
      await show(kind);
      await dialog(selector,'.management-page-backdrop');
      if (kind==='changelog') {
        await page.locator('.changelog-page .rel-items li').first().waitFor();
        assert.deepEqual(await page.locator(selector).evaluate(el=>[
          getComputedStyle(el).backgroundColor,getComputedStyle(el.querySelector('.rel-items li')).color,
        ]),['rgb(244, 239, 225)','rgb(44, 42, 32)']);
      }
      if (kind==='restore') {
        const panel=page.locator(selector);
        await panel.locator('.settings-close').focus();
        await page.keyboard.press('Tab');
        assert.ok(await panel.locator('summary').evaluate(el=>el===document.activeElement),
          'Tab from Close should reach the history toggle');
        await page.keyboard.press('Tab');
        assert.ok(await panel.locator('[role=alert] button').evaluate(el=>el===document.activeElement),
          'collapsed history must skip hidden checkpoints and reach Retry');
        await panel.locator('summary').click();
        await panel.locator('summary').focus();
        await page.keyboard.press('Tab');
        assert.ok(await panel.locator('details button').evaluate(el=>el===document.activeElement),
          'open history must allow keyboard access to checkpoints');
      }
      if (kind==='notifications') {
        await page.locator('.push-inbox-main').click();
        await page.locator('.push-inbox-detail-del').click();
        await dialog('.item-delete .settings-confirm','.item-delete');
        await page.keyboard.press('Escape');
        await page.locator('.item-delete').waitFor({state:'detached'});
        await page.locator('.push-inbox-back').click();
        await page.locator('.push-inbox-main').waitFor();
      }
      await page.mouse.click(3,300);
      await page.locator(selector).waitFor({state:'detached'});
    }
    await page.setViewportSize({width:520,height:380});
    await show('notifications');
    await page.locator('.push-inbox-sheet').waitFor();
    assert.deepEqual(await page.locator('.push-inbox-sheet').boundingBox(),{x:0,y:0,width:520,height:380});
    await page.evaluate(()=>document.documentElement.style.removeProperty('--system-height'));
    for (const mode of ['mobile','tablet']) {
      await page.setViewportSize({width:mode==='mobile'?390:1024,height:812});
      await show('history',mode);
      await page.locator('.app .cmd-panel.history').waitFor();
      assert.ok(await page.locator('.cmd-panel.history').evaluate(el=>el.getBoundingClientRect().bottom===innerHeight));
      await show('questions',mode);
      await page.locator('.chat-gate-btn[aria-label*="Which?"]').click();
      assert.equal(await page.locator('.conversation-page .chat-gate').evaluate(el=>getComputedStyle(el).position),'absolute');
    }
    assert.deepEqual(errors,[]);
    console.log(engine.name(),'passed');
  } finally {await browser.close();}
}

async function main() {
  const {outputFiles} = await build({
    stdin:{loader:'tsx',resolveDir:process.cwd(),contents:fixture},
    external:['/icons/*.svg','/fonts/*'],loader:{'.svg':'text','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'},
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    format:'esm',splitting:true,outdir:'dist',
  });
  for (const engine of [chromium,webkit]) await check(engine,outputFiles);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
