import test from "node:test";
import {input,result} from "./luxnora-worker/worker.mjs";
import assert from "node:assert/strict";
import {buildSync} from "esbuild";
async function mod(name){
  const r=buildSync({entryPoints:["management-app/src/luxnora/"+name+".ts"],bundle:true,write:false,format:"esm",platform:"node"});
  return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));
}
const {requestFor,assignmentKey,recipients,detect,findingText}=await mod("operations");
const {describeScreen}=await mod("screen");
const now=Date.parse("2026-12-31T12:00:00Z");
const station={uid:"secret-id",name:"secret-name",device:"secret-device",role:"in",mode:"live",lastSeen:now,updatedAt:1,camera:true,ai:true,alert:"none",status:"approved",pending:0};
const rows=Array.from({length:10},(_,i)=>({device:station.device,direction:"in",at:now-i*5000,source:"auto",person:"visitor",reason:"認識信頼度 "+(i<5?"75":"90")+"%"}));
const e={now,scope:"secret",mode:"live",stations:[station,{...station,role:"out",uid:"other"}],config:{opened:now-3600000},stationsFromServer:true,ledgerFromServer:true,analysis:{effective:rows,entries:10,exits:0,occupancy:10,issues:[],hours:[],timeline:[{at:now,occupancy:10}]}};
test("Japanese event draft crosses JST year and midnight, unknown venue stays blank",()=>{
  assert.deepEqual(requestFor("明日の９時から１５時まで文化祭のイベントを作って",now).draft,
    {name:"文化祭",venue:"",days:[{date:"2027-01-01",start:"09:00",end:"15:00"}]});
  const d=requestFor("今日の午前9時半から午後3時まで体育館で「発表会」のイベントを作成して",now+3*3600000).draft;
  assert.deepEqual(d,{name:"発表会",venue:"体育館",days:[{date:"2027-01-01",start:"09:30",end:"15:00"}]});
});
test("Only explicit instructions match. No implicit endpoint or permission changes",()=>{
  for(const q of ["入口を一時停止しないで","入口を一時停止してもいい？","管理者にして","イベントを削除して","入口を開けて","入口を再開してから出口を停止して"])assert.equal(requestFor(q,now),undefined);
  assert.equal(requestFor("この端末を再開して",now).kind,"help");
  assert.equal(requestFor("この端末を再開して",now,{item:"out"}).side,"out");
  assert.deepEqual(requestFor("設定画面を開いて",now),{kind:"visit",target:"settings"});
  assert.equal(requestFor("異常は？",now).kind,"health");
  assert.equal(requestFor("全端末を同期して",now).action,"sync");
});
test("Scope, config and station reassignment invalidate old confirmation",()=>{
  const cmd=requestFor("入口の計測を一時停止して",now);
  assert.deepEqual(cmd,{kind:"remote",side:"in",action:"pause"});
  assert.deepEqual(recipients([...e.stations,{...station,status:"revoked"},{...station,mode:"test"}],"live",cmd),[station]);
  for(const patch of [{scope:"new"},{mode:"test"},{day:{version:2}},{stations:[{...station,updatedAt:2}]}])
    assert.notEqual(assignmentKey(e,cmd),assignmentKey({...e,...patch},cmd));
});
test("Confidence decline requires ten recent valid automatic observations from the same device and direction",()=>{
  assert.equal(detect(e).length,1);
  assert.match(findingText(detect(e)[0]),/90.0% → 最新5件平均 75.0%/);
  for(const p of [{invalid:true},{source:"manual"},{at:now-901000},{reason:"任意"},{device:"unrelated"},{reason:"認識信頼度 91%"}])
    assert.equal(detect({...e,analysis:{...e.analysis,effective:[{...rows[0],...p},...rows.slice(1)]}}).length,0);
  for(const p of [{ledgerFromServer:false},{config:{...e.config,paused:true}},{config:{...e.config,closed:now}}])
    assert.equal(detect({...e,...p}).length,0);
});
test("No stale or cached camera diagnosis, no missing side alarm when paused",()=>{
  const stale={...e,stations:[{...station,lastSeen:now-181000,alert:"camera"}]};
  assert.deepEqual(detect(stale).map(f=>f.title),["対応する端末なし","通信未確認"]);
  assert.deepEqual(detect({...stale,stationsFromServer:false}).map(f=>f.title),["端末情報が未確認"]);
  assert.deepEqual(detect({...e,stations:[],config:{...e.config,paused:true}}),[]);
  assert.ok(detect({...e,stations:[{...station,alert:"camera",pending:2}]}).some(f=>f.title==="未同期 2件"));
});
test("Screen breakdown counts visitors in the selected interval only; no station metadata is sent",()=>{
  const view={page:"analysis",tab:0,hasEvent:true,selected:{item:"graph",at:now},findings:detect(e)};
  const text=describeScreen({...e,analysis:{...e.analysis,effective:[...rows,{...rows[0],person:"staff"},{...rows[0],invalid:true},{...rows[0],at:now-900000}]}},view).lines.join(" ");
  assert.match(text,/入場 10人・退場 0人/);assert.doesNotMatch(text,/secret/);
  assert.match(text,/認識信頼度が低下/);
  assert.doesNotMatch(describeScreen(e,{...view,selected:{item:"graph",at:now+1}}).lines.join(" "),/上記の差/);
  assert.match(describeScreen(e,{...view,selected:undefined}).lines.join(" "),/最大の純増/);
  const hours=[{at:now-3600000,entries:3,exits:4},{at:now,entries:6,exits:2}];
  assert.match(describeScreen({...e,analysis:{...e.analysis,hours}},{...view,selected:{...view.selected,hourly:true}}).lines.join(" "),/前の時台との差　入場 3回・退場 -2回/);
});

