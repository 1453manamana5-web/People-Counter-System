// Spark backend: modular Firestore SDK, anonymous Auth, and new per-event approvals.
// Importing this file makes no requests. Rules in the same project must enforce
// every invariant; these client checks alone are not an authorization boundary.
const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const total = n => Number.isSafeInteger(n) && n >= 0;
const count = n => Number.isInteger(n) && n >= 1 && n <= 50;
const capacity = n => total(n) && n <= 1_000_000;
const label = s => typeof s === 'string' && s.trim().length > 0 &&
  [...s].length <= 80 && !/[\u0000-\u001f\u007f]/u.test(s);
const status = s => s === 'open' || s === 'closed';
const kinds = ['in', 'out', 'undo'];
const HISTORY_SIZE = 50;
const only = (object, keys) => object && typeof object === 'object' && !Array.isArray(object) &&
  Object.keys(object).every(key => keys.includes(key));

function failure(code, message) {
  return Object.assign(new Error(message), { code, counterError: true });
}
function check(condition, code, message) {
  if (!condition) throw failure(code, message);
}
function valid(condition) {
  check(condition, 'invalid-argument', '入力内容を確認してください。');
}
function ready(condition, message = '集計の状態を管理者に確認してください。') {
  check(condition, 'failed-precondition', message);
}
function allowed(condition) {
  check(condition, 'permission-denied', 'この端末には会場の操作権限がありません。');
}
function epochMs(value) {
  const ms = typeof value?.toMillis === 'function' ? Math.trunc(value.toMillis()) : value;
  ready(total(ms), '保存日時を確認できません。');
  return ms;
}
const validUid = uid => typeof uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(uid) &&
  !/^__.*__$/.test(uid);
const validDeviceLabel = name => label(name) && [...name].length <= 50 && name === name.trim();
function readDevice(snapshot) {
  if (!snapshot.exists()) return null;
  const data = snapshot.data();
  const { uid, label: deviceLabel, role, status: approval, requestedAt, decidedAt, decidedBy } = data;
  const approved = approval === 'approved' && ['admin', 'operator', 'viewer'].includes(role);
  const disabled = ['pending', 'revoked'].includes(approval) && role === 'none';
  ready(validUid(uid) && snapshot.id === uid && validDeviceLabel(deviceLabel) && (approved || disabled),
    '端末の登録内容を管理者に確認してください。');
  return { uid, label: deviceLabel, role, status: approval,
    requestedAt: requestedAt == null ? null : epochMs(requestedAt),
    decidedAt: decidedAt == null ? null : epochMs(decidedAt),
    decidedBy: validUid(decidedBy) ? decidedBy : null };
}
function readRole(snapshot) {
  const device = readDevice(snapshot);
  allowed(device?.status === 'approved' && ['admin', 'operator', 'viewer'].includes(device.role));
  return device.role;
}
function readEvent(data) {
  const { name, capacity: cap, status: gate, entries, exits, inside, revision, lastId } = data;
  ready(label(name) && capacity(cap) && status(gate) && (lastId === null || uuid(lastId)) &&
    [entries, exits, inside, revision].every(total) && entries - exits === inside);
  return { name, capacity: cap, status: gate, entries, exits, inside, revision, lastId };
}
function validOp(snapshot) {
  ready(snapshot.exists(), '直前の記録が見つかりません。');
  const op = snapshot.data();
  ready(uuid(op.id) && snapshot.id === op.id && typeof op.uid === 'string' && op.uid &&
    kinds.includes(op.kind) && count(op.amount) && total(op.inside) && total(op.revision) &&
    (op.kind === 'undo' ? uuid(op.parent) : op.parent === null));
  return { ...op, at: epochMs(op.at) };
}
function view(uid, role, event, op) {
  const { lastId, ...summary } = event;
  const mine = event.status === 'open' && op && op.id === lastId &&
    op.uid === uid && (op.kind === 'in' || op.kind === 'out');
  return { uid, role, event: summary,
    latest: mine ? { id: op.id, kind: op.kind, amount: op.amount, at: op.at } : null };
}
function recordInput(input) {
  valid(only(input, ['id', 'kind', 'amount', 'parent']));
  const { id, kind, amount, parent } = input;
  valid(uuid(id) && kinds.includes(kind) && count(amount));
  valid(kind === 'undo' ? uuid(parent) && parent !== id : parent === null);
  return { id, kind, amount, parent };
}
function controlInput(input) {
  valid(only(input, ['status', 'name', 'capacity']) && status(input.status));
  if ('name' in input) valid(label(input.name));
  if ('capacity' in input) valid(capacity(input.capacity));
  return { status: input.status, name: input.name?.trim(), capacity: input.capacity };
}
function mapError(error) {
  if (error?.counterError) return error;
  const code = String(error?.code ?? '').split('/').pop();
  if (code === 'unauthenticated') return failure(code, '端末の認証をやり直してください。');
  if (code === 'permission-denied') return failure(code, '会場の権限を管理者に確認してください。');
  if (code === 'resource-exhausted') return failure(code, '利用上限のため、受付を止めて管理者に確認してください。');
  if (['aborted', 'cancelled', 'deadline-exceeded', 'unavailable'].includes(code)) {
    return failure('offline', '通信結果を確認できません。同じ記録のまま再確認してください。');
  }
  // Unknown failures may have happened after committing; the UI must retain the ID.
  return failure('unavailable', '処理結果を確認できません。記録を残して再確認してください。');
}

