import {analyze} from "../public/people-counter/ledger.mjs";
import { onSnapshot, collection, deleteField, doc, documentId, getDocFromServer, getDocsFromServer, limit, orderBy,
  query, runTransaction, serverTimestamp, startAfter, Timestamp, type DocumentData, type QueryConstraint } from "firebase/firestore";

import { ensureFirebaseAuth, getFirebaseDb, getFirebaseUid } from "./firebaseClient";

type Mode = "live" | "test";
type Role = "in" | "out";
type StationStatus = "pending" | "approved" | "rejected" | "revoked";
type Operation = {id: string; eventId: string; mode: string; synced?: boolean};
type Station = {name: string; device: string; role: Role; status: StationStatus; updatedAt?: Timestamp; pairingIssuedAt?: Timestamp};
type EventConfig = {opened: number | null; closed: number | null; paused: boolean; verified: boolean; version: number | null};
type Heartbeat = {version: "14" | "15" | "16" | "17"; camera: boolean; ai: boolean; profile: "baseline" | "detail" | "lighting" | "unknown";
  pending: number; alert: "none" | "paused" | "setup" | "recalibrate" | "camera" | "storage" | "network"; mode: Mode};
type Cursor = {seconds: number; nanoseconds: number; id: string};

function decodeOperation(payload: unknown) {
  return typeof payload === "string" ? JSON.parse(payload) : payload;
}

function sortedPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedPayload);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => [key, sortedPayload(item)]));
}

export async function readCounterStation(eventId: string) {
  const uid = await getFirebaseUid();
  const ref = doc(getFirebaseDb(), "events", eventId, "counterDevices", uid);
  const snapshot = await getDocFromServer(ref);
  return snapshot.exists() ? snapshot.data() as Station : null;
}

export async function listCounterEnrollmentDays() {
  await ensureFirebaseAuth();
  const rows=await getDocsFromServer(query(collection(getFirebaseDb(),"counterEnrollmentDays"),limit(50)));
  return rows.docs.flatMap(row=>{
    const {name,date}=row.data();
    return typeof name==="string"&&typeof date==="string"&&/^[a-f0-9-]{36}_[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(row.id)?[{id:row.id,name,date}]:[];
  }).sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name,"ja"));
}

export async function requestCounterStation(eventId:string,station:Pick<Station,"name"|"device"|"role">) {
  const uid=await getFirebaseUid(),db=getFirebaseDb();
  const ref=doc(db,"events",eventId,"counterDevices",uid);
  await runTransaction(db,async tx=>{
    const current=await tx.get(ref);
    if(current.exists()&&current.get("device")!==station.device)throw Error("このSafariには別の端末登録が紐づいています。");
    if(current.get("status")==="approved"||current.get("status")==="pending")return;
    if(current.exists())tx.update(ref,{name:station.name,status:"pending",requestedAt:serverTimestamp(),pairingIssuedAt:serverTimestamp(),pairingConfirmed:deleteField()});
    else tx.set(ref,{...station,status:"pending",requestedAt:serverTimestamp(),pairingIssuedAt:serverTimestamp()});
  },{maxAttempts:1});
}

// Approved installations can move only their own assignment into an unoccupied role.
export async function changeCounterStationRole(eventId:string,role:Role,device:string) {
  if(role!=="in"&&role!=="out")throw new Error("入口・出口を確認してください。");
  const uid=await getFirebaseUid(),db=getFirebaseDb();
  const ref=doc(db,"events",eventId,"counterDevices",uid);
  await runTransaction(db,async tx=>{
    const station=await tx.get(ref),old=station.data();
    if(!old||old.status!=="approved"||old.device!==device)throw new Error("この端末は承認されていません。");
    if(old.role===role)return;
    if(old.role!=="in"&&old.role!=="out")throw new Error("現在の割り当てを確認してください。");
    const from=doc(db,"events",eventId,"counterAssignments",old.role);
    const to=doc(db,"events",eventId,"counterAssignments",role);
    const [previous,target]=await Promise.all([tx.get(from),tx.get(to)]);
    if(previous.get("uid")!==uid)throw new Error("現在の割り当てが変更されました。");
    if(target.get("uid")!=null)throw new Error("変更先は別の端末が使用中です。管理アプリで先に割り当てを解除してください。");
    if(old.pending!==0||old.camera!==false)throw new Error("計測を停止し、すべての記録を同期してください。");
    const audit={updatedAt:serverTimestamp(),updatedByUid:uid};
    tx.update(ref,{role,...audit});
    tx.set(from,{uid:null,...audit});
    tx.set(to,{uid,...audit});
  },{maxAttempts:1});
}