const {intentInput,parseIntent}=await mod("intent");
const classify=(intent,q="入ってくる側、ちょっと止めて",pick,prev)=>parseIntent(JSON.stringify(intent),q,now,pick,prev);
const pause={intent:"remote",action:"pause",side:"in"};

test("Free-form requests pass the deployed /ask contract, preserving Auto and the full utterance",()=>{
  for(const q of ["入ってくる側、ちょっと止めて","先週との比較を見たい","あ".repeat(500)]){
    const data=intentInput(q,"画面情報".repeat(1000),now);
    const task=input({...data,model:"auto",history:[]});
    assert.equal(task.model,q.includes("比較")?"apeir":"luxnora");
    assert.ok(task.messages.at(-1).content.endsWith(q));
    assert.match(data.screen,/2026-12-31/);
    assert.match(data.screen,/意図分類/);
  }
  assert.match(intentInput("入る側","共有なし",now,{kind:"choose",action:"sync"}).screen,/同期を再試行/);
});
test("Both Worker result envelopes produce only a review proposal. Ordinary advice stays text",()=>{
  const json=JSON.stringify(pause);
  for(const raw of [{response:json+"\n[[in]]"},{output:[{type:"message",content:[{type:"output_text",text:"```json\n"+json+"\n```"}]}]}]){
    const answer=result(raw).answer;
    assert.deepEqual(parseIntent(answer,"入ってくる側、ちょっと止めて",now),{kind:"remote",action:"pause",side:"in"});
  }
  assert.equal(parseIntent("入口を一時停止して","止め方は？",now),undefined);
  assert.equal(parseIntent("例 "+json,"例は？",now).kind,"help");
  assert.equal(classify({intent:"visit",target:"records"},"通った人の履歴に飛んで").target,"records");
  assert.equal(classify({intent:"health"},"おかしい所、一覧にして").kind,"health");
});
test("Unknown, stale, mismatched or implicit broad targets need clarification",()=>{
  const q="さっきの端末、また動かして";
  const prev={intent:"remote",action:"resume",side:"previous"};
  assert.deepEqual(classify(prev,q,undefined,"out"),{kind:"remote",action:"resume",side:"out"});
  for(const r of [classify(prev,q),classify(prev,q,undefined,"all"),classify(pause,q),
    classify(pause,"出口お願い"),classify({...pause,side:"unknown"}),classify({...pause,side:"all"}),
    classify({...pause,side:"selected"},"これ止めて")])assert.equal(r.kind,"choose");
  assert.equal(classify({...pause,side:"selected"},"これ止めて",{item:"in"}).side,"in");
  assert.equal(classify({...pause,side:"all"},"どっちも止めて").side,"all");
});
test("Free-form event draft resolves relative dates in JST and leaves missing fields empty",()=>{
  const draft={intent:"event",name:"発表会",venue:"体育館",date:"明日",start:"09:00",end:""};
  const q="明日の朝九時から体育館で発表会をやるから登録お願い";
  assert.deepEqual(classify(draft,q).draft,{name:"発表会",venue:"体育館",days:[{date:"2027-01-01",start:"09:00",end:""}]});
  for(const bad of [{venue:"x".repeat(101)},{date:"2027-02-29"},{start:"24:00"},{end:null},{name:"\n"}])
    assert.equal(classify({...draft,...bad},q).kind,"help");
});
test("Unsupported actions, arbitrary targets, malformed output, negation and hypothetical requests fail closed",()=>{
  for(const bad of [{...pause,action:"delete"},{...pause,side:"root"},{...pause,uid:"x"},
      {...pause,action:"toString"},{intent:"visit",target:"javascript:void(0)"},{intent:"admin"}])
    assert.equal(classify(bad).kind,"help");
  for(const q of ["入口は止めないで","入口を止めたらどうなる？","入口を止める方法は？","削除して","管理者にして","停止してから再開して"])
    assert.equal(classify(pause,q).kind,"help");
  assert.equal(parseIntent('{"intent":"remote"',"入口止めて",now).kind,"help");
});

