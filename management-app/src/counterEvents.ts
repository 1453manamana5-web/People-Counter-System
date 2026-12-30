import {type Transaction,type QuerySnapshot,collection,doc,getDocsFromServer,onSnapshot,query,limit,where,runTransaction,serverTimestamp,writeBatch} from "firebase/firestore";
import {getFirebaseDb,getFirebaseUid} from "../../counter-app/src/managerFirebaseClient";
import {emptyDay,scheduledStep,scheduleValid,stationConfig,transition,stageLabels,type Day,type DaySchedule,type Command} from "./counterLifecycle";

export type CounterSeries = {id:string;name:string;venue:string};
export type ArchivedSeries = CounterSeries & {dates:string[];purging?:boolean};
export type SeriesAndDays = {series:CounterSeries[];days:Day[];trash?:ArchivedSeries[]};
// This visible, reserved label keeps the existing Firestore schema compatible.
// Keep the original name intact and never truncate a long name when archiving.
const trashLabel="【ゴミ箱】";
const archived=(value:unknown)=>typeof value==="string"&&value.startsWith(trashLabel);
function checkName(name:string){
  if(archived(name))throw Error("イベント名の先頭に「【ゴミ箱】」は使用できません。");
}
const scopeId = (eventId:string,date:string) => eventId+"_"+date;
const audit = (uid:string) => ({updatedByUid:uid,updatedAt:serverTimestamp()});
function readDay(id:string,data:Record<string,unknown>|undefined): Day | null {
  if (!data || typeof data.eventId!=="string" || !(String(data.stage) in stageLabels) || !Number.isSafeInteger(data.version)) return null;
  const schedule = {date:String(data.date),start:String(data.start),end:String(data.end)};
  if (!scheduleValid(schedule) || id!==scopeId(data.eventId,schedule.date)) return null;
  for (const key of ["opened","trialOpened","closing","ended","emptyConfirmed","finalized"]) {
    if (data[key] !== null && !Number.isSafeInteger(data[key])) return null;
  }
  return {...(data as Omit<Day,"id">),id};
}

export async function listCounterSeries(): Promise<SeriesAndDays> {
  const db = getFirebaseDb();
  const [events,days] = await Promise.all([getDocsFromServer(collection(db,"counterEvents")),getDocsFromServer(collection(db,"counterDays"))]);
  return decodeCatalog(events,days);
}

function decodeCatalog(events:QuerySnapshot,days:QuerySnapshot):SeriesAndDays {
  const series = events.docs.flatMap(row => {
    const {name,venue,purgeDates} = row.data();
    return typeof name==="string" && typeof venue==="string" ? [{id:row.id,name,venue,...(Array.isArray(purgeDates)?{purgeDates}:{} )}] : [];
  });
  const allDays=days.docs.flatMap(row=>{
    const day=readDay(row.id,row.data());return day?[day]:[];
  });
  const active=series.filter(row=>!archived(row.name));
  const ids=new Set(active.map(row=>row.id));
  const trash=series.filter(row=>archived(row.name)).map(row=>({
    id:row.id,venue:row.venue,name:row.name.slice(trashLabel.length),
    ...(row.purgeDates?{purging:true}:{}),
    dates:row.purgeDates??allDays.filter(d=>d.eventId===row.id).map(d=>d.date).sort()
  }));
  return {series:active,days:allDays.filter(day=>ids.has(day.eventId)),trash};
}

// Reuse the two query snapshots. A change to one catalog must not trigger
// a second download of both collections or restart the active ledger.
export function watchCatalog(next:(catalog:SeriesAndDays)=>void, fail:()=>void) {
  const db=getFirebaseDb();
  const sources = ["counterEvents","counterDays"] as const;
  const latest: Partial<Record<typeof sources[number],QuerySnapshot>> = {};
  let active=true;
  const stop = sources.map(source => onSnapshot(collection(db,source),{includeMetadataChanges:true},snap=>{
    if (!active) return;
    if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) {
      delete latest[source];
      return;
    }
    latest[source]=snap;
    if (latest.counterEvents && latest.counterDays) next(decodeCatalog(latest.counterEvents,latest.counterDays));
  },()=>{
    if (!active) return;
    active=false;
    fail();
  }));
  return ()=>{active=false;for(const unsubscribe of stop)unsubscribe();};
}

