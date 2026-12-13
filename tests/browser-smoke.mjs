// Windows 11 / Node.js 24 / Microsoft Edge. Runs against a temporary server/database/profile only.
// From the project folder: node tests/browser-smoke.mjs
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {access, mkdtemp, readFile, realpath, rm, mkdir, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const base=fileURLToPath(new URL('../',import.meta.url));
const serverFile=path.join(base,'server.mjs');
const edgeExe=process.env.EDGE_QA || path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)','Microsoft','Edge','Application','msedge.exe');
await Promise.all([access(serverFile),access(edgeExe),access(path.join(base,'public','index.html')),access(path.join(base,'public','app.mjs'))]);
const cfg=await readFile(path.join(base,'public','firebase-config.mjs'),'utf8');
assert(/^[ \t]*export const firebaseConnection\s*=\s*null\s*;[ \t]*$/m.test(cfg),'Only the local version may use this smoke test.');
const parent=await realpath(tmpdir()), work=await mkdtemp(path.join(parent,'pc-rebuild-smoke-'));
const db=path.join(work,'counter.db'), downloads=path.join(work,'exports'), profile=path.join(work,'profile');
await mkdir(downloads);
let web, edge, socket, origin, serverLog='', seq=0, browserError;
const pending=new Map(), pageErrors=[], replayed=[];
let dropOne=false, lostId=null, holdInitial=true, heldRequest=null;
const log=(s)=>console.log('PASS '+s);
async function until(test,reason,millis=15000){
  const deadline=Date.now()+millis;
  while(Date.now()<deadline){
    if(browserError)throw browserError;
    if(web?.exitCode!=null) throw Error('Server exited: '+serverLog);
    const value=await test();
    if(value)return value;
    await delay(80);
  }
  throw Error('Timed out: '+reason);
}
async function startServer(port){
  // Only navigate to the ephemeral server after this exact child reports listening.
  serverLog='';
  const child=spawn(process.execPath,[serverFile],{
    cwd:base,windowsHide:true,stdio:['ignore','pipe','pipe'],
    env:{...process.env,PORT:String(port),COUNTER_DATA_FILE:db}
  });
  web=child;
  child.on('error',e=>{browserError=e;});
  for(const stream of [child.stdout,child.stderr])stream.on('data',s=>{serverLog=(serverLog+String(s)).slice(-3000);});
  const actualPort=await until(()=>serverLog.match(/http:\/\/127\.0\.0\.1:(\d+)\//)?.[1],'private server startup');
  if(port)assert.equal(Number(actualPort),port);
  origin='http://127.0.0.1:'+actualPort;
  await until(async()=>{
    try{
      const r=await fetch(origin+'/',{signal:AbortSignal.timeout(1000)});
      if(!r.ok)return false;
      await r.text();
      return child.exitCode===null;
    }catch{return false;}
  },'isolated server listening');
}
async function stop(child){
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  const wait=once(child,'exit',{signal:AbortSignal.timeout(5000)}).catch(()=>{});
  child.kill(); await wait;
}
async function openEdge(){
  const proc=spawn(edgeExe,[
    '--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--user-data-dir='+profile,'--remote-debugging-port=0',origin+'/'
  ],{windowsHide:true,stdio:'ignore'});
  edge=proc;
  proc.on('error',e=>{browserError=e;});
  console.log('Edge QA isolated launch');
  const dbg=await until(async()=>{try{
    const p=Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]);
    return Number.isInteger(p)&&p>0?p:null;
  }catch{return null;}},'Edge profile debugger startup',25000);
  console.log('Edge QA debug port ready');
  const target=await until(async()=>{
    try{return (await (await fetch('http://127.0.0.1:'+dbg+'/json/list',{signal:AbortSignal.timeout(1500)})).json()).find(x=>x.type==='page'&&x.url===origin+'/');}
    catch{return null;}
  },'Edge blank page');
  const debugURL=new URL(target.webSocketDebuggerUrl);
  assert.equal(debugURL.hostname,'127.0.0.1');
  assert.equal(Number(debugURL.port),dbg);
  socket=new WebSocket(debugURL);
  await new Promise((resolve,reject)=>{
    socket.addEventListener('open',resolve,{once:true});
    socket.addEventListener('error',()=>reject(Error('Edge test session unavailable')),{once:true});
  });
  socket.addEventListener('message',evt=>{
    const msg=JSON.parse(evt.data);
    if(msg.method==='Fetch.requestPaused'){
      const {requestId,request,responseStatusCode}=msg.params;
      let drop=false;
      if(request.url===origin+'/api'&&request.method==='POST'&&responseStatusCode===200){
        try{
          const body=JSON.parse(request.postData);
          if(body.action==='state'&&holdInitial){
            holdInitial=false;
            heldRequest=requestId;
            return;
          }
          if(body.action==='record'){
            if(dropOne){dropOne=false;lostId=body.input.id;drop=true;}
            else replayed.push(body.input.id);
          }
        }catch{}
      }
      cmd(drop?'Fetch.failRequest':'Fetch.continueRequest',drop?{requestId,errorReason:'ConnectionReset'}:{requestId})
        .catch(e=>{browserError=e;});
    }
    if(msg.method==='Page.javascriptDialogOpening'){
      cmd('Page.handleJavaScriptDialog',{accept:true}).catch(e=>{browserError=e;});
    }
    if(msg.method==='Runtime.exceptionThrown'){
      const m=msg.params.exceptionDetails;
      pageErrors.push(m.exception?.description || m.text);
    }
    if(!pending.has(msg.id))return;
    const {resolve,reject,timeout}=pending.get(msg.id);
    clearTimeout(timeout);pending.delete(msg.id);
    if(msg.error)reject(Error(msg.error.message));else resolve(msg.result);
  });
  await cmd('Page.enable');await cmd('Runtime.enable');
  await cmd('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});
}
function cmd(method,params={}){
  return new Promise((resolve,reject)=>{
    const id=++seq;
    const timeout=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},8000);
    pending.set(id,{resolve,reject,timeout});
    socket.send(JSON.stringify({id,method,params}));
  });
}
async function evaluate(fn,...args){
  const expression='('+fn.toString()+')(...'+JSON.stringify(args)+')';
  const out=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});
  if(out.exceptionDetails)throw Error(out.exceptionDetails.exception?.description||out.exceptionDetails.text);
  return out.result.value;
}
async function visible(sel){
  return evaluate(s=>{const el=document.querySelector(s);return !!el&&el.getClientRects().length>0&&!el.matches(':disabled');},sel);
}
async function click(sel){
  await until(()=>visible(sel),'enabled '+sel);
  const p=await evaluate(s=>{
    const el=document.querySelector(s);
    el.scrollIntoView({behavior:'instant',block:'center',inline:'center'});
    const b=el.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;
    const hit=document.elementFromPoint(x,y);
    return {x,y,clear:el===hit||el.contains(hit),blocker:hit?.tagName};
  },sel);
  assert(p.clear,'Control obscured: '+sel+' / '+p.blocker);
  await cmd('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});
  await cmd('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x,y:p.y,button:'left',clickCount:1});
}
async function viewport(width,height,mobile){
  await cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile});
  await evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
}
async function fit(width){
  const size=await evaluate(()=>[document.documentElement.scrollWidth,innerWidth]);
  assert(size[1]===width&&size[0]<=width,'Overflow: '+size.join(' / '));
}