const {newThread,appendTurn,restore,contextFor,historyKey,deleteThread}=await mod("chatHistory");
const chatMessage={label:"ホーム",model:"Luxnora",question:"今何人？",answer:"確認中です。"};
test("Dedicated chats keep turns isolated after starting a new conversation and reloading",()=>{
  const first=appendTurn(newThread(),chatMessage,now);
  const next=appendTurn({...first,active:newThread().active},{...chatMessage,question:"午前の集計は？"},now+1);
  const data=restore(JSON.stringify(next));
  assert.equal(data.threads.length,2);
  assert.equal(data.active,next.active);
  assert.deepEqual(contextFor(data.threads[0].turns).map(t=>t.question),["午前の集計は？"]);
  assert.deepEqual(contextFor(data.threads[1].turns).map(t=>t.question),["今何人？"]);
  const deleted=deleteThread(data,next.active);
  assert.notEqual(deleted.active,next.active);
  assert.deepEqual(deleted.threads.map(t=>t.id),[first.active]);
  assert.equal(new Set([historyKey("a","day/live"),historyKey("b","day/live"),historyKey("a","day/test"),historyKey("a","day2/live")]).size,4);
});
test("Workspace history is bounded, tolerates damaged storage and never revives executable actions",()=>{
  let data=newThread();
  for(let i=0;i<33;i++)data=appendTurn({...data,active:newThread().active},chatMessage,now+i);
  for(let i=0;i<55;i++)data=appendTurn(data,{...chatMessage,answer:String(i)},now+100+i);
  assert.equal(data.threads.length,30);
  assert.equal(data.threads[0].turns.length,50);
  const turns=[...data.threads[0].turns,{...chatMessage,local:true}];
  assert.deepEqual(contextFor(turns).map(t=>t.answer),["53","54"]);
  assert.deepEqual(restore("broken").threads,[]);
  assert.deepEqual(restore(JSON.stringify({threads:[null,{turns:[]}]})).threads,[]);
  const raw=appendTurn(newThread(),{...chatMessage,target:"bad",proposal:{action:"pause"},uid:"secret"},now);
  const saved=restore(JSON.stringify(raw)).threads[0].turns[0];
  assert.equal(saved.target,undefined);
  assert.equal(saved.uid,undefined);
  assert.equal(saved.proposal,undefined);
});

test("Legacy Luxnora chats show Core and Pro without renaming the app or editing content",()=>{
  const turns=["Luxnora","Apeir","Core","Pro"].map(model=>({...chatMessage,model,answer:"Luxnora と Apeir"}));
  turns.push({...chatMessage,local:true});
  const data=restore(JSON.stringify({active:"a",threads:[{id:"a",updated:now,turns}]}));
  const saved=data.threads[0].turns;
  assert.deepEqual(saved.map(t=>t.model),["Core","Pro","Core","Pro","Luxnora"]);
  assert.equal(saved[1].answer,turns[1].answer);
  assert.equal(saved[4].local,true);
});

