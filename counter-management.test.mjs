import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {IDBFactory} from "fake-indexeddb";
import {initialConnection,observeConnection} from "./counter-app/public/people-counter/connection.mjs";
import {openRecordStore} from "./counter-app/public/people-counter/records.mjs";
import {sameStationScope,stationResults} from "./counter-app/public/people-counter/station-command.mjs";
import {analyze,csv,estimateClock,uploadPending} from "./counter-app/public/people-counter/ledger.mjs";

const source = readFileSync(new URL("./counter-app/public/people-counter/ledger-ui.mjs",import.meta.url),"utf8")
  .replace(/^import .*;\n/gm,"")
  .replace(/await import\('\.\/counter-sync\.js\?v=\d+&try=' \+ remoteAttempts\+\+\)/,"await (fakeServer.loadModule?.() ?? fakeServer)");

function station(initial = {}) {
  const settings = {eventId:"81111111-1111-4111-8111-111111111119_2026-11-24",mode:"live",role:"in",opened:0,closed:null,verified:false};
  const values = new Map(Object.entries({
    "pcs-counter-ledger-settings-v1":JSON.stringify(settings),
    "pcs-counter-device-v1":JSON.stringify("12345678-1234-1234-1234-123456789abc"),
    ...initial,
  }));
  const nodes = new Map(), notices = [], timers = new Set(), listeners = {};
  let info = {status:"approved",role:"in",device:JSON.parse(values.get("pcs-counter-device-v1"))};
  let config = {opened:0,closed:null,paused:false,verified:false,version:1};
  const heartbeats = [], executions = [];
  let remoteCommand = null, abortAcknowledgment = false;
  const element = id => {
    if (!nodes.has(id)) nodes.set(id,{addEventListener(){},replaceChildren(){},textContent:"",value:"",checked:false});
    return nodes.get(id);
  };
  const fakeServer = {
    async readCounterStation() {if (info instanceof Error) throw info;return info;},
    async readCounterConfig() {return config;},
    async readStationCommand() {return remoteCommand;},
    async updateStationCommand(_eventId,id,result) {
      if (remoteCommand?.id!==id) return false;
      if (result===undefined && remoteCommand.state==="issued") {remoteCommand.state="running";return true;}
      if (result!==undefined && remoteCommand.state==="running") {
        if (abortAcknowledgment) throw new Error("network disconnected");
        remoteCommand.state="finished";remoteCommand.result=result;return true;
      }
      return false;
    },
    async heartbeatCounterStation(_eventId,health) {heartbeats.push(health);},
  };
  const context = vm.createContext({analyze,csv,estimateClock,uploadPending,initialConnection,observeConnection,sameStationScope,stationResults,performance,console,Event,
    URLSearchParams,Option:class{},fakeServer,document:{createElement:()=>({}),getElementById:element,hidden:false,addEventListener(name,fn){listeners[name]=fn;}},navigator:{onLine:initial.offline!==true},
    setTimeout(fn,ms) {const id={fn,ms};timers.add(id);return id;},clearTimeout:id=>timers.delete(id),
    setInterval:()=>0,window:{location:{search:initial.search||""},addEventListener(name,fn){listeners[name]=fn;},dispatchEvent(e){notices.push(e.type);},counterStationAction:async action=>{executions.push(action);return "ok";}},
    localStorage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)},
  });
  vm.runInContext(source+"\nglobalThis.remoteApi=remoteApi;globalThis.doSync=sync;globalThis.setStore=value=>{store=value;};globalThis.measure=()=>refreshClock(settings,fakeServer);globalThis.check=()=>checkStation(settings,fakeServer);\nglobalThis.commandCheck=async()=>{lastCommandPoll=-Infinity;await checkStation(settings,fakeServer);await stationCommandFlight?.catch(()=>{});};",context);
  return {
    get gate() {return context.window.counterLedger.captureBlockReason();},get paired(){return context.window.counterLedger.paired();},
    emit(name){listeners[name]?.();},navigator:context.navigator,
    api:context.remoteApi,sync:context.doSync,setStore:context.setStore,document:context.document,window:context.window,measure:context.measure,capture:context.window.counterLedger.capture,refreshStart:context.window.counterLedger.refreshStart,fakeServer,timers,check:context.check, commandCheck:context.commandCheck, element, values, heartbeats, notices, executions,
    command(value) {remoteCommand=value;}, disconnectAck(value) {abortAcknowledgment=value;},
    station(next) {info = {...info,...next};},
    control(next) {config={...config,...next};},
  };
}

