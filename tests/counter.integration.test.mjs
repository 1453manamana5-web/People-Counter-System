import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import * as connection from "../counter-app/public/people-counter/connection.mjs";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import * as firestore from "firebase/firestore";
import * as ledger from "../counter-app/public/people-counter/ledger.mjs";
import * as commands from "../counter-app/public/people-counter/station-command.mjs";
import {openRecordStore} from "../counter-app/public/people-counter/records.mjs";
import {IDBFactory} from "fake-indexeddb";
import {load,adapter,dbFor,takeSnapshot} from "./counter-emulator.mjs";

const lifecycle=load("management-app/src/counterLifecycle.ts");
const managerModules=(db,uid)=>{
 const firebase=adapter(db,uid);
 return {events:load("management-app/src/counterEvents.ts",{"../../counter-app/src/managerFirebaseClient":firebase,"./counterLifecycle":lifecycle}),
 data:load("management-app/src/counterManagementData.ts",{"../../counter-app/src/managerFirebaseClient":firebase,"../../counter-app/public/people-counter/ledger.mjs":ledger})};
};
const stationModule=(db,uid,code)=>{
 const imports={"../public/people-counter/ledger.mjs":ledger,"./firebaseClient":adapter(db,uid),"../public/people-counter/station-command.mjs":{...commands,pairingCode:()=>code}};
 const sync=load("counter-app/src/counterSync.ts",imports);
 return {...load("tests/legacyEnrollmentFixture.ts",imports),...sync};
};

// Run the browser's real command listener against the same isolated emulator
// as the manager. Simulate only the DOM, camera, timers and local storage.
async function exerciseReception(day, device, entry, manager, version) {
 const source=readFileSync(new URL("../counter-app/public/people-counter/ledger-ui.mjs",import.meta.url),"utf8")
   .replace(/^import .*;\n/gm,"");
 const values=new Map([
   ["pcs-counter-ledger-settings-v1",JSON.stringify({eventId:day,mode:"live",role:"in",opened:0,closed:null})],
   ["pcs-counter-device-v1",JSON.stringify(device)]
 ]);
 const actions=[], responded=Promise.withResolvers();
 const receive={...entry,async updateStationCommand(...args){
   const ok=await entry.updateStationCommand(...args);
   if(args[2]!==undefined)responded.resolve({ok,result:args[2]});
   return ok;
 }};
 const element={addEventListener(){},value:""};
 const app=vm.runInNewContext(source+`
   ({start:async()=>{await checkStation(settings,receive);await heartbeatFlight;await stationCommandFlight;},
     close:()=>{stopWatch();settings=null;}})
 `,{
   ...ledger,...commands,...connection,receive,performance,Event,URLSearchParams,
   window:{addEventListener(){},dispatchEvent(){},counterStationAction:async action=>{actions.push(action);return "ok";}},
   document:{hidden:false,addEventListener(){},getElementById:()=>element},navigator:{onLine:true},
   localStorage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)},
   setInterval:()=>0,setTimeout:()=>0,clearTimeout(){}
 });
 let timer;
 try{
   await app.start();
   const station=await entry.readCounterStation(day);
   const expected={role:"in",device,mode:"live",assignment:station.updatedAt.toMillis(),version};
   await assert.rejects(manager.issue(day,"entrance","stop",{...expected,assignment:expected.assignment-1}),/割り当て/);
   await manager.issue(day,"entrance","diagnose",expected);
   const reply=await Promise.race([responded.promise,new Promise((_,reject)=>{
     timer=setTimeout(()=>reject(Error("no reception acknowledgment")),12000);
   })]);
   assert.deepEqual(reply,{ok:true,result:"ok"});
   assert.deepEqual(actions,["diagnose"]);
   const finished=await entry.readStationCommand(day);
   assert.equal(finished.state,"finished");
   assert.equal(await entry.updateStationCommand(day,finished.id),false);
 }finally{clearTimeout(timer);app.close();}
}

function untilRecords(data,day,mode,count){
 return new Promise((resolve,reject)=>{
  let stop=()=>{};
  const timer=setTimeout(()=>{stop();reject(Error("Timed out waiting for manager server snapshot: "+mode));},15000);
  stop=data.subscribeCounterEvent(day,mode,{config(){},stations(){},operations(snapshot){
   if(snapshot.source==="error"){clearTimeout(timer);stop();reject(Error(snapshot.errorCode||snapshot.error));}
   if(snapshot.source==="server"&&snapshot.data.length===count){clearTimeout(timer);stop();resolve(snapshot.data);}
  }});
 });
}

