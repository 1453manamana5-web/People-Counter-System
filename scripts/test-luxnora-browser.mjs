// Run with firebase.luxnora.test.json. Both auth and Firestore must be local.
// Only the Firebase bootstrap is substituted, never the dashboard or its writes.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {build} from "esbuild";
import {receptionAssets,receptionTest} from "./luxnora-reception.mjs";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {collection,doc,getDocFromServer,getDocsFromServer,setDoc} from "firebase/firestore";
import {adapter,dbFor,load} from "../tests/counter-emulator.mjs";
import * as commands from "../counter-app/public/people-counter/station-command.mjs";
import * as ledger from "../counter-app/public/people-counter/ledger.mjs";

const {chromium}=createRequire(import.meta.url)("playwright-core");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:8184");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:9194");
const projectId="demo-people-counter";
const firebase=`
import {initializeApp} from "firebase/app";
import {connectAuthEmulator,getAuth} from "firebase/auth";
import {connectFirestoreEmulator,getFirestore} from "firebase/firestore";
const app=initializeApp({projectId:"demo-people-counter",apiKey:"demo",authDomain:"localhost"});
const auth=getAuth(app);
connectAuthEmulator(auth,"http://127.0.0.1:9194",{disableWarnings:true});
const db=getFirestore(app);
connectFirestoreEmulator(db,"127.0.0.1",8184);
export const counterAuth=()=>auth,counterDb=()=>db;
`;
const initial=`
import {createRoot} from "react-dom/client";
import {CounterManagerApp} from "./management-app/src/CounterManagerApp";
import {getFirebaseUid} from "./counter-app/src/managerFirebaseClient";
import "./management-app/src/counter-management.css";
import "./management-app/src/counter-workspace.css";
import "./management-app/src/luxnora/visual.css";
import "./management-app/src/festival.css";
import "./management-app/src/luxnora/chat.css";
localStorage.setItem("pcs-luxnora-beta","true");
window.uid=getFirebaseUid();
window.start=()=>createRoot(document.getElementById("counter-root")).render(<CounterManagerApp/>);
`;
const plugin={name:"emulators-only",setup(api){
    api.onResolve({filter:/\/firebaseConfig$/},()=>({path:"firebaseConfig",namespace:"local-test"}));
    api.onLoad({filter:/.*/,namespace:"local-test"},()=>({contents:firebase,resolveDir:process.cwd()}));
  }};
const bundle=await build({bundle:true,write:false,outfile:"bundle.js",platform:"browser",format:"esm",
  define:{"import.meta.env.BASE_URL":'"/"',"process.env.NODE_ENV":'"production"'},
  jsx:"automatic",loader:{".svg":"dataurl"},stdin:{contents:initial,resolveDir:process.cwd(),loader:"tsx"},
  plugins:[plugin]});
