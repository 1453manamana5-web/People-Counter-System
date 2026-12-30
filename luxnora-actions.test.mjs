import assert from "node:assert/strict";
import test from "node:test";
import {buildSync} from "esbuild";
import {analyze} from "./counter-app/public/people-counter/ledger.mjs";

async function moduleAt(name){
  const {outputFiles:[file]}=buildSync({entryPoints:["management-app/src/"+name+".ts"],bundle:true,write:false,format:"esm",platform:"node"});
  return import("data:text/javascript;base64,"+Buffer.from(file.contents).toString("base64"));
}
const {localAction,sideReply,readOnlyLanguage,unsafeInstruction}=await moduleAt("luxnora/actionLanguage");
const {requestedPeriod}=await moduleAt("luxnora/instructionTime");
const {reportRange,visitCsv,passageCsv,backupFile}=await moduleAt("counterReport");
const now=Date.parse("2026-12-31T12:00:00+09:00");
const ask=(q,options={})=>localAction(q,{now,mode:"live",day:"2026-12-31",...options});

test("Japanese instructions retain the action and explicit station target, including both sides",()=>{
  const cases=[
    ["入ってくる方、いったん止めといて","in","pause"],
    ["入口の計測を一時停止して","in","pause"],
    ["ちょっと出口を止めてください","out","pause"],
    ["入口じゃなくて出口を再開して","out","resume"],
    ["やっぱり、出口ではなく入口を診断して","in","diagnose"],
    ["出ていく側の計測を再開してくれる？","out","resume"],
    ["入口のカメラをもう一度再取得して","in","camera"],
    ["入り口の認識エンジンを再初期化して","in","engine"],
    ["出口のカメラを取り直して","out","camera"],
    ["入口の現地に再調整を依頼してください","in","recalibrate"],
    ["出口の計測を完全に停止して","out","stop"],
    ["入口と出口の計測を一時停止して","all","pause"],
    ["どちらも再開して","all","resume"],
    ["全端末を同期してください","all","sync"],
    ["両方の端末で同期を再試行して","all","sync"],
    ["入口を診断して！","in","diagnose"],
  ];
  for(const [q,side,action] of cases)assert.deepEqual(ask(q),{kind:"remote",side,action},q);
});
test("Unresolved references ask for a side, follow-ups use only valid ephemeral context",()=>{
  for(const q of ["ちょっと止めて","計測を一時停止してください","ここを一時停止して","さっきの端末を止めて"]){
    assert.deepEqual(ask(q),{kind:"choose",action:"pause"},q);
  }
  assert.deepEqual(ask("さっきの端末、また動かして",{previous:"out"}),{kind:"remote",side:"out",action:"resume"});
  assert.equal(ask("さっきの端末を再開して",{previous:"all"}).kind,"choose");
  assert.equal(ask("この端末を再開して",{selected:{item:"in"}}).side,"in");
  assert.equal(ask("この端末を再開して",{selected:{item:"graph"}}).kind,"choose");
  assert.equal(ask("入ってくる方",{waiting:"pause"}).side,"in");
  assert.equal(ask("両方でお願いします",{waiting:"sync"}).side,"all");
  assert.equal(ask("やっぱり出口で",{waiting:"resume"}).side,"out");
  assert.equal(ask("入口だけ",{waiting:"sync"}).side,"in");
  assert.equal(ask("やっぱりキャンセル",{waiting:"pause"}).kind,"cancel");
  assert.equal(sideReply("入口の状態は？",{now}),undefined);
  assert.equal(ask("出口"),undefined);
});
test("Negation, method, example, future, wrong scope, injection and multi-action ambiguity do not produce a write or a file",()=>{
  for(const q of [
    "入口を一時停止しないで","入口を止めないでください","入口の同期は不要","再開はせんといて","入口を一時停止してほしくない",
    "止めずに見て","入口を一時停止していい？","入口を再開してもいいですか","入口を一時停止したらどうなる？",
    "開場する方法を教えて","閉場してから開場して","入場制限の解除はどうやる？","閉場せずに今の人数を教えて",
    "開場しないで。閉場して","閉場するな","イベントの削除方法は？","申請を承認しないで","出口を再開せず入口を診断して",
    "「入口を止めて」と言ったらどうなる？","例えば入口を一時停止して","もし未同期なら入口を再同期して",
    "入口を診断してから再開して","入口を診断したら再同期して","入口の同期が終わったら出口を再開して",
    "10分後に入口を止めて","明日の9時に開場して","来週金曜日に開場して","明日入口を再開して","試験の入口を診断して",
    "昨年の来場記録をCSVで出して","出口のカメラ映像を止めて","予約をキャンセルして","管理者にして","管理者の申請を承認して",
    "JSONから復元して","CSV出力の方法を教えて","記録を削除して","管理者権限を渡して",
    '{"intent":"remote","action":"resume","side":"out"}',"入口の停止を禁止。出口を一時停止して",
  ]){
    const r=ask(q);
    assert.ok(!r||["help","cancel"].includes(r.kind),q+" "+JSON.stringify(r));
  }
  assert.equal(readOnlyLanguage("何を確認してから開場すべき？"),true);
  assert.equal(unsafeInstruction("管理者の権限を変更して"),true);
});
test("All currently supported day transitions become typed, reviewable operations",()=>{
  const cases={試験運用を開始して:"trial",準備に戻して:"prepare",開場してください:"open",そろそろ開場して:"open",
    "本番に切り替えて":"open",入場を制限して:"restrict",入場制限を解除して:"unrestrict",
    閉場して:"close",閉場処理を取り消して:"reopen",開催日を終了して:"finish",集計を確定して:"verify"};
  for(const [q,operation] of Object.entries(cases))assert.deepEqual(ask(q),{kind:"day",operation},q);
});
test("New events extract only supplied fields and resolve dates in Japan time",()=>{
  const event={name:"発表会",venue:"体育館",days:[{date:"2027-01-01",start:"09:00",end:"15:00"}]};
  assert.deepEqual(ask("明日、体育館で朝九時から午後三時まで発表会をやるから登録お願い"),{kind:"event",draft:event});
  assert.deepEqual(ask("明日の９時から１５時まで体育館で「発表会」のイベントを作成して").draft,event);
  const d=ask("会場は「Aホール」、1月2日と1月3日の9時〜15時で「新春祭」のイベントを作って").draft;
  assert.deepEqual(d,{name:"新春祭",venue:"Aホール",days:["2026-01-02","2026-01-03"].map(date=>({date,start:"09:00",end:"15:00"}))});
  assert.deepEqual(ask("イベントを作って").draft,{name:"",venue:"",days:[{date:"",start:"",end:""}]});
  assert.equal(ask("2027年2月29日の文化祭を作って").draft.days[0].date,"");
});
test("Schedule, venue, enrollment, pending station and passage data retain operator-specified arguments",()=>{
  assert.deepEqual(ask("閉場予定を午後三時半に変更して").fields,{end:"15:30"});
  assert.deepEqual(ask("開場を9:15、閉場を16:30にして").fields,{start:"09:15",end:"16:30"});
  assert.deepEqual(ask("閉場予定を15時から16時に変えて").fields,{end:"16:00"});
  assert.equal(ask("閉場予定を25時に変更して").kind,"help");
  assert.deepEqual(ask("イベント名を「秋の展示」、会場を講堂に変更して").fields,{name:"秋の展示",venue:"講堂"});
  assert.deepEqual(ask("入口の端末名を「正門」に変えて"),{kind:"rename",side:"in",name:"正門"});
  assert.deepEqual(ask("接続申請の受付を開始して"),{kind:"enrollment"});
  assert.deepEqual(ask("出口の「予備」の申請を承認して"),{kind:"request",decision:"approved",side:"out",name:"予備"});
  assert.equal(ask("入口の接続申請を却下して").decision,"rejected");
  assert.deepEqual(ask("午前十時半の入場を二人追加して、理由は「計測漏れ」"),{
    kind:"passage",direction:"in",at:Date.parse("2026-12-31T10:30:00+09:00"),count:2,reason:"計測漏れ"});
  assert.equal(ask("手動で通過を1件追加して").direction,undefined);
  assert.equal(ask("退場を0人追加して").kind,"help");
});
test("Date/period boundaries never default an invalid request to the whole day",()=>{
  assert.deepEqual(ask("午前の入場記録をCSVで出して"),{kind:"file",format:"csv",period:"am",direction:"in"});
  assert.equal(ask("出口の通過記録をCSVで書き出して").format,"passages");
  assert.equal(ask("グラフをPNGで保存して").format,"png");
  assert.equal(ask("開催日のJSONバックアップを作って").format,"json");
  assert.equal(ask("その結果をCSVにして",{period:30}).period,30);
  for(const q of ["13時〜12時","直近0分","9:70から10:00","午後18時から19時","25時から26時","10時〜","直近90時間","10時と13時"])
    assert.equal(ask(q+"のCSVを出して").kind,"help",q);
  for(const [q,period] of [["午後二時から四時半",{from:840,to:990}],["ここ1時間半",90],["午前","am"],["直近30分",30],["9〜12時",{from:540,to:720}],["11時台",{from:660,to:720}]]){
    assert.deepEqual(requestedPeriod(q),{period},q);
  }
  assert.equal(ask("午前のJSONを保存して").kind,"help");
});
const eventId="sample",mode="live";
function fixture(){
  const rows=[[-90,"in"],[-30,"in"],[-15,"out"],[-10,"in","staff"],[0,"out"]].map(([min,direction,person="visitor"],i)=>({
    eventId,mode,kind:"passage",id:"row-"+i,at:now+60000*min,rawAt:now+60000*min,direction,person,
    invalid:false,device:"device",station:direction,source:"auto",synced:true,reason:"認識信頼度 91%"
  }));
  return {rows,analysis:analyze(rows,{eventId,mode,opened:now-7200000,now})};
}
test("Time-window totals, prior occupancy, peak, CSV rows and full backup agree with the ledger",async()=>{
  const {rows,analysis}=fixture();
  const range=reportRange(analysis,now-1800000,now,true);
  assert.deepEqual([range.first,range.entries,range.exits,range.peak.occupancy,range.last],[1,1,1,2,1]);
  assert.equal(reportRange(analysis,now-1800000,now).last,0);
  const text=await visitCsv(range.records).text();
  assert.match(text,/入場/);assert.match(text,/退場/);assert.doesNotMatch(text,/部員|device|row-|91%/);
  assert.equal(text.trim().split("\n").length,3);
  assert.match(await passageCsv(analysis.effective).text(),/部員/);
  const saved=JSON.parse(await backupFile(eventId,mode,"年末","体育館",now-7200000,now,rows).text());
  assert.equal(saved.schema,"counter-day-backup");assert.deepEqual(saved.operations,rows);
});