test("real modules: event → two stations → trial → live → offline retry → manager snapshot → closing and verified totals", {timeout:90000}, async()=>{
 const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
 const stores=[];
 try{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
   for(const uid of ["managerA","managerB"])await firestore.setDoc(firestore.doc(ctx.firestore(),"counterManagers",uid),{name:uid,role:"admin",enabled:true});
  });
  const adminDb=dbFor(env,"managerA"), admin=managerModules(adminDb,"managerA"), second=managerModules(dbFor(env,"managerB"),"managerB");
  const entryDb=dbFor(env,"entrance"),exitDb=dbFor(env,"exit");
  const entry=stationModule(entryDb,"entrance","481206"),exit=stationModule(exitDb,"exit","907314");
  const inDevice=crypto.randomUUID(),outDevice=crypto.randomUUID();
  const day=await admin.events.createCounterSeries({name:"Integration",venue:"Test room",days:[{date:"2097-11-13",start:"09:00",end:"15:00"}]});
  const state=async()=> (await admin.events.listCounterSeries()).days.find(row=>row.id===day);
  assert.equal((await state()).stage,"prepare");
  await admin.events.publishCounterEnrollment(day);
  assert.deepEqual(await entry.listCounterEnrollmentDays(),[{id:day,name:"Integration",date:"2097-11-13"}]);
  await assert.rejects(firestore.setDoc(firestore.doc(entryDb,"counterEnrollmentDays",day),{name:"fake",date:"2097-11-13"}),{code:"permission-denied"});
  await entry.requestCounterStation(day,{name:"入口",device:inDevice,role:"in"});
  await entry.requestCounterStation(day,{name:"変更しない",device:inDevice,role:"in"}); // pending identity stays stable
  const pendingEntry=await takeSnapshot((next,unavailable)=>admin.data.subscribeCounterEvent(day,"live",{
   config(){}, operations(){}, stations(snapshot){
    if(snapshot.source==="server")next(snapshot.data);
    if(snapshot.source==="error")unavailable();
   }
  }),rows=>rows.some(row=>row.uid==="entrance"&&row.status==="pending"));
  assert.equal(pendingEntry.find(row=>row.uid==="entrance").name,"入口");
  const retryDevice=crypto.randomUUID();
  await env.withSecurityRulesDisabled(async ctx=>{
   const previous=new Date(Date.now()-60000);
   await firestore.setDoc(firestore.doc(ctx.firestore(),"events",day,"counterDevices","retry"),{
    name:"旧端末名",device:retryDevice,role:"in",status:"rejected",requestedAt:previous,pairingIssuedAt:previous
   });
  });
  const retry=stationModule(dbFor(env,"retry"),"retry","552302");
  await retry.requestCounterStation(day,{name:"再申請した端末",device:retryDevice,role:"in"});
  const retried=await retry.readCounterStation(day);
  assert.deepEqual([retried.name,retried.status],["再申請した端末","pending"]);
  await assert.rejects(firestore.getDocs(firestore.collection(entryDb,"events",day,"counterDevices")),{code:"permission-denied"});
  await exit.requestCounterStation(day,{name:"出口",device:outDevice,role:"out"});
  assert.equal((await entry.readCounterStation(day)).status,"pending");
  await assert.rejects(entry.readCounterConfig(day,"live"),{code:"permission-denied"});
  await admin.data.saveCounterStation(day,"entrance",{status:"approved",role:"in"});
  await entry.heartbeatCounterStation(day,{version:"17",camera:false,ai:false,profile:"unknown",pending:0,alert:"setup",mode:"test",configVersion:0});
  const oldAssignment=await entry.readCounterStation(day);
  await entry.changeCounterStationRole(day,"out",inDevice);
  await assert.rejects(entry.heartbeatCounterStation(day,{version:"17",camera:false,ai:false,profile:"unknown",
   pending:0,alert:"setup",mode:"test",configVersion:0},oldAssignment),/割り当て/);
  assert.equal((await entry.readCounterStation(day)).role,"out");
  await entry.changeCounterStationRole(day,"in",inDevice);
  assert.equal((await entry.readCounterStation(day)).role,"in");
  await second.data.saveCounterStation(day,"exit",{status:"approved",role:"out"});
  assert.equal((await entry.readCounterStation(day)).status,"approved");
  await assert.rejects(entry.changeCounterStationRole(day,"out",inDevice),/別の端末/);
  assert.equal((await exit.readCounterStation(day)).role,"out");
  assert.equal((await entry.readCounterConfig(day,"live")).paused,true);
  assert.equal((await exit.readCounterConfig(day,"test")).paused,true);
  const move=async(command,review={empty:false,synced:false})=>{
   const current=await state();await admin.events.operateCounterDay(day,current.version,command,review);
   return state();
  };
  await admin.events.operateCounterDay(day,0,"trial",{empty:false,synced:false},true);
  const trial=await state();
  assert.equal((await entry.readCounterConfig(day,"test")).paused,false);
  assert.equal((await exit.readCounterConfig(day,"live")).paused,true);
  const make=(mode,role,device,at,version,seq)=>({id:"ledger:"+crypto.randomUUID(),kind:"passage",eventId:day,mode,device,station:role,direction:role,person:"visitor",source:"auto",invalid:false,at,rawAt:at,createdAt:at,configVersion:version,sequence:seq,passageId:crypto.randomUUID(),synced:false});
  const trialRow=make("test","in",inDevice,trial.trialOpened,trial.version,1);
  await entry.pushOperations(day,"test",[trialRow]);
  assert.equal((await untilRecords(admin.data,day,"test",1)).length,1);
  assert.equal((await untilRecords(admin.data,day,"live",0)).length,0);
  await move("prepare");
  const live=await move("open");
  assert.equal((await entry.readCounterConfig(day,"test")).paused,true);
  const cfg=await exit.readCounterConfig(day,"live");assert.equal(cfg.paused,false);assert.equal(cfg.version,live.version);
  for(const station of [entry,exit])await station.heartbeatCounterStation(day,{version:"17",camera:true,ai:true,profile:"baseline",pending:0,alert:"none",mode:"live",configVersion:live.version});
  assert.ok(Math.abs(await entry.serverClock(day)-Date.now())<120000);
  const remote=load("management-app/src/CounterStationCommands.tsx",{
   react:{},"../../counter-app/src/managerFirebaseClient":adapter(adminDb,"managerA"),
   "../../counter-app/public/people-counter/station-command.mjs":commands
  });
  for(const action of ["pause","resume"]){
   const received=Promise.withResolvers();
   const stop=await entry.watchStationRelease(day,inDevice,()=>{},undefined,received.resolve);
   let timer;
   try {
    await remote.issue(day,"entrance",action);
    const id=await Promise.race([received.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("command timeout")),10000);})]);
    const row=await entry.readStationCommand(day);
    assert.equal(row.id,id);
    assert.equal(row.action,action);
    assert.ok(commands.sameStationScope(row,await entry.readCounterStation(day),"live",live.version));
    assert.equal(await entry.updateStationCommand(day,id),true);
    assert.equal(await entry.updateStationCommand(day,id,"ok"),true);
    assert.equal((await entry.readStationCommand(day)).state,"finished");
   }finally{clearTimeout(timer);stop();}
  }
  await exerciseReception(day,inDevice,entry,remote,live.version);

  // Race two different managers for the same reception, then race two
  // browser contexts of the approved installation for the winning command.
  const remoteB=load("management-app/src/CounterStationCommands.tsx",{
   react:{},"../../counter-app/src/managerFirebaseClient":adapter(dbFor(env,"managerB"),"managerB"),
   "../../counter-app/public/people-counter/station-command.mjs":commands
  });
  const requests=await Promise.allSettled([
    remote.issue(day,"exit","pause"),remoteB.issue(day,"exit","stop")
  ]);
  assert.equal(requests.filter(r=>r.status==="fulfilled").length,1);
  const issued=await exit.readStationCommand(day);
  const winner=requests[0].status==="fulfilled";
  assert.equal(issued.issuedBy,winner?"managerA":"managerB");
  assert.equal(issued.action,winner?"pause":"stop");
  assert.equal(await entry.updateStationCommand(day,issued.id),false);
  const secondTab=stationModule(dbFor(env,"exit"),"exit","907314");
  const claims=await Promise.allSettled([exit.updateStationCommand(day,issued.id),secondTab.updateStationCommand(day,issued.id)]);
  assert.equal(claims.filter(r=>r.status==="fulfilled"&&r.value===true).length,1);
  assert.equal(await exit.updateStationCommand(day,issued.id,"ok"),true);
  assert.equal(await secondTab.updateStationCommand(day,issued.id,"failed"),false);
  assert.equal((await exit.readStationCommand(day)).result,"ok");
  await env.withSecurityRulesDisabled(async ctx=>firestore.setDoc(firestore.doc(ctx.firestore(),"counterManagers","viewer"),{name:"一般",role:"member",enabled:true}));
  await firestore.setDoc(firestore.doc(adminDb,"counterPolicy","roles"),{day,counts:true,graph:true,label:"Integration"});
  const viewer=dbFor(env,"viewer");
  const observeView=(kind,n)=>takeSnapshot((next,fail)=>firestore.onSnapshot(firestore.doc(viewer,"counterViews",kind),next,fail),s=>s.get("size")===n);
  const stopEntry=await entry.watchStationRelease(day,inDevice,()=>{});
  const stopExit=await exit.watchStationRelease(day,outDevice,()=>{});
  const t=live.opened;
  const incoming=[make("live","in",inDevice,t,live.version,1),make("live","in",inDevice,t,live.version,2)];
  const outgoing=[make("live","out",outDevice,t+1,live.version,1),make("live","out",outDevice,t+2,live.version,2)];
  const entryStore=await openRecordStore({indexedDB:new IDBFactory()});stores.push(entryStore);
  const exitStore=await openRecordStore({indexedDB:new IDBFactory()});stores.push(exitStore);
  for(const row of incoming)await entryStore.addLedger(row);
  for(const row of outgoing)await exitStore.addLedger(row);
  await assert.rejects(ledger.uploadPending(entryStore,await entryStore.ledger(),day,"live",async()=>{throw Error("offline");}),/offline/);
  assert.equal((await entryStore.ledger()).filter(row=>!row.synced).length,2);
  await ledger.uploadPending(entryStore,await entryStore.ledger(),day,"live",entry.pushOperations);
  assert.equal((await observeView("counts",2)).get("occupancy"),2);
  stopEntry();
  await ledger.uploadPending(exitStore,await exitStore.ledger(),day,"live",exit.pushOperations);
  assert.equal((await observeView("counts",4)).get("occupancy"),0);
  assert.equal((await observeView("graph",4)).get("points").at(-1).occupancy,0);
  stopExit();
  await entry.pushOperations(day,"live",incoming); // network ack lost, same IDs
  await assert.rejects(entry.pushOperations(day,"live",[{...incoming[0],at:t+500}]),/同じID/);
  assert.equal((await entryStore.ledger()).filter(row=>!row.synced).length,0);
  const page=await exit.pullOperations(day,"live");
  assert.equal(page.rows.length,4);assert.equal((await exit.pullOperations(day,"live",page.cursor)).rows.length,0);
  const rows=await untilRecords(admin.data,day,"live",4);
  const current=ledger.analyze(rows,{eventId:day,mode:"live",opened:t,now:Date.now()});
  assert.deepEqual([current.entries,current.exits,current.occupancy,current.pending],[2,2,0,0]);
  await assert.rejects(exit.changeCounterStationRole(day,"in",outDevice),/別の端末/);
  await move("close");
  assert.equal((await entry.readCounterConfig(day,"live")).paused,false);
  const released=Promise.withResolvers(),watching=Promise.withResolvers();
  const updates=[];
  const stop=await entry.watchStationRelease(day,inDevice,released.resolve,
    version=>updates.push(version),undefined,()=>updates.push("listener error"),at=>{updates.push("approved");watching.resolve(at);});
  let timer;
  try {
    await Promise.race([watching.promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error("no initial station subscription")),10000);
    })]);
    clearTimeout(timer);
    await firestore.disableNetwork(exitDb);
    const done=await move("finish",{empty:true,synced:false});
    assert.equal(done.stage,"finished");
    assert.equal(done.finalized,null);
    for(const [role,uid] of [["in","entrance"],["out","exit"]]){
      assert.equal((await firestore.getDocFromServer(firestore.doc(adminDb,"events",day,"counterAssignments",role))).get("uid"),null);
      assert.equal((await firestore.getDocFromServer(firestore.doc(adminDb,"events",day,"counterDevices",uid))).get("status"),"revoked");
    }
    await Promise.race([released.promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error("no station release on finish: "+JSON.stringify(updates))),12000);
    })]);
  } finally {clearTimeout(timer);stop();await firestore.enableNetwork(exitDb);}
  assert.deepEqual(await entry.listCounterEnrollmentDays(),[]);
  await assert.rejects(admin.events.publishCounterEnrollment(day),/終了した開催日/);
  assert.equal((await exit.readCounterStation(day)).status,"revoked");
  assert.equal((await entry.readCounterStation(day)).status,"revoked");
  await assert.rejects(exit.readCounterConfig(day,"live"),{code:"permission-denied"});
  await assert.rejects(entry.heartbeatCounterStation(day,{}),/割り当て/);
  await assert.rejects(stationModule(dbFor(env,"late"),"late","552211").enrollCounterStation(day,{name:"late",device:crypto.randomUUID(),role:"out"},true),{code:"permission-denied"});
  await assert.rejects(entry.pushOperations(day,"live",incoming),{code:"permission-denied"});
  assert.equal((await untilRecords(admin.data,day,"live",4)).length,4);
  const verified=await move("verify",{empty:true,synced:true});
  const final=ledger.analyze(rows,{eventId:day,mode:"live",opened:t,closed:verified.ended,verified:true,now:Date.now()});
  assert.deepEqual([final.entries,final.exits,final.occupancy,final.issues.length],[2,2,0,0]);
  assert.equal(final.integralAverage,1.5);assert.equal(final.sumAverage,1.5);
  assert.equal((await firestore.getDoc(firestore.doc(adminDb,"events",day,"counterConfig","live"))).get("verified"),true);
  for(const [role,station] of [["in",entry],["out",exit]]){assert.equal((await station.readCounterStation(day)).status,"revoked");assert.equal((await firestore.getDoc(firestore.doc(adminDb,"events",day,"counterAssignments",role))).get("uid"),null);}
  await assert.rejects(admin.data.saveCounterStation(day,"exit",{status:"approved"}),/終了した開催日/);
  await assert.rejects(exit.readCounterConfig(day,"live"),{code:"permission-denied"});
 }finally{for(const store of stores)store.close();await env.cleanup();}
});

