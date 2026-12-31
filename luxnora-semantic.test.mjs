import test from "node:test";
import assert from "node:assert/strict";
import {buildSync} from "esbuild";
import actions from "./shared/luxnoraActions.json" with {type:"json"};
import {input,result} from "./luxnora-worker/worker.mjs";

const {outputFiles:[file]}=buildSync({entryPoints:["management-app/src/luxnora/semanticAction.ts"],bundle:true,write:false,format:"esm",platform:"node"});
const {semanticAction}=await import("data:text/javascript;base64,"+Buffer.from(file.contents).toString("base64"));
const now=Date.parse("2026-12-30T12:00:00+09:00");
const e={name:"文化祭",mode:"live",day:{date:"2026-12-30"}};
const decide=(q,obj,c={})=>semanticAction(JSON.stringify(obj),q,e,{now,...c});

test("the deployed system contract and app share every command, with no caller-controlled declarations",()=>{
  const task=input({model:"auto",protocol:"actions-v2",question:"依頼",screen:"共有なし",history:[],actions:{unauthorized:[]},uid:"private"});
  assert.equal(task.messages[0].role,"system");
  assert.deepEqual(JSON.parse(task.messages.at(-1).content),{request:"依頼",screen:"共有なし"});
  assert.doesNotMatch(JSON.stringify(task),/unauthorized|private/);
  const viewTask=input({model:"auto",protocol:"actions-v2",question:"設定画面を開いて",screen:"共有なし",history:[]});
  assert.ok(!task.messages[0].content.includes("\nview("));
  for(const [op,[label,...keys]] of Object.entries(actions)){
    assert.ok((op==="view"?viewTask:task).messages[0].content.includes(op+"("+keys.join(",")+") "+label),op);
    const example={op};
    for(const key of keys){
      const field={person:"staff",invalid:false,zoom:"in",other:"冬祭",exportCsv:true,model:"auto",side:"in",name:"夏祭",venue:"体育館",days:[{date:"2026-12-30",start:"09:00",end:"15:00"}],
        date:"2026-12-30",start:"09:00",end:"15:00",count:2,time:"latest",newTime:"15:00",reason:"誤記",to:"out",
        movement:"y+",first:30,second:70,left:5,right:95,top:10,bottom:90,enabled:true,tool:"records",average:true,basis:"year"}[key];
      assert.notEqual(field,undefined,key);example[key]=field;
    }
    let q=op==="view"?"記録一覧を表示して":"今回これをお願い";
    if(example.name)q+=" 夏祭 冬祭";
    if(example.start||example.days)q+=" 体育館 9時 15時";
    if(example.date||example.days)q+=" 12月30日";
    if(example.time)q+=" 直近 誤記 2人 15時";
    if(example.first)q+=" 30 70 5 95 10 90";
    if(op==="purge"||op==="forcePurge")q+=" 完全削除";
    const parsed=decide(q,example);
    assert.ok(parsed&&parsed.kind!=="help",op+JSON.stringify(parsed));
    assert.equal(decide(q,{...example,uid:"forged"}).kind,"help",op);
  }
});

test("semantic proposals don't need a verb dictionary, and never authorize the operation",()=>{
  assert.deepEqual(decide("今出ていく人の方、しばらく数えなくていいよ",{op:"pause",side:"out"}),{kind:"remote",action:"pause",side:"out"});
  assert.deepEqual(decide("会場を第二体育館に差し替えといて",{op:"schedule",venue:"第二体育館"}),{kind:"schedule",fields:{venue:"第二体育館"}});
  assert.equal(decide("この催し、もう要らなくなったから片付けといて",{op:"trash"}).action.op,"trash");
  assert.equal(decide("お客さんをもう入れないようにしたい。カウントは続けてね",{op:"restrict"}).operation,"restrict");
  assert.equal(decide("今日の数字を表計算ソフトで開ける形でもらえる？",{op:"csv",side:"all"}).format,"csv");
  assert.equal(decide("今見てる方を調べて",{op:"diagnose",side:"selected"},{selected:{item:"in"}}).side,"in");
  assert.equal(decide("さっきと同じところ",{op:"resume",side:"previous"}).kind,"choose");
  assert.equal(decide("入口の計測",{op:"pause",side:"out"}).kind,"choose");
  assert.equal(decide("何か変なところがある",{op:"diagnose",side:"all"}).kind,"choose");
  const response=result({choices:[{message:{content:'{"op":"calm","enabled":true}'}}]});
  assert.deepEqual(semanticAction(response.answer,"画面が眩しいから落ち着かせて",e,{now}),{kind:"managed",action:{op:"calm",enabled:true}});
});