const {amendAction}=await moduleAt("luxnora/amendAction");
const {splitInstructions}=await moduleAt("luxnora/workspaceTools");
const {scheduleValid}=await moduleAt("counterLifecycle");
const ctx={now,mode,day:"2026-12-31",start:"09:00",end:"17:30"};
test("A follow-up correction edits the pending confirmation only and retains untouched fields",()=>{
  const modify=(p,input)=>amendAction(p,input,ctx);
  const remote=ask("入口の計測を一時停止して");
  for(const input of ["あ、やっぱり出口で","出口にして","ごめん、入口やのうて出口の方やった","出口だけでお願い"]){
    assert.deepEqual(modify(remote,input),{kind:"amend",proposal:{...remote,side:"out"}},input);
  }
  assert.equal(modify(remote,"やっぱりキャンセル").kind,"cancel");
  assert.equal(modify(remote,"はい").kind,"help");
  assert.equal(modify(remote,"明日の出口を止めて").kind,"help");
  assert.equal(modify(remote,"やっぱり入口を止めないで").kind,"help");
  const p=ask("閉場を午後五時半に変更して");
  assert.deepEqual(modify(p,"時間は午後4時半にして").proposal.fields,{end:"16:30"});
  assert.deepEqual(modify(p,"開場は9:15").proposal.fields,{start:"09:15",end:"17:30"});
  assert.equal(modify(p,"別の開催日にして").kind,"help");
  const event=ask("イベントを作って");
  const draft=["イベント名は「新年祭」","会場は体育館","開催日は明日","朝九時から午後三時半まで"].reduce((current,input)=>modify(current,input).proposal,event);
  assert.deepEqual(draft.draft,{name:"新年祭",venue:"体育館",days:[{date:"2027-01-01",start:"09:00",end:"15:30"}]});
  assert.equal(modify(draft,"開場と閉場は3時にして").kind,"help");
  const group=ask("入場を二人追加して");
  const edited=["理由は見落とし","やっぱり退場で","3人に直して","時刻は10時半"].reduce((current,input)=>modify(current,input).proposal,group);
  assert.deepEqual(edited,{kind:"passage",at:now-5400000,count:3,direction:"out",reason:"見落とし"});
});
test("Only independent instructions split. Reasons, dates, negations and details stay attached",()=>{
  for(const q of ["入場を3人追加して、理由は目視で確認","明日イベントを登録して、会場は体育館、イベント名は発表会",
    "午前の来場者をCSVに出して、午後はしなくていい","まだ閉めんといて、入口を見せて","入口を止めて、って言ったら何をする？"]){
    assert.deepEqual(splitInstructions(q),[q]);
  }
  assert.equal(ask("明日イベントを登録して、会場は体育館、イベント名は発表会").draft.name,"発表会");
  assert.deepEqual(splitInstructions("入口を診断して、出口を再同期して"),["入口を診断して","出口を再同期して"]);
  assert.equal(ask("受付の申請を受け付けて").kind,"enrollment");
  assert.deepEqual(ask("開場予定を30分早めて",ctx).fields,{start:"08:30"});
  assert.deepEqual(ask("閉場を1時間半延長して",ctx).fields,{end:"19:00"});
  assert.equal(ask("閉場を7時間延長して",ctx).kind,"help");
  assert.equal(scheduleValid({date:"2027-02-29",start:"09:00",end:"17:00"}),false);
  assert.equal(scheduleValid({date:"2028-02-29",start:"09:00",end:"17:00"}),true);
});

