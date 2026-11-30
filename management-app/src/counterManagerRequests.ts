import {collection, doc, onSnapshot, query, runTransaction, serverTimestamp, Timestamp, where} from "firebase/firestore";
import {getFirebaseDb, getFirebaseUid} from "../../counter-app/src/managerFirebaseClient";

type Decision = "approved" | "rejected";
export type ManagerRequest = {uid: string; name: string; status: "pending" | Decision; requestedAt: Timestamp};
const requestCollection = "counterManagerRequests";

function readRequest(uid: string, data: Record<string, unknown> | undefined): ManagerRequest | null {
  if (!data) return null;
  const {name, status, requestedAt} = data;
  if (typeof name !== "string" || !name.trim() || !(requestedAt instanceof Timestamp) ||
      (status !== "pending" && status !== "approved" && status !== "rejected")) return null;
  return {uid, name, status, requestedAt};
}

export function watchOwnManagerRequest(uid: string, next: (request: ManagerRequest | null) => void, unavailable: () => void) {
  return onSnapshot(doc(getFirebaseDb(), requestCollection, uid), {includeMetadataChanges: true}, snapshot => {
    if (snapshot.metadata.fromCache) unavailable();
    else if (!snapshot.metadata.hasPendingWrites) next(readRequest(snapshot.id, snapshot.data()));
  }, unavailable);
}

export function watchPendingManagerRequests(next: (requests: ManagerRequest[]) => void, unavailable: () => void) {
  const pending = query(collection(getFirebaseDb(), requestCollection), where("status", "==", "pending"));
  return onSnapshot(pending, {includeMetadataChanges: true}, snapshot => {
    if (snapshot.metadata.fromCache) {
      unavailable();
      return;
    }
    const rows = snapshot.docs.filter(row => !row.metadata.hasPendingWrites).flatMap(row => {
      const request = readRequest(row.id, row.data());
      return request ? [request] : [];
    });
    next(rows.sort((a, b) => a.requestedAt.toMillis() - b.requestedAt.toMillis()));
  }, unavailable);
}

export async function requestManagerAccess(expectedUid: string, rawName: string) {
  const uid = await getFirebaseUid(), name = rawName.trim();
  if (uid !== expectedUid || !name || name.length > 40) throw Error("端末名と端末の認証状態を確認してください。");
  const db = getFirebaseDb(), reference = doc(db, requestCollection, uid);
  await runTransaction(db, async tx => {
    const existing = await tx.get(reference);
    if (existing.get("status") === "pending" || existing.get("status") === "approved") return;
    tx.set(reference, {name, status: "pending", requestedAt: serverTimestamp()});
  });
}

export async function decideManagerRequest(request: ManagerRequest, status: Decision) {
  const db = getFirebaseDb(), decidedBy = await getFirebaseUid();
  const reference = doc(db, requestCollection, request.uid);
  await runTransaction(db, async tx => {
    const current = readRequest(request.uid, (await tx.get(reference)).data());
    if (current?.status !== "pending" || current.name !== request.name || !current.requestedAt.isEqual(request.requestedAt)) {
      throw Error("申請が更新されました。最新の一覧を確認してください。");
    }
    tx.update(reference, {status, decidedAt: serverTimestamp(), decidedBy});
    if (status === "approved") {
      tx.set(doc(db, "counterManagers", request.uid), {name: current.name, role: "subAdmin", enabled: true});
    }
  });
}
