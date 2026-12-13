'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const projectId='demo-people-counter-rebuild', eventId='festival', host='127.0.0.1';
const config={apiKey:'demo-key',projectId,authDomain:projectId+'.firebaseapp.com'};
(async()=>{
 const hub=await fetch('http://127.0.0.1:4400/emulators',{signal:AbortSignal.timeout(2500),redirect:'error'}).then(r=>r.json());
 for(const [name,port] of [['firestore',8080],['auth',9099]]){
  assert.equal(hub[name]?.host,host);assert.equal(+hub[name]?.port,port);
 }
 process.env.FIREBASE_AUTH_EMULATOR_HOST=host+':9099';
 process.env.FIRESTORE_EMULATOR_HOST=host+':8080';
 process.env.GCLOUD_PROJECT=process.env.GOOGLE_CLOUD_PROJECT=projectId;
 const aa=require('firebase-admin/app'),fs=require('firebase-admin/firestore');
 const fixture=aa.initializeApp({projectId},'isolated-demo-fixture');
 const root=fs.getFirestore(fixture);
 const [apps,auth,db,{createSparkApi}]=await Promise.all([import('firebase/app'),import('firebase/auth'),import('firebase/firestore'),import('../public/spark-firestore.mjs')]);
 const sessions=[];
 async function device(name){
  const app=apps.initializeApp(config,name+'-'+randomUUID());
  const a=auth.getAuth(app),d=db.getFirestore(app);
  auth.connectAuthEmulator(a,'http://127.0.0.1:9099',{disableWarnings:true});db.connectFirestoreEmulator(d,host,8080);
  sessions.push([app,d]);
  const account=(await auth.signInAnonymously(a)).user;
  return {uid:account.uid,api:createSparkApi({sdk:db,db:d,auth:a,eventId})};
 }
 const code=x=>String(x?.code??'').split('/').at(-1);
 const action=(person,name,input={})=>person.api.call(name,input);
 try{
  const [manager,reception,legacy]=await Promise.all(['manager','reception','legacy'].map(device));
  const ts=fs.Timestamp.now();
  const devices=root.collection('rebuildSessions').doc(eventId).collection('devices');
  await devices.doc(manager.uid).set({uid:manager.uid,label:'Demo admin',role:'admin',status:'approved',requestedAt:ts,decidedAt:ts,decidedBy:manager.uid});
  await root.collection('counterManagers').doc(legacy.uid).set({name:'Old',role:'admin',enabled:true});
  await assert.rejects(legacy.api.state(),e=>code(e)==='permission-denied');
  await assert.rejects(reception.api.state(),e=>code(e)==='permission-denied');
  assert.equal((await action(reception,'deviceStatus')).device,null);
  const initial=await manager.api.state();assert.equal(initial.event.inside,0);
  await manager.api.control({status:'open',name:'Fixture Hall',capacity:90});
  await action(reception,'requestDevice',{label:'Entrance Tablet'});
  assert.equal((await action(reception,'deviceStatus')).device.status,'pending');
  const list=(await action(manager,'listDevices')).items;
  assert.ok(list.some(e=>e.uid===reception.uid&&e.status==='pending'));
  await assert.rejects(reception.api.state(),e=>code(e)==='permission-denied');
  await action(manager,'decideDevice',{uid:reception.uid,status:'approved',role:'operator'});
  assert.equal((await reception.api.state()).role,'operator');
  const op={id:randomUUID(),kind:'in',amount:2,parent:null};
  const done=await Promise.all([reception.api.record(op),reception.api.record(op)]);
  for(const result of done){assert.equal(result.opId??result.ackId,op.id);assert.equal(result.event.inside,2);}
  const out={id:randomUUID(),kind:'out',amount:1,parent:null};
  assert.equal((await reception.api.record(out)).event.inside,1);
  assert.equal((await reception.api.record({id:randomUUID(),kind:'undo',amount:1,parent:out.id})).event.inside,2);
  assert.equal((await manager.api.history()).items.length,3);
  await assert.rejects(reception.api.history(),e=>code(e)==='permission-denied');
  await action(manager,'decideDevice',{uid:reception.uid,status:'revoked',role:'none'});
  assert.equal((await action(reception,'deviceStatus')).device.status,'revoked');
  await assert.rejects(reception.api.state(),e=>code(e)==='permission-denied');
  await action(manager,'decideDevice',{uid:reception.uid,status:'approved',role:'viewer'});
  assert.equal((await reception.api.state()).role,'viewer');
  await assert.rejects(reception.api.record({id:randomUUID(),kind:'in',amount:1,parent:null}),e=>code(e)==='permission-denied');
  console.log('PASS: new anonymous device request, admin approval, count/duplicate/undo/history, revoke and read-only. Old grants do not carry over. No Cloud Functions or billing.');
 }finally{
  await Promise.all(sessions.map(async ([a,d])=>{await db.terminate(d);await apps.deleteApp(a);}));
  await aa.deleteApp(fixture);
 }
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