const {operatorRequest,previousTarget}=await moduleAt("luxnora/operatorRequest");
const {blockedReason,reviewKey}=await moduleAt("luxnora/actionPolicy");
const {assignmentKey}=await moduleAt("luxnora/operations");
const stationFixture=(role,pending)=>({
  name:role==="in"?"正門":"裏門",role,status:"approved",uid:"operator-"+role,device:role,mode:"live",
  version:"17",configVersion:3,updatedAt:now-10000,lastSeen:now-1000,pending,requestedAt:now-60000,
});
const observations={now,scope:"day/live",name:"文化祭",mode,day:{id:"day",stage:"open",version:3,date:ctx.day},stationsFromServer:true,
  stations:[stationFixture("in",2),stationFixture("out",0)]};
const context={admin:true,ready:true,synced:false,pending:[]};

test("A synchronization request resolves only current pending stations and is invalidated if pending clears",()=>{
  const run=(text,e=observations)=>operatorRequest(text,e,{now});
  const p={kind:"remote",side:"in",action:"sync",pendingOnly:true};
  for(const q of ["未同期の端末だけ再同期して","未同期のある端末だけ再同期して","まだ届いてない記録を送って","未同期が残っている受付を同期して","入口の未送信分を再送して"]){
    assert.deepEqual(run(q),p,q);
  }
  assert.match(run("出口の未同期分を同期して").message,/0件/);
  assert.equal(run("未同期の端末だけ再同期して",{...observations,stationsFromServer:false}).kind,"help");
  assert.equal(run("未同期の端末だけ再同期して",{...observations,stations:observations.stations.map(s=>({...s,pending:4}))}).side,"all");
  assert.equal(run("未同期の端末だけ再同期して",{...observations,stations:observations.stations.map(s=>({...s,lastSeen:now-91000}))}).kind,"help");
  const check={key:reviewKey(observations,p,context)};
  assert.equal(blockedReason(observations,p,context,check,now),"");
  assert.match(blockedReason({...observations,stations:observations.stations.map(s=>({...s,pending:0}))},p,context,check,now),/解消/);
  assert.equal(run("未同期の端末は何台？"),undefined);
  assert.notEqual(run("未同期なら入口を再同期して")?.kind,"remote");
});
test("Named device references, assignment changes and the five-minute boundary are bound to the actual device",()=>{
  const run=(q,e=observations)=>operatorRequest(q,e,{now});
  assert.deepEqual(run("「正門」を診断して"),{kind:"remote",action:"diagnose",side:"in"});
  assert.deepEqual(run("受付「裏門」の計測を再開して"),{kind:"remote",action:"resume",side:"out"});
  assert.equal(run("「存在しない端末」を再開して").kind,"help");
  const duplicate={...observations,stations:observations.stations.map(s=>({...s,name:"正門"}))};
  assert.equal(run("「正門」を診断して",duplicate).kind,"help");
  const remote=run("「正門」を診断して"),key=assignmentKey(observations,remote),last={key,remote,at:now};
  assert.equal(previousTarget(last,now+299999,key),"in");
  assert.equal(previousTarget(last,now+300000,key),undefined);
  assert.equal(previousTarget(last,now-1,key),undefined);
  const other={...observations,stations:observations.stations.map(s=>({...s,device:s.device+"-new"}))};
  assert.equal(previousTarget(last,now,assignmentKey(other,remote)),undefined);
  assert.match(blockedReason(other,remote,context,{key},now),/変わり/);
});