export async function changeEventTrash(event:ArchivedSeries,restore:boolean){
  const db=getFirebaseDb(),uid=await getFirebaseUid();
  const ref=doc(db,"counterEvents",event.id);
  const name=restore?event.name:trashLabel+event.name;
  if(Array.from(event.name).length>100)throw Error("イベント名が長すぎます。");
  if(!event.dates.length)throw Error("開催日を確認できません。再読み込みしてください。");
  await runTransaction(db,async tx=>{
    const current=await tx.get(ref);
    if(current.get("purgeDates"))throw Error("完全削除を開始したイベントは復元できません。");
    if(current.get("name")!==(restore?trashLabel+event.name:event.name)||current.get("venue")!==event.venue)
      throw Error("イベント情報が変更されました。最新の一覧を確認してください。");
    const ids=event.dates.map(date=>scopeId(event.id,date));
    for(const id of ids){
      const day=readDay(id,(await tx.get(doc(db,"counterDays",id))).data());
      if(!day||day.eventId!==event.id)throw Error("開催日が変更されました。");
      if(!restore&&day.stage!=="prepare"&&day.stage!=="finished")
        throw Error("全日程を準備中または終了済みにしてから削除してください。");
    }
    if(!restore){
      await releaseStations(tx,ids,uid);
      for(const id of ids)tx.delete(doc(db,"counterEnrollmentDays",id));
    }
    tx.update(ref,{name,...audit(uid)});
  });
}

export function watchCounterDay(id:string, next:(data:Day|null,verified:boolean)=>void, error:(cause:unknown)=>void) {
  return onSnapshot(doc(getFirebaseDb(),"counterDays",id),{includeMetadataChanges:true},snap =>
    next(readDay(snap.id,snap.data()), !snap.metadata.fromCache && !snap.metadata.hasPendingWrites),error);
}

export async function createCounterSeries(details:{name:string;venue:string;days:DaySchedule[]}) {
  const name=details.name.trim(),venue=details.venue.trim(),schedules=details.days;
  checkName(name);
  if (!name || name.length>100 || !venue || venue.length>100 || !schedules.length || schedules.length>7 ||
      !schedules.every(scheduleValid) || new Set(schedules.map(d=>d.date)).size!==schedules.length) {
    throw new Error("イベント名、会場、日程を確認してください。同じ開催日は一度だけ入力できます。");
  }
  const uid=await getFirebaseUid(),db=getFirebaseDb(),id=crypto.randomUUID();
  const batch=writeBatch(db);
  batch.set(doc(db,"counterEvents",id),{name,venue,...audit(uid)});
  for (const schedule of schedules) {
    const dayId=scopeId(id,schedule.date);
    batch.set(doc(db,"counterDays",dayId),{eventId:id,...schedule,...emptyDay,version:0,operation:"",...audit(uid)});
    for (const mode of ["live","test"] as const) {
      batch.set(doc(db,"events",dayId,"counterConfig",mode),{...stationConfig(emptyDay,mode),version:0,...audit(uid)});
    }
  }
  await batch.commit();
  return scopeId(id,[...schedules].sort((a,b)=>a.date.localeCompare(b.date))[0].date);
}