const {groups,toolNames,explicitTool,reportFor,readTool,remoteShortcut}=await mod("workspaceTools");
test("Dedicated tools cover the menu once and never accept arbitrary selection targets or payloads",()=>{
  assert.deepEqual(groups.flatMap(g=>g.tools).sort(),Object.keys(toolNames).filter(k=>k!=="menu").sort());
  for(const tool of Object.keys(toolNames))assert.deepEqual(readTool({intent:"tool",tool}),{tool});
  for(const row of [{tool:"__proto__"},{tool:"toString"},{tool:"delete"},{tool:"members",uid:"any"},
    {tool:"day",operation:"unverify"},{tool:"day",operation:"constructor"},{tool:"day",operation:"open",confirmed:true},
    {tool:"schedule",field:"venue",time:"12:00"},{tool:"schedule",field:"end",time:"24:01"}]){
    assert.equal(readTool({intent:"tool",...row}),undefined);
  }
});
test("Management language opens the right local form with no implied approval",()=>{
  for(const [q,tool] of [["受付の承認待ちを見せて","requests"],["管理者権限を渡したい","members"],
    ["入口のカメラ映像を見せて","in"],["出口の判定ラインを確認したい","out"],
    ["ゴミ箱を開いて","trash"],["イベントを削除して","event"],["操作履歴を見せて","history"],
    ["データをCSVで出して","report"],["記録を修正したい","records"],["JSONから復元して","restore"],
    ["機能一覧","menu"],["通知を見せて","alerts"]])assert.equal(explicitTool(q)?.tool,tool,q);
  assert.deepEqual(explicitTool("開場して"),{tool:"day",operation:"open"});
  assert.deepEqual(explicitTool("閉場予定を午後３時半に変更して"),{tool:"schedule",schedule:{field:"end",time:"15:30"}});
  assert.equal(explicitTool("入場制限を解除して").operation,"unrestrict");
  assert.equal(explicitTool("集計を確定して").operation,"verify");
  for(const q of ["開場しないで","開場したらどうなる？","開場してほしくない","開場してから閉場して","開場する方法を教えて","明日の9時から15時まで文化祭を作って"])
    assert.equal(explicitTool(q),undefined,q);
  assert.equal(reportFor("直近30分のレポートを出して").period,30);
  assert.equal(reportFor("午前のCSVを出して").period,"am");
});
test("Extended operations are restricted to the dedicated chat and existing remote review",()=>{
  for(const action of ["stop","camera","engine","recalibrate"]){
    const raw=JSON.stringify({intent:"remote",action,side:"out"});
    assert.equal(parseIntent(raw,"出口お願い",now).kind,"help");
    assert.deepEqual(parseIntent(raw,"出口お願い",now,undefined,undefined,true),{kind:"remote",action,side:"out"});
  }
  assert.equal(remoteShortcut("入口のカメラを再取得して").action,"camera");
  assert.equal(remoteShortcut("出口の計測を完全に停止して").action,"stop");
  assert.equal(remoteShortcut("入口のカメラを再取得しないで"),undefined);
  const raw=JSON.stringify({intent:"tool",tool:"day",operation:"restrict"});
  assert.equal(parseIntent(raw,"制限お願い",now).kind,"help");
  assert.equal(parseIntent(raw,"制限お願い",now,undefined,undefined,true).request.operation,"restrict");
  assert.equal(parseIntent(raw,"制限しないで",now,undefined,undefined,true).kind,"help");
  const request=intentInput("入るのを制限したい","画面情報なし",now,undefined,true);
  assert.match(request.screen,/専用チャット/);
  assert.match(request.screen,/画面情報なし/);
  assert.ok(input({...request,model:"auto",history:[]}));
  assert.doesNotMatch(intentInput("管理","画面情報なし",now).screen,/専用チャット/);
});
test("Opening a tool from a saved chat cannot replay a previous operation or schedule",()=>{
  const raw=appendTurn(newThread(),{...chatMessage,tool:"day",local:true,operation:"open",schedule:{field:"end",time:"17:00"}},now);
  const row=restore(JSON.stringify(raw)).threads[0].turns[0];
  assert.equal(row.tool,"day");
  assert.equal(row.operation,undefined);
  assert.equal(row.schedule,undefined);
  assert.deepEqual(contextFor([row]),[]);
});

test("Interrupted chat restores the question without inventing a connection failure",()=>{
  const question="行列ができた場合の対策を考えて";
  const save=answer=>restore(JSON.stringify(appendTurn(newThread(),{
    question,answer,label:"未完了",model:"Luxnora",local:true
  },Date.now()))).threads[0].turns[0];
  const legacy=save("回答を保存する前に通信が中断されました。");
  assert.equal(legacy.question,question);
  assert.match(legacy.answer,/入力欄に戻して/);
  assert.doesNotMatch(legacy.answer,/通信が中断/);
  const limited=save("利用上限に達しました。");
  assert.equal(limited.answer,"利用上限に達しました。");
  assert.deepEqual(contextFor([legacy,limited]),[]);
});