async function totals(){
  return evaluate(()=>['inside','entries','exits'].map(id=>{
    const t=document.getElementById(id)?.textContent?.replaceAll(',','').trim();
    if(t==null||!/\d/.test(t))return null;
    return Number(t.match(/\d+/)[0]);
  }));
}
async function tally(inside,entries,exits){
  const expected=JSON.stringify([inside,entries,exits]);
  await until(async()=>JSON.stringify(await totals())===expected,'expected '+expected);
}
async function gate(text){
  await until(()=>evaluate(t=>document.getElementById('gate')?.textContent?.includes(t),text),'gate '+text);
}
async function verify(){
  await startServer(0);
  log('Isolated local server ready');
  const port=Number(new URL(origin).port);
  await openEdge();
  log('Connected to isolated Edge');
  await viewport(1280,850,false);
  await until(()=>visible('#in'),'first-use direct reception');
  await cmd('Fetch.enable',{patterns:[{urlPattern:origin+'/api',requestStage:'Response'}]});
  await cmd('Page.reload',{ignoreCache:true});
  await until(()=>heldRequest,'delayed aggregate requested');
  assert(!await visible('#in')&&!await visible('#out'),'Desk must not open before first aggregate');
  assert.equal(await evaluate(()=>document.getElementById('inside').textContent.trim()),'—');
  await cmd('Fetch.continueRequest',{requestId:heldRequest});
  await cmd('Fetch.disable');
  await until(()=>visible('#in'),'after delayed aggregate');
  log('No fake zero or active controls before initial response');
  await tally(0,0,0);
  assert.equal(await visible('#out'),false);
  assert.equal(await visible('#undo'),false);
  await fit(1280); log('New reception opens at zero; exit and undo disabled');
  await click('#in');await tally(1,1,0);
  await click('#in');await tally(2,2,0);
  await click('#out');await tally(1,2,1);
  await click('#undo');await tally(2,2,0);
  await until(()=>visible('#in'),'settle after undo');
  assert.equal(await visible('#undo'),false);
  log('Two entries, one exit, one undo, no double-undo');
  const oldTime=await evaluate(()=>performance.timeOrigin);
  await cmd('Page.reload',{ignoreCache:true});
  await until(async()=>{try{return (await evaluate(()=>performance.timeOrigin))!==oldTime&&await visible('#in');}catch{return false;}},'fresh document after reload');
  await tally(2,2,0);
  log('Reload retains expected counts');
  for(const [width,height] of [[1024,768],[768,1024],[390,844],[320,700]]){
    await viewport(width,height,true);await fit(width);
    assert(await visible('#in')&&await visible('#out'),'Controls missing: '+width);
  }
  await viewport(390,844,true);
  await click('#out');await tally(1,2,1);
  await click('#undo');await tally(2,2,0);
  log('No horizontal overflow at 1024 / 768 / 390 / 320 px; mobile control click and undo');
  await click('#admin-tab');
  await until(()=>visible('#export'),'CSV export available for history');
  await until(()=>evaluate(()=>document.querySelector('#rows')?.children.length>=6),'all six operations in history');
  await fit(390);
  await click('#export');
  const filename=await until(async()=>(await readdir(downloads)).find(name=>name.toLowerCase().endsWith('.csv')),'CSV saved to isolated downloads');
  const csv=await readFile(path.join(downloads,filename),'utf8');
  const lines=csv.trim().split(/\r?\n/);
  assert(lines.length>=7,'Expected CSV header + six history entries; found '+lines.length);
  assert(csv.includes('入場')&&csv.includes('退場'),'CSV did not contain original operation types');
  log('Management lists all six operations; CSV download and contents verified');
  await viewport(1024,768,true);
  await evaluate(()=>{
    for(const [id,val] of [['name','文化祭・テスト会場'],['capacity','2']]){
      const target=document.getElementById(id);
      target.focus();target.value=val;
      target.dispatchEvent(new Event('input',{bubbles:true}));
      target.dispatchEvent(new Event('change',{bubbles:true}));
      target.blur();
    }
  });
  await click('#save');
  await until(()=>evaluate(()=>document.getElementById('venue')?.textContent.includes('文化祭・テスト会場')),'venue renamed');
  await until(()=>evaluate(()=>!document.getElementById('fill').hidden),'capacity indicator visible');
  log('Venue and capacity settings saved; occupancy indicator shown');
  await click('#control');await click('#confirm-action');await gate('受付終了');
  await click('#desk-tab');
  assert.equal(await visible('#in'),false);assert.equal(await visible('#out'),false);
  await click('#admin-tab');await click('#control');await click('#confirm-action');await gate('受付中');
  await click('#desk-tab');await until(()=>visible('#in'),'reopened desk');
  await tally(2,2,0);
  log('Manager close and reopen; closed reception blocks recording');
  await cmd('Page.navigate',{url:'about:blank'});
  await until(()=>evaluate(()=>location.href==='about:blank'),'leave app before server restart');
  await stop(web);web=null;
  await startServer(port);
  await cmd('Page.navigate',{url:origin+'/'});
  await until(()=>visible('#in'),'restarted server ready');
  await tally(2,2,0);
  assert.equal(await evaluate(()=>document.getElementById('venue').textContent.trim()),'文化祭・テスト会場');
  log('Server restart retains count and settings');
  // New isolated database only: interrupt an already accepted response, then retry.
  await cmd('Fetch.enable',{patterns:[{urlPattern:origin+'/api',requestStage:'Response'}]});
  dropOne=true;
  await click('#in');
  await until(()=>lostId,'successful record response deliberately lost');
  await until(()=>visible('#retry'),'retry visible after lost acknowledgement');
  assert(!await visible('#in')&&!await visible('#out'),'Desk should lock until pending operation resolves');
  await click('#retry');
  await until(()=>replayed.includes(lostId),'same operation ID replayed');
  await until(()=>visible('#in'),'desk unlocked after deduplication');
  await tally(3,3,0);
  const remaining=await evaluate(()=>document.getElementById('remaining').textContent.trim());
  assert(/超|オーバー|上回|満員/.test(remaining),'Capacity warning not present: '+remaining);
  assert.equal(await visible('#retry'),false);
  assert.deepEqual(replayed,[lostId]);
  await cmd('Fetch.disable');
  log('Lost response locks the desk; same-ID retry records exactly once');
  assert.deepEqual(pageErrors,[]);
  log('No uncaught browser exceptions');
}
try{
  await verify();
} catch(err){
  if(socket?.readyState===WebSocket.OPEN){
    try{console.error('Isolated test page:',await evaluate(()=>document.body.innerText.slice(0,1200)));}catch{}
  }
  throw err;
} finally {
  if(socket?.readyState===WebSocket.OPEN){
    try{socket.send(JSON.stringify({id:++seq,method:'Browser.close'}));}catch{}
    socket.close();
  }
  if(edge&&edge.exitCode===null)await delay(350);
  await stop(edge);
  await stop(web);
  // The only recursively removed path is our own fresh, verified scratch directory.
  const real=await realpath(work);
  if(real===work&&path.dirname(real)===parent&&/^pc-rebuild-smoke-[a-zA-Z0-9]{6}$/.test(path.basename(real))){
    try {await rm(real,{recursive:true,force:true,maxRetries:4,retryDelay:180});}
    catch{console.warn('Temporary test profile still in use; local scratch cleanup deferred.');}
  }
}