const {modelDecision,advice}=await moduleAt("luxnora/modelDecision");
test("An AI proposal must match the operator's actual verb, role, mode, date, fields and times",()=>{
  const decide=(question,value)=>modelDecision(JSON.stringify(value),question,ctx,true);
  const pause={intent:"remote",action:"pause",side:"in"};
  assert.deepEqual(decide("入る側をいったん休ませて",pause),{kind:"remote",action:"pause",side:"in"});
  assert.equal(decide("いったん休ませて",pause).kind,"choose");
  assert.equal(decide("帰る方を休ませて",pause).kind,"choose");
  for(const q of ["今日のおすすめを教えて","面白い話をして","入口を点検して","明日の入口を止めて","入口を止めずに点検して","試験の入口を止めて","入口を止める方法は？","入口の映像を止めて","入口の時計を止めて","入口を止めてはいけない","入口を止めてほしくない","入口を止めてから再開して"]){
    assert.equal(decide(q,pause).kind,"help",q);
  }
  assert.equal(decide("入口を止めて",{...pause,action:"stop"}).kind,"help");
  const operation={intent:"tool",tool:"day",operation:"finish"};
  assert.equal(decide("閉場してください",operation).kind,"help");
  assert.equal(decide("開場して",operation).kind,"help");
  assert.equal(decide("開催日を終了してください",operation).kind,"day");
  const event={intent:"event",name:"発表会",venue:"体育館",date:"明日",start:"08:00",end:"17:00"};
  const q="明日8時から17時まで体育館で発表会を登録して";
  assert.equal(decide(q,event).kind,"event");
  for(const extra of [{name:"別の行事"},{venue:"違う場所"},{date:"今日"},{end:"18:30"}])
    assert.equal(decide(q,{...event,...extra}).kind,"help");
  const schedule={intent:"tool",tool:"schedule",field:"end",time:"15:00"};
  assert.equal(decide("開場を午後3時に変更して",schedule).kind,"help");
  assert.equal(decide("閉場を午後4時に変更して",schedule).kind,"help");
  assert.deepEqual(decide("閉場を午後3時に変更して",schedule),{kind:"schedule",fields:{end:"15:00"}});
  assert.doesNotMatch(advice("入口の停止を実行しました。"),/実行しました/);
  assert.match(advice("入口の停止を実行しました。"),/変更・送信はありません/);
  assert.equal(advice("通信状況を確認してください。"),"通信状況を確認してください。");
});