test("registration reflects approval, keeps the same identity and sends only enumerated scalar diagnostics", async () => {
  const app = station();
  app.station({status:"pending"});
  assert.equal(await app.check(),false);
  assert.match(app.element("counterStationState").textContent,/承認待ち/);
  assert.equal(app.heartbeats.length,0);
  app.station({status:"approved"});
  assert.equal(await app.check(),true);
  assert.match(app.element("counterStationState").textContent,/承認済み/);
  assert.deepEqual(Object.keys(app.heartbeats[0]).sort(),["ai","alert","camera","configVersion","mode","pending","profile","version"]);
  assert.equal(app.heartbeats[0].profile,"unknown");
});

test("confirmed close or pause is restored offline and a reassigned station requires direction confirmation",async () => {
  const app = station();
  app.control({closed:Date.now()-10});
  await app.check();
  assert.match(app.gate,/開催日が終了/);
  assert.match(station({...Object.fromEntries(app.values),offline:true}).gate,/開催日が終了/);
  const next=station();next.control({paused:true});await next.check();
  assert.match(station({...Object.fromEntries(next.values),offline:true}).gate,/一時停止/);
  next.control({paused:false});next.station({role:"out"});await next.check();assert.match(next.gate,/通過方向/);
  next.station({status:"revoked"});await next.check();assert.match(station({...Object.fromEntries(next.values),offline:true}).gate,/本番承認/);
});

test("reading historical operations with reordered server map keys does not invalidate the local queue",async () => {
  const store = await openRecordStore({indexedDB:new IDBFactory()});
  const row = {id:"edit:record",kind:"revision",eventId:"festival",mode:"live",device:"station",rawAt:1000,
    before:{at:1,direction:"in"},after:{at:2,direction:"out"}, synced:false};
  await store.addLedger(row);
  await store.mergeLedger([{device:"station", mode:"live",eventId:"festival",kind:"revision",id:row.id,rawAt:1000,
    after:{direction:"out",at:2},before:{direction:"in",at:1},synced:true}]);
  assert.equal((await store.ledger())[0].synced,true);
  await assert.rejects(store.mergeLedger([{...row,after:{at:3,direction:"out"}}]));
  store.close();
});


test("a dedicated day waits for a versioned setting and switches according to the acknowledged settings offline",async()=>{
  const id="81111111-1111-4111-8111-111111111119_2026-11-24";
  const app=station({"pcs-counter-ledger-settings-v1":JSON.stringify({eventId:id,mode:"live",role:"in",opened:0,closed:null})});
  assert.match(app.gate,/ペアリング承認/);
  app.control({version:1,opened:1000,paused:false});
  await app.check();
  assert.equal(app.gate,"");
  assert.equal(app.heartbeats.at(-1).configVersion,1);
  assert.equal(station({...Object.fromEntries(app.values),offline:true}).gate,"");
});

test("connection indicator debounces a brief failure and requires stable recovery",()=>{
  let state=observeConnection(initialConnection,{success:true,roundTrip:50,now:1});
  state=observeConnection(state,{success:false,now:2});
  assert.equal(state.label,"正常");
  state=observeConnection(state,{success:false,now:3});
  assert.equal(state.label,"不安定");
  state=observeConnection(state,{success:false,now:4});
  assert.equal(state.label,"オフライン");
  state=observeConnection(state,{success:true,roundTrip:3000,now:5});
  assert.equal(state.label,"再接続中");
  state=observeConnection(state,{success:true,roundTrip:3000,now:6});
  assert.equal(state.label,"遅延");
  assert.equal(state.lastSeen,6);
});


test("station keeps a remote result across a dropped acknowledgment without repeating the action", async ()=>{
  const id="81111111-1111-4111-8111-111111111119_2026-11-24";
  const app=station({"pcs-counter-ledger-settings-v1":JSON.stringify({eventId:id,mode:"live",role:"in",opened:0,closed:null})});
  const command={id:"remote-operation",device:"12345678-1234-1234-1234-123456789abc",role:"in",mode:"live",
    configVersion:2,assignment:{isEqual:value=>value===15},action:"stop",state:"issued"};
  app.station({updatedAt:15});
  app.control({version:1});
  app.command(command);
  await app.commandCheck();
  assert.equal(command.state,"issued");
  assert.deepEqual(app.executions,[]);
  app.control({version:2});
  app.disconnectAck(true);
  await app.commandCheck();
  assert.equal(command.state,"running");
  assert.deepEqual(app.executions,["stop"]);
  app.disconnectAck(false);
  await app.commandCheck();
  assert.equal(command.state,"finished");
  assert.equal(command.result,"ok");
  assert.deepEqual(app.executions,["stop"]);
});