test("event trash removes all enrollment days, blocks stale operations and restores the same event", {timeout:45000}, async()=>{
 const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
 try {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>firestore.setDoc(firestore.doc(ctx.firestore(),"counterManagers","owner"),{name:"Owner",role:"admin",enabled:true}));
  const api=managerModules(dbFor(env,"owner"),"owner").events;
  const station=stationModule(dbFor(env,"door"),"door","123456");
  const dates=["2027-11-13","2027-11-14"];
  const first=await api.createCounterSeries({name:"文化祭",venue:"教室",days:dates.map(date=>({date,start:"09:00",end:"15:00"}))});
  const before=await api.listCounterSeries(),item={...before.series[0],dates};
  const catalog=await takeSnapshot(api.watchCatalog, value=>value.days.length===2);
  assert.deepEqual(catalog,before);
  for(const d of before.days)await api.publishCounterEnrollment(d.id);
  assert.equal((await station.listCounterEnrollmentDays()).length,2);
  await station.requestCounterStation(first,{device:crypto.randomUUID(),role:"in",name:"入口"});
  await managerModules(dbFor(env,"owner"),"owner").data.saveCounterStation(first,"door",{status:"approved",role:"in"});
  await assert.rejects(api.changeEventTrash({...item,name:"stale"},false));
  assert.equal((await station.readCounterStation(first)).status,"approved");
  const archived=takeSnapshot(api.watchCatalog, value=>value.trash?.length===1);
  await api.changeEventTrash(item,false);
  assert.equal((await station.readCounterStation(first)).status,"revoked");
  const deleted=await api.listCounterSeries();
  assert.deepEqual(await archived,deleted);
  assert.deepEqual(deleted,{series:[],days:[],trash:[item]});
  assert.deepEqual(await station.listCounterEnrollmentDays(),[]);
  await assert.rejects(api.publishCounterEnrollment(first));
  await assert.rejects(api.operateCounterDay(first,0,"trial",{empty:false,synced:false}),/削除/);
  await api.changeEventTrash(deleted.trash[0],true);
  assert.deepEqual(await api.listCounterSeries(),before);
  await api.operateCounterDay(first,0,"trial",{empty:false,synced:false});
  await assert.rejects(api.changeEventTrash(item,false),/準備中/);
 } finally {await env.cleanup();}
});