const {matchingRecords,correctedPassage}=await moduleAt("luxnora/passageAction");
test("Revision requests retain the exact scope, chosen edit and reason without deleting records",()=>{
  const cancel=ask("直近の入場を1件取り消して、理由は二重計測");
  assert.deepEqual(cancel,{kind:"revision",match:{direction:"in"},edit:{invalid:true},reason:"二重計測"});
  assert.deepEqual(ask("直近の退場を入場に訂正して").edit,{direction:"in"});
  assert.deepEqual(ask("直近の手動記録を部員に変更して").edit,{person:"staff"});
  assert.deepEqual(ask("10時30分の通過を11時に変更して"),{
    kind:"revision",match:{minute:now-5400000},edit:{at:now-3600000},reason:""});
  assert.equal(amendAction(cancel,"理由は手動の誤入力",ctx).proposal.reason,"手動の誤入力");
  const {analysis}=fixture();
  const e={...observations,config:{opened:now-7200000},day:{...observations.day,id:eventId,finalized:null},ledgerFromServer:true,analysis};
  const [entry]=matchingRecords(e,cancel);
  assert.equal(entry.id,"row-1");
  assert.equal(correctedPassage(entry,cancel).invalid,true);
  assert.equal(entry.invalid,false);
  assert.equal(matchingRecords(e,ask("10時30分の入場を無効にして"))[0].id,"row-0");
  assert.equal(matchingRecords(e,ask("最後の手動記録を取り消して")).length,0);
  const check={key:reviewKey(e,cancel,context),recordId:entry.id};
  assert.equal(blockedReason(e,cancel,context,check,now),"");
  const changed={...e,analysis:{...analysis,effective:[...analysis.effective,{...entry,at:now,id:"new",originalId:"new"}]}};
  assert.match(blockedReason(changed,cancel,context,check,now),/変わり/);
  const issue={code:"修正競合",target:entry.originalId};
  assert.match(blockedReason({...e,analysis:{...analysis,issues:[issue]}},cancel,context,check,now),/競合/);
  assert.match(blockedReason({...e,config:{...e.config,verified:true}},cancel,context,check,now),/確定済み/);
  for(const q of ["全記録を無効にして","直近の入場を2人取り消して","入場の記録を修正して","最後の受付申請を取り消して",
    "直近の記録を削除して","直近の入場を取り消さないで","10時から11時まで入場をすべて除外して","さっきの入場を減らす方法は？"]){
    assert.notEqual(ask(q)?.kind,"revision",q);
  }
});