test("pairing is mandatory, cached approval is scoped and revoked approval cannot reopen offline",async()=>{const a=station();assert.equal(a.paired,false);a.station({status:"pending"});await a.check();assert.equal(a.paired,false);a.station({status:"approved"});await a.check();assert.equal(a.paired,true);assert.equal(station(Object.fromEntries(a.values)).paired,false);assert.equal(station({...Object.fromEntries(a.values),offline:true}).paired,true);a.station({status:"missing"});await a.check();assert.equal(a.paired,false);assert.equal(station({...Object.fromEntries(a.values),offline:true}).paired,false);});

test("finished event locks workspace permanently including offline restart",async()=>{const a=station();await a.check();assert.equal(a.paired,true);a.control({closed:Date.now()-10,paused:true,version:2});await a.check();assert.equal(a.paired,false);assert.equal(station({...Object.fromEntries(a.values),offline:true}).paired,false);});

test("pre-open and inactive trial remain blocked without reporting a manager pause",async()=>{
  const app=station();
  app.control({opened:null,paused:true});
  await app.check();
  assert.match(app.gate,/開場待ち/);
  assert.doesNotMatch(app.gate,/一時停止/);
  const key="pcs-counter-ledger-settings-v1";
  const trial=station({[key]:JSON.stringify({...JSON.parse(app.values.get(key)),mode:"test"})});
  trial.control({paused:true});
  await trial.check();
  assert.match(trial.gate,/試験運用外/);
  app.control({opened:100,paused:false,version:2});
  await app.check();
  assert.equal(app.gate,"");
});
test("a timed out status read retries once and ignores a late response",async()=>{
  const app=station();
  let calls=0,late;
  const read=app.fakeServer.readCounterStation;
  app.fakeServer.readCounterStation=()=>++calls===1?new Promise(r=>late=r):read();
  const check=app.check();
  [...app.timers].filter(t=>t.ms===15000).at(-1).fn();
  assert.equal(await check,true);
  late(null);
  assert.equal(calls,2);
  assert.equal(app.paired,true);
});

test("another event link cannot reuse an approved reception even offline",async()=>{
 const app=station();await app.check();
 const old=Object.fromEntries(app.values);
 const switched=station({...old,offline:true,search:"?day=81111111-1111-4111-8111-111111111119_2026-11-25"});
 assert.equal(switched.paired,false);
 assert.equal(switched.values.get("pcs-counter-device-v1"),old["pcs-counter-device-v1"]);
 assert.equal(station({...old,offline:true,search:"?day=81111111-1111-4111-8111-111111111119_2026-11-24"}).paired,true);
});
test("release signal immediately blocks capture and invalidates offline approval",async()=>{
 const app=station();let release;
 app.fakeServer.watchStationRelease=async(_,__,callback)=>{release=callback;return ()=>{};};
 await app.check();assert.equal(app.paired,true);
 release();
 assert.equal(app.paired,false);
 assert.ok(app.gate);
 assert.equal(station({...Object.fromEntries(app.values),offline:true}).paired,false);
});

test("event switch releases both roles across active days without writing counts or manager grants",async()=>{
  const {transformSync}=await import("esbuild");
  const source=readFileSync("management-app/src/counterEvents.ts","utf8");
  const fn=source.slice(source.indexOf("export async function disconnectReception")).replace("export ","");
  const rows=new Map(),writes=[];
  const days=["one","two","sealed"].map(id=>({id,get:key=>key==="finalized"&&id==="sealed"?1:null}));
  for(const [id,role] of [["one","in"],["one","out"],["two","in"],["sealed","in"]]){
    rows.set("events/"+id+"/counterAssignments/"+role,{uid:role});
    rows.set("events/"+id+"/counterDevices/"+role,{status:"approved",role});
  }
  const tx={
    get:async ref=>({ref,get:key=>rows.get(ref)?.[key]}),
    update:(ref,data)=>writes.push([ref,data.status]),
    set:(ref,data)=>writes.push([ref,data.uid])
  };
  const disconnect=vm.runInNewContext(transformSync(fn,{loader:"ts"}).code+";disconnectReception",{
    getFirebaseDb:()=>({}),getFirebaseUid:async()=>"manager",audit:()=>({}),
    collection:()=>null,doc:(_, ...parts)=>parts.join("/"),getDocsFromServer:async()=>({docs:days}),
    runTransaction:(_,run)=>run(tx)
  });
  assert.equal(await disconnect(),3);
  assert.deepEqual(writes,["one/in","one/out","two/in"].flatMap(item=>{
    const [id,role]=item.split("/");
    return [["events/"+id+"/counterDevices/"+role,"revoked"],["events/"+id+"/counterAssignments/"+role,null]];
  }));
  rows.get("events/one/counterDevices/in").role="out";
  await assert.rejects(disconnect,/割り当て/);
});

