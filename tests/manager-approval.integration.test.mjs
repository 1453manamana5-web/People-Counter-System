import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import * as firestore from "firebase/firestore";
import {load,adapter,dbFor,takeSnapshot} from "./counter-emulator.mjs";

// Run manager approval listeners in a fresh Node worker, separate from
// the station load test and its Firestore gRPC connections.
const managerRequests=(db,uid)=>load("management-app/src/counterManagerRequests.ts",{"../../counter-app/src/managerFirebaseClient":adapter(db,uid)});

test("real modules: manager application reaches the inbox and approval grants access to the original installation", {timeout:45000}, async()=>{
 const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
 try {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>firestore.setDoc(firestore.doc(ctx.firestore(),"counterManagers","approver"),{name:"Admin",role:"admin",enabled:true}));
  const applicantDb=dbFor(env,"applicant"), applicant=managerRequests(applicantDb,"applicant");
  const admin=managerRequests(dbFor(env,"approver"),"approver");
  const watchApplicant=status=>takeSnapshot((next,unavailable)=>applicant.watchOwnManagerRequest("applicant",next,unavailable),row=>row?.status===status);
  const inbox=()=>takeSnapshot(admin.watchPendingManagerRequests,rows=>rows.length===1);
  const incoming=inbox();
  await applicant.requestManagerAccess("applicant"," 受付本部iPad ");
  const [original]=await incoming;
  assert.equal(original.name,"受付本部iPad");
  assert.equal((await watchApplicant("pending")).uid,"applicant");
  await admin.decideManagerRequest(original,"rejected");
  await watchApplicant("rejected");
  await applicant.requestManagerAccess("applicant","本部の管理iPad");
  const [latest]=await inbox();
  await assert.rejects(admin.decideManagerRequest(original,"approved"),/更新されました/);
  const approved=watchApplicant("approved");
  await admin.decideManagerRequest(latest,"approved");
  await approved;
  const grant=await firestore.getDocFromServer(firestore.doc(applicantDb,"counterManagers","applicant"));
  assert.deepEqual(grant.data(),{name:"本部の管理iPad",role:"subAdmin",enabled:true});
  await firestore.getDocsFromServer(firestore.collection(applicantDb,"counterEvents"));
  const deputy={...latest,role:"subAdmin"},leader={...latest,role:"admin"};
  await assert.rejects(applicant.manageMembers("applicant",[deputy],"promoteMember"),/自分以外/);
  await assert.rejects(admin.manageMembers("approver",[{...deputy,name:"別名"}],"removeMember"),/登録が変わり/);
  await admin.manageMembers("approver",[deputy],"promoteMember");
  await firestore.getDocsFromServer(firestore.collection(applicantDb,"counterManagers"));
  await assert.rejects(admin.manageMembers("approver",[deputy],"removeMember"),/登録が変わり/);
  await admin.manageMembers("approver",[leader],"demoteMember");
  await assert.rejects(firestore.getDocsFromServer(firestore.collection(applicantDb,"counterManagers")),{code:"permission-denied"});
  await admin.manageMembers("approver",[deputy],"removeMember");
  await assert.rejects(firestore.getDocsFromServer(firestore.collection(applicantDb,"counterEvents")),{code:"permission-denied"});
  await applicant.requestManagerAccess("applicant","再申請");
  assert.equal((await inbox())[0].name,"再申請");
 } finally {await env.cleanup();}
});

test("two first managers race, hand over once, then the signed-out installation must reapply", {timeout:45000}, async()=>{
 const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
 try {
  await env.clearFirestore();
  const ctx=uid=>{const db=dbFor(env,uid);return {uid,db,api:managerRequests(db,uid)}};
  const devices=[ctx("device1"),ctx("device2")];
  await env.withSecurityRulesDisabled(async admin=>firestore.setDoc(firestore.doc(admin.firestore(),"counterAdministration","initial"),{firstUid:"*"}));
  const results=await Promise.all(devices.map(({uid,api})=>api.claimFirstManager(uid)));
  assert.equal(results.filter(Boolean).length,1);
  const first=devices[results.indexOf(true)], next=devices[results.indexOf(false)];
  const managers=ctx=>firestore.getDocsFromServer(firestore.collection(ctx.db,"counterManagers"));
  assert.equal((await managers(first)).size,1);
  assert.equal(await next.api.claimFirstManager(next.uid),false);
  const approve=async(admin,applicant,name)=>{
   await applicant.api.requestManagerAccess(applicant.uid,name);
   const [request]=await takeSnapshot(admin.api.watchPendingManagerRequests,rows=>rows.length===1);
   await admin.api.decideManagerRequest(request,"approved");
  };
  await approve(first,next,"次の管理者");
  const recipient={uid:next.uid,name:"次の管理者"};
  await assert.rejects(first.api.transferManager(first.uid,{...recipient,name:"違う人"}),/登録が変わりました/);
  await assert.rejects(first.api.transferManager(first.uid,{uid:first.uid,name:"管理者"}),/引き継ぎ元/);
  await assert.rejects(first.api.transferManager("different",recipient),/引き継ぎ元/);
  await first.api.transferManager(first.uid,recipient);
  await assert.rejects(first.api.transferManager(first.uid,recipient),/権限が必要/);
  await assert.rejects(managers(first),{code:"permission-denied"});
  const list=await managers(next);
  assert.deepEqual(list.docs.filter(d=>d.get("enabled")).map(d=>d.id),[next.uid]);
  assert.equal(list.docs.find(d=>d.id===first.uid).get("transferredTo"),next.uid);
  const fresh=ctx("freshSignIn");
  assert.equal(await fresh.api.claimFirstManager(fresh.uid),false);
  await assert.rejects(managers(fresh),{code:"permission-denied"});
  await approve(next,fresh,"元の端末");
  assert.equal((await firestore.getDocFromServer(firestore.doc(fresh.db,"counterManagers",fresh.uid))).get("role"),"subAdmin");
 } finally {await env.cleanup();}
});

