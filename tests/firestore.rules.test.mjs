import test,{before,after,beforeEach} from "node:test";
import {readFileSync} from "node:fs";
import {initializeTestEnvironment,assertSucceeds,assertFails} from "@firebase/rules-unit-testing";
import {doc,getDoc,getDocs,collection,setDoc,updateDoc,writeBatch,serverTimestamp} from "firebase/firestore";
const event="12345678-1234-4234-8234-123456789012", day=event+"_2027-11-14";
const station="12345678-1234-4234-8234-123456789013";
let env;
before(async()=>{env=await initializeTestEnvironment({projectId:"demo-people-counter",firestore:{rules:readFileSync("firestore.rules","utf8")}})});
after(async()=>{await env?.cleanup()});
beforeEach(async()=>{await env.clearFirestore();await env.withSecurityRulesDisabled(async ctx=>{
 const db=ctx.firestore();
 for(const [id,role,enabled] of [["admin","admin",true],["deputy","subAdmin",true],["revoked","admin",false],["unverified","admin",true],["unverifiedDeputy","subAdmin",true],["badRole","other",true]])await setDoc(doc(db,"counterManagers",id),{name:id,role,enabled});
 await setDoc(doc(db,"counterDays",day),{eventId:event,stage:"prepare",version:0});
 await setDoc(doc(db,"events",day,"counterDevices","station"),{name:"entry",device:station,role:"in",status:"pending",requestedAt:new Date(),pairingIssuedAt:new Date()});
})});
const manager=(id="admin")=>env.authenticatedContext(id,{firebase:{sign_in_provider:"anonymous"}}).firestore();
const legacyPassword=(id="admin")=>env.authenticatedContext(id,{email:"legacy@example.test",email_verified:true,firebase:{sign_in_provider:"password"}}).firestore();
const anon=(id="station")=>env.authenticatedContext(id,{firebase:{sign_in_provider:"anonymous"}}).firestore();
test("only approved anonymous manager installations may list events",async()=>{
 for(const db of [manager(),manager("deputy"),manager("unverified"),manager("unverifiedDeputy")])await assertSucceeds(getDocs(collection(db,"counterEvents")));
 for(const db of [manager("revoked"),manager("stranger"),manager("badRole"),anon(),legacyPassword(),env.unauthenticatedContext().firestore()])await assertFails(getDocs(collection(db,"counterEvents")));
});
test("browsers cannot grant or alter privileges unilaterally",async()=>{
 await assertFails(setDoc(doc(manager("stranger"),"counterManagers","stranger"),{name:"stranger",role:"admin",enabled:true}));
 await assertFails(updateDoc(doc(manager("deputy"),"counterManagers","deputy"),{role:"admin"}));
 await assertFails(updateDoc(doc(manager(),"counterManagers","deputy"),{role:"admin"}));
 await assertSucceeds(getDoc(doc(manager("deputy"),"counterManagers","deputy")));
 await assertFails(getDoc(doc(manager("deputy"),"counterManagers","admin")));
});
test("all QR ticket paths remain closed, even for managers",async()=>{
 for(const path of [["events",day,"tickets","t"],["terminals","t"],["terminalInstallations","admin"],["events",day,"receptionRecords","r"]]){
  await assertFails(getDoc(doc(manager(),...path)));await assertFails(setDoc(doc(manager(),...path),{test:true}));
 }
});
test("pending station cannot approve itself; a manager can grant a listed request",async()=>{
 const db=anon(),ref=doc(db,"events",day,"counterDevices","station");
 await assertSucceeds(getDoc(ref));
 await assertFails(updateDoc(ref,{status:"approved"}));
 const deputy=manager("deputy"),unprivileged=writeBatch(deputy), deputyAudit={updatedAt:serverTimestamp(),updatedByUid:"deputy"};
 unprivileged.update(doc(deputy,"events",day,"counterDevices","station"),{status:"approved",...deputyAudit});
 unprivileged.set(doc(deputy,"events",day,"counterAssignments","in"),{uid:"station",...deputyAudit});
 await assertFails(unprivileged.commit());
 const admin=manager(),batch=writeBatch(admin),audit={updatedAt:serverTimestamp(),updatedByUid:"admin"};
 batch.update(doc(admin,"events",day,"counterDevices","station"),{status:"approved",...audit});
 batch.set(doc(admin,"events",day,"counterAssignments","in"),{uid:"station",...audit});
 await assertSucceeds(batch.commit());
});
test("native event and both mode configs can be created together",async()=>{
 const db=manager("deputy"),id="87654321-1234-4234-8234-123456789012",d=id+"_2027-11-15",audit={updatedAt:serverTimestamp(),updatedByUid:"deputy"},batch=writeBatch(db);
 batch.set(doc(db,"counterEvents",id),{name:"test",venue:"room",...audit});
 batch.set(doc(db,"counterDays",d),{eventId:id,date:"2027-11-15",start:"09:00",end:"15:00",stage:"prepare",opened:null,trialOpened:null,closing:null,ended:null,emptyConfirmed:null,finalized:null,version:0,operation:"",...audit});
 for(const mode of ["live","test"])batch.set(doc(db,"events",d,"counterConfig",mode),{opened:null,closed:null,paused:true,verified:false,version:0,...audit});
 await assertSucceeds(batch.commit());
});