test("start reads a newly opened day without waiting for polling and cannot override a revoked approval",async()=>{
 const a=station();
 a.control({paused:true,opened:null});await a.check();
 assert.match(a.gate,/開場待ち/);
 a.control({paused:false,opened:100,version:2});
 assert.equal(await a.refreshStart(),true);
 assert.equal(a.gate,"");
 a.station({status:"revoked"});
 assert.equal(await a.refreshStart(),false);
 assert.equal(a.paired,false);
});

test("automatic trial to live change keeps approval and separates records without a dialog",async()=>{
 const app=station();let live=false;
 app.fakeServer.readCounterConfig=async(id,mode)=>({version:live?2:1,closed:null,verified:false,opened:mode==="test"?100:live?200:null,paused:(mode==="test")===live});
 await app.check();
 assert.equal(app.gate,"");
 const trial=app.capture(199,"auto");assert.equal(trial.mode,"test");
 live=true;await app.check();
 assert.equal(app.gate,"");assert.equal(app.paired,true);
 assert.equal(app.capture(200,"auto").mode,"live");assert.equal(trial.mode,"test");
 assert.equal(app.capture(201,"manual").mode,"live");
 assert.deepEqual(app.heartbeats.map(x=>x.mode),["test","live"]);
});

test("approved station switches on schedule without another server response",async()=>{
 const app=station(),at=Date.now()+30000;
 app.fakeServer.readStationSchedule=async()=>({stage:"prepare",version:1,at,dayEnd:at+3600000});
 app.fakeServer.readCounterConfig=async()=>({version:1,closed:null,verified:false,opened:null,paused:true});
 await app.check();
 assert.equal(app.gate,"");
 assert.equal(app.capture(at-1,"auto").mode,"test");
 assert.equal(app.capture(at,"auto").mode,"live");
 assert.equal(app.gate,"");
});

test("slow clock sample leaves capture available and limits background retries",async()=>{
 const app=station();await app.check();
 let requests=0;
 app.fakeServer.serverClock=()=>{requests++;return new Promise(()=>{});};
 const pending=app.measure();
 await app.measure();
 assert.equal(app.gate,"");
 assert.equal(app.capture(Date.now(),"auto").clockWarning,"時刻未補正");
 [...app.timers].find(t=>t.ms===5000).fn();
 await pending;
 await app.measure();
 assert.equal(requests,1);
 assert.match(app.element("clockState").textContent,/自動で再試行/);
 assert.doesNotMatch(app.element("ledgerError").textContent||"",/15秒/);
});
test("a successful background clock sample supplies integer event timestamps",async()=>{
 const app=station();await app.check();
 app.fakeServer.serverClock=async()=>Date.now()+1000;
 await app.measure();
 const row=app.capture(Date.now(),"auto");
 assert.ok(Number.isSafeInteger(row.at));
 assert.ok(Math.abs(row.at-row.rawAt-1000)<100);
 assert.equal(row.clockWarning,"");
});

test("a live command bypasses the poll cooldown once, and a released station ignores later notifications",async()=>{
 const app=station();
 let notify,release;
 app.fakeServer.watchStationRelease=async(_id,_device,stop,_version,onIssued)=>{
   notify=onIssued;release=stop;return ()=>{};
 };
 app.station({updatedAt:15});
 await app.commandCheck();
 const cmd={id:"now",device:"12345678-1234-1234-1234-123456789abc",role:"in",mode:"live",
   configVersion:1,assignment:{isEqual:value=>value===15},action:"pause",state:"issued"};
 app.command(cmd);
 await Promise.all([notify(cmd.id),notify(cmd.id)]);
 assert.equal(cmd.state,"finished");
 assert.deepEqual(app.executions,["pause"]);
 release();
 app.command({...cmd,id:"late",state:"issued"});
 await notify("late");
 assert.deepEqual(app.executions,["pause"]);
});