// Publish only the event label/date needed by unregistered reception installations.
export async function publishCounterEnrollment(id:string,expected?:{version:number;name:string}) {
  const db=getFirebaseDb();
  await runTransaction(db,async tx=>{
    const ref=doc(db,"counterEnrollmentDays",id);
    const day=readDay(id,(await tx.get(doc(db,"counterDays",id))).data());
    if(!day||day.stage==="finished")throw Error("終了した開催日は申請を受け付けられません。");
    const series=(await tx.get(doc(db,"counterEvents",day.eventId))).data();
    if(typeof series?.name!=="string"||archived(series.name))throw Error("イベント名を確認できません。");
    if(expected&&(day.version!==expected.version||series.name!==expected.name))
      throw Error("開催状態またはイベント名が変更されました。申請受付の対象をもう一度確認してください。");
    const current=await tx.get(ref);
    if(current.get("name")!==series.name||current.get("date")!==day.date)tx.set(ref,{name:series.name,date:day.date});
  });
}

type DayReview={
  empty:boolean;synced:boolean;
  checked?:{name:string;venue?:string;start:string;end:string;
    stations:ReadonlyArray<{role:string;uid:string;device:string;updatedAt?:number}>};
};
export async function operateCounterDay(id:string, expected:number, command:Command, review:DayReview,automatic=false) {
  const uid=await getFirebaseUid(),db=getFirebaseDb(),op=crypto.randomUUID();
  const ref=doc(db,"counterDays",id);
  await runTransaction(db,async transaction=>{
    const snap=await transaction.get(ref), current=readDay(id,snap.data());
    if (!current || current.version!==expected) throw new Error("他の管理端末で状態が更新されました。最新の表示を確認してください。");
    const event=await transaction.get(doc(db,"counterEvents",current.eventId));
    if(!event.exists()||archived(event.get("name")))throw Error("削除されたイベントは操作できません。");
    const checked=review.checked;
    if(checked&&(checked.name!==event.get("name")||checked.venue!==event.get("venue")||
       checked.start!==current.start||checked.end!==current.end))
      throw Error("確認後にイベント情報が変更されました。開催日と会場を確認してください。");
    const {id:_id,...fields}=current;
    const now=Date.now();
    let at=now;
    if(automatic){
      const slots=await Promise.all(["in","out"].map(role=>transaction.get(doc(db,"events",id,"counterAssignments",role))));
      const step=scheduledStep(current,now,slots.some(row=>!!row.get("uid")));
      if(!step||step.command!==command)return;
      at=step.at;
    }
    const next=transition(current,command,at,review);
    const version=current.version+1;
    const {stage,opened,trialOpened,closing,ended,emptyConfirmed,finalized}=next;
    // Lock both slots at finish, even if a station is offline. Verification
    // also cleans up assignments left by older versions of the manager.
    const assignments=command==="finish" || command==="verify" ? await Promise.all(['in','out'].map(role=>transaction.get(doc(db,'events',id,'counterAssignments',role)))) : [];
    const active=assignments.filter(row=>typeof row.get('uid')==='string');
    if(checked&&assignments.length&&(checked.stations.length!==active.length||
        active.some(slot=>!checked.stations.some(s=>s.uid===slot.get("uid")&&s.role===slot.id))))
      throw Error("確認後に受付端末の割り当てが変わりました。最新の受付端末を確認してください。");
    const devices=await Promise.all(active.map(row=>transaction.get(doc(db,'events',id,'counterDevices',row.get('uid')))));
    for(let i=0;i<active.length;i++){
      const station=devices[i];
      if(station.get("status")!=="approved"||station.get("role")!==active[i].id)throw new Error('端末の割り当て情報を確認してください。');
      if(checked&&!checked.stations.some(s=>s.role===active[i].id&&s.device===station.get("device")&&
         s.updatedAt!=null&&s.updatedAt===station.get("updatedAt")?.toMillis?.()))
        throw Error("確認後に受付端末の登録情報が変わりました。最新の割り当てを確認してください。");
      transaction.update(station.ref,{status:'revoked',...audit(uid)});
      transaction.set(active[i].ref,{uid:null,...audit(uid)});
    }
    if(command==="finish")transaction.delete(doc(db,"counterEnrollmentDays",id));
    transaction.set(ref,{eventId:fields.eventId,date:fields.date,start:fields.start,end:fields.end,
      stage,opened,trialOpened,closing,ended,emptyConfirmed,finalized,version,operation:op,...audit(uid)});
    transaction.set(doc(db,"counterDays",id,"actions",op),{from:current.stage,to:stage,command,version,...audit(uid)});
    for (const mode of ["live","test"] as const) {
      transaction.set(doc(db,"events",id,"counterConfig",mode),{...stationConfig(next,mode),version,...audit(uid)});
    }
  });
}


