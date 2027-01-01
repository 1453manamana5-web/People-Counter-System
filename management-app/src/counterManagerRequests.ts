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
  if (uid !== expectedUid || !name || name.length > 40) throw Error("名前と端末の認証状態を確認してください。");
  const db = getFirebaseDb(), reference = doc(db, requestCollection, uid);
  await runTransaction(db, async tx => {
    const existing = await tx.get(reference);
    if (existing.get("status") === "pending" || existing.get("status") === "approved") return;
    tx.set(reference, {name, status: "pending", requestedAt: serverTimestamp()});
  });
}

export async function decideManagerRequest(request: ManagerRequest, status: Decision, role:"subAdmin"|"member"="subAdmin") {
  const db = getFirebaseDb(), decidedBy = await getFirebaseUid();
  const reference = doc(db, requestCollection, request.uid);
  await runTransaction(db, async tx => {
    const current = readRequest(request.uid, (await tx.get(reference)).data());
    if (current?.status !== "pending" || current.name !== request.name || !current.requestedAt.isEqual(request.requestedAt)) {
      throw Error("申請が更新されました。最新の一覧を確認してください。");
    }
    tx.update(reference, {status, decidedAt: serverTimestamp(), decidedBy});
    if (status === "approved") {
      tx.set(doc(db, "counterManagers", request.uid), {name: current.name, role, enabled: true});
    }
  });
}

// Only the management app attempts setup. The server serializes the two writes
// on the single-use setup document, including when multiple tabs race.
export async function claimFirstManager(expectedUid: string) {
  const db = getFirebaseDb(), uid = await getFirebaseUid();
  if (uid !== expectedUid) return false;
  const setup = doc(db, "counterAdministration", "initial");
  const grant = doc(db, "counterManagers", uid);
  try {
    return await runTransaction(db, async tx => {
      const initial = await tx.get(setup);
      if (!["*", uid].includes(initial.get("firstUid"))) return false;
      if ((await tx.get(grant)).exists() || (await tx.get(doc(db, requestCollection, uid))).exists()) return false;
      tx.set(setup, {claimed: true});
      tx.set(grant, {name: "管理者", role: "admin", enabled: true});
      return true;
    });
  } catch (error) {
    // A reservation for a different device is private. Ordinary enrollment
    // also stays available while an older ruleset is still deployed.
    if ((error as {code?: string}).code === "permission-denied") return false;
    throw error;
  }
}

export async function transferManager(expectedUid: string, target: {uid: string; name: string}) {
  const db = getFirebaseDb(), uid = await getFirebaseUid();
  if (uid !== expectedUid || uid === target.uid) throw Error("引き継ぎ元の管理端末を確認してください。");
  const outgoing = doc(db, "counterManagers", uid), incoming = doc(db, "counterManagers", target.uid);
  await runTransaction(db, async tx => {
    const from = await tx.get(outgoing);
    if (from.get("enabled") !== true || from.get("role") !== "admin") throw Error("管理者権限が必要です。");
    const to = await tx.get(incoming);
    if (to.get("enabled") !== true || to.get("role") !== "subAdmin" || to.get("name") !== target.name) {
      throw Error("引き継ぎ先の登録が変わりました。管理端末の一覧を確認してください。");
    }
    tx.update(outgoing, {enabled: false, role: "transferred", transferredTo: target.uid, transferredAt: serverTimestamp()});
    tx.update(incoming, {role: "admin"});
  });
}

export type MemberAction = "promoteMember" | "demoteMember" | "removeMember";
type Member = Pick<import("./counterAuth").CounterManager, "uid" | "name" | "role" | "accountId">;

// Only act on the exact selection shown in the local directory. Re-read both
// sides on every transaction retry, including when an administrator was revoked.
export async function manageMembers(expectedUid: string, targets: Member[], action: MemberAction) {
  const db = getFirebaseDb(), uid = await getFirebaseUid();
  if (uid !== expectedUid || !targets.length || targets.some(t => t.uid === uid) ||
      new Set(targets.map(t => t.uid)).size !== targets.length) {
    throw Error("自分以外の管理端末を選択してください。");
  }
  await runTransaction(db, async tx => {
    const actor = await tx.get(doc(db, "counterManagers", uid));
    if (actor.get("enabled") !== true || actor.get("role") !== "admin") throw Error("管理者権限が必要です。");
    const grants = await Promise.all(targets.map(t => tx.get(doc(db, "counterManagers", t.uid))));
    const requests = action === "removeMember"
      ? await Promise.all(targets.map(t => tx.get(doc(db, requestCollection, t.uid)))) : [];
    grants.forEach((grant, i) => {
      const target = targets[i];
      if (grant.get("enabled") !== true || grant.get("role") !== target.role || grant.get("name") !== target.name ||
          (target.role === "admin" && grant.get("accountId") !== target.accountId) ||
          (action === "promoteMember" && target.role !== "subAdmin") ||
          (action === "demoteMember" && target.role !== "admin")) {
        throw Error("対象の登録が変わりました。管理端末の一覧を確認してください。");
      }
      if (action === "removeMember") {
        if (requests[i].exists()) tx.delete(requests[i].ref);
        tx.delete(grant.ref);
      } else {
        tx.update(grant.ref, {role: action === "promoteMember" ? "admin" : "subAdmin",
          updatedAt: serverTimestamp(), updatedByUid: uid});
      }
    });
  });
}