const testCommand=(id="action")=>({
  id,device:"12345678-1234-1234-1234-123456789abc",role:"in",mode:"live",
  configVersion:1,assignment:{isEqual:value=>value===15},action:"pause",state:"issued"
});
async function remoteStation(){
  const app=station(), watches=[];
  app.station({updatedAt:15});
  app.fakeServer.watchStationRelease=async(_event,_device,release,changed,notify,fail,assigned)=>{
    const watch={release,changed,notify,fail,assigned,stopped:false};
    watches.push(watch);
    return ()=>{watch.stopped=true;};
  };
  await app.commandCheck();
  return {app,watches};
}
test("a settings change in the same mode and local camera changes are reported without waiting 30 seconds",async()=>{
  const app=station();
  await app.commandCheck();
  app.control({version:2});
  await app.commandCheck();
  assert.deepEqual(app.heartbeats.map(x=>x.configVersion),[1,2]);
  app.window.counterStationCamera=()=>({camera:true,paused:true,ai:false,leaseOwner:"private"});
  app.window.counterLedger.reportCameraState();
  await [...app.timers].find(timer=>timer.ms===500).fn();
  assert.equal(app.heartbeats.at(-1).alert,"paused");
  assert.equal(Object.hasOwn(app.heartbeats.at(-1),"leaseOwner"),false);
});
test("heartbeat failure schedules an early retry but never blocks the measuring gate",async()=>{
  const app=station();
  const send=app.fakeServer.heartbeatCounterStation;
  let attempts=0;
  app.fakeServer.heartbeatCounterStation=async(...args)=>{
    if (++attempts===1) throw Error("offline");
    return send(...args);
  };
  await app.commandCheck();
  assert.equal(app.gate,"");
  const retry=[...app.timers].find(t=>t.ms===3000);
  assert.ok(retry);
  await retry.fn();
  assert.equal(attempts,2);
  assert.equal(app.heartbeats.length,1);
});
test("a failed subscription is replaced on verified recovery and a retired listener cannot revoke the current session",async()=>{
  const {app,watches}=await remoteStation();
  watches[0].fail();
  await app.check();
  assert.equal(watches.length,2);
  assert.equal(watches[0].stopped,true);
  watches[0].release();
  assert.equal(app.paired,true);
  watches[1].release();
  assert.equal(app.paired,false);
  assert.equal(watches[1].stopped,true);
});
test("a second notification can recover a lost command read, with one execution",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const cmd=testCommand();
  app.command(cmd);
  const read=app.fakeServer.readStationCommand;
  let n=0;
  app.fakeServer.readStationCommand=async()=>{if(!n++)throw Error("unavailable");return read();};
  await watch.notify(cmd.id);
  assert.deepEqual(app.executions,[]);
  await watch.notify(cmd.id);
  await watch.notify(cmd.id);
  assert.equal(cmd.state,"finished");
  assert.deepEqual(app.executions,["pause"]);
});
test("a confirmed notification completes a stalled poll and is still claimed transactionally",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const cmd=testCommand();
  app.command(cmd);
  const read=Promise.withResolvers(),started=Promise.withResolvers();
  app.fakeServer.readStationCommand=()=>{started.resolve();return read.promise;};
  const checking=app.commandCheck();
  await started.promise;
  await watch.notify(cmd.id,{...cmd});
  await checking;
  assert.equal(cmd.state,"finished");
  read.resolve({...cmd,state:"issued"});
  await watch.notify(cmd.id,{...cmd,state:"issued"});
  assert.deepEqual(app.executions,["pause"]);
});
test("late claim after timeout returns interrupted instead of executing unexpectedly",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const cmd=testCommand();
  app.command(cmd);
  const claim=Promise.withResolvers(),finished=Promise.withResolvers();
  const update=app.fakeServer.updateStationCommand;
  app.fakeServer.updateStationCommand=async(...args)=>{
    if(args[2]===undefined)await claim.promise;
    const done=await update(...args);
    if(args[2]!==undefined)finished.resolve();
    return done;
  };
  const response=watch.notify(cmd.id,{...cmd});
  [...app.timers].find(t=>t.ms===15000).fn();
  await response;
  claim.resolve();
  await finished.promise;
  assert.equal(cmd.result,"interrupted");
  assert.deepEqual(app.executions,[]);
});
test("the idle tab cannot report over the measuring tab or take its camera command",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const cmd=testCommand();
  app.command(cmd);
  app.setStore({canControlCamera:async owner=>owner==="measuring"});
  app.window.counterLedger.reportCameraState();
  await app.commandCheck();
  assert.equal(app.heartbeats.length,1);
  assert.equal(cmd.state,"issued");
  app.window.counterStationCamera=()=>({leaseOwner:"measuring"});
  await watch.notify(cmd.id,{...cmd});
  assert.equal(cmd.state,"finished");
  assert.deepEqual(app.executions,["pause"]);
});
test("the camera lease gates remote control only while still live",async()=>{
  const database=new IDBFactory();
  const owner=await openRecordStore({indexedDB:database}),other=await openRecordStore({indexedDB:database});
  try{
    assert.equal(await other.canControlCamera(null,1000),true);
    assert.equal(await owner.acquireLease("active",owner.initial.session,1000),true);
    assert.equal(await other.canControlCamera(null,1001),false);
    assert.equal(await owner.canControlCamera("active",1001),true);
    assert.equal(await other.canControlCamera(null,17000),true);
    await owner.releaseLease("active");
    assert.equal(await other.canControlCamera(null,1002),true);
  }finally{owner.close();other.close();}
});

