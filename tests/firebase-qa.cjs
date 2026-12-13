'use strict';
// Runs the real callable and counter logic with in-memory SDK substitutes.
// No project credentials, network, emulator, Firebase packages or real records.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const fnDir = path.join(ROOT, 'functions');
const eventId = 'festival-qa';
const EVENT = 'events/' + eventId;
const MEMBERS = EVENT + '/members/';
const OPS = EVENT + '/operations/';
const ACTORS = Object.freeze({manager:'admin', gateA:'operator', gateB:'operator', reader:'viewer'});
const copy = value => structuredClone(value);

class Ref {
  constructor(name) { this.path=name; this.id=name.split('/').at(-1); }
  collection(key) { return new Collection(this.path+'/'+key); }
}
class Collection {
  constructor(name) { this.path=name; }
  doc(key) { return new Ref(this.path+'/'+key); }
  orderBy(key, direction) { return {limit:n=>({query:this.path+'/',key,direction,n})}; }
}
function snapshot(data, ref) {
  const value = copy(data.get(ref.path));
  return {id:ref.id, ref, exists:value!==undefined, data:()=>copy(value), get:key=>value?.[key]};
}
function inMemoryDb() {
  let version=0;
  let store = new Map([[EVENT,{name:'QA ホール',capacity:0,status:'open',entries:0,exits:0,inside:0,revision:0}]]);
  for(const [uid,role] of Object.entries(ACTORS)) store.set(MEMBERS+uid,{role,enabled:true,latest:null});
  const db = {
    doc:p=>new Ref(p), collection:p=>new Collection(p), retries:0,
    all:prefix=>[...store].filter(([k])=>k.startsWith(prefix)).map(([,v])=>copy(v)),
    value:key=>copy(store.get(key)),
    change:(key,patch)=>{ store.set(key,{...store.get(key),...copy(patch)}); version++; },
    async runTransaction(run) {
      // Simulated serializable commits: any intervening write restarts this read-set.
      // Intentionally more conservative than Firestore, not a replica of its timing.
      for(let attempt=0;attempt<20;attempt++){
        const start=version;
        const data=copy(store);
        let writing=false;
        const tx={
          async get(target){
            assert.equal(writing,false,'reads must occur before writes in a transaction');
            if(target.query){
              const docs=[...data.keys()].filter(k=>k.startsWith(target.query)&&!k.slice(target.query.length).includes('/'))
                .map(k=>snapshot(data,new Ref(k)))
                .sort((a,b)=>(a.get(target.key)-b.get(target.key))*(target.direction==='desc'?-1:1))
                .slice(0,target.n);
              return {docs, size:docs.length, empty:docs.length===0};
            }
            return snapshot(data,target);
          },
          getAll(...refs){return Promise.all(refs.map(r=>tx.get(r)));},
          create(ref,obj){writing=true; assert(!data.has(ref.path),'record already exists'); data.set(ref.path,copy(obj));return tx;},
          update(ref,patch){writing=true; assert(data.has(ref.path),'record missing'); data.set(ref.path,{...data.get(ref.path),...copy(patch)});return tx;},
          set(ref,value,options){writing=true; data.set(ref.path,{...(options?.merge?data.get(ref.path):{}),...copy(value)});return tx;}
        };
        const result=await run(tx);
        if(db.beforeCommit){const hook=db.beforeCommit;db.beforeCommit=null;hook();}
        if(start!==version){db.retries++;continue;}
        if(writing) {store=data;version++;}
        return result;
      }
      throw new Error('mock conflict budget exhausted');
    }
  };
  return db;
}
class HttpsError extends Error {
  constructor(code,message,details){ super(message);this.code=code;this.details=details; }
}
function setup(){
  const db=inMemoryDb();
  const module={exports:{}};
  let options;
  const stubs={
    'firebase-admin/app':{initializeApp(){},getApps:()=>[]},
    'firebase-admin/firestore':{getFirestore:()=>db},
    'firebase-functions/v2/https':{onCall:(opts,handler)=>{options=opts;return handler;},HttpsError},
    './counter.cjs':require(path.join(fnDir,'counter.cjs'))
  };
  const filename=path.join(fnDir,'index.cjs');
  const wrapper=vm.compileFunction(fs.readFileSync(filename,'utf8'),['exports','require','module','__filename','__dirname'],{filename});
  wrapper(module.exports,key=>{assert(Object.hasOwn(stubs,key),'Add an explicit stub for '+key);return stubs[key];},module,filename,fnDir);
  const callable=module.exports.counterApi;
  assert.equal(typeof callable,'function');
  const request=(uid,action='state',input={})=>callable({auth:uid?{uid}:null,data:{eventId,action,input}});
  const record=(uid,input)=>request(uid,'record',input);
  return {db,request,record,options};
}
const move=(kind,amount=1,parent=null)=>({id:randomUUID(),kind,amount,parent});
const totals=s=>[s.event.entries,s.event.exits,s.event.inside,s.event.revision];
const denied=p=>assert.rejects(p,{code:'permission-denied'});

