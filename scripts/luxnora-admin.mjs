import assert from "node:assert/strict";
import {doc,getDocFromServer,setDoc,serverTimestamp} from "firebase/firestore";
import {dbFor} from "../tests/counter-emulator.mjs";

// Invoked only by the browser harness after it has checked both emulator hosts.
export async function adminChecks({page,db,uid,env,date,events,station,managed,review,checkText,confirm,phase}){
  const select=op=>page.getByLabel("管理者専用操作",{exact:true}).selectOption(op);
  const target=()=>managed.getByLabel("対象").selectOption({index:1});
  const apply=()=>managed.locator(".lx-apply").click();
  const read=(...path)=>getDocFromServer(doc(db,...path));
  const noEvent=()=>page.locator(".lx-top").filter({hasText:"イベント未選択"}).waitFor();
  await noEvent();
  const incoming="nextmanager",applicant=dbFor(env,incoming);
  const submit=()=>setDoc(doc(applicant,"counterManagerRequests",incoming),
    {name:"次の管理端末",status:"pending",requestedAt:serverTimestamp()});
  for(const op of ["rejectManager","approveManager"]){
    await submit();
    await select(op);
    await target();
    await apply();
    await checkText(op==="rejectManager"?"却下しました":"副管理者として承認しました");
    assert.equal((await read("counterManagerRequests",incoming)).get("status"),op==="rejectManager"?"rejected":"approved");
  }
  assert.equal((await read("counterManagers",incoming)).get("role"),"subAdmin");
  phase("manager requests can be rejected or approved without a selected event");

  const name="復元検証会",day=await events.createCounterSeries({name,venue:"教室",days:[{date,start:"09:00",end:"16:00"}]});
  const eventId=day.split("_")[0],state=()=>read("counterDays",day);
  const selected=()=>page.locator(".lx-top").filter({hasText:name}).waitFor();
  await selected();
  const counter=station("secondentry"),device=crypto.randomUUID();
  const connect=()=>counter.requestCounterStation(day,{device,role:"in",name:"受付二号"});
  await events.operateCounterDay(day,0,"open",{empty:false,synced:false});
  await events.publishCounterEnrollment(day);
  const rejected=station("notaccepted");
  await rejected.requestCounterStation(day,{device:crypto.randomUUID(),role:"out",name:"未確認端末"});
  await page.locator(".glass-nav button").filter({hasText:"端末"}).getByText("1",{exact:true}).waitFor();
  await select("reject");
  await review.getByLabel("申請端末").selectOption({index:1});
  await confirm("却下する");
  await checkText("却下しました");
  assert.equal((await rejected.readCounterStation(day)).status,"rejected");
  await select("reapprove");
  await managed.getByText("再申請の受付を開始").click();
  await managed.getByText(/受付中です/).waitFor();
  await connect();
  await target();
  await apply();
  await checkText("承認しました");
  assert.equal((await counter.readCounterStation(day)).status,"approved");
  await counter.heartbeatCounterStation(day,{version:"17",camera:false,ai:false,profile:"baseline",pending:0,alert:"none",mode:"live",configVersion:1});
  await select("role");
  await target();
  await apply();
  await checkText("役割を出口に変更しました");
  assert.equal((await counter.readCounterStation(day)).role,"out");
  await select("revoke");
  await target();
  await apply();
  await checkText("承認を解除しました");
  assert.equal((await counter.readCounterStation(day)).status,"revoked");
  phase("station rejection, enrollment, reapproval, direction change and revocation");

  for(const command of ["close","finish","verify"])
    await events.operateCounterDay(day,(await state()).get("version"),command,{empty:true,synced:true});
  await select("unverify");
  await managed.getByRole("button",{name:"集計確定を取り消す"}).click();
  await checkText("確認待ちに戻しました");
  const finished=await state();
  assert.equal(finished.get("finalized"),null);
  const at=finished.get("opened"),id="ledger:"+crypto.randomUUID();
  const sample={schema:"counter-day-backup",version:1,scope:day,mode:"live",name,savedAt:Date.now(),
    window:{from:at,to:finished.get("ended")},operations:[{kind:"passage",eventId:day,mode:"live",at,rawAt:at,id,
      device,station:"in",direction:"in",source:"manual",person:"visitor",invalid:false,reason:"復元検証"}]};
  await select("import");
  await managed.locator('input[type="file"]').setInputFiles({name:"restore.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(sample))});
  const download=page.waitForEvent("download");
  await managed.getByText("復元前のJSONを保存").click();
  assert.match((await download).suggestedFilename(),/before-restore.json$/);
  await managed.getByText("保存を確認して1件を復元").click();
  await checkText("1件を復元しました");
  assert.equal((await read("events",day,"counterRuns","live","operations",id)).get("restoredByUid"),uid);
  phase("unverify and restore with a local file and a verified safety download");

  for(const op of ["trash","restoreEvent","trash","purge"]){
    await select(op);
    await target();
    if(op==="purge")await managed.getByLabel("イベント名").fill(name);
    await apply();
    if(op==="restoreEvent")await selected();
    else if(op==="trash")await noEvent();
    else await checkText("完全に削除しました");
    const result=await read("counterEvents",eventId);
    if(op==="purge")assert.equal(result.exists(),false);
    else assert.equal(result.get("name"),op==="trash"?"【ゴミ箱】"+name:name);
  }
  phase("move to trash, restore, permanent removal with no browser dialog");

  // This ends the current session. Verify the transaction as the new administrator.
  await select("transfer");
  await target();
  await apply();
  const grant=async key=>getDocFromServer(doc(applicant,"counterManagers",key));
  for(let n=0;n<60&&(await grant(incoming)).get("role")!=="admin";n++)
    await new Promise(resolve=>setTimeout(resolve,150));
  assert.equal((await grant(incoming)).get("role"),"admin");
  assert.equal((await grant(uid)).get("enabled"),false);
  phase("administrator handover commits before the original manager is signed out");
}