test("manager reassignment refreshes immediately and an old notification cannot take a new command",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const updatedAt={toMillis:()=>20};
  app.station({updatedAt,role:"out"});
  watch.assigned(updatedAt);
  await app.check();
  assert.match(app.gate,/通過方向/);
  const old=testCommand();
  app.command(old);
  await watch.notify(old.id,old);
  assert.deepEqual(app.executions,[]);
  assert.equal(old.state,"issued");
  assert.equal(app.heartbeats.length,2);
});
test("an expired command is ignored using authenticated server times",async()=>{
  const app=station();
  app.station({updatedAt:15,lastSeen:{toMillis:()=>130000}});
  app.command({...testCommand(),issuedAt:{toMillis:()=>10000}});
  let writes=0;
  app.fakeServer.updateStationCommand=async()=>{writes++;return false;};
  await app.commandCheck();
  assert.equal(writes,0);
});
test("finished days can still report the final state while disallowing new commands",async()=>{
  const app=station();
  await app.commandCheck();
  app.control({version:2,closed:Date.now(),paused:true});
  await app.commandCheck();
  assert.equal(app.paired,false);
  assert.equal(app.heartbeats.at(-1).configVersion,2);
  assert.equal(app.heartbeats.at(-1).alert,"paused");
  app.station({status:"revoked"});
  await app.check();
  assert.equal(app.heartbeats.length,2);
});
test("current counts sync before the backlog, and a late trial response cannot confirm live data",async()=>{
  const app=station(), order=[];
  const reached=Promise.withResolvers(),page=Promise.withResolvers();
  let trial=true;
  const read=app.fakeServer.readCounterStation;
  app.fakeServer.readCounterStation=async id=>{
    if(id==="previous"){order.push("previous");return null;}
    return read();
  };
  app.fakeServer.readCounterConfig=async(_id,mode)=>({version:trial?1:2,closed:null,verified:false,
    opened:mode==="test"?100:trial?null:200,paused:(mode==="test")!==trial});
  app.fakeServer.serverClock=async()=>Date.now();
  app.fakeServer.pullOperations=async(_id,mode)=>{
    order.push(mode);
    if(mode==="test"){reached.resolve();return page.promise;}
    return {rows:[]};
  };
  app.setStore({ledger:async()=>[{eventId:"previous",mode:"live",synced:false}],mergeLedger:async()=>{}});
  const old=app.sync();
  await reached.promise;
  trial=false;
  await app.check();
  page.resolve({rows:[]});
  assert.equal(await old,false);
  assert.match(app.element("ledgerState").textContent,/本番.*同期未確認/);
  assert.equal(await app.sync(),true);
  assert.deepEqual(order,["test","live","previous"]);
});

