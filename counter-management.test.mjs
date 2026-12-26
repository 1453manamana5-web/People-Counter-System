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
  .replace(/await import\('\.\/counter-sync\.js\?v=\d+&try=' \+ remoteAttempts\+\+\)/,"fakeServer");

function station(initial = {}) {
  const settings = {eventId:"81111111-1111-4111-8111-111111111119_2026-11-24",mode:"live",role:"in",opened:0,closed:null,verified:false};
  const values = new Map(Object.entries({
    "pcs-counter-ledger-settings-v1":JSON.stringify(settings),
    "pcs-counter-device-v1":JSON.stringify("12345678-1234-1234-1234-123456789abc"),
    ...initial,
  }));
  const nodes = new Map(), notices = [], timers = new Set();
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
    URLSearchParams,fakeServer,document:{getElementById:element,hidden:false,addEventListener(){}},navigator:{onLine:initial.offline!==true},
    setTimeout(fn,ms) {const id={fn,ms};timers.add(id);return id;},clearTimeout:id=>timers.delete(id),
    setInterval:()=>0,window:{location:{search:initial.search||""},addEventListener(){},dispatchEvent(e){notices.push(e.type);},counterStationAction:async action=>{executions.push(action);return "ok";}},
    localStorage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)},
  });
  vm.runInContext(source+"\nglobalThis.measure=()=>refreshClock(settings,fakeServer);globalThis.check=()=>checkStation(settings,fakeServer);\nglobalThis.commandCheck=async()=>{lastCommandPoll=-Infinity;await checkStation(settings,fakeServer);await stationCommandFlight?.catch(()=>{});};",context);
  return {
    get gate() {return context.window.counterLedger.captureBlockReason();},get paired(){return context.window.counterLedger.paired();},
    measure:context.measure,capture:context.window.counterLedger.capture,refreshStart:context.window.counterLedger.refreshStart,fakeServer,timers,check:context.check, commandCheck:context.commandCheck, element, values, heartbeats, notices, executions,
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
