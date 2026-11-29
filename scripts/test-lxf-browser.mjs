import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync} from "node:fs";
const browser=spawn(process.env.LXF_CHROMIUM??"chromium",["--headless","--no-sandbox","--disable-dev-shm-usage","--disable-background-networking","--no-first-run","--remote-debugging-pipe","--user-data-dir="+mkdtempSync("/tmp/lxf-chrome.")],{stdio:["ignore","ignore","ignore","pipe","pipe"]});
const pending=new Map();
let id=0,buffer="";
browser.stdio[4].setEncoding("utf8").on("data",data=>{
  buffer+=data;let end;
  while((end=buffer.indexOf("\0"))>=0) {
    const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
    const callback=pending.get(message.id);
    if(callback){pending.delete(message.id);message.error?callback.reject(new Error(message.error.message)):callback.resolve(message.result);}
  }
});
const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
  pending.set(++id,{resolve,reject});browser.stdio[3].write(JSON.stringify({id,method,params,sessionId})+"\0");
});
let phase="Chromium launch";
const timer=setTimeout(()=>{console.error("CDP timeout:",phase);browser.kill();process.exit(1);},60000);
try {
  const {targetId}=await send("Target.createTarget",{url:"about:blank"});
  const {sessionId}=await send("Target.attachToTarget",{targetId,flatten:true});
  const call=(method,params)=>send(method,params,sessionId);
  async function run(expression) {
    const result=await call("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
    return result.result.value;
  }
  if(process.env.LXF_OFFLINE_URL){
    phase="management navigation and service worker";
    await call("Network.enable");
    await call("Network.setBlockedURLs",{urls:["https://*.googleapis.com/*","https://*.firebaseapp.com/*"]});
    await call("Page.navigate",{url:process.env.LXF_OFFLINE_URL});
    for(let i=0;i<40;i++){
      if(await run("!!navigator.serviceWorker?.controller && !!document.querySelector('#counter-root main')"))break;
      await new Promise(r=>setTimeout(r,200));
    }
    assert.equal(await run("!!navigator.serviceWorker.controller"),true);
    assert.equal(await run(`(async()=>{const cache=(await caches.keys()).find(key=>key.startsWith("pcs-management-shell-"));
      const urls=(await (await caches.open(cache)).keys()).map(item=>item.url);
      return [".svg",".css",".js","index.html"].every(ext=>urls.some(url=>url.endsWith(ext)));})()`),true);
    phase="offline reload";
    await call("Network.enable");
    await call("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    await call("Page.reload");
    for(let i=0;i<35;i++){
      if(await run("!navigator.onLine && document.body?.innerText.includes('オフラインです')"))break;
      await new Promise(r=>setTimeout(r,200));
    }
    assert.equal(await run("!navigator.onLine && document.body.innerText.includes('オフラインです') && !document.querySelector('.lux-trigger')"),true,JSON.stringify(await run("({url:location.href,online:navigator.onLine,text:document.body?.innerText.slice(0,350)})")));
    phase="online restore";
    await call("Network.emulateNetworkConditions",{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    await new Promise(r=>setTimeout(r,250));
    assert.equal(await run("navigator.onLine && !document.body.innerText.includes('オフラインです')"),true);
    console.log("Management shell: worker install, offline restart, asset cache and online banner passed");
  } else {
  phase="preview navigation";
  await call("Emulation.setDeviceMetricsOverride",{width:820,height:1180,deviceScaleFactor:2,mobile:true});
  await call("Page.navigate",{url:process.env.LXF_PREVIEW_URL??"http://localhost:3000/People-Counter-System/lxf-preview/"});
  for(let i=0;i<100;i++){
    if(await run("!!document.querySelector('.lux-trigger')"))break;
    await new Promise(r=>setTimeout(r,200));
  }
  const state=()=>run("({...document.querySelector('.lux-dock').dataset})");
  const click=async selector=>{await run(`document.querySelector(${JSON.stringify(selector)}).click()`);await new Promise(r=>setTimeout(r,80));};
  const select=async (index,val)=>{await run(`{const el=document.querySelectorAll('main > div > section select')[${index}];el.value=${JSON.stringify(val)};el.dispatchEvent(new Event('change',{bubbles:true}));}`);await new Promise(r=>setTimeout(r,100));};
  phase="panel transitions";
  assert.equal((await state()).stage,"0");
  await click(".lux-trigger");
  assert.equal((await state()).stage,"1");
  phase="primary model selection";
  assert.equal(await run("!!document.querySelector('.lux-model-selector select') && !document.querySelector('.lux-model-selector select').closest('details')"),true);
  assert.equal(await run("document.querySelector('.lux-model-selector select').value"),"swift");
  await run(`{const el=document.querySelector('.lux-model-selector select');el.value="auto";el.dispatchEvent(new Event('change',{bubbles:true}));}`);
  assert.equal(await run("document.querySelector('.lux-model-selector select').value"),"auto");
  assert.equal(await run("document.querySelector('.lux-support').open"),false);
  phase="panel transitions";

  await click('[aria-label="パネルを拡大"]');
  await click('[aria-label="パネルを拡大"]');
  assert.equal((await state()).stage,"3");
  await click('[aria-label="会話を閉じる"]');await click(".lux-trigger");
  assert.equal((await state()).stage,"3");
  await new Promise(r=>setTimeout(r,650));
  const geometry=await run(`(()=>{const dock=document.querySelector('.lux-dock'),panel=document.querySelector('.lux-panel'),trigger=document.querySelector('.lux-trigger'),p=panel.getBoundingClientRect(),t=trigger.getBoundingClientRect();return {right:Math.abs(p.right-t.right),bottom:Math.abs(p.bottom-t.bottom),width:p.width,height:p.height,transform:getComputedStyle(panel).transform,margin:getComputedStyle(document.querySelector('.cm-main')).marginRight,clickable:document.elementFromPoint(p.left+15,p.top+20)?.closest('.lux-panel')===panel};})()`);
  assert.ok(geometry.right<2&&geometry.bottom<2&&geometry.width>250&&geometry.height>48,JSON.stringify(geometry));
  assert.equal(geometry.transform,"none");
  assert.equal(geometry.margin,"0px");
  assert.equal(geometry.clickable,true);
  await click('[aria-label="会話を閉じる"]');
  await new Promise(r=>setTimeout(r,420));
  assert.equal(await run("getComputedStyle(document.querySelector('.lux-panel')).visibility"),"hidden");
  assert.equal(await run("document.activeElement===document.querySelector('.lux-trigger')"),true);
  await click(".lux-trigger");
  await new Promise(r=>setTimeout(r,2200));
  console.log("Chromium portrait metrics:",await run("Array.from(document.querySelectorAll('.lux-panel small')).find(node=>node.textContent.includes('描画間隔'))?.textContent"));
  phase="chart and report rendering";
  async function request(text) {
    await run(`{const input=document.querySelector(".lux-composer input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,${JSON.stringify(text)});
      input.dispatchEvent(new Event("input",{bubbles:true}));}`);
    await click(".lux-send");
  }
  await request("時間帯別入場者数");
  assert.equal(await run("!!document.querySelector('.lux-insight svg')"),true);
  await request("報告書を作成");
  assert.equal(await run("!!document.querySelector('.lux-print-document')"),true);
  phase="concurrent analysis and alerts";
  await select(1,"analysis");await select(2,"multiple");
  assert.equal((await state()).alert,"critical");assert.equal((await state()).core,"true");
  assert.equal((await state()).stage,"3");
  await select(2,"none");
  phase="Apeir readiness and Reconstruction";
  await select(0,"apeir");
  assert.equal((await state()).model,"luxnora");
  await click('input[type="checkbox"]');assert.equal((await state()).model,"apeir");
  assert.equal(await run("!!document.querySelector('.lux-reconstruction')"),true);
  await click(".lux-reconstruction button");
  assert.equal(await run("!!document.querySelector('.lux-reconstruction')"),false);
  await click('input[type="checkbox"]');assert.equal((await state()).model,"luxnora");
  await call("Emulation.setDeviceMetricsOverride",{width:1180,height:820,deviceScaleFactor:2,mobile:true});
  await call("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"},{name:"prefers-color-scheme",value:"dark"}]});
  await new Promise(r=>setTimeout(r,150));
  const reduced=await state();
  assert.equal(reduced.theme,"dark");assert.equal(reduced.core,"false");
  assert.notEqual(reduced.quality,"static");
  assert.equal(await run("getComputedStyle(document.querySelector('.lux-panel')).transitionDuration"),"0s");
  await call("Network.enable");
  await call("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await select(2,"recovery");
  assert.equal((await state()).alert,"warning");
  assert.equal(await run("document.querySelector('.lux-activity')?.textContent.includes('動作を検証中')"),true);
  await click('[aria-label="会話を閉じる"]');await click(".lux-trigger");
  assert.equal(await run("document.querySelector('.lux-activity')?.textContent.includes('動作を検証中')"),true);
  console.log("Chromium LXF smoke passed (including already loaded preview offline)");
  }
} finally {
  clearTimeout(timer);browser.kill();
}