test("an arriving push beats an older empty poll even when both resolve together",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const started=Promise.withResolvers(),past=Promise.withResolvers();
  app.fakeServer.readStationCommand=()=>{started.resolve();return past.promise;};
  const checking=app.commandCheck();
  await started.promise;
  const cmd=testCommand("at-boundary");
  app.command(cmd);
  past.resolve(null);
  await watch.notify(cmd.id,{...cmd});
  await checking;
  assert.equal(cmd.state,"finished");
  assert.deepEqual(app.executions,["pause"]);
});
test("a late claim with a lost interruption reply is recovered without executing the action",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const cmd=testCommand("offline-after-claim");
  app.command(cmd);
  const claim=Promise.withResolvers(),attempted=Promise.withResolvers();
  const update=app.fakeServer.updateStationCommand;
  let lost=true;
  app.fakeServer.updateStationCommand=async(...args)=>{
    if(args[2]===undefined)await claim.promise;
    if(args[2]==="interrupted"&&lost){lost=false;attempted.resolve();throw Error("offline");}
    return update(...args);
  };
  const response=watch.notify(cmd.id,{...cmd});
  [...app.timers].find(t=>t.ms===15000).fn();
  await response;
  claim.resolve();
  await attempted.promise;
  await app.commandCheck();
  assert.equal(cmd.state,"finished");
  assert.equal(cmd.result,"interrupted");
  assert.deepEqual(app.executions,[]);
});
function passageFor(app){
  return {...app.capture(Date.now(),"auto"),id:"ledger:local",kind:"passage",synced:false};
}
test("a revoked station can save its unsent records without sending them or reopening the camera",async()=>{
  const app=station(),local=passageFor(app);
  app.setStore({ledger:async()=>[local,{...local,eventId:"previous"}]});
  let pushes=0;
  app.fakeServer.pushOperations=async()=>{pushes++;};
  await app.check();
  assert.equal(app.element("releaseBackup").hidden,true);
  app.station({status:"revoked"});
  await app.sync();
  assert.equal(app.paired,false);
  assert.equal(pushes,0);
  assert.equal(local.synced,false);
  assert.equal(app.element("releaseBackup").hidden,false);
  assert.match(app.element("releaseBackup").textContent,/未同期記録 1件/);
});
test("a failed upload keeps the local passage pending but still pulls the other station's counts",async()=>{
  const app=station();
  const local=passageFor(app),other={...local,id:"ledger:remote",station:"out",direction:"out",device:"outside"};
  const rows=[local];
  app.setStore({ledger:async()=>rows,mergeLedger:async page=>{for(const row of page){
    const old=rows.find(r=>r.id===row.id);if(old)old.synced=true;else rows.push({...row,synced:true});
  }}});
  let fail=true;
  app.fakeServer.serverClock=async()=>Date.now();
  app.fakeServer.pushOperations=async()=>{if(fail)throw Error("upload failed");};
  app.fakeServer.pullOperations=async()=>({rows:[other]});
  assert.equal(await app.sync(),false);
  assert.equal(local.synced,false);
  assert.equal(rows.length,2);
  assert.match(app.element("ledgerState").textContent,/未同期 1件/);
  fail=false;
  assert.equal(await app.sync(),true);
  assert.equal(local.synced,true);
  assert.equal(rows.length,2);
});
test("a queue from an inaccessible past event cannot mark the current day's successful transfer as failed",async()=>{
  const app=station();
  const old={...passageFor(app),eventId:"previous"};
  app.setStore({ledger:async()=>[old],mergeLedger:async()=>{}});
  const read=app.fakeServer.readCounterStation;
  app.fakeServer.readCounterStation=async day=>{if(day==="previous")throw Error("previous unavailable");return read();};
  app.fakeServer.serverClock=async()=>Date.now();
  app.fakeServer.pullOperations=async()=>({rows:[]});
  assert.equal(await app.sync(),true);
  assert.equal(old.synced,false);
  assert.match(app.element("ledgerState").textContent,/別の開催日|別の運用/);
  assert.match(app.element("ledgerState").textContent,/未同期 1件/);
});

test("disconnect immediately invalidates online status, including delayed responses, without stopping approved offline counting",async()=>{
  const app=station(), read=Promise.withResolvers(),reached=Promise.withResolvers();
  app.setStore({ledger:async()=>[],mergeLedger:async()=>{}});
  app.fakeServer.serverClock=async()=>Date.now();
  app.fakeServer.pullOperations=async()=>({rows:[]});
  await app.sync();
  assert.match(app.element("ledgerState").textContent,/同期 オンライン/);
  app.fakeServer.pullOperations=async()=>{reached.resolve();return read.promise;};
  const pending=app.sync();
  await reached.promise;
  app.navigator.onLine=false;app.emit("offline");
  assert.match(app.element("ledgerState").textContent,/通信 オフライン/);
  read.resolve({rows:[]});
  assert.equal(await pending,false);
  assert.match(app.element("ledgerState").textContent,/同期 オフライン/);
  assert.equal(app.gate,"");
  app.navigator.onLine=true;app.emit("online");
  assert.ok([...app.timers].some(t=>t.ms===0));
  assert.equal(await app.sync(),true);
  assert.match(app.element("ledgerState").textContent,/同期 オンライン/);
});
test("returning to the foreground retrieves a command ignored while hidden exactly once",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const cmd=testCommand("background");
  app.command(cmd);
  app.document.hidden=true;
  await watch.notify(cmd.id,{...cmd});
  assert.equal(cmd.state,"issued");
  app.document.hidden=false;
  app.emit("visibilitychange");
  await [...app.timers].find(t=>t.ms===0).fn();
  await app.commandCheck();
  assert.equal(cmd.state,"finished");
  assert.deepEqual(app.executions,["pause"]);
});
test("a manager release during a pending command claim stops execution and clears offline approval",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const cmd=testCommand("revoked");
  const delayed=Promise.withResolvers(),started=Promise.withResolvers();
  app.command(cmd);
  const update=app.fakeServer.updateStationCommand;
  app.fakeServer.updateStationCommand=async(...args)=>{
    if(args[2]===undefined){started.resolve();await delayed.promise;}
    return update(...args);
  };
  const receiving=watch.notify(cmd.id,{...cmd});
  await started.promise;
  watch.release();
  delayed.resolve();
  await receiving;
  assert.equal(app.paired,false);
  assert.deepEqual(app.executions,[]);
  assert.equal(station({...Object.fromEntries(app.values),offline:true}).paired,false);
});
test("a failure on result delivery is retried after reloading without repeating the operation",async()=>{
  const {app,watches:[watch]}=await remoteStation();
  const cmd=testCommand("saved");
  app.command(cmd);
  app.disconnectAck(true);
  await watch.notify(cmd.id,{...cmd});
  assert.deepEqual(app.executions,["pause"]);
  assert.equal(cmd.state,"running");
  const fresh=station(Object.fromEntries(app.values));
  fresh.station({updatedAt:15});
  fresh.command(cmd);
  await fresh.commandCheck();
  assert.equal(cmd.state,"finished");
  assert.equal(cmd.result,"ok");
  assert.deepEqual(fresh.executions,[]);
});