test("scheduled opening checks assigned devices and serializes competing managers", {timeout:45000}, async()=>{
 const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
 try{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
   const db=ctx.firestore();
   for(const id of ["a","b"])await firestore.setDoc(firestore.doc(db,"counterManagers",id),{name:id,role:"admin",enabled:true});
  });
  const db=dbFor(env,"a"),a=managerModules(db,"a"),b=managerModules(dbFor(env,"b"),"b");
  const entry=stationModule(dbFor(env,"door"),"door","123456");
  const date=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
  const id=await a.events.createCounterSeries({name:"Auto",venue:"Gym",days:[{date,start:"00:00",end:"23:59"}]});
  const open=api=>api.events.operateCounterDay(id,0,"open",{empty:false,synced:false},true);
  await open(a);
  assert.equal((await a.events.listCounterSeries()).days[0].stage,"prepare");
  await entry.requestCounterStation(id,{device:crypto.randomUUID(),role:"in",name:"Entrance"});
  await a.data.saveCounterStation(id,"door",{status:"approved",role:"in"});
  const results=await Promise.allSettled([open(a),open(b)]);
  assert.equal(results.filter(v=>v.status==="fulfilled").length,1);
  assert.equal((await entry.readCounterConfig(id,"live")).opened,Date.parse(date+"T00:00:00+09:00"));
  assert.equal((await firestore.getDocs(firestore.collection(db,"counterDays",id,"actions"))).size,1);
 }finally{await env.cleanup();}
});