test("approved anonymous admin may list managers; deputy and legacy password may not",async()=>{
 await assertSucceeds(getDocs(collection(manager("unverified"),"counterManagers")));
 await assertFails(getDocs(collection(manager("unverifiedDeputy"),"counterManagers")));
 await assertFails(getDoc(doc(legacyPassword(),"counterManagers","admin")));
 await assertFails(setDoc(doc(manager("stranger"),"counterManagers","stranger"),{name:"stranger",role:"admin",enabled:true}));
});

test("an unapproved installation can check its own grant but cannot self-approve or access event data",async()=>{
 const db=anon("newInstallation");await assertSucceeds(getDoc(doc(db,"counterManagers","newInstallation")));
 await assertFails(getDoc(doc(db,"counterManagers","admin")));
 await assertFails(setDoc(doc(db,"counterManagers","newInstallation"),{name:"new",role:"admin",enabled:true}));
 await assertFails(getDocs(collection(db,"counterDays")));
});
test("console approval and revocation take effect on an existing anonymous identity",async()=>{
 const db=anon("newManager"),grant="newManager";await assertFails(getDocs(collection(db,"counterEvents")));
 await env.withSecurityRulesDisabled(async ctx=>setDoc(doc(ctx.firestore(),"counterManagers",grant),{name:"new",role:"admin",enabled:true}));
 await assertSucceeds(getDocs(collection(db,"counterEvents")));
 await env.withSecurityRulesDisabled(async ctx=>updateDoc(doc(ctx.firestore(),"counterManagers",grant),{enabled:false}));
 await assertFails(getDocs(collection(db,"counterEvents")));
});