export function createSparkApi({ sdk, db, auth, eventId, uid: expectedUid } = {}) {
  valid(typeof eventId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(eventId) &&
    !/^__.*__$/.test(eventId));
  ready(sdk && db && auth, 'Firebaseの接続設定がありません。');
  const session = sdk.doc(db, 'rebuildSessions', eventId);
  const operations = sdk.collection(session, 'operations');
  const opRef = id => sdk.doc(operations, id);
  const devices = sdk.collection(session, 'devices');
  const member = id => sdk.doc(devices, id);
  // Only a committed, immutable ledger item may be reused. Event and membership
  // are read from the server for every state/record/control transaction.
  let recent = null;
  // Share only an identical, currently running submission in this API instance.
  // No completed receipt is cached: a later retry must recheck the grant.
  const inFlight = new Map();
  function identity() {
    const current = auth.currentUser?.uid;
    check(validUid(current) && auth.currentUser.isAnonymous !== false &&
      (!expectedUid || expectedUid === current), 'unauthenticated', '同じ端末で認証し直してください。');
    return current;
  }
  function sameIdentity(uid) {
    check(identity() === uid, 'unauthenticated', '端末の認証が変わりました。再確認してください。');
  }
  async function latest(tx, event, uid) {
    if (event.status !== 'open' || event.lastId === null) return null;
    if (recent?.forUid === uid && recent.op.id === event.lastId) return recent.op;
    const op = validOp(await tx.get(opRef(event.lastId)));
    recent = { forUid: uid, op };
    return op;
  }
  async function deviceStatus(uid, targetUid = uid) {
    const snapshot = await sdk.getDocFromServer(member(targetUid));
    sameIdentity(uid);
    return { device: readDevice(snapshot) };
  }
  async function requestDevice(uid, input) {
    valid(only(input, ['label']) && typeof input.label === 'string');
    const deviceLabel = input.label.trim();
    valid(validDeviceLabel(deviceLabel));
    const ref = member(uid);
    const existing = await sdk.runTransaction(db, async tx => {
      sameIdentity(uid);
      const prior = readDevice(await tx.get(ref));
      if (prior) return prior; // Including revoked: never overwrite or reapply automatically.
      sameIdentity(uid);
      tx.set(ref, { uid, label: deviceLabel, role: 'none', status: 'pending',
        requestedAt: sdk.serverTimestamp(), decidedAt: null, decidedBy: null });
      return null;
    });
    sameIdentity(uid);
    return existing ? { device: existing } : deviceStatus(uid);
  }
  async function listDevices(uid) {
    const role = readRole(await sdk.getDocFromServer(member(uid)));
    sameIdentity(uid);
    allowed(role === 'admin');
    const page = await sdk.getDocsFromServer(sdk.query(devices,
      sdk.orderBy('requestedAt', 'desc'), sdk.limit(50)));
    sameIdentity(uid);
    return { items: page.docs.slice(0, 50).map(readDevice) };
  }
  async function decideDevice(uid, input) {
    valid(only(input, ['uid', 'status', 'role']) && validUid(input.uid));
    const { uid: targetUid, status: approval, role } = input;
    allowed(uid !== targetUid);
    valid((approval === 'approved' && ['operator', 'viewer'].includes(role)) ||
      (approval === 'revoked' && role === 'none'));
    const ref = member(targetUid);
    const unchanged = await sdk.runTransaction(db, async tx => {
      sameIdentity(uid);
      allowed(readRole(await tx.get(member(uid))) === 'admin');
      const target = readDevice(await tx.get(ref));
      check(target, 'not-found', '申請された端末が見つかりません。');
      allowed(target.role !== 'admin');
      if (target.status === approval && target.role === role) return target;
      sameIdentity(uid);
      tx.update(ref, { role, status: approval, decidedAt: sdk.serverTimestamp(), decidedBy: uid });
      return null;
    });
    sameIdentity(uid);
    return unchanged ? { device: unchanged } : deviceStatus(uid, targetUid);
  }
  async function readHistory(uid) {
    const role = readRole(await sdk.getDocFromServer(member(uid)));
    sameIdentity(uid);
    allowed(role === 'admin');
    // One extra document tells the UI whether the CSV is a partial export.
    const q = sdk.query(operations, sdk.orderBy('revision', 'desc'), sdk.limit(HISTORY_SIZE + 1));
    const page = await sdk.getDocsFromServer(q);
    sameIdentity(uid);
    return {
      items: page.docs.slice(0, HISTORY_SIZE).map(snapshot => {
        const { id, kind, amount, at, inside } = validOp(snapshot);
        return { id, kind, amount, at, inside };
      }),
      truncated: page.docs.length > HISTORY_SIZE
    };
  }
  async function call(action, input = {}) {
    try {
      const uid = identity();
      valid(['state', 'record', 'control', 'history', 'deviceStatus', 'requestDevice',
        'listDevices', 'decideDevice'].includes(action));
      if (['state', 'history', 'deviceStatus', 'listDevices'].includes(action)) valid(only(input, []));
      if (action === 'deviceStatus') return await deviceStatus(uid);
      if (action === 'requestDevice') return await requestDevice(uid, input);
      if (action === 'listDevices') return await listDevices(uid);
      if (action === 'decideDevice') return await decideDevice(uid, input);
      if (action === 'history') return await readHistory(uid);
      const record = action === 'record' ? recordInput(input) : null;
      const control = action === 'control' ? controlInput(input) : null;
      let staged = false;
      const transact = (reconcileError = null) => sdk.runTransaction(db, async tx => {
        staged = false;
        sameIdentity(uid);
        const role = readRole(await tx.get(member(uid)));
        if (control) allowed(role === 'admin');
        if (record) allowed(role === 'admin' || role === 'operator');
        const current = await tx.get(session);
        if (!current.exists()) {
          check(action === 'state' && role === 'admin', 'not-found',
            '会場が未作成です。管理者に先に受付画面を開いてもらってください。');
          const initial = { name: '文化祭', capacity: 0, status: 'closed',
            entries: 0, exits: 0, inside: 0, revision: 0, lastId: null };
          sameIdentity(uid);
          tx.set(session, initial);
          return view(uid, role, initial, null);
        }
        const event = readEvent(current.data());
        if (action === 'state') {
          if (role === 'viewer') return view(uid, role, event, null);
          return view(uid, role, event, await latest(tx, event, uid));
        }
        if (control) {
          const updated = { ...event, name: control.name ?? event.name,
            capacity: control.capacity ?? event.capacity, status: control.status };
          const op = await latest(tx, updated, uid);
          if (updated.name !== event.name || updated.capacity !== event.capacity ||
              updated.status !== event.status) {
            updated.revision++;
            ready(total(updated.revision));
            sameIdentity(uid);
            tx.update(session, { name: updated.name, capacity: updated.capacity,
              status: updated.status, revision: updated.revision });
          }
          return view(uid, role, updated, op);
        }

        const { id, kind, amount, parent } = record;
        const ref = opRef(id);
        const saved = await tx.get(ref);
        if (saved.exists()) {
          const prior = validOp(saved);
          check(prior.uid === uid && prior.kind === kind && prior.amount === amount && prior.parent === parent,
            'already-exists', '記録IDを照合できません。管理者に確認してください。');
          const op = event.lastId === id ? prior : await latest(tx, event, uid);
          return { ...view(uid, role, event, op), opId: id, ackId: id };
        }
        // This second pass can acknowledge an existing, identical operation only.
        // If there is no entry, propagate the original refusal without writing.
        if (reconcileError) throw reconcileError;
        ready(event.status === 'open', '受付は終了しています。');
        let basis = kind;
        if (kind === 'undo') {
          const stale = '次の記録があるため取り消せません。管理者に確認してください。';
          ready(event.lastId === parent, stale);
          // Never authorize an undo from a cached client-side pointer.
          const original = validOp(await tx.get(opRef(parent)));
          ready(original.uid === uid && original.amount === amount &&
            (original.kind === 'in' || original.kind === 'out'), stale);
          basis = original.kind;
        }
        const delta = kind === 'undo' ? -amount : amount;
        const entries = event.entries + (basis === 'in' ? delta : 0);
        const exits = event.exits + (basis === 'out' ? delta : 0);
        const inside = entries - exits, revision = event.revision + 1;
        ready([entries, exits, inside, revision].every(total), '在場者数と操作人数を確認してください。');
        const updated = { ...event, entries, exits, inside, revision, lastId: id };
        const operation = { uid, id, kind, amount, parent, at: sdk.serverTimestamp(), inside, revision };
        sameIdentity(uid);
        tx.set(ref, operation);
        tx.update(session, { entries, exits, inside, revision, lastId: id });
        staged = true;
        // Until the next server read, only the immediate UI receipt uses the
        // local display time. Stored timestamps and all CSV rows are server time.
        return { ...view(uid, role, updated, { ...operation, at: Date.now() }), opId: id, ackId: id };
      });
      const key = record && JSON.stringify([uid, record.id, record.kind, record.amount, record.parent]);
      let pending = key && inFlight.get(key);
      if (!pending) {
        pending = transact().catch(error => {
          // A competing commit may win before a create-only write is evaluated.
          // Never retry a rejected write or weaken the fresh permission checks.
          if (!record || !staged || error?.counterError ||
              String(error?.code ?? '').split('/').pop() !== 'permission-denied') throw error;
          return transact(error);
        });
        if (key) inFlight.set(key, pending);
      }
      try {
        const result = await pending;
        sameIdentity(uid);
        return result;
      } finally {
        if (key && inFlight.get(key) === pending) inFlight.delete(key);
      }
    } catch (error) {
      throw mapError(error);
    }
  }
  return Object.freeze({ call,
    state: () => call('state'), record: input => call('record', input),
    history: () => call('history'), control: input => call('control', input),
    deviceStatus: () => call('deviceStatus'), requestDevice: input => call('requestDevice', input),
    listDevices: () => call('listDevices'), decideDevice: input => call('decideDevice', input) });
}
export default createSparkApi;