test("finish releases only the selected day, with one or no stations, including a sub-admin finish", {timeout:45000}, async()=>{
 const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
 try{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
   const db=ctx.firestore();
   for(const role of ["admin","subAdmin"])await firestore.setDoc(firestore.doc(db,"counterManagers",role),{name:role,role,enabled:true});
  });
  const a=managerModules(dbFor(env,"admin"),"admin"),b=managerModules(dbFor(env,"subAdmin"),"subAdmin");
  const door=stationModule(dbFor(env,"door"),"door","123456");
  const make=date=>a.events.createCounterSeries({name:"Finish",venue:"Gym",days:[{date,start:"09:00",end:"15:00"}]});
  const target=await make("2096-10-01"), other=await make("2096-10-02"), empty=await make("2096-10-03");
  for(const id of [target,other]){
   await door.requestCounterStation(id,{device:crypto.randomUUID(),role:"in",name:"Entrance"});
   await a.data.saveCounterStation(id,"door",{status:"approved",role:"in"});
  }
  const review={empty:false,synced:false};
  for(const id of [target,empty]){
   await b.events.operateCounterDay(id,0,"open",review);
   await b.events.operateCounterDay(id,1,"close",review);
   await assert.rejects(b.events.operateCounterDay(id,2,"finish",review),/会場内/);
   if(id===target){
    await assert.rejects(b.data.saveCounterStation(id,"door",{status:"revoked"}));
    assert.equal((await door.readCounterStation(id)).status,"approved");
    await door.heartbeatCounterStation(id,{version:"17",camera:true,ai:true,profile:"baseline",pending:2,alert:"none",mode:"live",configVersion:2});
   }
   await b.events.operateCounterDay(id,2,"finish",{empty:true,synced:false});
  }
  assert.equal((await door.readCounterStation(target)).status,"revoked");
  assert.equal((await door.readCounterStation(other)).status,"approved");
 }finally{await env.cleanup();}
});

