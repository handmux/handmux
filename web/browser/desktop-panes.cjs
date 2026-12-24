// Run from web/ with node browser/desktop-panes.cjs. No server, credentials or live sessions.
const assert = require('node:assert/strict');
const { build } = require('esbuild');
const { chromium, webkit } = require('playwright');

const panes = ['%1','%2'].map((id,i) => ({
  id, left:i*101, top:0, width:100, height:24, active:i===0,
  command:i?'zsh':'fixture',agent:i?null:'fixture',
}));
const session = { id:'$7', name:'isolated' };
const windows = [{ id:'@1',name:'split',panes:2,width:201,height:24,paneList:panes,active:true }];
const run = { paneId:'%1',agentId:'fixture',sessionId:'session',runId:'run' };
const view = { viewId:'view', historyVersion:'1' };
const responses = {
  '/api/sessions':[session],
  '/api/windows':windows,
  '/api/panes':panes,
  '/api/sessions/topology':[{ session, windows }],
  '/api/agents/capabilities':{ adapters:[{ id:'fixture',label:'Fixture',capabilities:{
    inbox:false,conversation:true,interaction:false,subscriptionUsage:false,
  }}], runs:[run],health:[] },
  '/api/agents/conversation/discover':{ descriptor:{ ...view,run,
    session:{agentId:run.agentId,sessionId:run.sessionId},capabilities:{history:true,live:'poll',send:['prompt']} } },
  '/api/agents/conversation/page':{ status:'ok',page:{ ...view,sessionId:run.sessionId,hasMore:false,items:[] } },
  '/api/history':{ ansi:'',width:100,height:24,cur:{row:0,col:0,vis:true} },
  '/api/states':{},'/api/config':{},'/api/send':{ok:true},'/api/input':{ok:true},
};
async function check(engine, files) {
  const browser = await engine.launch();
  const page = await browser.newPage({viewport:{width:1240,height:740}});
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
        ws.send(JSON.stringify({type:'seed',ansi:'',width:100,height:24,historyLines:0,alt:false,mouseAware:false,mouseSgr:false}));
        ws.send(JSON.stringify({type:'ready',cur:{row:0,col:0,vis:true}}));
        ws.send(Buffer.from('seed'+id));
      });
    });
    await page.route('**/*', route => {
      const request=route.request();
      const {pathname:path,origin}=new URL(request.url());
      if(origin!=='https://fixture.test') return route.abort();
      if(path==='/')return route.fulfill({contentType:'text/html',body:
        '<link rel="stylesheet" href="/stdin.css"><div id="root"></div><script type="module" src="/stdin.js"></script>'});
      if(path.startsWith('/api/')){
        if(['/api/send','/api/input','/api/keys','/api/resize','/api/agents/conversation/send'].includes(path))
          writes.push({path,...request.postDataJSON()});
        return route.fulfill({json:responses[path]??{}});
      }
      const file=files.find(f=>f.path.endsWith(path));
      return file?route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:Buffer.from(file.contents)}):route.abort();
    });
    await page.addInitScript(()=>{
      localStorage.setItem('tw_keyboard_mode','desktop');
      localStorage.setItem('tw_lang','zh');
      localStorage.setItem('tw_bound','["isolated"]');
      // Use xterm's DOM renderer to verify actual output without screenshot heuristics.
      const context=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(kind,...args){
        return kind.includes('webgl') ? null : context.call(this,kind,...args);
      };
    });
    await page.goto('https://fixture.test/');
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
      const overflow=await item.evaluate(node=>node.querySelector('.xterm-screen').getBoundingClientRect().width-node.clientWidth);
      assert.ok(overflow<2,'horizontal overflow '+overflow);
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
    await a.locator('.pane-tools button[aria-label="编辑终端草稿"]').click();
    const editor=page.locator('.pane-draft textarea.input-text');
    await editor.fill('kept-by-A');
    await b.locator('.terminal.desktop-input').click();
    assert.equal(await a.getAttribute('data-send-target'),'true');
    await editor.press('Enter');
    await page.locator('.pane-draft').waitFor({state:'hidden'});
    assert.deepEqual(writes.pop(),{path:'/api/send',pane:'%1',text:'kept-by-A',enter:true});
    await a.locator('.pane-lens button').last().click();
    await a.locator('.cc-text').fill('private-conversation');
    latencies.push(await type(b,'c'));
    assert.equal(await a.locator('.cc-text').inputValue(),'private-conversation');
    const mixed=await paint(['%2'],'mixed');
    assert.deepEqual([...connections.keys()],['%2']);
    assert.deepEqual(writes,[['%1','61'],['%2','62'],['%1','61'],['%2','62'],['%2','63']].map(([pane,hex])=>({path:'/api/input',pane,hex})));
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
      applyAuthStatus({ mode:'trusted-device',authenticated:true,currentDeviceId:null,tokenEnabled:true,serverTime:Date.now() });
      createRoot(document.getElementById('root')).render(<App/>);
    `}, external:['/icons/*.svg','/fonts/*'],loader:{'.wasm':'dataurl','.svg':'text','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'},
    plugins:[{name:'viteText',setup(build){
      build.onLoad({filter:/[.]ts$/},args=>args.suffix ? {loader:'text',contents:require('node:fs').readFileSync(args.path)} : undefined);
    }}],
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    format:'esm',splitting:true,outdir:'dist',
  });
  for(const engine of [chromium,webkit])await check(engine,outputFiles);
}
main().catch(e=>{ console.error(e);process.exitCode=1; });