test("manager requests are private and only an admin can approve a pending request as a deputy atomically",async()=>{
 const applicant=anon("newManager"), requestRef=db=>doc(db,"counterManagerRequests","newManager");
 const grantRef=db=>doc(db,"counterManagers","newManager");
 const pending={name:"本部iPad",status:"pending",requestedAt:serverTimestamp()};
 await assertFails(setDoc(requestRef(env.unauthenticatedContext().firestore()),pending));
 await assertFails(setDoc(requestRef(anon("other")),pending));
 await assertFails(setDoc(requestRef(applicant),{...pending,role:"admin"}));
 await assertSucceeds(setDoc(requestRef(applicant),pending));
 await assertFails(getDoc(requestRef(anon("other"))));
 await assertFails(getDocs(collection(applicant,"counterManagerRequests")));
 await assertFails(getDocs(collection(manager("deputy"),"counterManagerRequests")));
 await assertSucceeds(getDocs(collection(manager(),"counterManagerRequests")));
 await assertFails(updateDoc(requestRef(applicant),{name:"すり替え"}));
 await assertFails(getDocs(collection(applicant,"counterDays")));

 const decision=(uid,status="approved")=>({status,decidedAt:serverTimestamp(),decidedBy:uid});
 const grant={name:pending.name,role:"subAdmin",enabled:true};
 function resolve(db,uid,fields=grant){
  const batch=writeBatch(db);
  batch.update(requestRef(db),decision(uid));
  batch.set(grantRef(db),fields);
  return batch.commit();
 }
 await assertFails(resolve(applicant,"newManager"));
 await assertFails(resolve(manager("deputy"),"deputy"));
 await assertFails(resolve(manager("revoked"),"revoked"));
 await assertFails(setDoc(grantRef(manager()),grant));
 await assertFails(updateDoc(requestRef(manager()),decision("admin")));
 await assertFails(resolve(manager(),"admin",{...grant,role:"admin"}));
 await assertFails(resolve(manager(),"admin",{...grant,name:"別の端末"}));
 await assertSucceeds(resolve(manager(),"admin"));
 await assertSucceeds(getDocs(collection(applicant,"counterDays")));
 await assertFails(getDocs(collection(applicant,"counterManagerRequests")));
 await assertFails(setDoc(requestRef(applicant),pending));
});

test("an applicant may retry a rejected request, but existing or disabled managers cannot reapply",async()=>{
 const user=anon("retryManager"), admin=manager();
 const ref=(db,id="retryManager")=>doc(db,"counterManagerRequests",id);
 const pending=name=>({name,status:"pending",requestedAt:serverTimestamp()});
 await assertSucceeds(setDoc(ref(user),pending("最初の名前")));
 await assertSucceeds(updateDoc(ref(admin),{status:"rejected",decidedAt:serverTimestamp(),decidedBy:"admin"}));
 await assertFails(getDocs(collection(user,"counterDays")));
 await assertSucceeds(setDoc(ref(user),pending("変更後の名前")));
 await assertFails(setDoc(ref(manager("revoked"),"revoked"),pending("無効端末")));
 await assertFails(setDoc(ref(manager("deputy"),"deputy"),pending("既存端末")));
});

async function approveReception(){
 const db=manager(),batch=writeBatch(db),audit={updatedAt:serverTimestamp(),updatedByUid:"admin"};
 batch.update(doc(db,"events",day,"counterDevices","station"),{status:"approved",...audit});
 batch.set(doc(db,"events",day,"counterAssignments","in"),{uid:"station",...audit});
 await assertSucceeds(batch.commit());
}
test("live preview signaling is restricted to the requesting manager and the approved station",async()=>{
 const ref=db=>doc(db,"events",day,"counterPreview","station");
 const admin=manager(),s=anon(),other=anon("other");
 const offer={owner:"admin",device:station,id:crypto.randomUUID(),offer:"session",at:serverTimestamp()};
 await assertFails(setDoc(ref(admin),offer));
 await approveReception();
 await assertFails(setDoc(ref(s),offer));
 await assertSucceeds(setDoc(ref(admin),offer));
 await assertFails(getDoc(ref(other)));
 await assertFails(getDoc(ref(manager("deputy"))));
 await assertSucceeds(getDoc(ref(s)));
 await assertFails(updateDoc(ref(s),{owner:"station",answer:"changed"}));
 await assertSucceeds(updateDoc(ref(s),{answer:"answer"}));
 await assertFails(updateDoc(ref(s),{answer:"another"}));
});
test("reception +1 and -1 are constrained to the assigned device and original direction",async()=>{
 const row={id:"ledger:"+crypto.randomUUID(),kind:"passage",device:station,eventId:day,mode:"live",rawAt:123,
   source:"manual",at:123,person:"visitor",station:"in",direction:"in",invalid:false,reason:"受付補正 +1"};
 const send=(db,payload)=>setDoc(doc(db,"events",day,"counterRuns","live","operations",payload.id),{payload,receivedAt:serverTimestamp()});
 const s=anon();
 await assertFails(send(s,row));
 await approveReception();
 await assertFails(send(s,{...row,direction:"out"}));
 await assertFails(send(s,{...row,device:"other"}));
 await assertSucceeds(send(s,row));
 const before={at:123,direction:"in",person:"visitor",invalid:false,clockWarning:null,clockUncertainty:null};
 const revision={id:"edit:"+crypto.randomUUID(),kind:"revision",target:row.id,parent:row.id,resolves:[],device:station,
   eventId:day,mode:"live",rawAt:124,source:"manual",station:"in",reason:"受付補正 -1",before,after:{...before,invalid:true}};
 await assertFails(send(s,{...revision,after:{...revision.after,direction:"out"}}));
 await assertFails(send(anon("unapproved"),revision));
 await assertSucceeds(send(s,revision));
});