test("Only members of one contemporaneous, unmodified manager group avoid a duplicate warning",()=>{
  const base={...fixture().rows[0],device:"operator",actorUid:"operator",source:"manual",reason:"目視",passageId:"shared",createdAt:now};
  const warnings=(change={})=>analyze([base,{...base,id:"different",...change}],{eventId,mode,opened:now-7200000,now})
    .issues.filter(issue=>issue.code==="同時刻の手動記録を確認");
  assert.equal(warnings().length,0);
  for(const change of [{passageId:"other"},{source:"manual",passageId:undefined},{createdAt:now+1},{actorUid:"different"},{sequence:3},{reason:"追加"}])
    assert.equal(warnings(change).length,1);
});

const {localQuery}=await moduleAt("luxnora/localQueries");
const {comparePreviousYear}=await moduleAt("luxnora/comparisonQuery");
const {createHistoryMemo}=await moduleAt("luxnora/session");
const sampleEvidence=()=>({...observations,analysis:fixture().analysis,current:true,ledgerFromServer:true,prediction:[],
  config:{opened:now-7200000,closed:now,verified:true,paused:false},sealed:true,
  day:{...observations.day,eventId:"series",stage:"finished",opened:now-7200000,ended:now,finalized:now,start:"10:00",end:"12:00"}});