test('callable: viewer can read state, disabled and unknown accounts cannot start',async()=>{
  const {request,db,options}=setup();
  assert.equal([options?.region].flat().includes('asia-northeast1'),true);
  const s=await request('reader');
  assert.equal(s.role,'viewer'); assert.equal(s.uid,'reader'); assert.deepEqual(totals(s),[0,0,0,0]);
  await assert.rejects(request(null),{code:'unauthenticated'});
  await denied(request('unknown'));
  db.change(MEMBERS+'gateA',{enabled:false}); await denied(request('gateA'));
});
test('permissions: operator records only; viewer cannot write; admin can read history',async()=>{
  const {request,record,db}=setup();
  await denied(record('reader',move('in')));
  await denied(request('gateA','control',{status:'closed'}));
  await denied(request('gateA','history')); await denied(request('reader','history'));
  assert.equal((await request('manager','history')).items.length,0);
  assert.equal(db.value(EVENT).revision,0);
});
test('concurrent retries with one operation id create exactly one ledger row',async()=>{
  const {record,db}=setup();const op=move('in',3);
  const r=await Promise.all([record('gateA',op),record('gateA',copy(op))]);
  assert.equal(db.all(OPS).length,1);assert.ok(db.retries>0,'conflict must be simulated');
  for(const x of r){assert.equal(x.opId,op.id);assert.deepEqual(totals(x),[3,0,3,1]);}
  await assert.rejects(record('gateA',{...op,amount:4}),{code:'already-exists'});
  assert.equal(db.value(EVENT).inside,3);
});
test('two stations and one remaining visitor: only one exit is committed',async()=>{
  const {record,db}=setup();await record('gateA',move('in'));
  const out=await Promise.allSettled([record('gateA',move('out')),record('gateB',move('out'))]);
  assert.equal(out.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(out.find(x=>x.status==='rejected')?.reason.code,'failed-precondition');
  assert.equal(db.value(EVENT).inside,0);assert.equal(db.all(OPS).length,2);
});
test('stale undo, wrong owner and mismatched amount never alter the actual latest count',async()=>{
  const {record,request,db}=setup();const a=move('in',1),b=move('in',3);
  await record('gateA',a);await record('gateA',b);
  for(const [uid,op] of [['gateA',move('undo',1,a.id)],['gateB',move('undo',3,b.id)],['gateA',move('undo',2,b.id)]])
    await assert.rejects(record(uid,op),{code:'failed-precondition'});
  assert.equal(db.value(EVENT).inside,4);
  const cancel=move('undo',3,b.id);
  const r=await record('gateA',cancel);
  assert.equal(r.opId,cancel.id);assert.equal(r.latest,null);assert.deepEqual(totals(r),[1,0,1,3]);
  assert.equal(db.value(OPS+b.id).undoneBy,cancel.id);
  await record('gateA',cancel);
  await assert.rejects(record('gateA',move('undo',3,b.id)),{code:'failed-precondition'});
  assert.deepEqual(totals(await request('manager')),[1,0,1,3]);
});
test('membership revocation during transaction is rechecked on retry',async()=>{
  const {db,record}=setup();db.beforeCommit=()=>db.change(MEMBERS+'gateB',{enabled:false});
  await denied(record('gateB',move('in')));
  assert.equal(db.value(EVENT).inside,0);assert.equal(db.all(OPS).length,0);assert.ok(db.retries>0);
});
test('lost acknowledgement: repeat after closure is safe but no new operations allowed',async()=>{
  const {request,record,db}=setup();const op=move('in',2);await record('gateA',op);
  await request('manager','control',{name:'会場A',capacity:1,status:'closed'});
  const s=await record('gateA',op);assert.equal(s.opId,op.id);assert.equal(s.event.status,'closed');
  assert.equal(s.event.inside,2);assert.equal(s.event.name,'会場A');
  await assert.rejects(record('gateB',move('in')),{code:'failed-precondition'});
  await request('manager','control',{status:'open',name:'会場A',capacity:1});
  const over=await record('gateB',move('in'));assert.equal(over.event.inside,3);
  assert.equal(db.all(OPS).length,2);
});
test('role loss also protects an acknowledged retry; restored access can reconcile it',async()=>{
  const {db,record}=setup();const op=move('in',2);await record('gateA',op);
  db.change(MEMBERS+'gateA',{role:'viewer'});await denied(record('gateA',op));
  db.change(MEMBERS+'gateA',{role:'operator'});const again=await record('gateA',op);
  assert.equal(again.opId,op.id);assert.deepEqual(totals(again),[2,0,2,1]);
});
test('out-of-range quantities are refused, amount 50 and exact exit undo are handled',async()=>{
  const {record,db}=setup();
  for(const n of [0,-1,1.5,51])await assert.rejects(record('gateA',move('in',n)),{code:'invalid-argument'});
  assert.equal(db.all(OPS).length,0);await record('gateA',move('in',50));
  const out=move('out',50);await record('gateB',out);
  const restored=await record('gateB',move('undo',50,out.id)); assert.deepEqual(totals(restored),[50,0,50,3]);
});
test('failed commit leaves event, ledger and latest untouched; retry still works',async()=>{
  const {db,record,request}=setup();const op=move('in',2);
  db.beforeCommit=()=>{throw new HttpsError('unavailable','simulated local write failure');};
  await assert.rejects(record('gateA',op));
  const s=await request('gateA');assert.equal(s.latest,null);assert.deepEqual(totals(s),[0,0,0,0]);assert.equal(db.all(OPS).length,0);
  assert.deepEqual(totals(await record('gateA',op)),[2,0,2,1]);
});
test('history is newest-first and flags truncation beyond 100 confirmed entries',async()=>{
  const {request,record}=setup();let last;
  for(let i=1;i<=101;i++){last=move('in');await record('gateA',last);}
  const h=await request('manager','history');
  assert.equal(h.truncated,true);assert.equal(h.items.length,100);assert.equal(h.items[0].id,last.id);
  assert.equal(h.items[0].inside,101);assert.equal(h.items.at(-1).inside,2);
  assert.equal(typeof h.items[0].at,'number');
});

test('unreadable or inconsistent event never turns into a physical zero count',async()=>{
  const {db,request,record}=setup();
  db.change(EVENT,{entries:4,exits:1,inside:0});
  await assert.rejects(request('gateA'),{code:'failed-precondition'});
  await assert.rejects(record('gateA',move('in')),{code:'failed-precondition'});
  assert.equal(db.all(OPS).length,0);
});
test('admin changes have a separate audit trail, and repeated identical saves are a no-op',async()=>{
  const {request,db}=setup(); const save={status:'open',capacity:70,name:'数える会場'};
  const a=await request('manager','control',save), b=await request('manager','control',save);
  assert.equal(a.event.revision,1);assert.equal(b.event.revision,1);
  const controls=db.all(EVENT+'/controls/');assert.equal(controls.length,1);
  assert.equal(controls[0].after.capacity,70);assert.equal(controls[0].before.capacity,0);
  assert.equal((await request('manager','history')).items.length,0);
});
test('undoing an entry already balanced by a different station cannot make occupancy negative',async()=>{
  const {record,request}=setup();const op=move('in');
  await record('gateA',op);await record('gateB',move('out'));
  await assert.rejects(record('gateA',move('undo',1,op.id)),{code:'failed-precondition'});
  assert.deepEqual(totals(await request('manager')),[1,1,0,2]);
});
test('separate operations commit without loss; replay returns the current count, not its prior snapshot',async()=>{
  const {record,request,db}=setup();const first=move('in',2),second=move('in',4);
  await Promise.all([record('gateA',first),record('gateB',second)]);
  assert.ok(db.retries>0);assert.deepEqual(totals(await request('manager')),[6,0,6,2]);
  const replay=await record('gateA',first);
  assert.deepEqual(totals(replay),[6,0,6,2]);assert.equal(replay.opId,first.id);
  assert.equal((await request('gateB')).latest.id,second.id);
});
