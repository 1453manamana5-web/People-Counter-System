// Test-only build, using independent Auth users and actual browser storage.
import assert from "node:assert/strict";
import {build,preview} from "vite";
import {chromium} from "playwright-core";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {getDocs,collection,getDoc,doc,setDoc} from "firebase/firestore";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
const projectId="demo-people-counter";
assert.match(process.env.FIRESTORE_EMULATOR_HOST||"",/^(localhost|127\.0\.0\.1):8080$/);
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST||"",/^(localhost|127\.0\.0\.1):9099$/);
const opts={configFile:"counter-app/vite.config.ts",build:{outDir:"dist-browser"},logLevel:"warn"};
const log=(...s)=>console.log("E2E",...s);
await build({...opts,plugins:[{
 name:"use-local-emulators",enforce:"pre",
 transform(src,id){
  if(!id.endsWith("/counter-app/src/firebaseConfig.ts"))return;
  log("Firebase test endpoints enabled");
  return src.slice(0,src.indexOf("export const config="))+
    'import {connectAuthEmulator} from "firebase/auth";import {connectFirestoreEmulator} from "firebase/firestore";'+
    'export const config=Object.freeze({projectId:"demo-people-counter",apiKey:"demo-only",appId:"demo-only"});'+
    src.slice(src.indexOf("export function counterApp")).replace("return existing??initializeApp(config,name);",
      'if(existing)return existing;const app=initializeApp(config,name);connectAuthEmulator(getAuth(app),"http://127.0.0.1:9099",{disableWarnings:true});connectFirestoreEmulator(getFirestore(app),"127.0.0.1",8080);return app;');
 }
}]});
// Match this temporary HTML's connect-src to the two loopback servers.
const htmlPath="counter-app/dist-browser/counter-management/index.html";
const html=readFileSync(htmlPath,"utf8");
assert.ok(html.includes("https://firestore.googleapis.com"));
writeFileSync(htmlPath,html.replace("https://firestore.googleapis.com","http://127.0.0.1:8080").replace("https://identitytoolkit.googleapis.com","http://127.0.0.1:9099"));
// The runner has no physical GPU. Select the built-in CPU delegate
// explicitly, keeping the detector, media streams and recovery logic intact.
const visionFile="counter-app/dist-browser/people-counter/vision.mjs";
const vision=readFileSync(visionFile,"utf8");
assert.ok(vision.includes("delegate: 'GPU'"));
writeFileSync(visionFile,vision.replace("delegate: 'GPU'","delegate: 'CPU'"));
const env=await initializeTestEnvironment({projectId,firestore:{host:"127.0.0.1",port:8080}});
const inspect=fn=>env.withSecurityRulesDisabled(async ctx=>fn(ctx.firestore()));
await inspect(db=>setDoc(doc(db,"counterAdministration","initial"),{firstUid:"*"}));
const server=await preview({...opts,preview:{host:"127.0.0.1",port:4173,strictPort:true}});
const base="http://127.0.0.1:4173/People-Counter-System/";
const browsers=[],pages=[];
async function open(path) {
 const b=await chromium.launch({executablePath:["/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync),args:path==="people-counter"?["--use-gl=angle","--use-angle=swiftshader","--enable-webgl","--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream"]:[]});
 browsers.push(b);
 const p=await b.newPage({viewport:{width:1180,height:860},timezoneId:"Asia/Tokyo",locale:"ja-JP"});
 pages.push(p);p.setDefaultTimeout(20000);
 p.on("requestfailed",r=>{if(r.url().includes("cdn.jsdelivr")||r.url().includes("storage.googleapis.com"))log("asset failure",r.url().split("?")[0],r.failure()?.errorText);});
 p.on("pageerror",e=>log("page error",e.message.slice(0,180)));
 p.on("console",m=>{if(m.type()==="error")log("console",m.text().slice(0,180))});
 p.on("dialog",d=>d.type()==="confirm"&&(d.message().includes("として承認")||d.message().includes("を送りますか？"))?d.accept():d.dismiss());
 await p.goto(base+path+"/");
 if(path==="people-counter")log("WebGL2 for vision",await p.evaluate(()=>!!document.createElement("canvas").getContext("webgl2")));
 return p;
}
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const navigate=(p,name)=>p.locator("nav.glass-nav button").filter({hasText:name}).click();
async function state(){
 let result;
 await inspect(async db=>{
  const days=await getDocs(collection(db,"counterDays"));
  const d=days.docs.sort((a,b)=>b.get("updatedAt").toMillis()-a.get("updatedAt").toMillis())[0];
  const devices=await getDocs(collection(db,"events",d.id,"counterDevices"));
  const slots=await Promise.all(["in","out"].map(r=>getDoc(doc(db,"events",d.id,"counterAssignments",r))));
  result={stage:d.get("stage"),devices:devices.docs.map(x=>({name:x.get("name"),role:x.get("role"),status:x.get("status"),seen:!!x.get("lastSeen")})),
    uniqueIDs:new Set(devices.docs.map(x=>x.get("device"))).size,
    linked:slots.filter(s=>s.get("uid")!=null).length,
    bothCleared:slots.every(s=>s.exists()&&s.get("uid")===null),
    enrollment:(await getDoc(doc(db,"counterEnrollmentDays",d.id))).exists()};
 });
 return result;
}
async function remoteChecks(manager,stations,names){
 const roles=["in","out"];
 const labels={diagnose:"端末診断",sync:"通信・データ同期の再試行",pause:"計測を一時停止",resume:"計測を再開",stop:"計測を停止",camera:"カメラを再取得",engine:"認識エンジンを再初期化",recalibrate:"現地に再調整を依頼"};
 const rows=names.map(name=>manager.locator(".cm-stations li").filter({hasText:name}));
 const panels=rows.map(r=>r.locator("details.station-remote"));
 for(const row of rows){
   await row.locator("summary.station-row").click();
   await row.locator("details.station-remote > summary").click();
 }
 let day,addresses;
 await inspect(async db=>{
   const ds=await getDocs(collection(db,"counterDays"));
   day=ds.docs.find(x=>x.get("stage")==="open").id;
   const devices=await getDocs(collection(db,"events",day,"counterDevices"));
   addresses=roles.map((role,i)=>{
     const x=devices.docs.find(d=>d.get("role")===role);
     assert.equal(x.get("name"),names[i]);assert.equal(x.get("status"),"approved");
     return {uid:x.id,device:x.get("device")};
   });
 });
 assert.notEqual(addresses[0].uid,addresses[1].uid);assert.notEqual(addresses[0].device,addresses[1].device);
 const read=async()=>{
   let data;
   await inspect(async db=>{data=await Promise.all(addresses.map(async({uid})=>(await getDoc(doc(db,"events",day,"counterCommands",uid))).data()))});
   return data;
 };
 const status=p=>p.locator("#status").textContent();
 const seen=new Set(),times=[];
 async function send(i,action,{offline=false,expect="ok"}={}){
   const panel=panels[i],target=stations[i],other=stations[1-i];
   const prev=await read();
   const otherStatus=await status(other);
   const previousTrack=["camera","engine","stop"].includes(action)?await target.locator("#video").evaluateHandle(v=>v.srcObject?.getVideoTracks()[0]):null;
   await panel.locator("select").selectOption(action);
   if(offline){
     await target.context().setOffline(true);
     await target.locator("#ledgerState").filter({hasText:"オフライン"}).waitFor({timeout:6000}).catch(()=>{});
   }
   log("send",roles[i],action);
   const begin=Date.now();
   await button(panel,"指示を送る").click();
   if(offline){
    await panel.locator("summary small").filter({hasText:"端末の受信待ち"}).waitFor();
    await new Promise(r=>setTimeout(r,2200));
    const queued=(await read())[i];
    assert.equal(queued.state,"issued");assert.equal(queued.action,action);
    assert.notEqual(queued.id,prev[i]?.id);
    log("offline pending; restoring",roles[i]);
    await target.context().setOffline(false);
   }
   const feedback=panel.locator("summary small").filter({hasText:labels[action]+" · "}).filter({hasText:/完了|現地操作が必要|失敗|未実行|未確認|結果を確認できません/});
   try{await feedback.waitFor({timeout:action==="engine"||action==="camera"?65000:35000});}
   catch(e){log("no result",await panel.innerText(),(await read()).map(v=>v&&[v.role,v.action,v.state,v.result]));throw e;}
   const elapsed=Date.now()-begin;
   const updated=await read(),row=updated[i];
   assert.equal(updated[1-i]?.id,prev[1-i]?.id);
   assert.equal(row.device,addresses[i].device);assert.equal(row.role,roles[i]);assert.equal(row.action,action);
   assert.equal(row.state,"finished");assert.notEqual(row.id,prev[i]?.id);assert.ok(!seen.has(row.id));seen.add(row.id);
   const receive=row.startedAt.toMillis()-row.issuedAt.toMillis();
   const total=row.finishedAt.toMillis()-row.issuedAt.toMillis();
   assert.ok(receive>=0 && total>=receive);
   const note=await feedback.innerText(),atStation=await status(target);
   log("result",JSON.stringify({role:row.role,action,offline,receive,total,elapsed,result:row.result,note,atStation}));
   assert.equal(row.result,expect);assert.ok(note.includes(expect==="local"?"現地操作が必要":"完了"));
   if(!offline)times.push(receive);
   if(action==="recalibrate")assert.match(await target.locator("#message").textContent(),/管理画面から再調整の依頼/);
   if(action==="sync")await target.locator("#ledgerState").filter({hasText:"同期 オンライン"}).waitFor();
   if(action==="pause")assert.equal(atStation,"一時停止中");
   if(action==="resume")assert.match(atStation,/計測中/);
   if(action==="stop")assert.match(atStation,/管理画面から計測を停止/);
   if(previousTrack){
     assert.equal(await previousTrack.evaluate(t=>t?.readyState),"ended");
     assert.equal(await target.locator("#video").evaluate(v=>!!v.srcObject?.getVideoTracks().some(t=>t.readyState==="live")),action!=="stop");
     await previousTrack.dispose();
   }
   if(["pause","resume","stop","camera","engine"].includes(action)){
     assert.equal(await status(other),otherStatus,"unaddressed station changed state");
   }
 }
 for(const p of stations){
   if(await p.locator("#directionShortcut").isVisible()){
     await p.locator("#directionShortcut").click();
     await p.locator("#confirmRoleDirection").click();
     const capture=p.locator('#stationNav [data-go="capture"]');
     if(await capture.isVisible())await capture.click();
     else await p.reload();
   }
   await p.locator('.station-shell[data-paired="true"] #startButton').waitFor();
 }
 for(const i of [0,1]){
   await send(i,"diagnose");
   await send(i,"sync");
   await send(i,"recalibrate",{expect:"local"});
   if(!i)assert.doesNotMatch(await stations[1].locator("#message").textContent(),/管理画面から再調整の依頼/);
 }
 await send(1,"diagnose",{offline:true});
 await Promise.all(stations.map(async(p,i)=>{
   await p.locator("#startButton").click();
   await p.locator("#status").filter({hasText:/計測中|開始できません|計測エラー/}).waitFor({state:"attached",timeout:65000});
   log("started",roles[i],await status(p),await p.locator("#message").textContent());
   assert.match(await status(p),/計測中/);
 }));
 for(const a of ["pause","resume","camera","engine","stop"])for(const i of [0,1])await send(i,a);
 assert.equal(seen.size,17);
 for(const i of [0,1]){
   await button(panels[i],"操作履歴").click();
   const history=panels[i].locator("ul li");
   await history.first().waitFor();
   assert.equal(await history.count(),7+i);
 }
 log("PASS remote",JSON.stringify({commands:seen.size,online:times.length,min:Math.min(...times),max:Math.max(...times),avg:Math.round(times.reduce((a,b)=>a+b)/times.length)}));
}

async function run(manager,offline){
 log(offline?"reconnect scenario":"two online stations");
 await manager.locator(".cm-picker summary").click();
 await manager.locator(".cm-picker-menu button").filter({hasText:"新規作成"}).click();
 const form=manager.locator(".cm-create");
 await form.getByLabel("イベント名").fill("終了確認");
 await form.getByLabel("会場名").fill("接続試験");
 await form.locator('input[type=date]').fill("2097-05-05");
 await form.locator('input[type=time]').first().fill("09:00");
 await form.locator('input[type=time]').last().fill("17:00");
 await button(form,"イベントを作成").click();
 const step=async(label,confirm=false)=>{
   const panel=manager.locator(".cm-operation");
   await button(panel,label).click();
   if(confirm)await panel.getByRole("checkbox").check();
   await button(panel,"確定する").click();
 };
 await step("開場する");
 await button(manager,"閉場処理へ進む").waitFor();
 log("manager opened event");
 const stations=await Promise.all([open("people-counter"),open("people-counter")]);
 const names=["入口テスト","出口テスト"];
 await Promise.all(stations.map(async(p,i)=>{
  await p.locator("#pairDaySelect option").filter({hasText:"終了確認"}).waitFor({state:"attached"});
  await p.locator("#counterStationName").fill(names[i]);
  await p.locator("#pairSubmit").click();
  await p.getByText("承認をお待ちください",{exact:true}).waitFor();
 }));
 log("both requested registration");
 await navigate(manager,"端末");
 await manager.locator("nav.subtabs button").filter({hasText:"承認待ち"}).click();
 for(const [i,name] of names.entries()){
   const row=manager.locator(".cm-stations li").filter({hasText:name});
   await row.locator("summary.station-row").click();
   await row.locator('select[name="role"]').selectOption(i?"out":"in");
   await button(row,"承認").click();
   await row.waitFor({state:"detached"});log("approved",name);
 }
 await button(manager.locator("nav.subtabs"),"受付端末").click();
 await Promise.all(stations.map(async(p,i)=>{
  await p.locator('.station-shell[data-paired="true"] #startButton').waitFor();
  await p.locator("#ledgerState").filter({hasText:i?"出口":"入口"}).filter({hasText:"同期 オンライン"}).waitFor();
  log("connected",await p.locator("#ledgerState").innerText());
 }));
 assert.equal(await manager.locator(".cm-stations li").count(),2);
 if(!offline)await remoteChecks(manager,stations,names);
 await navigate(manager,"イベント");
 await step("閉場処理へ進む");
 await button(manager,"開催日を終了").waitFor();
 const before=await state();log("before finish",JSON.stringify(before));
 assert.equal(before.stage,"closing");assert.equal(before.uniqueIDs,2);assert.equal(before.linked,2);
 assert.equal(before.devices.length,2);assert.ok(before.devices.every(x=>x.status==="approved"));
 assert.deepEqual(before.devices.map(x=>x.role).sort(),["in","out"]);
 for(const p of stations)assert.equal(await p.locator("#startButton").isVisible(),true);
 let preview;
 if(!offline && await stations[1].locator("#directionShortcut").isVisible()){
   await stations[1].locator("#startButton").click();
   await stations[1].locator("#video").waitFor({timeout:7000}).catch(()=>{});
   const track=await stations[1].locator("#video").evaluateHandle(video=>video.srcObject?.getVideoTracks()[0]);
   if(await track.evaluate(t=>t?.readyState==="live")){
     preview=track;
     log("exit camera preview active");
   }
 }
 const finish=manager.locator(".cm-operation");
 await button(finish,"開催日を終了").click();await finish.getByRole("checkbox").check();
 if(offline)await stations[1].context().setOffline(true);
 const start=Date.now();
 await button(finish,"確定する").click();
 if(offline){
   await stations[0].locator('.station-shell[data-paired="false"] #pairingHint').filter({hasText:"解除"}).waitFor();
   const snap=await state();assert.ok(snap.bothCleared&&snap.devices.every(s=>s.status==="revoked"));
   log("offline station revoked on server, reconnecting");
   await stations[1].context().setOffline(false);
 }
 await Promise.all(stations.map(async(p,i)=>{
   await p.locator('.station-shell[data-paired="false"] #pairingHint').filter({hasText:"解除"}).waitFor({timeout:25000});
   assert.equal(await p.locator("#startButton").isVisible(),false);
   log(names[i],Date.now()-start,"ms from finish confirmation click",await p.locator("#pairingTitle").innerText(),await p.locator("#pairingHint").innerText());
 }));
 if(preview){
   assert.equal(await preview.evaluate(t=>t.readyState),"ended");
   log("exit camera preview stopped");
 }
 const after=await state();log("after finish",JSON.stringify(after));
 assert.equal(after.stage,"finished");assert.equal(after.linked,0);assert.equal(after.bothCleared,true);
 assert.equal(after.enrollment,false);assert.equal(after.devices.length,2);assert.ok(after.devices.every(x=>x.status==="revoked"));
 await navigate(manager,"端末");await button(manager.locator("nav.subtabs"),"受付端末").click();
 await manager.getByText("申請された端末がありません。",{exact:true}).waitFor();
 assert.equal(await manager.locator(".cm-stations li").count(),0);
 await Promise.all(stations.map(async p=>{
   await p.reload();
   await p.locator("#pairDirectoryState").filter({hasText:"申請受付中の開催日がありません"}).waitFor();
   assert.equal(await p.locator("#pairSubmit").isDisabled(),true);
   assert.equal(await p.locator("#startButton").isVisible(),false);
 }));
 log("PASS manager 2 -> 0, both returned to pairing and could not rejoin after reload");
}
try{
 const manager=await open("counter-management");
 await run(manager,false);
 await run(manager,true);
}catch(e){
 for(const p of pages)log("screen",(await p.locator("body").innerText().catch(()=>"")).replaceAll("\n"," ").slice(0,780));
 throw e;
}finally{
 await Promise.all(browsers.map(b=>b.close()));await env.cleanup();server.httpServer.close();
}
