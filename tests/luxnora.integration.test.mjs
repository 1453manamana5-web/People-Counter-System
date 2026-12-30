import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {collection,doc,getDocFromServer,getDocsFromServer,setDoc} from "firebase/firestore";
import * as ledger from "../counter-app/public/people-counter/ledger.mjs";
import * as commands from "../counter-app/public/people-counter/station-command.mjs";
import {adapter,dbFor,load} from "./counter-emulator.mjs";

const lifecycle=load("management-app/src/counterLifecycle.ts");
function services(env,uid){
  const db=dbFor(env,uid),bootstrap=adapter(db,uid);
  const shared={"../../counter-app/src/managerFirebaseClient":bootstrap};
  return {db,uid,
    events:load("management-app/src/counterEvents.ts",{...shared,"./counterLifecycle":lifecycle}),
    data:load("management-app/src/counterManagementData.ts",{...shared,"../../counter-app/public/people-counter/ledger.mjs":ledger}),
    issue:load("management-app/src/CounterStationCommands.tsx",{...shared,"react":{},"../../counter-app/public/people-counter/station-command.mjs":commands}).issue,
    device:load("counter-app/src/counterSync.ts",{"./firebaseClient":bootstrap,"../public/people-counter/station-command.mjs":commands}),
  };
}
test("Luxnora actions use reviewed identities, transactional state and one revision per parent",{timeout:90000},async t=>{
  assert.match(process.env.FIRESTORE_EMULATOR_HOST??"",/^(?:127\.0\.0\.1|localhost):\d+$/);
  const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
  t.after(()=>env.cleanup());
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async admin=>{
    const db=admin.firestore();
    for(const uid of ["first","second"])await setDoc(doc(db,"counterManagers",uid),{role:"admin",name:uid,enabled:true});
  });
  const first=services(env,"first"),second=services(env,"second"),third=services(env,"unapproved");
  const {db,events,data}=first;
  const day=await events.createCounterSeries({name:"確認",venue:"体育館",days:[{date:"2026-04-01",start:"09:30",end:"16:30"}]});
  await events.operateCounterDay(day,0,"open",{empty:false,synced:false});
  const state=async()=>(await getDocFromServer(doc(db,"counterDays",day))).data();
  await assert.rejects(events.publishCounterEnrollment(day,{version:0,name:"確認"}),/変更/);
  await assert.rejects(events.publishCounterEnrollment(day,{version:1,name:"別のイベント"}),/変更/);
  const {opened,version}=await state();
  const rows=async()=>(await getDocsFromServer(collection(db,"events",day,"counterRuns","live","operations"))).docs
    .map(row=>data.decodeOperation(row.id,day,"live",row.get("payload")));
  const report=async()=>ledger.analyze(await rows(),{eventId:day,mode:"live",opened,now:Date.now()});
  const group={direction:"in",count:20,at:Date.now(),reason:"目視で同じ組の人数を確認"};
  await data.recordVisitorGroup(day,"live",version,group,"first");
  const saved=await rows();
  assert.equal(saved.length,20);
  assert.equal(new Set(saved.map(r=>r.id)).size,20);
  assert.equal(new Set(saved.map(r=>r.passageId)).size,1);
  assert.equal(saved.every(r=>r.actorUid==="first"&&r.source==="manual"&&r.reason===group.reason),true);
  assert.equal((await report()).entries,20);
  assert.deepEqual((await report()).issues,[]);
  await assert.rejects(data.recordVisitorGroup(day,"live",version,group,"second"),/認証/);
  await assert.rejects(data.recordVisitorGroup(day,"live",version-1,group,"first"),/変わり/);
  await assert.rejects(data.recordVisitorGroup(day,"test",version,group,"first"),/変わり/);
  await assert.rejects(data.recordVisitorGroup(day,"live",version,{...group,count:21},"first"),/人数/);
  await assert.rejects(data.recordVisitorGroup(day,"live",version,{...group,at:opened-1},"first"),/変わり/);
  await assert.rejects(third.data.recordVisitorGroup(day,"live",version,group,third.uid),e=>e.code==="permission-denied");
  assert.equal((await rows()).length,20);

  const [record,next]= (await report()).effective;
  const revise=(user,original,fields,expected=version)=>user.data.reviseCounterPassage(day,"live",original,
    {...original,...fields},"誤記録の確認",[],undefined,{version:expected,operator:user.uid});
  const race=await Promise.allSettled([revise(first,record,{person:"staff"}),revise(second,record,{invalid:true})]);
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(race.filter(r=>r.status==="rejected").length,1);
  assert.equal((await rows()).length,21);
  const after=await report();
  assert.equal(after.entries,19);
  assert.deepEqual(after.issues,[]);
  assert.equal(after.effective.find(r=>r.originalId===record.id).modified,true);
  await assert.rejects(revise(second,record,{invalid:true}),/別の修正/);
  await assert.rejects(revise(first,{...next,at:next.at+1},{invalid:true}),/元の記録/);

  const reception=services(env,"station1");
  const device=crypto.randomUUID();
  await reception.device.requestCounterStation(day,{device,name:"試験端末",role:"in"});
  const before=await reception.device.readCounterStation(day);
  const station={...before,uid:reception.uid,requestedAt:before.requestedAt.toMillis(),updatedAt:before.updatedAt?.toMillis()};
  const accept=()=>data.saveCounterStation(day,reception.uid,{status:"approved",role:"in"},undefined,{dayVersion:version,station});
  await accept();
  await assert.rejects(accept(),/変更/);
  const approved=await reception.device.readCounterStation(day);
  const expected={assignment:approved.updatedAt.toMillis(),device,role:"in",mode:"live",version,pendingOnly:true};
  const beat=pending=>reception.device.heartbeatCounterStation(day,{version:"17",mode:"live",profile:"detail",alert:"none",
    camera:true,ai:true,configVersion:version,pending});
  await beat(0);
  await assert.rejects(first.issue(day,reception.uid,"sync",expected),/未同期/);
  assert.equal(await reception.device.readStationCommand(day),null);
  await beat(3);
  const id=await first.issue(day,reception.uid,"sync",expected);
  assert.equal((await reception.device.readStationCommand(day)).id,id);
  await assert.rejects(second.issue(day,reception.uid,"sync",expected),/前回の指示/);
  await events.operateCounterDay(day,version,"restrict",{empty:false,synced:false});
  await assert.rejects(revise(first,next,{invalid:true}),/変わり/);
  await assert.rejects(data.recordVisitorGroup(day,"live",version,group,"first"),/変わり/);
  assert.equal((await rows()).length,21);
  const checked={name:"確認",venue:"体育館",start:"09:30",end:"16:30",stations:[]};
  await assert.rejects(events.operateCounterDay(day,version+1,"close",{empty:false,synced:false,
    checked:{...checked,venue:"別館"}}),/イベント情報/);
  await events.operateCounterDay(day,version+1,"close",{empty:false,synced:false,checked});
  await assert.rejects(events.operateCounterDay(day,version+2,"finish",{empty:true,synced:false,checked}),/割り当て/);
  assert.equal((await state()).stage,"closing");
  await events.operateCounterDay(day,version+2,"finish",{empty:true,synced:false,
    checked:{...checked,stations:[{role:"in",uid:reception.uid,device,updatedAt:expected.assignment}]}});
  assert.equal((await state()).stage,"finished");
});