export async function editCounterSchedule(series:CounterSeries, day:Day, fields:{name:string;venue:string;start:string;end:string}) {
  const {start,end}=fields,name=fields.name.trim(),venue=fields.venue.trim();
  checkName(name);
  if (!name || name.length>100 || !venue || venue.length>100 || !scheduleValid({...day,start,end}))
    throw new Error("イベント情報と開場・閉場予定を確認してください。");
  const uid=await getFirebaseUid(),db=getFirebaseDb();
  await runTransaction(db,async tx=>{
    const eventRef=doc(db,"counterEvents",series.id),dayRef=doc(db,"counterDays",day.id);
    const oldEvent=(await tx.get(eventRef)).data(),oldDay=readDay(day.id,(await tx.get(dayRef)).data());
    if (!oldDay || !oldEvent || oldEvent.name!==series.name || oldEvent.venue!==series.venue || oldDay.version!==day.version ||
      oldDay.start!==day.start || oldDay.end!==day.end) throw new Error("他の管理端末が設定を変更しました。");
    if ((oldDay.start!==start || oldDay.end!==end) && oldDay.stage!=="prepare") throw new Error("準備中の予定のみ編集できます。");
    if (oldEvent.name!==name || oldEvent.venue!==venue) tx.update(eventRef,{name,venue,...audit(uid)});
    if (oldDay.start!==start || oldDay.end!==end) tx.update(dayRef,{start,end,...audit(uid)});
  });
}


/** First retire the days atomically. The archived parent is the retry record
 * until all children (including nested command history) have been removed. */
