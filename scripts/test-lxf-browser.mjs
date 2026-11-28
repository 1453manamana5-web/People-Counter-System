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
const timer=setTimeout(()=>{console.error("CDP timeout");browser.kill();process.exit(1);},30000);
try {
  const {targetId}=await send("Target.createTarget",{url:"about:blank"});
  const {sessionId}=await send("Target.attachToTarget",{targetId,flatten:true});
  const call=(method,params)=>send(method,params,sessionId);
  async function run(expression) {
    const result=await call("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
    return result.result.value;
  }
  await call("Emulation.setDeviceMetricsOverride",{width:820,height:1180,deviceScaleFactor:2,mobile:true});
  await call("Page.navigate",{url:process.env.LXF_PREVIEW_URL??"http://localhost:3000/People-Counter-System/lxf-preview/"});
  for(let i=0;i<30;i++){
    if(await run("!!document.querySelector('.lux-trigger')"))break;
    await new Promise(r=>setTimeout(r,200));
  }
  const state=()=>run("({...document.querySelector('.lux-dock').dataset})");
  const click=async selector=>{await run(`document.querySelector(${JSON.stringify(selector)}).click()`);await new Promise(r=>setTimeout(r,80));};
  const select=async (index,val)=>{await run(`{const el=document.querySelectorAll('main > div > section select')[${index}];el.value=${JSON.stringify(val)};el.dispatchEvent(new Event('change',{bubbles:true}));}`);await new Promise(r=>setTimeout(r,100));};
  assert.equal((await state()).stage,"0");
  await click(".lux-trigger");
  assert.equal((await state()).stage,"1");
  await click('[aria-label="パネルを拡大"]');
  await click('[aria-label="パネルを拡大"]');
  assert.equal((await state()).stage,"3");
  await click(".lux-trigger");await click(".lux-trigger");
  assert.equal((await state()).stage,"3");
  await new Promise(r=>setTimeout(r,2200));
  console.log("Chromium portrait metrics:",await run("Array.from(document.querySelectorAll('.lux-panel small')).find(node=>node.textContent.includes('描画間隔'))?.textContent"));
  await select(1,"analysis");await select(2,"multiple");
  assert.equal((await state()).alert,"critical");assert.equal((await state()).core,"true");
  assert.equal((await state()).stage,"3");
  await select(2,"none");
  await select(0,"apeir");
  assert.equal((await state()).model,"luxnora");
  await click('input[type="checkbox"]');assert.equal((await state()).model,"apeir");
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
  assert.equal(await run("document.querySelector('.lux-activity')?.textContent.includes('自動復旧中')"),true);
  await click(".lux-trigger");await click(".lux-trigger");
  assert.equal(await run("document.querySelector('.lux-activity')?.textContent.includes('自動復旧中')"),true);
  console.log("Chromium LXF smoke passed (including already loaded preview offline)");
} finally {
  clearTimeout(timer);browser.kill();
}
