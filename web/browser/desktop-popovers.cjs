// Run in web/. Real conversation controls, isolated from live Agent and terminal data.
const assert = require('node:assert/strict');
const { build } = require('esbuild');
const { chromium, webkit } = require('playwright');

const fixture = `
  import {createRoot} from 'react-dom/client';
  import {useState} from 'react';
  import {OverlayProvider} from './src/overlays/OverlayHost.tsx';
  import {useDesktopMenuAnchor} from './src/overlays/desktopMenu.ts';
  import {useTransferMenu} from './src/features/terminal/useTransferMenu.tsx';
  import ActionSheet from './src/components/ActionSheet.tsx';
  import AgentModelControl from './src/components/AgentModelControl.tsx';
  import {AgentConversationPermissionControl, AgentConversationContextControl} from './src/components/AgentConversationCapabilityControls.tsx';
  import './src/features/panes/desktopPanes.css';
  import './src/overlays/desktopPanels.css';
  import './src/styles.css';
  import './src/desktopLayout.css';
  import './src/shellTheme.css';
  import './src/overlays/appearance.css';
  const control = {
    status:'ready', saving:false, busy:false, snapshotIsCurrent:true,
    modelControl:{canUpdate:true,models:Array.from({length:12},(_,i)=>({id:String(i),label:'Model '+i,efforts:[]})),
      selected:{model:'0',serviceTier:null}},
    snapshot:{context:{activity:'idle',usedTokens:100,totalTokens:200},commands:['clear'],
      permission:{mode:'default',options:['default','auto-review','full-access']},permissionCanUpdate:true},
  };
  const sessions = Array.from({length:16},(_,i)=>({id:'$'+i,name:'terminal-'+i,epoch:'123:456'}));
  const managed = {manageSession:sessions[0],transferSessions:sessions};
  const windows = {bound:sessions.map(s=>s.name),desktop:true};
  function App() {
    const [open,setOpen] = useState(false);
    const transfer = useTransferMenu(managed,windows,()=>setOpen(false));
    useDesktopMenuAnchor(true);
    return <OverlayProvider device="desktop" chatTone="light">
      <div className="app desktop-layout" data-device="desktop" data-chat-tone="light" data-sidebar="pinned"
        style={{'--sidebar-width':'400px'}}>
        <aside className="drawer open" id="session-drawer" data-desktop-mode="pinned"/>
        <div className="desktop-grid pane-surface-page">
          <div className="desktop-cell conversation-page pane-surface-page" style={{left:0,bottom:0,width:244,height:260}}>
            <div className="cc-actions" style={{position:'absolute',bottom:10,left:8,right:8}}>
              <div className="cc-actions-left"><AgentModelControl control={control} busy={false}/></div>
              <div className="cc-actions-right">
                <AgentConversationPermissionControl controller={control}/>
                <AgentConversationContextControl controller={control} sessionId="example"/>
              </div>
            </div>
          </div>
        </div>
        <button id="window-menu" style={{position:'fixed',right:10,top:0}} onClick={()=>setOpen(true)}>Window</button>
        <ActionSheet open={open} title="Window" actions={transfer.actions} onClose={()=>setOpen(false)}/>
        {transfer.overlays}
      </div>
    </OverlayProvider>;
  }
  createRoot(document.getElementById('root')).render(<App/>);
`;

async function check(engine, files) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({viewport:{width:1060,height:700},reducedMotion:'reduce'});
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', error=>errors.push(error.message));
    await page.route('**/*', route=>{
      const path = new URL(route.request().url()).pathname;
      if (path==='/api/sessions/topology') return route.fulfill({json:Array.from({length:16},(_,i)=>({
        session:{id:'$'+i,name:'terminal-'+i,epoch:'123:456'},windows:[],
      }))});
      if (path==='/') return route.fulfill({contentType:'text/html',body:
        '<!doctype html><link rel="stylesheet" href="/stdin.css"><div id="root"></div><div id="overlay-root"></div><script type="module" src="/stdin.js"></script>'});
      const file = files.find(f=>f.path.endsWith(path));
      return file ? route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:Buffer.from(file.contents)}) : route.abort();
    });
    await page.goto('https://fixture.test/');
    await page.addStyleTag({content:':root{--system-height:calc(0px + 46px)}'});
    for(const [trigger,selector,backdrop] of [
      ['.cc-config-trigger','.agent-model-menu','.agent-model-backdrop'],
      ['.cc-permission-trigger','.cc-permission-popover','.cc-context-backdrop'],
      ['.cc-context-trigger','.cc-context-popover','.cc-context-backdrop'],
    ]){
      const button=page.locator(trigger);
      await button.focus();
      await button.press('Enter');
      const panel=page.locator(selector);
      await panel.waitFor();
      for(const height of [700,345]) {
        await page.setViewportSize({width:1060,height});
        const result=await panel.evaluate(async (node,backdrop)=>{
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const {left,right,top,bottom}=node.getBoundingClientRect();
          return {
            inside:left>=8 && top>=54 && right<=innerWidth-8 && bottom<=innerHeight-8,
            edges:[left+14,right-14].every(x=>[top+14,bottom-14].every(y=>node.contains(document.elementFromPoint(x,y)))),
            backdrop:!!document.elementFromPoint(20,innerHeight/2)?.closest(backdrop),
            focus:node.contains(document.activeElement),
          };
        },backdrop);
        assert.deepEqual(result,{inside:true,edges:true,backdrop:true,focus:true},engine.name()+' '+selector+' '+height);
      }
      if(trigger==='.cc-context-trigger') {
        const clear=panel.locator('.cc-context-restart-row button');
        await clear.focus();
        await clear.press('Enter');
        const dialog=page.getByRole('alertdialog');
        await dialog.waitFor();
        await page.keyboard.press('Shift+Tab');
        assert.ok(await dialog.evaluate(el=>el.contains(document.activeElement)));
        await page.keyboard.press('Escape');
        await dialog.waitFor({state:'hidden'});
        assert.ok(await panel.evaluate(el=>el.contains(document.activeElement)));
      }
      await page.keyboard.press('Escape');
      await panel.waitFor({state:'hidden'});
      assert.ok(await button.evaluate(el=>el===document.activeElement));
      await page.setViewportSize({width:1060,height:700});
    }
    await page.locator('#window-menu').click();
    const box=await page.locator('.action-sheet').boundingBox();
    assert.ok(box.y>=54 && box.x+box.width<=1052,JSON.stringify(box));
    await page.setViewportSize({width:1060,height:345});
    await page.locator('.window-transfer-open').click();
    const list=page.locator('.window-transfer-submenu');
    await list.locator('button:focus').waitFor();
    await list.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const sub=await list.boundingBox();
    assert.ok(sub.y>=54 && sub.y+sub.height<=337,JSON.stringify(sub));
    await page.keyboard.press('Tab');
    assert.ok(await list.evaluate(el=>el.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    await list.waitFor({state:'hidden'});
    assert.ok(await page.locator('.window-transfer-open').evaluate(el=>el.closest('button')===document.activeElement));
    assert.deepEqual(errors,[]);
    console.log(engine.name(),'conversation popovers passed');
  } finally { await browser.close(); }
}

async function main(){
  const {outputFiles}=await build({
    stdin:{loader:'tsx',resolveDir:process.cwd(),contents:fixture}, external:['/icons/*.svg','/fonts/*'],
    loader:{'.svg':'text','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'},
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    format:'esm',splitting:true,outdir:'dist',
  });
  for(const engine of [chromium,webkit]) await check(engine,outputFiles);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