export async function purgeCounterEvent(event:ArchivedSeries,progress:(message:string)=>void=()=>{},force=false){
  let stopped=false;
  function check(){
    if(stopped)throw Error("削除を中断しました。");
  }
  async function step<T>(request:Promise<T>):Promise<T>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const result=await Promise.race([request,new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(Error("20秒間サーバーの応答がありません。")),20000);
      })]);
      check();
      return result;
    }catch(error){stopped=true;throw error;}
    finally{clearTimeout(timer);}
  }
  progress("開催日を確認中…");
  const db=getFirebaseDb(),uid=await step(getFirebaseUid());
  const ref=doc(db,"counterEvents",event.id);
  const dates=[...event.dates].sort();
  if(!dates.length||dates.length>7||dates.some(date=>!/^\d{4}-\d{2}-\d{2}$/.test(date)))
    throw Error("開催日を確認できません。");
  const days=await step(getDocsFromServer(query(collection(db,"counterDays"),where("eventId","==",event.id))));
  const ids=dates.map(date=>scopeId(event.id,date));
  await step(runTransaction(db,async tx=>{
    check();
    const current=await tx.get(ref);
    if(current.get("name")!==(force?event.name:trashLabel+event.name)||current.get("venue")!==event.venue)
      throw Error("イベントが変更されました。最新の一覧を再確認してください。");
    const saved=current.get("purgeDates");
    if(saved){
      if(JSON.stringify(saved)!==JSON.stringify(dates))throw Error("削除対象が変更されました。");
      return;
    }
    if(days.size!==ids.length||days.docs.some(d=>!ids.includes(d.id)))throw Error("開催日が変更されました。");
    const rows=await Promise.all(days.docs.map(d=>tx.get(d.ref)));
    for(const row of rows){
      if(row.get("eventId")!==event.id||(!force&&!["prepare","finished"].includes(row.get("stage"))))
        throw Error("開催中のイベントは完全削除できません。");
    }
    check();
    tx.update(ref,{...(force?{name:trashLabel+event.name}:{}),purgeDates:dates,...audit(uid)});
    for(const row of rows){
      tx.delete(doc(db,"counterEnrollmentDays",row.id));
      tx.delete(row.ref);
    }
  }));
  const pageSize=250;
  let removed=0;
  async function parallel(paths:string[],width:number,visit:(path:string)=>Promise<void>){
    let next=0;
    await Promise.all(Array.from({length:Math.min(width,paths.length)},async()=>{
      while(next<paths.length){
        check();
        await visit(paths[next++]);
      }
    }));
  }
  for(const [index,id] of ids.entries()){
    const root="events/"+id+"/";
    const paths=["counterRuns/live/operations","counterCommands","counterRuns/test/operations","counterAssignments",
      "counterDevices","counterPreview","counterPairAttempts","counterPairCodes","counterConfig"].map(path=>root+path);
    paths.push("counterDays/"+id+"/actions");
    let completed=0;
    const report=()=>progress(`開催日 ${index+1}/${ids.length}・確認 ${completed}/${paths.length}・${removed}件削除済み`);
    report();
    async function clearRows(path:string):Promise<void>{
      const source=collection(db,path);
      for(;;){
        check();
        const page=await step(getDocsFromServer(query(source,limit(pageSize))));
        if(page.empty)return;
        if(path===root+"counterCommands"){
          await parallel(page.docs.map(row=>row.ref.path+"/history"),3,clearRows);
        }
        check();
        const batch=writeBatch(db);
        for(const row of page.docs)batch.delete(row.ref);
        await step(batch.commit());
        removed+=page.size;
        report();
        if(page.size<pageSize)return;
      }
    }
    await parallel(paths,5,async path=>{
      await clearRows(path);
      check();
      completed++;
      report();
    });
  }
  progress("削除結果を確認中…");
  await step(runTransaction(db,async tx=>{
    const current=await tx.get(ref);
    check();
    if(!current.exists())return;
    if(JSON.stringify(current.get("purgeDates"))!==JSON.stringify(dates))throw Error("削除対象が変更されました。");
    tx.delete(ref);
  }));
}

// The three manager browsers can be viewing different days. The two role slots
// per day, not a possibly stale UI snapshot, identify approved stations.
export async function disconnectReception(){
  const db=getFirebaseDb(),uid=await getFirebaseUid();
  const days=await getDocsFromServer(collection(db,"counterDays"));
  const ids=days.docs.filter(day=>day.get("finalized")==null).map(day=>day.id);
  if(!ids.length)return 0;
  return runTransaction(db,tx=>releaseStations(tx,ids,uid));
}

async function releaseStations(tx:Transaction,ids:string[],uid:string){
    const db=getFirebaseDb();
    const slots=ids.flatMap(id=>["in","out"].map(role=>({id,role,ref:doc(db,"events",id,"counterAssignments",role)})));
    const assigned=await Promise.all(slots.map(async slot=>({...slot,uid:(await tx.get(slot.ref)).get("uid")})));
    const active=assigned.filter(slot=>typeof slot.uid==="string"&&slot.uid);
    const devices=await Promise.all(active.map(slot=>tx.get(doc(db,"events",slot.id,"counterDevices",slot.uid))));
    devices.forEach((device,i)=>{
      if(device.get("status")!=="approved"||device.get("role")!==active[i].role)
        throw Error("受付の割り当てが一致しません。端末管理を確認してください。");
      tx.update(device.ref,{status:"revoked",...audit(uid)});
      tx.set(active[i].ref,{uid:null,...audit(uid)});
    });
    return devices.length;
}