test("only admin can permanently purge archived days and nested records, with retry", {timeout:60000},async()=>{
 const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
 try{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
   const db=ctx.firestore();
   for(const role of ["admin","subAdmin"])await firestore.setDoc(firestore.doc(db,"counterManagers",role),{name:role,role,enabled:true});
  });
  const db=dbFor(env,"admin"),api=managerModules(db,"admin").events;
  const dates=["2027-11-13","2027-11-14"];
  const make=()=>api.createCounterSeries({name:"文化祭",venue:"教室",days:dates.map(date=>({date,start:"09:00",end:"15:00"}))});
  const id=await make(),other=await make();
  const item={name:"文化祭",venue:"教室",id:id.split("_")[0],dates};
  const deputy=managerModules(dbFor(env,"subAdmin"),"subAdmin").events;
  await assert.rejects(deputy.changeEventTrash(item,false),{code:"permission-denied"});
  const liveId=await make(),live={...item,id:liveId.split("_")[0]};
  await api.operateCounterDay(liveId,0,"open",{empty:false,synced:false});
  await assert.rejects(api.changeEventTrash(live,false),/準備中/);
  await assert.rejects(deputy.purgeCounterEvent(live,undefined,true),{code:"permission-denied"});
  await assert.rejects(api.purgeCounterEvent({...live,dates:dates.slice(1)},undefined,true),/開催日が変更/);
  await assert.rejects(api.purgeCounterEvent({...live,name:"違う"},undefined,true),/イベントが変更/);
  await api.purgeCounterEvent(live,undefined,true);
  assert.equal((await api.listCounterSeries()).days.some(d=>d.eventId===live.id),false);
  await assert.rejects(api.purgeCounterEvent(item));
  await api.changeEventTrash(item,false);
  await assert.rejects(managerModules(dbFor(env,"subAdmin"),"subAdmin").events.purgeCounterEvent(item),{code:"permission-denied"});
  const paths=["counterCommands/test","counterCommands/test/history/a","counterPreview/test","counterPairCodes/123456","counterPairAttempts/test","counterAssignments/in","counterDevices/test","counterRuns/test/operations/one",...Array.from({length:253},(_,i)=>"counterRuns/live/operations/"+i)];
  await env.withSecurityRulesDisabled(async ctx=>{
   const d=ctx.firestore(),batch=firestore.writeBatch(d);
   for(const path of paths)batch.set(firestore.doc(d,"events/"+id+"/"+path),{test:true});
   await batch.commit();
  });
  await assert.rejects(firestore.deleteDoc(firestore.doc(db,"events/"+id+"/counterDevices/test")),{code:"permission-denied"});
  const updates=[];
  const started=Date.now();
  await api.purgeCounterEvent(item,msg=>updates.push(msg));
  console.log("E2E purge 2 days ms",Date.now()-started,updates.at(-2));
  assert.match(updates.at(-2),/開催日 2\/2・確認 10\/10/);
  assert.equal((await api.listCounterSeries()).trash.length,0);
  assert.deepEqual((await api.listCounterSeries()).days.map(d=>d.id).sort(),dates.map(d=>other.split("_")[0]+"_"+d));
  await env.withSecurityRulesDisabled(async ctx=>{
   const d=ctx.firestore();
   for(const path of [...paths,"counterConfig/live","counterConfig/test"])assert.equal((await firestore.getDoc(firestore.doc(d,"events/"+id+"/"+path))).exists(),false,path);
  });
  const second={...item,id:other.split("_")[0]};
  await api.changeEventTrash(second,false);
  await env.withSecurityRulesDisabled(async ctx=>{
   const d=ctx.firestore();
   await firestore.updateDoc(firestore.doc(d,"counterEvents",second.id),{purgeDates:dates});
   for(const date of dates)await firestore.deleteDoc(firestore.doc(d,"counterDays",second.id+"_"+date));
  });
  const retry=(await api.listCounterSeries()).trash[0];
  assert.equal(retry.purging,true);
  await assert.rejects(api.changeEventTrash(retry,true));
  await api.purgeCounterEvent(retry);
  assert.equal((await api.listCounterSeries()).trash.length,0);
 }finally{await env.cleanup();}
});

test("an admin can archive, restore and force-delete a week-long event at the name limit", {timeout:60000},async()=>{
 const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
 try{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(ctx=>firestore.setDoc(firestore.doc(ctx.firestore(),"counterManagers","admin"),{name:"admin",role:"admin",enabled:true}));
  const api=managerModules(dbFor(env,"admin"),"admin").events;
  const week=Array.from({length:7},(_,i)=>"2027-12-0"+(i+1));
  const name="祭".repeat(100);
  const full=await api.createCounterSeries({name,venue:"教室",days:week.map(date=>({date,start:"09:00",end:"15:00"}))});
  const longest={id:full.split("_")[0],name,venue:"教室",dates:week};
  await api.changeEventTrash(longest,false);
  await api.changeEventTrash(longest,true);
  await api.purgeCounterEvent(longest,undefined,true);
  assert.deepEqual(await api.listCounterSeries(),{series:[],days:[],trash:[]});
 }finally{await env.cleanup();}
});