export async function readStationCommand(eventId: string) {
  const uid = await getFirebaseUid();
  const ref = doc(getFirebaseDb(),"events",eventId,"counterCommands",uid);
  return (await getDocFromServer(ref)).data() ?? null;
}

export async function updateStationCommand(eventId: string, identifier: string, result?: string, downtimeMs?: number) {
  const uid = await getFirebaseUid(), db = getFirebaseDb();
  const ref = doc(db,"events",eventId,"counterCommands",uid);
  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (snap.get("id") !== identifier) return false;
    if (result === undefined && snap.get("state") === "issued") {
      tx.update(ref,{state:"running",startedAt:serverTimestamp()});
      return true;
    }
    if (result !== undefined && snap.get("state") === "running") {
      tx.update(ref,{state:"finished",result,finishedAt:serverTimestamp(),...(downtimeMs===undefined?{}:{downtimeMs})});
      return true;
    }
    return false;
  },{maxAttempts:1});
}

export async function readCounterConfig(eventId: string, mode: Mode) {
  await ensureFirebaseAuth();
  const snapshot = await getDocFromServer(doc(getFirebaseDb(), "events", eventId, "counterConfig", mode));
  if (!snapshot.exists()) return null;
  const {opened, closed, paused, verified, version} = snapshot.data();
  if (![opened, closed].every(value => value === null || Number.isSafeInteger(value)) ||
      typeof paused !== "boolean" || typeof verified !== "boolean") throw new Error("管理側の設定を読み込めません");
  return {opened, closed, paused, verified, version: Number.isSafeInteger(version) ? version : null} as EventConfig;
}

export async function heartbeatCounterStation(eventId: string, health: Heartbeat & {configVersion?:number|null;lux?:{fps:number|null;inferenceMs:number|null;activity:{state:string;reason:string;at:number}|null}},
  expected?: Pick<Station,"device"|"role"|"updatedAt">) {
  const uid = await getFirebaseUid();
  const db = getFirebaseDb();
  const ref = doc(db, "events", eventId, "counterDevices", uid);
  await runTransaction(db, async tx => {
    const current = await tx.get(ref);
    if (current.get("status") !== "approved" ||
        (expected && (current.get("device") !== expected.device || current.get("role") !== expected.role ||
          !expected.updatedAt?.isEqual(current.get("updatedAt"))))) {
      throw new Error("受付の割り当てが変更されました。");
    }
    if (Number.isSafeInteger(current.get("configVersion")) && health.configVersion != null &&
        current.get("configVersion") > health.configVersion) throw new Error("新しい運用設定を確認してください。");
    tx.update(ref, {...health, lastSeen: serverTimestamp()});
  }, {maxAttempts: 1});
}

export async function serverClock(eventId: string) {
  const auth = await ensureFirebaseAuth();
  const db = getFirebaseDb();
  const ref = doc(db, "counterClocks", auth.currentUser!.uid);
  await runTransaction(db, async tx => {
    tx.set(ref, {at: serverTimestamp(), eventId});
  }, {maxAttempts: 1});
  const at = (await getDocFromServer(ref)).get("at");
  if (!(at instanceof Timestamp)) throw new Error("サーバー時刻が取得できません");
  return at.toMillis();
}

export async function pushOperations(eventId: string, mode: string, rows: Operation[]) {
  await ensureFirebaseAuth();
  const db = getFirebaseDb();
  const refs = rows.map(row => doc(db, "events", eventId, "counterRuns", mode, "operations", row.id));
  await runTransaction(db, async tx => {
    const existing = await Promise.all(refs.map(ref => tx.get(ref)));
    for (const [index, {synced: _synced, ...row}] of rows.entries()) {
      const payload = sortedPayload(row);
      if (existing[index].exists()) {
        if (JSON.stringify(sortedPayload(decodeOperation(existing[index].get("payload")))) !== JSON.stringify(payload)) {
          throw new Error("同じIDに異なる記録があります");
        }
      } else tx.set(refs[index], {payload, receivedAt: serverTimestamp()});
    }
  });
}

