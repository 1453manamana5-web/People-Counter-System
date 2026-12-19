// Emulator-only client for verifying compatibility with previously deployed stations.
import { collection, deleteField, doc, documentId, getDocFromServer, getDocsFromServer, limit, orderBy,
  query, runTransaction, serverTimestamp, startAfter, Timestamp, type QueryConstraint } from "firebase/firestore";
import { pairingCode } from "../public/people-counter/station-command.mjs";
import { ensureFirebaseAuth, getFirebaseDb, getFirebaseUid } from "./firebaseClient";
type Station = {name:string; device:string; role:"in"|"out"};
export async function enrollCounterStation(eventId: string, station: Pick<Station, "name" | "device" | "role">, pairing = false) {
  const uid = await getFirebaseUid();
  const db = getFirebaseDb();
  const ref = doc(db, "events", eventId, "counterDevices", uid);
  const code = pairing ? pairingCode() : null;
  await runTransaction(db, async tx => {
    const current = await tx.get(ref);
    if (current.exists() && current.get("device") !== station.device) throw new Error("このSafariには別の端末登録が紐づいています");
    if (current.exists() && (!code || current.get("status") === "approved")) return;
    const pairingFields = code ? {pairingIssuedAt:serverTimestamp()} : {};
    if (current.exists()) tx.update(ref,{...pairingFields,status:"pending",pairingConfirmed:deleteField()});
    else tx.set(ref,{...station,status:"pending",requestedAt:serverTimestamp(),...pairingFields});
    if (code) tx.set(doc(db,"events",eventId,"counterPairCodes",code),{uid,device:station.device,issuedAt:serverTimestamp(),usedAt:null});
  }, {maxAttempts: 1});
  return code;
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