test("member approval isolates aggregates, deputy checks and revocation", {timeout:45000}, async()=>{
 const env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}});
 const {doc,setDoc,getDocFromServer,updateDoc,serverTimestamp}=firestore;
 const id="81111111-1111-4111-8111-111111111119",day=id+"_2027-01-01";
 try {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
   const db=ctx.firestore();
   for(const [uid,role] of [["leader","admin"],["staff","subAdmin"]])await setDoc(doc(db,"counterManagers",uid),{enabled:true,role,name:uid});
   await setDoc(doc(db,"counterDays",day),{stage:"open"});
  });
  const a=dbFor(env,"leader"),d=dbFor(env,"staff"),m=dbFor(env,"viewer");
  const admin=managerRequests(a,"leader");
  await managerRequests(m,"viewer").requestManagerAccess("viewer","一般部員テスト");
  const [req]=await takeSnapshot(admin.watchPendingManagerRequests,rows=>rows.length===1);
  await admin.decideManagerRequest(req,"approved","member");
  const read=path=>getDocFromServer(doc(m,path));
  const deny=p=>assert.rejects(p,e=>e.code==="permission-denied");
  assert.equal((await read("counterManagers/viewer")).get("role"),"member");
  const policy={day,counts:true,graph:false,event:false};
  await setDoc(doc(a,"counterPolicy/roles"),policy);
  await deny(setDoc(doc(d,"counterPolicy/roles"),policy));
  await deny(setDoc(doc(m,"counterPolicy/roles"),policy));
  const counts={day,name:"test",entries:3,exits:1,occupancy:2,time:serverTimestamp()};
  await setDoc(doc(a,"counterViews/counts"),counts);
  assert.equal((await read("counterViews/counts")).get("occupancy"),2);
  for(const path of ["counterViews/graph","counterDays/"+day,"counterEvents/"+id,"counterManagers/leader","events/"+day+"/counterRuns/live/operations/row"])await deny(read(path));
  await deny(setDoc(doc(m,"counterViews/counts"),counts));
  await deny(updateDoc(doc(m,"counterManagers/viewer"),{role:"admin"}));
  const create=()=>setDoc(doc(d,"counterEvents",id),{name:"Test",venue:"Hall",updatedByUid:"staff",updatedAt:serverTimestamp()});
  await deny(create());
  await updateDoc(doc(a,"counterPolicy/roles"),{counts:false,graph:true,event:true});
  await create();
  await deny(read("counterViews/counts"));
  await setDoc(doc(a,"counterViews/graph"),{day,name:"test",points:[],time:serverTimestamp()});
  await read("counterViews/graph");
  await updateDoc(doc(a,"counterManagers/viewer"),{role:"subAdmin",updatedAt:serverTimestamp(),updatedByUid:"leader"});
  await read("counterEvents/"+id);
  const change=name=>updateDoc(doc(d,"counterEvents",id),{name,updatedAt:serverTimestamp(),updatedByUid:"staff"});
  await deny(change("【ゴミ箱】Test"));
  await updateDoc(doc(a,"counterPolicy/roles"),{trash:true});
  await change("【ゴミ箱】Test");
  await deny(change("Test"));
  await updateDoc(doc(a,"counterPolicy/roles"),{recover:true,enroll:true});
  await change("Test");
  const applicant=dbFor(env,"candidate");
  await managerRequests(applicant,"candidate").requestManagerAccess("candidate","一般部員");
  const deputy=managerRequests(d,"staff");
  const [pending]=await takeSnapshot(deputy.watchPendingManagerRequests,rows=>rows.length===1);
  await deny(deputy.decideManagerRequest(pending,"approved","subAdmin"));
  await deputy.decideManagerRequest(pending,"approved","member");
  await deny(updateDoc(doc(d,"counterPolicy/roles"),{purge:true}));
  await deny(updateDoc(doc(d,"counterManagers/staff"),{role:"admin"}));
 }finally{await env.cleanup()}
});