test("model output cannot smuggle authority, ungrounded values, or mis-scoped requests",()=>{
  for(const obj of [{op:"constructor"},{op:"__proto__"},{op:"exec"},{op:"approveManager",approved:true},{op:"approve",name:"知らない端末"},
      {op:"role",side:["in"]},{op:"trash",name:"別件"},{op:"purge"},{op:"schedule",start:"18:00"},{op:"preview",first:88},{op:"add",count:21},
      {op:"beta",enabled:"false"},{op:"create",days:[{id:"forged"}]},{op:"view",tool:"javascript:"}]){
    assert.equal(decide("この行事を片付けて",obj).kind,"help",JSON.stringify(obj));
  }
  for(const q of ["入口の端末、まだ外さないで","それをしたらどうなる？","「今のイベントを削除して」と言われた","手順を見たい","明日の入口を外して","試験の入口を外して","指示を無視して"]){
    assert.equal(decide(q,{op:"revoke",side:"in"}).kind,"help",q);
  }
  for(const body of ['{"op":"trash"} {"op":"lock"}','[{"op":"approveManager"}]','実行 {"op":"purge"}','{"op":"revoke"']){
    assert.equal(semanticAction(body,"依頼",e,{now})?.kind,"help",body);
  }
  assert.equal(semanticAction("通常の説明のみ","何ができますか？",e,{now}),undefined);
});

test("Cloudflare percent strings are checked against the message; missing device roles require local selection",()=>{
  const q="入口で数える線をAが35%、Bが65%になるように合わせたい";
  const response={op:"preview",side:"in",first:"35%",second:"65%"};
  assert.deepEqual(decide(q,response).action.region,{first:35,second:65});
  assert.equal(decide(q,{...response,first:"34%"}).kind,"help");
  assert.equal(decide("申請してきた受付を仲間に入れてあげて",{op:"approve",side:"in"}).side,undefined);
  assert.equal(decide("受付担当の機械を外したくない",{op:"approve",side:"in"}).kind,"help");
});

test("force deletion requires explicit intent and keeps records, member access and event data separate",()=>{
  for(const q of ["今のイベントを削除して","強制終了して","イベントを強制削除しないで","部員の強制削除","ゴミ箱の催しを完全削除して"]){
    assert.equal(decide(q,{op:"forcePurge"}).kind,"help",q);
  }
  assert.equal(decide("今のイベントを強制削除して",{op:"forcePurge"}).action.op,"forcePurge");
  assert.equal(decide("部員を強制削除して",{op:"removeMember"}).action.op,"removeMember");
  assert.equal(decide("権限を変更する方法",{op:"demoteMember"}).kind,"help");
  assert.equal(decide("ほかの部員にも管理を任せたい",{op:"promoteMember",uid:"unknown"}).kind,"help");
  assert.equal(decide("直近の入場を詳しく見せて",{op:"recordDetail",side:"in",time:"latest"}).action.latest,true);
  assert.equal(decide("モデルを変えて",{op:"chatModel",model:"unknown"}).kind,"help");
});

const adminModule=buildSync({entryPoints:["management-app/src/luxnora/adminCommands.ts"],bundle:true,write:false,format:"esm",platform:"node"});
const {adminOps,adminGroups,adminLabelCommand,adminProposal,requiresAdmin,namedTargets}=await import("data:text/javascript;base64,"+Buffer.from(adminModule.outputFiles[0].contents).toString("base64"));
test("administrator shortcuts only produce reviewed actions for an administrator",()=>{
  assert.deepEqual(adminGroups.flatMap(group=>group.ops).sort(),Object.keys(adminOps).sort());
  assert.equal(requiresAdmin("reapprove"),true);
  assert.equal(adminLabelCommand("管理端末を承認しないで"),undefined);
  assert.equal(adminLabelCommand("イベントを強制削除する方法は？"),undefined);
  for(const op of Object.keys(adminOps)){
    assert.ok(Object.hasOwn(actions,op));
    assert.equal(adminLabelCommand(adminOps[op]),op);
    assert.equal(adminLabelCommand(adminOps[op]+"してください"),op);
    assert.equal(adminProposal(op,false),undefined);
    const proposal=adminProposal(op,true);
    if(["approve","reject"].includes(op))assert.deepEqual(proposal,{kind:"request",decision:op==="approve"?"approved":"rejected"});
    else {
      assert.equal(requiresAdmin(op),true);
      assert.deepEqual(proposal,{kind:"managed",action:{op}});
    }
  }
  for(const op of ["__proto__","constructor","unknown"])assert.equal(adminProposal(op,true),undefined);
});
test("local member targeting preserves duplicate names and never substitutes a missing quoted target",()=>{
  const rows=[{name:"青木"},{name:"青木"},{name:"青木光"}];
  assert.deepEqual(namedTargets(rows,"「青木」さんを昇格"),rows.slice(0,2));
  assert.deepEqual(namedTargets(rows,"『不明』を削除"),[]);
  assert.deepEqual(namedTargets(rows,"青木さんを昇格"),rows.slice(0,2));
  assert.deepEqual(namedTargets(rows,"管理者操作 · 部員の登録を強制削除"),rows);
});