test("after a backlog is delivered the manager receives a zero-pending heartbeat promptly",async()=>{
  const app=station(),row=passageFor(app);
  app.setStore({ledger:async()=>[row],mergeLedger:async page=>{if(page.length)row.synced=true;}});
  app.fakeServer.serverClock=async()=>Date.now();
  app.fakeServer.pushOperations=async()=>{throw Error("dropped");};
  app.fakeServer.pullOperations=async()=>({rows:[]});
  await app.sync();
  app.window.counterLedger.reportCameraState();
  await app.commandCheck();
  assert.equal(app.heartbeats.at(-1).pending,1);
  app.fakeServer.pushOperations=async()=>{};
  assert.equal(await app.sync(),true);
  await app.check();
  assert.equal(app.heartbeats.at(-1).pending,0);
});

test("parallel startup loads the communication module once and a timed out import cannot replace a retry",async()=>{
  const app=station(),slow=Promise.withResolvers();
  let attempts=0;
  app.fakeServer.loadModule=()=>++attempts===1?slow.promise:Promise.resolve(app.fakeServer);
  const both=Promise.allSettled([app.api(),app.api()]);
  assert.equal(attempts,1);
  [...app.timers].find(t=>t.ms===15000).fn();
  assert.deepEqual((await both).map(item=>item.status),["rejected","rejected"]);
  assert.equal(await app.api(),app.fakeServer);
  slow.resolve({obsolete:true});
  await slow.promise;
  assert.equal(await app.api(),app.fakeServer);
  assert.equal(attempts,2);
});

test("automatic bursts share verified controls only with a healthy watcher, manual sync always rechecks",async()=>{
  const app=station();
  let reads=0, pulls=0, fail;
  const read=app.fakeServer.readCounterStation;
  app.fakeServer.readCounterStation=async id=>{reads++;return read(id);};
  app.fakeServer.watchStationRelease=async(_day,_device,_stop,_change,_issue,failed)=>{
    fail=failed;
    return ()=>{};
  };
  app.setStore({ledger:async()=>[]});
  app.fakeServer.serverClock=async()=>Date.now();
  app.fakeServer.pullOperations=async()=>{pulls++;return {rows:[]};};
  for(let i=0;i<10;i++)assert.equal(await app.sync(true),true);
  assert.equal(reads,1);
  assert.equal(pulls,10);
  assert.equal(await app.sync(),true);
  assert.equal(reads,2);
  fail();
  app.station({status:"revoked"});
  assert.equal(await app.sync(true),undefined);
  assert.equal(reads,3);
  assert.equal(pulls,11);
  assert.equal(app.paired,false);
});

test("a restarted reception pulls only after the page committed to the local ledger",async()=>{
  const indexedDB=new IDBFactory();
  const cursor={seconds:321,nanoseconds:123,id:"ledger:one"};
  for(let run=0;run<2;run++){
    const store=await openRecordStore({indexedDB});
    const app=station();
    app.setStore(store);
    app.fakeServer.serverClock=async()=>Date.now();
    app.fakeServer.pullOperations=async(eventId,mode,after)=>{
      assert.deepEqual(after,run===0?undefined:cursor);
      return after?{rows:[],cursor:after}:{rows:[{eventId,mode,id:cursor.id,kind:"passage",
        direction:"in",person:"visitor",at:1,rawAt:1,device:"other"}],cursor};
    };
    assert.equal(await app.sync(true),true);
    assert.equal(app.window.counterLedger.summary().entries,1);
    store.close();
  }
});