const setupRef=db=>doc(db,"counterAdministration","initial");
const grantRef=(db,id)=>doc(db,"counterManagers",id);
const firstGrant={name:"管理者",role:"admin",enabled:true};
const reserve=firstUid=>env.withSecurityRulesDisabled(async ctx=>setDoc(setupRef(ctx.firestore()),{firstUid}));
function claim(db,uid,data=firstGrant){
 const batch=writeBatch(db);
 batch.set(setupRef(db),{claimed:true});
 batch.set(grantRef(db,uid),data);
 return batch.commit();
}
test("first admin setup is owner-opened, optionally reserved, atomic and permanently consumed",async()=>{
 await env.clearFirestore();
 const a=anon("first"), b=anon("other");
 await assertFails(claim(a,"first"));
 await assertFails(setDoc(setupRef(a),{firstUid:"*"}));
 await reserve("first");
 await assertFails(getDoc(setupRef(b)));
 await assertFails(claim(b,"other"));
 await assertFails(claim(legacyPassword("first"),"first"));
 await assertFails(claim(a,"other"));
 await assertFails(claim(a,"first",{...firstGrant,extra:true}));
 await assertFails(setDoc(grantRef(a,"first"),firstGrant));
 await assertFails(setDoc(setupRef(a),{claimed:true}));
 await assertSucceeds(claim(a,"first"));
 await assertFails(setDoc(setupRef(a),{firstUid:"*"}));
 await assertFails(claim(b,"other"));
 await assertSucceeds(getDocs(collection(a,"counterManagers")));
});
test("even an open setup rejects revoked devices, existing deputies and applicants",async()=>{
 await reserve("*");
 await assertFails(claim(anon("revoked"),"revoked"));
 await assertFails(claim(anon("deputy"),"deputy"));
 const db=anon("applicant");
 await setDoc(doc(db,"counterManagerRequests","applicant"),{name:"申請",status:"pending",requestedAt:serverTimestamp()});
 await assertFails(claim(db,"applicant"));
});
const retire=uid=>({role:"transferred",enabled:false,transferredTo:uid,transferredAt:serverTimestamp()});
function handover(db,from,to,overrides={},other={}){
 const batch=writeBatch(db);
 batch.update(grantRef(db,from),{...retire(to),...overrides});
 batch.update(grantRef(db,to),{role:"admin",...other});
 return batch.commit();
}
test("handover requires the actual administrator, a single enabled deputy, and exact paired changes",async()=>{
 const a=manager(), d=manager("deputy");
 await env.withSecurityRulesDisabled(async ctx=>updateDoc(grantRef(ctx.firestore(),"revoked"),{role:"subAdmin"}));
 await assertFails(updateDoc(grantRef(a,"admin"),retire("deputy")));
 await assertFails(updateDoc(grantRef(a,"deputy"),{role:"admin"}));
 await assertFails(handover(d,"admin","deputy"));
 await assertFails(handover(d,"deputy","unverifiedDeputy"));
 await assertFails(handover(a,"unverified","deputy"));
 await assertFails(handover(a,"admin","revoked"));
 await assertFails(handover(a,"admin","unverified"));
 await assertFails(handover(a,"admin","deputy",{transferredAt:new Date(0)}));
 await assertFails(handover(a,"admin","deputy",{transferredTo:"unverifiedDeputy"}));
 await assertFails(handover(a,"admin","deputy",{enabled:true}));
 await assertFails(handover(a,"admin","deputy",{}, {name:"unexpected"}));
 const batch=writeBatch(a);
 batch.update(grantRef(a,"admin"),retire("deputy"));
 for(const uid of ["deputy","unverifiedDeputy"])batch.update(grantRef(a,uid),{role:"admin"});
 await assertFails(batch.commit());
 await assertSucceeds(handover(a,"admin","deputy"));
 await assertFails(getDocs(collection(a,"counterEvents")));
 await assertFails(getDocs(collection(a,"counterManagers")));
 await assertFails(updateDoc(grantRef(a,"admin"),{enabled:true,role:"admin"}));
 await assertSucceeds(getDocs(collection(d,"counterManagers")));
 await assertFails(handover(d,"deputy","admin"));
});