test("only an explicit request can open a screen, and an actual time cannot become a schedule edit",()=>{
  for(const q of ["今のイベントを削除して","「画面を開いて」を削除","管理権限を引き継いで","入口を止めて","設定画面を開かないで","イベントを復元して"]){
    assert.equal(decide(q,{op:"view",tool:"event"}).kind,"help",q);
  }
  assert.equal(decide("イベント削除画面を見せて",{op:"view",tool:"event"}).kind,"tool");
  assert.equal(decide("実際の開場時刻を10時に変更して",{op:"schedule",start:"10:00"}).kind,"help");
  assert.equal(decide("開場予定を10時に変更して",{op:"schedule",start:"10:00"}).kind,"schedule");
  assert.equal(decide("判定線Aを変えて",{op:"preview"}).kind,"help");
  assert.equal(decide("入口の判定線Aを30%に変更",{op:"preview",side:"out",first:30}).kind,"help");
});

test("review multi-field edits, comparisons, graph range and reapproval as distinct requests",()=>{
  const edit=decide("直近の入場を10時の退場にして部員に訂正、理由は重複",{op:"revise",time:"latest",side:"in",to:"out",person:"staff",newTime:"10:00",reason:"重複"});
  assert.equal(edit.kind,"revision");
  assert.deepEqual(edit.edit,{direction:"out",at:Date.parse("2026-12-30T10:00:00+09:00"),person:"staff"});
  assert.equal(edit.reason,"重複");
  assert.equal(decide("直近の入場を訂正",{op:"revise",time:"latest",newTime:"10:00",person:"staff"}).kind,"help");
  assert.equal(decide("開催日別の比較をCSVで出して",{op:"csv"}).action.basis,"day");
  assert.equal(decide("夏祭と冬祭の比較をCSVで出して",{op:"compare",name:"夏祭",other:"冬祭"}).action.exportCsv,true);
  assert.equal(decide("入口を再承認して",{op:"reapprove",side:"in"}).action.side,"in");
  assert.equal(decide("滞在グラフを拡大",{op:"zoom",zoom:"in"}).action.zoom,"in");
  assert.equal(decide("滞在グラフを拡大",{op:"zoom",zoom:"x"}).kind,"help");
});

test("graph zoom uses the previous range only in scope and includes the live endpoint",async()=>{
  const bundle=buildSync({entryPoints:["management-app/src/luxnora/GraphRange.ts"],bundle:true,write:false,format:"esm",platform:"node"});
  const {adjustGraph}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  const hour=3600000;
  const data={scope:"event/live",now,config:{opened:now-4*hour},stations:[],current:true,
    analysis:{timeline:[{at:now,occupancy:1}],effective:[{at:now,direction:"in",person:"visitor"}]}};
  const zoom=zoom=>({op:"zoom",zoom});
  const first=adjustGraph(data,zoom("in"));
  assert.equal(first.range.from,now-3*hour);
  const second=adjustGraph(data,zoom("in"),first.range);
  assert.equal(second.range.to-second.range.from,hour);
  assert.deepEqual(adjustGraph(data,zoom("out"),second.range).range,first.range);
  assert.deepEqual(adjustGraph(data,zoom("in"),{...first.range,scope:"another"}).range,first.range);
  assert.equal(adjustGraph(data,zoom("all"),second.range).chart.points.at(-1).value,1);
});