export async function pullOperations(eventId: string, mode: string, cursor?: Cursor) {
  await ensureFirebaseAuth();
  const source = collection(getFirebaseDb(), "events", eventId, "counterRuns", mode, "operations");
  const constraints: QueryConstraint[] = [orderBy("receivedAt"), orderBy(documentId()), limit(200)];
  if (cursor) constraints.push(startAfter(new Timestamp(cursor.seconds, cursor.nanoseconds), cursor.id));
  const page = await getDocsFromServer(query(source, ...constraints));
  const rows = page.docs.map(snapshot => {
    const row = decodeOperation(snapshot.get("payload"));
    if (!row || row.id !== snapshot.id || row.eventId !== eventId || row.mode !== mode) throw new Error("同期データのイベントまたはIDが不正です");
    return row;
  });
  const last = page.docs.at(-1);
  const at = last?.get("receivedAt") as Timestamp | undefined;
  return {rows, cursor: last && at ? {seconds: at.seconds, nanoseconds: at.nanoseconds, id: last.id} : cursor};
}

// An offer can be answered only once; never answer a replaced or cached offer.
export async function watchPreview(day:string, receive:(offer:{id:string;device:string;offer:string;at:Timestamp;answer?:string}|null,
  respond:(sdp:string)=>Promise<void>)=>void,fail:()=>void){
  const uid=await getFirebaseUid(),db=getFirebaseDb(),ref=doc(db,"events",day,"counterPreview",uid);
  return onSnapshot(ref,{includeMetadataChanges:true},snapshot=>{
    if(snapshot.metadata.hasPendingWrites)return;
    if(snapshot.metadata.fromCache){if(!navigator.onLine)fail();return;}
    const data=snapshot.data();
    receive(data?{id:data.id,device:data.device,offer:data.offer,at:data.at,answer:data.answer}:null,async sdp=>{
      await runTransaction(db,async tx=>{
        const stored=await tx.get(ref);
        if(!data||stored.get("id")!==data.id||stored.get("answer"))throw Error("接続要求が変わりました");
        tx.update(ref,{answer:sdp});
      });
    });
  },fail);
}