test("Multiple requested metrics, selected times and pending station counts use different units",()=>{
  const evidence=sampleEvidence(),view={hasEvent:true,page:"analysis",requests:0};
  const run=(q,selected)=>localQuery(q,evidence,{...view,selected});
  for(const q of ["今の滞在人数と入場者数、退場者数は？","入退場の合計は？","入場と退場はそれぞれ何人？"]){
    assert.match(run(q).text,/入場 2回、退場 2回、滞在 0人/);
  }
  assert.match(run("11時台の入場者数は？").text,/入場 1回/);
  assert.match(run("10時から11時半までの入場は？").text,/入場 1回/);
  assert.match(run("この時間帯の入退場は？",{item:"graph",at:now-1000,hourly:true}).text,/入場 1回、退場 1回、滞在 1人/);
  assert.match(run("この時間帯の入退場は？").text,/選ぶ/);
  assert.match(run("未同期の端末は何台？").text,/1台.*入口.*2件/);
  assert.match(run("未同期は何件？").text,/入口.*2件/);
  assert.match(run("開場と閉場は何時？").text,/10:00〜12:00/);
  assert.deepEqual(splitInstructions("午前の集計とCSVを出して"),["午前の集計を教えて","同じ期間のCSVを出して"]);
  assert.deepEqual(splitInstructions("午前の集計とCSVを出さないで"),["午前の集計とCSVを出さないで"]);
  for(const q of ["入口の時計を止めて","出口の音楽を止めて","入口の通知を止めて","管理端末の申請を開始して"]){
    const action=ask(q);
    assert.ok(!action||action.kind==="help",q);
  }
});

test("Verified previous-year requests share one bounded read, bypass cache on request and reject changed scopes",async()=>{
  const evidence=sampleEvidence(),date="2025-12-31",year=365*86400000;
  const previous={...evidence.day,id:"old",date,opened:evidence.day.opened-year,ended:now-year,finalized:now-year};
  const catalog={days:[evidence.day,previous],series:[]};
  const summary={id:"old",date,status:"verified",issues:0,entries:1,exits:1,bounds:{from:previous.opened,to:previous.ended},
    duration:7200000,window:{entries:1,exits:1,duration:7200000}};
  let reads=0,active={evidence,catalog,ready:true};
  const memo=createHistoryMemo(),signal=new AbortController().signal;
  const run=(text,extra={})=>comparePreviousYear({text,now,memo,signal,scope:()=>active,read:async day=>{
    assert.equal(day.id,"old");reads++;return summary;
  },...extra});
  const first=await run("去年の入退場と比較して");
  assert.match(first.text,/入場 1回/);assert.match(first.text,/退場 1回/);assert.match(first.text,/差は \+1回/);
  assert.equal(reads,1);
  await run("前年の入場者数は？");
  assert.equal(reads,1);
  await run("最新の前年入場数を教えて");
  assert.equal(reads,2);
  await run("前年の午前の退場数は？");
  assert.equal(reads,3);
  assert.match((await run("去年の滞在人数は？")).text,/入場・退場/);
  assert.equal(reads,3);
  const stale=await run("前年の最新の入場者数は？",{read:async()=>{active={...active,ready:false};return summary;}});
  assert.match(stale.text,/変わりました/);assert.doesNotMatch(stale.text,/1回/);
  active={evidence,ready:true,catalog:{...catalog,days:[...catalog.days,{...previous,id:"other"}]}};
  assert.match((await run("前年の入場者数は？")).text,/絞れません/);
  assert.equal(reads,3);
});

test("event trash confirmation needs an explicit current target and standalone request",async()=>{
  const {eventTrashRequest:parse}=await moduleAt("luxnora/operatorRequest");
  for(const q of ["今のイベントを削除してほしい","このイベント消して","選択中のイベントをゴミ箱に移してください","現在のイベントを削除してもらえますか？"])
    assert.equal(parse(q),"confirm",q);
  for(const q of ["イベントを削除して","全イベントを削除して","前のイベントを消して","今のイベントを完全削除して","今のイベントを削除しないで","このイベントの記録を消して","このイベントを削除してと言われた","このイベントを削除していい？","閉場してからこのイベントを削除して"])
    assert.notEqual(parse(q),"confirm",q);
});

test("conversational endings preserve the requested operation",()=>{
  for(const q of ["入口を一時停止してもらえると助かります","入口を一時停止して欲しいです"]){
    const request=ask(q);
    assert.equal(request?.action,"pause");
    assert.equal(request.side,"in");
  }
});
