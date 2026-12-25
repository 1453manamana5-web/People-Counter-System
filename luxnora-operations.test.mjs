import test from "node:test";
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