// Publication runs independently from the camera, command and upload paths.
function memberFeed(day:string){
  const db=getFirebaseDb();
  let closed=false,opened:number|null=null,ended:number|null=null;
  let stopPolicy:(()=>void)|undefined,stopRows:(()=>void)|undefined;
  let retry:ReturnType<typeof setTimeout>|undefined,flush:ReturnType<typeof setTimeout>|undefined;
  let generation=0;
  function reset(){
    generation++;stopRows?.();stopRows=undefined;clearTimeout(flush);flush=undefined;
  }
  function pause(){
    reset();stopPolicy?.();stopPolicy=undefined;clearTimeout(retry);
  }
  function reconnect(){
    pause();
    if(!closed&&opened!=null)retry=setTimeout(start,30000);
  }
  function start(){
    if(closed||opened==null||stopPolicy)return;
    stopPolicy=onSnapshot(doc(db,"counterPolicy","roles"),{includeMetadataChanges:true},policy=>{
      if(policy.metadata.fromCache)return;
      reset();
      const p=policy.data()??{};
      if(!p||p.day!==day||(!p.counts&&!p.graph))return;
      const epoch=generation;
      const source=collection(db,"events",day,"counterRuns","live","operations");
      let latest:import("firebase/firestore").QuerySnapshot|undefined;
      async function publish(){
        flush=undefined;
        const snap=latest;
        if(epoch!==generation||!snap||opened==null)return;
        const rows=snap.docs.map(d=>({...decodeOperation(d.get("payload")),synced:true}));
        const report=analyze(rows,{eventId:day,mode:"live",opened,closed:ended,now:Math.max(Date.now(),ended??opened,rows.reduce((at,r)=>Math.max(at,Number(r.at)||0),0))});
        const {entries,exits,occupancy,timeline}=report;
        const step=Math.max(1,Math.ceil(timeline.length/299));
        const points=timeline.filter((_,i)=>i%step===0||i===timeline.length-1).map(({at,occupancy})=>({at,occupancy}));
        const kinds=["counts","graph"].filter(k=>p[k]);
        await runTransaction(db,async tx=>{
          const refs=kinds.map(k=>doc(db,"counterViews",k));
          const docs=await Promise.all(refs.map(ref=>tx.get(ref)));
          if(epoch!==generation||docs.some(d=>d.get("size")>snap.size))return;
          const name=String(p.label||docs[0]?.get("name")||day.slice(-10)).slice(0,160);
          const base={day,name,size:snap.size,time:serverTimestamp()};
          refs.forEach((ref,i)=>{
            const old=docs[i];
            const values=kinds[i]==="counts"?{entries,exits,occupancy}:{points};
            if(old.exists()&&old.get("size")===snap.size&&old.get("day")===day&&
              Object.entries(values).every(([key,v])=>JSON.stringify(old.get(key))===JSON.stringify(v)))return;
            tx.set(ref,{...base,...values});
          });
        });
      }
      stopRows=onSnapshot(query(source,orderBy("receivedAt"),orderBy(documentId())),{includeMetadataChanges:true},snap=>{
        if(epoch!==generation||snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
        latest=snap;
        if(!flush)flush=setTimeout(()=>void publish().catch(()=>{if(epoch===generation)reconnect()}),800);
      },()=>{if(epoch===generation)reconnect()});
    },reconnect);
  }
  return {
    configure(startAt:number|null,endAt:number|null){
      if(closed||opened===startAt&&ended===endAt)return;
      pause();opened=startAt;ended=endAt;start();
    },
    stop(){closed=true;pause()}
  };
}

export async function watchStationRelease(
  eventId:string, device:string, release:()=>void, changed?:(version:number)=>void,
  issued?:(id:string, data:DocumentData)=>void, failed?:()=>void, assigned?:(at:Timestamp)=>void,
){
  const uid=await getFirebaseUid(), db=getFirebaseDb();
  // A listener error is terminal. Tell the UI to renew the subscriptions
  // after the next verified check, retaining the working ones until then.
  const stationRef=doc(db,"events",eventId,"counterDevices",uid);
  let stopped=false,checking=false;
  const feed=memberFeed(eventId);
  const revoke=()=>{if(!stopped){stopped=true;feed.stop();release();}};
  // A server transaction reads independently of the snapshot stream, which
  // may be shutting down as access to the live config is withdrawn.
  const checkRelease=()=>{
    if(stopped||checking)return;
    checking=true;
    void runTransaction(db,tx=>tx.get(stationRef),{maxAttempts:1}).then(snap=>{
      if(snap.get("device")!==device||snap.get("status")!=="approved")revoke();
    }).catch(()=>{/* Keep the regular connection checks on network failure. */})
      .finally(()=>{checking=false;});
  };
  const onError=()=>{if(!stopped){failed?.();checkRelease();}};
  const stopDevice=onSnapshot(stationRef,
    {includeMetadataChanges:true},snap=>{
      if(snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
      if(snap.get("device")!==device||snap.get("status")!=="approved"){revoke();return;}
      const updatedAt=snap.get("updatedAt");
      if(updatedAt instanceof Timestamp)assigned?.(updatedAt);
    },onError);
  const stopLive=onSnapshot(doc(db,"events",eventId,"counterConfig","live"),{includeMetadataChanges:true},snap=>{
    if(snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
    if(snap.get("closed")!=null)checkRelease();
    feed.configure(snap.get("opened")??null,snap.get("closed")??null);
    if(Number.isSafeInteger(snap.get("version")))changed?.(snap.get("version"));
  },error=>{if(error.code==="permission-denied")revoke();else onError();});
  const stopCommand=issued?onSnapshot(doc(db,"events",eventId,"counterCommands",uid),
    {includeMetadataChanges:true},snap=>{
      if(snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
      const data=snap.data();
      // The transaction still checks the current ID and state before execution.
      if(data?.state==="issued" && typeof data.id==="string")issued(data.id,data);
    },onError):undefined;
  return ()=>{stopped=true;feed.stop();stopDevice();stopLive();stopCommand?.();};
}

export async function readStationSchedule(eventId:string) {
  await ensureFirebaseAuth();
  const day=(await getDocFromServer(doc(getFirebaseDb(),"counterDays",eventId))).data();
  if(!day || eventId!==day.eventId+"_"+day.date || !/^([01]\d|2[0-3]):[0-5]\d$/.test(day.start))
    throw Error("開場予定を確認できません。");
  return {stage:day.stage,version:day.version,at:Date.parse(day.date+"T"+day.start+":00+09:00"),
    dayEnd:Date.parse(day.date+"T00:00:00+09:00")+86400000};
}