test("only admin may purge a trashed series and its own days",async()=>{
 const db=manager(),ref=doc(db,"counterEvents",event),device=doc(db,"events",day,"counterDevices","station");
 const {deleteDoc}=await import("firebase/firestore");
 await setDoc(ref,{name:"Live",venue:"Room",updatedByUid:"admin",updatedAt:serverTimestamp()});
 await assertFails(updateDoc(ref,{purging:true}));
 await updateDoc(ref,{name:"【ゴミ箱】Live",updatedAt:serverTimestamp()});
 await assertFails(updateDoc(doc(manager("deputy"),"counterEvents",event),{purging:true}));
 await assertFails(deleteDoc(device));
 await assertSucceeds(updateDoc(ref,{purging:true}));
 await assertFails(updateDoc(ref,{name:"Live",purging:false,updatedAt:serverTimestamp()}));
 await assertFails(deleteDoc(doc(manager("deputy"),"events",day,"counterDevices","station")));
 await assertSucceeds(getDocs(collection(db,"events",day,"counterPairCodes")));
 await assertSucceeds(deleteDoc(device));
 await assertSucceeds(deleteDoc(doc(db,"counterDays",day)));
 await assertSucceeds(deleteDoc(ref));
});

test("purge removes both modes, commands and children before the event, with manager retained",async()=>{
 const db=manager();
 const {transformSync}=await import("esbuild");
 const sdk=await import("firebase/firestore");
 const source=readFileSync("management-app/src/counterEvents.ts","utf8");
 const code=transformSync(source.slice(source.indexOf("export async function purgeSeries")).replace("export ",""),{loader:"ts"}).code;
 const scope={...sdk,getFirebaseDb:()=>db,trashLabel:"【ゴミ箱】",scopeId:(id,date)=>id+"_"+date,readDay:(_,v)=>v};
 const purge=Function(...Object.keys(scope),code+";return purgeSeries")(...Object.values(scope));
 const paths=["counterEvents/"+event,"counterDays/"+day,"counterDays/"+day+"/actions/test",...["counterRuns/live/operations/a","counterRuns/test/operations/b","counterDevices/station","counterCommands/station","counterCommands/station/history/a","counterConfig/test","counterAssignments/in","counterPreview/station"].map(x=>"events/"+day+"/"+x)];
 await env.withSecurityRulesDisabled(async ctx=>{
   const seed=ctx.firestore();
   for(const path of paths)await setDoc(doc(seed,path),{eventId:event,name:"【ゴミ箱】Example",venue:"room",stage:"prepare"});
 });
 await purge({id:event,name:"Example",venue:"room",dates:["2027-11-14"]});
 await env.withSecurityRulesDisabled(async ctx=>{
   const check=ctx.firestore();
   for(const path of paths)if((await getDoc(doc(check,path))).exists())throw Error(path);
   if(!(await getDoc(doc(check,"counterManagers/admin"))).exists())throw Error("manager missing");
 });
});