const stationAssets=await receptionAssets(plugin);
const js=bundle.outputFiles.find(f=>f.path.endsWith("bundle.js")).text;
const css=bundle.outputFiles.find(f=>f.path.endsWith("bundle.css")).text;
assert.ok(!js.includes("people-counter-system-aed75"));
const server=createServer((req,res)=>{
  if(stationAssets(req,res))return;
  const script=req.url==="/bundle.js",style=req.url==="/bundle.css";
  res.setHeader("Content-Type",(script?"text/javascript":style?"text/css":"text/html")+";charset=utf-8");
  res.end(script?js:style?css:'<!DOCTYPE html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/bundle.css"><body><div id="counter-root"></div><script type="module" src="/bundle.js"></script></body></html>');
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const url="http://127.0.0.1:"+server.address().port;
const env=await initializeTestEnvironment({projectId,firestore:{rules:readFileSync("firestore.rules","utf8")}});
const browser=await chromium.launch({executablePath:process.env.LXF_CHROMIUM??"/usr/bin/chromium",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
const page=await browser.newPage({locale:"ja-JP",timezoneId:"Asia/Tokyo",viewport:{width:1280,height:900},acceptDownloads:true});
const external=[],errors=[],cloud=[];
let mockAnswer="テスト用の回答です。",mockStatus=200;
page.on("pageerror",error=>errors.push(error.message));
page.setDefaultTimeout(9000);
await page.route("**/*",route=>{
  const u=new URL(route.request().url());
  if(u.hostname==="127.0.0.1")return route.continue();
  if(u.hostname.endsWith(".workers.dev")){
    cloud.push(JSON.parse(route.request().postData()??"null"));
    return route.fulfill({status:mockStatus,headers:{"access-control-allow-origin":url},contentType:"application/json",
      body:JSON.stringify({answer:mockAnswer,model:"luxnora"})});
  }
  external.push(u.origin);
  return route.abort();
});
const phase=name=>console.log("✓",name);
const latest=()=>page.locator(".lx-thread-log .lux-response").last();
const checkText=async text=>page.waitForFunction(expected=>{
  const last=[...document.querySelectorAll(".lx-thread-log .lux-turn")].at(-1);
  return !document.querySelector(".lx-review")&&last?.querySelector(".lux-response")?.textContent.includes(expected);
},text);
const review=page.getByRole("group",{name:"実行前の確認"});
const send=async(q,quick=false)=>{
  const box=page.getByLabel(quick?"質問や操作を入力":"Luxnora にメッセージ",{exact:true});
  await box.fill(q);
  await page.getByRole("button",{name:"依頼を送信"}).click();
};
const confirm=async(label)=>{
  const button=review.getByRole("button",{name:label,exact:true});
  await button.click();
};
const amend=async text=>{
  const field=review.getByLabel("依頼内容を訂正");
  await field.fill(text);
  await review.getByRole("button",{name:"訂正を反映"}).click();
};
const image=async name=>{
  if(process.env.LUX_SHOTS)await page.screenshot({path:process.env.LUX_SHOTS+"/"+name+".png"});
};
function station(uid){
  return load("counter-app/src/counterSync.ts",{"./firebaseClient":adapter(dbFor(env,uid),uid),"../public/people-counter/station-command.mjs":commands});
}
const services=uid=>{
  const db=dbFor(env,uid);
  const client={"../../counter-app/src/managerFirebaseClient":adapter(db,uid)};
  const lifecycle=load("management-app/src/counterLifecycle.ts");
  return {
    db,events:load("management-app/src/counterEvents.ts",{...client,"./counterLifecycle":lifecycle}),
    data:load("management-app/src/counterManagementData.ts",{...client,"../../counter-app/public/people-counter/ledger.mjs":ledger})
  };
};
let currentStep="";
try{
  currentStep="anonymous manager login";
  await env.clearFirestore();
  await page.goto(url);
  const uid=await page.evaluate(()=>window.uid);
  assert.ok(uid);
  await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),"counterManagers",uid),{name:"試験管理",role:"admin",enabled:true}));
  const {db,events,data}=services(uid);
  const date=new Date(Date.now()+32400000).toISOString().slice(0,10);
  const day=await events.createCounterSeries({name:"試験文化祭",venue:"講堂",days:[{date,start:"08:00",end:"16:00"}]});
  const state=async()=>(await getDocFromServer(doc(db,"counterDays",day))).data();
  const rows=async()=>(await getDocsFromServer(collection(db,"events",day,"counterRuns","live","operations"))).docs.map(d=>d.get("payload"));
  await page.evaluate(()=>window.start());
  const chat=page.locator(".glass-nav button").filter({hasText:"Luxnora"});
  await chat.click();
  await page.getByLabel("Luxnora にメッセージ",{exact:true}).waitFor();
  await page.locator(".lx-top").filter({hasText:"試験文化祭"}).waitFor();
  phase(currentStep);

  currentStep="schedule preview, cancellation, committed time";
  await send("閉場予定を午後五時半に変更して");
  assert.equal(await review.locator('input[type=time]').inputValue(),"17:30");
  assert.equal((await state()).end,"16:00");
  await confirm("キャンセル");
  await checkText("取り消しました");
  assert.equal((await state()).end,"16:00");
  await page.setViewportSize({width:360,height:720});
  await send("閉場予定を午後五時に変更して");
  await amend("時間は午後5時半にして");
  assert.equal(await review.locator('input[type=time]').inputValue(),"17:30");
  assert.equal((await state()).end,"16:00");
  await image("schedule-small");
  await confirm("変更を保存");
  await checkText("保存しました");
  assert.equal((await state()).end,"17:30");
  phase(currentStep);

  currentStep="open and accept enrollment from chat";
  await send("開場して");
  assert.equal((await state()).stage,"prepare");
  await confirm("確定する");
  await checkText("開場する");
  await review.waitFor({state:"hidden"});
  const open=await state();
  assert.equal(open.stage,"open");
  await send("接続申請の受付を開始して");
  await confirm("申請受付を開始");
  await checkText("申請できる");
  assert.equal((await getDocFromServer(doc(db,"counterEnrollmentDays",day))).get("name"),"試験文化祭");
  phase(currentStep);

  currentStep="station approval and acknowledgment";
  const entry=station("entrance"),exit=station("exit");
  const devices={in:crypto.randomUUID(),out:crypto.randomUUID()};
  await entry.requestCounterStation(day,{device:devices.in,role:"in",name:"入場タブレット"});
  await exit.requestCounterStation(day,{device:devices.out,role:"out",name:"退場タブレット"});
  await page.locator(".glass-nav button").filter({hasText:"端末"}).getByText("2",{exact:true}).waitFor();
  const beat=(s,version=open.version,pending=0)=>s.heartbeatCounterStation(day,{version:"17",camera:true,ai:true,profile:"baseline",pending,alert:"none",mode:"live",configVersion:version});
  for(const [s,side] of [[entry,"入口"],[exit,"出口"]]){
    await send(side+"の申請を承認して");
    await confirm("承認する");
    await checkText("承認しました");
    assert.equal((await s.readCounterStation(day)).status,"approved");
    await beat(s);
  }
  await send("ちょっと止めて");
  await page.getByRole("group",{name:"対象を選択"}).waitFor();
  await send("出ていく方");
  assert.equal(await review.getByLabel("操作対象").inputValue(),"out");
  await amend("やっぱり入ってくる方");
  assert.equal(await review.getByLabel("操作対象").inputValue(),"in");
  await image("remote-small");
  await page.setViewportSize({width:1280,height:900});
  await image("remote");
  await confirm("指示を送る");
  await review.getByText(/端末の受信待ち/).waitFor();
  const command=await entry.readStationCommand(day);
  assert.equal(command.action,"pause");
  assert.equal(command.state,"issued");
  assert.equal(await entry.updateStationCommand(day,command.id),true);
  await review.getByText(/端末受信・実行中/).waitFor();
  assert.equal(await entry.updateStationCommand(day,command.id,"ok"),true);
  await checkText("完了");
  phase(currentStep);

  currentStep="follow up with actual station failure";
  await send("さっきの端末をまた動かして");
  await confirm("指示を送る");
  await review.getByText(/受信待ち/).waitFor();
  const retry=await entry.readStationCommand(day);
  assert.equal(retry.action,"resume");
  assert.equal(await entry.updateStationCommand(day,retry.id),true);
  assert.equal(await entry.updateStationCommand(day,retry.id,"busy"),true);
  await checkText("未実行");
  assert.doesNotMatch(await latest().innerText(),/完了/);
  phase(currentStep);

  currentStep="manual group, count lookup and CSV download";
  await send("入場を2人追加して、理由は目視で確認");
  await amend("やっぱり三人にして");
  assert.equal((await rows()).length,0);
  assert.equal(await review.getByLabel("追加理由").inputValue(),"目視で確認");
  await confirm("通過を追加");
  await checkText("3人分追加しました");
  assert.equal((await rows()).length,3);
  await send("今何人いる？");
  await checkText("3人");
  await send("直近30分のレポートを出して");
  await page.locator(".lux-insight").getByText("3回").first().waitFor();
  const file=page.waitForEvent("download");
  await send("同じ期間のCSVを出して");
  const downloaded=await file;
  assert.match(downloaded.suggestedFilename(),/\.csv$/);
  assert.equal(readFileSync(await downloaded.path(),"utf8").trim().split("\n").length,4);
  await checkText("ダウンロード");
  await image("report");
  phase(currentStep);

  currentStep="multi-metric queries, exports and verified history are resolved without cloud inference";
  await send("今の滞在人数と入場者数、退場者数は？");
  await checkText("入場 3回、退場 0回、滞在 3人");
  const png=page.waitForEvent("download");
  await send("滞在人数のグラフをPNGで出して");
  const picture=await png;
  assert.equal(readFileSync(await picture.path()).subarray(1,4).toString(),"PNG");
  await checkText("ダウンロード");
  await send("開催日のJSONバックアップを出して");
  const backup=page.waitForEvent("download");
  await confirm("ダウンロード");
  const saved=JSON.parse(readFileSync(await (await backup).path(),"utf8"));
  assert.equal(saved.schema,"counter-day-backup");
  assert.equal(saved.operations.length,3);
  await checkText("ダウンロード");
  const priorDate=(Number(date.slice(0,4))-(Number(date.slice(5,7))<4?2:1))+"-05-15";
  const liveDay=await state(),oldId=liveDay.eventId+"_"+priorDate;
  const opened=Date.parse(priorDate+"T09:00:00+09:00"),ended=opened+3600000;
  await env.withSecurityRulesDisabled(async ctx=>{
    const local=ctx.firestore();
    await setDoc(doc(local,"events",oldId,"counterConfig","live"),{opened,closed:ended,verified:true,paused:false});
    await setDoc(doc(local,"counterDays",oldId),{...liveDay,date:priorDate,stage:"finished",opened,ended,closing:ended,
      emptyConfirmed:ended,finalized:ended,version:4});
  });
  await send("前年の入場者数は？");
  await checkText(priorDate);
  assert.match(await latest().innerText(),/入場 0回/);
  phase(currentStep);
  currentStep="pending-only filter and server state changes";
  await beat(exit,open.version,2);
  await send("未同期のある端末だけ再同期して");
  await review.getByText(/退場タブレット.*未同期 2件/).waitFor();
  assert.doesNotMatch(await review.innerText(),/入場タブレット/);
  await beat(exit);
  await review.getByRole("status").filter({hasText:"解消"}).waitFor();
  assert.ok(await review.getByText("指示を送る").isDisabled());
  await confirm("キャンセル");
  assert.equal(await exit.readStationCommand(day),null);
  await beat(exit,open.version,3);
  await send("まだ届いてない記録を送って");
  await confirm("指示を送る");
  await review.getByText(/受信待ち/).waitFor();
  const sync=await exit.readStationCommand(day);
  assert.equal(sync.action,"sync");
  assert.equal((await entry.readStationCommand(day)).id,retry.id);
  await exit.updateStationCommand(day,sync.id);
  await beat(exit);
  await exit.updateStationCommand(day,sync.id,"ok");
  await checkText("完了");
  phase(currentStep);

  currentStep="two devices return separate results and the next queued action waits";
  await send("入口と出口を診断して、出口を再同期して");
  await page.getByText("残り1件",{exact:false}).waitFor();
  await confirm("指示を送る");
  await page.waitForFunction(()=>document.querySelector(".lx-progress-text")?.innerText.split("受信待ち").length===3);
  const [start,end]=await Promise.all([entry.readStationCommand(day),exit.readStationCommand(day)]);
  assert.deepEqual([start.action,end.action],["diagnose","diagnose"]);
  await Promise.all([entry.updateStationCommand(day,start.id),exit.updateStationCommand(day,end.id)]);
  await Promise.all([entry.updateStationCommand(day,start.id,"ok"),exit.updateStationCommand(day,end.id,"busy")]);
  await checkText("未実行");
  assert.match(await latest().innerText(),/完了/);
  await page.getByRole("button",{name:"次へ",exact:true}).waitFor();
  assert.equal((await exit.readStationCommand(day)).id,end.id);
  await page.getByRole("button",{name:"残りを中止"}).click();
  assert.ok(await review.isHidden());
  phase(currentStep);

  currentStep="active tool provides a scoped reference, cancel and history changes do not replay it";
  await send("出口を見せて");
  await page.locator(".lx-feature").waitFor();
  await send("この端末を診断して");
  assert.equal(await review.getByLabel("操作対象").inputValue(),"out");
  await amend("キャンセル");
  await checkText("取り消しました");
  assert.equal((await exit.readStationCommand(day)).id,end.id);
  await page.getByRole("button",{name:"表示を閉じる"}).click();
  await send("この端末を診断して");
  await page.getByRole("group",{name:"対象を選択"}).getByText("キャンセル").click();
  phase(currentStep);

  currentStep="quick panel and classic panel on mobile";
  await page.setViewportSize({width:390,height:800});
  await page.locator(".glass-nav button").filter({hasText:"ホーム"}).click();
  const quick=page.locator(".lux-panel");
  await page.locator(".lux-trigger").click();
  await send("今何人いる？",true);
  await quick.locator(".lux-response").filter({hasText:"3人"}).waitFor();
  await send("入口を診断して",true);
  await image("panel-mobile");
  await confirm("指示を送る");
  await review.getByText(/受信待ち/).waitFor();
  const quickCmd=await entry.readStationCommand(day);
  assert.equal(quickCmd.action,"diagnose");
  assert.notEqual(quickCmd.id,start.id);
  await entry.updateStationCommand(day,quickCmd.id);
  await entry.updateStationCommand(day,quickCmd.id,"ok");
  await quick.locator(".lux-response").filter({hasText:"完了"}).waitFor();
  await page.getByLabel("画面選択・送信設定・従来の操作",{exact:true}).click();
  await quick.getByRole("button",{name:"従来の操作",exact:true}).click();
  const classic=async msg=>{
    await quick.getByLabel("Luxnoraへの依頼").fill(msg);
    await quick.getByRole("button",{name:"送信",exact:true}).click();
  };
  await classic("入口の計測を止めて");
  await amend("出口にして");
  assert.equal(await review.getByLabel("操作対象").inputValue(),"out");
  await image("classic-mobile");
  await confirm("キャンセル");
  assert.equal((await exit.readStationCommand(day)).id,end.id);
  await classic("入場制限を開始して");
  await confirm("確定する");
  await quick.locator(".lux-response").filter({hasText:"保存しました"}).waitFor();
  const restricted=await state();
  assert.equal(restricted.stage,"restricted");
  await classic("入場制限を解除して");
  await confirm("確定する");
  await quick.locator(".lux-response").filter({hasText:"入場制限を解除"}).waitFor();
  const reopened=await state();
  assert.equal(reopened.stage,"open");
  await beat(entry,reopened.version);
  await beat(exit,reopened.version);
  await quick.getByRole("button",{name:"会話を閉じる",exact:true}).click();
  await page.setViewportSize({width:1280,height:900});
  await chat.click();
  await page.getByLabel("Luxnora にメッセージ",{exact:true}).waitFor();
  phase(currentStep);

  assert.deepEqual(cloud,[]);
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  console.log("No cloud inference or external network requests for local instructions.");

  currentStep="mock Worker intent can prepare but cannot authorize, forge completion or send on a wrong verb";
  mockAnswer=JSON.stringify({intent:"remote",action:"pause",side:"in"});
  await send("入る側をいったん休ませて");
  await review.getByText("入口の一時停止").waitFor();
  assert.equal((await entry.readStationCommand(day)).id,quickCmd.id);
  assert.equal(cloud.length,1);
  assert.deepEqual(cloud[0].history,[]);
  assert.doesNotMatch(JSON.stringify(cloud[0]),/入場タブレット|退場タブレット|目視で確認/);
  assert.ok(!JSON.stringify(cloud[0]).includes(uid));
  await confirm("キャンセル");
  await checkText("取り消しました");
  await send("面白い話をして");
  await checkText("変更・送信はしていません");
  assert.ok(await review.isHidden());
  mockAnswer="入口を停止しました。";
  await send("今日の運営について相談したい");
  await checkText("変更・送信はありません");
  assert.doesNotMatch(await latest().innerText(),/停止しました/);
  assert.equal((await entry.readStationCommand(day)).id,quickCmd.id);
  mockStatus=429;
  await send("行列ができた場合の対策を考えて");
  await page.getByRole("alert").filter({hasText:"利用上限"}).waitFor();
  assert.doesNotMatch(await page.locator(".lx-thread-log").innerText(),/回答を保存する前に通信が中断/);
  await page.getByRole("button",{name:"入力欄に戻す"}).last().click();
  assert.equal(await page.getByLabel("Luxnora にメッセージ",{exact:true}).inputValue(),"行列ができた場合の対策を考えて");
  await send("今何人いる？");
  await checkText("3人");
  assert.equal(cloud.length,4);
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  phase(currentStep);
  currentStep="end-to-end pairing and actual camera instructions";
  await data.saveCounterStation(day,"entrance",{status:"revoked"});
  await receptionTest({browser,manager:page,url,day,send,confirm,checkText,review,external,errors,phase});
  assert.equal((await rows()).length,4);
  assert.equal(cloud.length,4);
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  phase(currentStep);

  currentStep="targeted correction, group disambiguation and audit history";
  await send("直近の入場を1件取り消して");
  assert.ok(await review.getByRole("button",{name:"修正を保存"}).isDisabled());
  await amend("理由は二重計測");
  assert.equal((await rows()).length,4);
  await confirm("修正を保存");
  await checkText("修正履歴");
  const after=await rows();
  assert.equal(after.filter(row=>row.kind==="passage").length,4);
  const revision=after.find(row=>row.kind==="revision");
  assert.equal(revision.before.invalid,false);
  assert.equal(revision.after.invalid,true);
  assert.equal(revision.reason,"二重計測");
  assert.equal(revision.actorUid,uid);
  await send("今何人いる？");
  await checkText("3人");
  await send("直近の入場を部員に変更して、理由は部員の通過");
  const records=review.getByLabel("対象の記録");
  await records.waitFor();
  assert.equal(await records.locator("option").count(),4);
  assert.ok(await review.getByRole("button",{name:"修正を保存"}).isDisabled());
  await records.selectOption({index:2});
  await confirm("修正を保存");
  await checkText("部員に変更");
  assert.equal((await rows()).length,6);
  await send("今何人いる？");
  await checkText("2人");
  assert.equal(cloud.length,4);
  assert.deepEqual(errors,[]);
  phase(currentStep);

  currentStep="semantic protocol: nonliteral management tasks go directly to bounded application handlers";
  const managed=page.getByRole("group",{name:"管理操作の確認"});
  mockStatus=200;
  mockAnswer=JSON.stringify({op:"calm",enabled:true});
  await send("この画面、まぶしいから動きを控えめにできる？");
  await managed.getByText("光や動きを抑える設定").waitFor();
  assert.equal(cloud.at(-1).protocol,"actions-v2");
  assert.equal(await page.evaluate(()=>document.body.hasAttribute("data-calm")),false);
  await managed.getByText("実行する").click();
  await checkText("オンにしました");
  assert.equal(await page.evaluate(()=>localStorage.getItem("pcs-calm")),"true");
  mockAnswer=JSON.stringify({op:"schedule",venue:"第二体育館"});
  await send("会場を第二体育館に差し替えといて");
  assert.equal(await review.getByLabel(/会場/).inputValue(),"第二体育館");
  await confirm("変更を保存");
  await checkText("保存しました");
  const ref=doc(db,"counterEvents",(await state()).eventId);
  assert.equal((await getDocFromServer(ref)).get("venue"),"第二体育館");
  mockAnswer=JSON.stringify({op:"trash"});
  await send("この催し、もう要らなくなったから片付けといて");
  await managed.getByText(/準備中または終了済み/).waitFor();
  assert.equal(await managed.locator(".lx-apply").isDisabled(),true);
  await managed.getByText("キャンセル").click();
  await checkText("キャンセルしました");
  assert.equal((await getDocFromServer(ref)).get("name"),"試験文化祭");
  mockAnswer=JSON.stringify({op:"revoke",side:"in"});
  await send("入口の端末、まだ外さないで");
  await checkText("操作を開始しませんでした");
  assert.ok(await managed.isHidden());
  mockAnswer=JSON.stringify({op:"pause",side:"out"});
  await send("今出ていく人の方、しばらく数えなくていいよ");
  assert.equal(await review.getByLabel("操作対象").inputValue(),"out");
  await confirm("キャンセル");
  await checkText("取り消しました");
  phase(currentStep);

  currentStep="a spurious navigation response cannot replace an action";
  mockAnswer=JSON.stringify({op:"view",tool:"members"});
  await send("別の部員に管理を任せたい");
  await checkText("まだ操作は行っていません");
  assert.equal(await page.locator(".lx-feature").count(),0);
  await send("実際の開場時刻を9時に変更して");
  await checkText("予定時刻は変更していません");
  assert.ok(await review.isHidden());
  phase(currentStep);

  currentStep="direct comparison download and passage details";
  mockAnswer=JSON.stringify({op:"compare",basis:"day",exportCsv:true});
  await send("開催日別の比較結果をCSVで出力して");
  const comparisonFile=page.waitForEvent("download");
  await managed.getByText("比較してCSVを保存").click();
  assert.equal((await comparisonFile).suggestedFilename(),"counter-days-live.csv");
  await checkText("比較結果のCSV");
  mockAnswer=JSON.stringify({op:"recordDetail",side:"in",time:"latest"});
  await send("最後に入ってきた人の記録を詳しく知りたい");
  await managed.getByText("詳細を取得").click();
  await checkText("手動追加");
  phase(currentStep);

  currentStep="direct member changes and explicit force deletion, emulator only";
  await page.getByLabel("管理者専用操作",{exact:true}).selectOption("forcePurge");
  await managed.getByText(/全日程と記録を強制削除/).waitFor();
  assert.equal(await managed.locator(".lx-apply").isDisabled(),true);
  await managed.getByText("キャンセル").click();
  await checkText("キャンセルしました");
  const member=doc(db,"counterManagers","member");
  await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),"counterManagers","member"),{name:"本部タブレット",role:"subAdmin",enabled:true}));
  for(const [op,question,label,expected] of [
    ["promoteMember","私も管理者のままで部員を管理者に昇格して","管理者に昇格","admin"],
    ["demoteMember","「本部タブレット」を副管理者に戻して","副管理者に変更","subAdmin"],
    ["removeMember","部員の強制削除をお願い","登録を強制削除",undefined],
  ]){
    mockAnswer=JSON.stringify({op});
    await send(question);
    if(!question.includes("本部タブレット"))await managed.getByLabel("対象").selectOption({index:1});
    await managed.getByText(/本部タブレット/).first().waitFor();
    const button=managed.getByRole("button",{name:label,exact:true});
    await button.waitFor();
    assert.equal(await button.count(),1);
    page.once("dialog",dialog=>dialog.accept());
    await button.click();
    await checkText("管理端末の操作が完了");
    assert.equal((await getDocFromServer(member)).get("role"),expected);
  }
  mockAnswer=JSON.stringify({op:"chatModel",model:"pro"});
  await send("ルクノラをProに切り替えて");
  await managed.getByText("実行する").click();
  await checkText("Proに変更しました");
  assert.equal(await page.getByLabel("AIモデルを選択").inputValue(),"apeir");
  mockAnswer=JSON.stringify({op:"forcePurge"});
  await send("今のイベントを強制削除して");
  page.once("dialog",dialog=>dialog.accept("別のイベント"));
  await managed.getByText("対象を確認して続ける").click();
  await checkText("開始していません");
  assert.equal((await getDocFromServer(ref)).get("name"),"試験文化祭");
  await send("今のイベントを強制削除して");
  page.once("dialog",async dialog=>{
    page.once("dialog",confirmation=>confirmation.accept());
    await dialog.accept("試験文化祭");
  });
  await managed.getByText("対象を確認して続ける").click();
  for(let i=0;i<60&&(await getDocFromServer(ref)).exists();i++)await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal((await getDocFromServer(ref)).exists(),false);
  assert.equal((await rows()).length,0);
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  phase(currentStep);
}catch(error){
  console.error("Failed:",currentStep,error.message,errors,cloud.map(r=>r?.question),external);
  console.error((await page.locator("body").innerText()).slice(-1400));
  await image("error");
  throw error;
}finally{
  await browser.close();
  await env.cleanup();
  server.close();
}
