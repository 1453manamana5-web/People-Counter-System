import test from "node:test";
import assert from "node:assert/strict";
import {IDBFactory,IDBObjectStore} from "fake-indexeddb";
import {openRecordStore} from "./counter-app/public/people-counter/records.mjs";
import {analyze,createLiveAnalysis} from "./counter-app/public/people-counter/ledger.mjs";
import {configurePreview,adjustGeometry} from "./counter-app/public/people-counter/preview.mjs";

const scope={eventId:"school",mode:"live"};
const row=(id,at)=>({...scope,id,kind:"passage",device:"camera",at,rawAt:at,
  source:"auto",direction:"in",person:"visitor",synced:true});

test("steady-state camera, counting, display and upload do not scan the store",async t=>{
  const store=await openRecordStore({indexedDB:new IDBFactory()});
  t.after(()=>store.close());
  const reads=t.mock.method(IDBObjectStore.prototype,"getAll");
  const session=store.initial.session;
  assert.ok(await store.acquireLease("owner",session,100));
  const before=await store.ledgerSnapshot();
  for(let i=0;i<20;i++) {
    assert.ok(await store.renewLease("owner",session,110+i));
    const result=await store.append({type:"auto",delta:1,owner:"owner",now:120+i,expectedSession:session,
      passage:row("temporary",120+i)});
    assert.equal(result.snapshot.total,i+1);
    assert.equal((await store.read()).total,i+1);
  }
  const pending=await store.ledgerSnapshot();
  assert.equal(before.length,0);
  assert.equal(pending.length,20);
  await store.mergeLedger(pending);
  await store.releaseLease("owner");
  assert.ok(pending.every(item=>!item.synced));
  const after=await store.ledgerSnapshot();
  assert.ok(after.every(item=>item.synced));
  assert.equal(reads.mock.callCount(),0);
  assert.deepEqual(after,await store.ledger());
});

test("a second tab invalidates the ledger snapshot and a failed merge rolls back its cursor",async t=>{
  const indexedDB=new IDBFactory();
  const a=await openRecordStore({indexedDB}), b=await openRecordStore({indexedDB});
  t.after(()=>{a.close();b.close();});
  const first=row("ledger:a",1), second=row("ledger:b",2);
  const cursor={seconds:5,nanoseconds:1,id:first.id};
  await a.mergeLedger([first],{...scope,cursor});
  assert.deepEqual(await b.ledgerSnapshot(),[first]);
  assert.equal(await b.readCursor("school","test"),undefined);
  assert.equal(await b.readCursor("another","live"),undefined);
  await assert.rejects(b.mergeLedger([second,{...first,at:99}],{...scope,cursor:{...cursor,seconds:9}}),/同一ID/);
  assert.deepEqual(await a.readCursor("school","live"),cursor);
  assert.deepEqual(await a.ledger(),[first]);
  await assert.rejects(a.mergeLedger([second],{...scope,cursor}),/同期位置/);
  assert.deepEqual(await a.ledgerSnapshot(),[first]);
  await b.addLedger({...second,synced:false});
  assert.deepEqual(await a.ledgerSnapshot(),await b.ledger());
  await a.mergeLedger([second]);
  assert.deepEqual(await b.ledgerSnapshot(),[first,second]);
});

test("live clock ticks preserve totals, future passages, negative occupancy and pending warnings",()=>{
  const context={...scope,opened:10,closed:null};
  const rows=[{...row("a",20),direction:"out"},row("b",50),row("c",100)];
  const at=createLiveAnalysis(rows,context);
  assert.equal(at(20).timeline,at(40).timeline);
  for(const now of [40,49,50,75,100,200,5,12,20,100]) {
    assert.deepEqual(at(now),analyze(rows,{...context,now}));
  }
  const pending=[{...row("queued",10),synced:false}];
  const read=createLiveAnalysis(pending,context);
  for(const now of [300010,300011])assert.deepEqual(read(now),analyze(pending,{...context,now}));
});

test("video sharing constrains only the sender and tolerates unsupported browser controls",async()=>{
  const params={encodings:[{}, {maxBitrate:400000,maxFramerate:10,scaleResolutionDownBy:3}]};
  let sent;
  await configurePreview({getParameters:()=>params,track:{getSettings:()=>({width:1080,height:1920})},
    setParameters:async values=>{sent=values;}});
  assert.deepEqual(sent.encodings,[{maxBitrate:900000,maxFramerate:15,scaleResolutionDownBy:2},
    {maxBitrate:400000,maxFramerate:10,scaleResolutionDownBy:3}]);
  await configurePreview({getParameters:()=>params,setParameters:async()=>{throw Error("unsupported");}});
});

test("a direct camera adjustment restores the previous measurement state even on rejection",()=>{
  const transitions=[];
  let paused=false,settings={first:30,second:70};
  const camera={paused:()=>paused,read:()=>settings,pause:value=>{paused=value;transitions.push(value);return true},
    apply:value=>{assert.ok(paused);if(value.first>48)return false;settings=value;return true}};
  assert.deepEqual(adjustGeometry(camera,{first:34}),{saved:true,restored:true});
  assert.deepEqual(settings,{first:34,second:70});
  assert.deepEqual(transitions,[true,false]);
  assert.deepEqual(adjustGeometry(camera,{first:90}),{saved:false,restored:true});
  assert.equal(paused,false);
  paused=true;
  assert.equal(adjustGeometry(camera,{second:68}).saved,true);
  assert.equal(adjustGeometry(camera,{unknown:5}).saved,false);
  assert.equal(paused,true);
  assert.deepEqual(transitions,[true,false,true,false]);
  paused=false;
  assert.throws(()=>adjustGeometry({...camera,apply:()=>{throw Error("failed")}}, {first:33}));
  assert.equal(paused,false);
});
