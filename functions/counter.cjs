'use strict';

// Firebase SDKs are injected at the edge. Unit tests need no network or credentials.
const ROLES = ['admin', 'operator', 'viewer'];
const KINDS = ['in', 'out', 'undo'];
const MAX_HISTORY = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = id => typeof id === 'string' && UUID.test(id);
const validTotal = n => Number.isSafeInteger(n) && n >= 0;
const validAmount = n => Number.isInteger(n) && n >= 1 && n <= 50;
const validCapacity = n => validTotal(n) && n <= 1_000_000;
const validStatus = value => value === 'open' || value === 'closed';
const validName = name => typeof name === 'string' && name.trim().length > 0 &&
  [...name].length <= 80 && !/[\u0000-\u001f\u007f]/u.test(name);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => isObject(value) && Object.keys(value).every(key => keys.includes(key));

class CounterError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function requireThat(condition, code, message) {
  if (!condition) throw new CounterError(code, message);
}
function valid(condition) {
  requireThat(condition, 'invalid-argument', '入力内容を確認してください。');
}
function allowed(condition) {
  requireThat(condition, 'permission-denied', 'この会場でこの操作を行う権限がありません。');
}
function ready(condition, message = '会場の設定を管理者に確認してください。') {
  requireThat(condition, 'failed-precondition', message);
}
function readEvent(data) {
  const { name, capacity, status, entries, exits, inside, revision } = data;
  ready(validName(name) && validCapacity(capacity) && validStatus(status) &&
    [entries, exits, inside, revision].every(validTotal) && entries - exits === inside);
  return { name, capacity, status, entries, exits, inside, revision };
}
function pointer(data) {
  if (!isObject(data) || !isUuid(data.id) || !['in', 'out'].includes(data.kind) ||
      !validAmount(data.amount) || !validTotal(data.at)) return null;
  const { id, kind, amount, at } = data;
  return { id, kind, amount, at };
}
function historyItem(snapshot) {
  const { kind, amount, at, inside } = snapshot.data();
  ready(isUuid(snapshot.id) && KINDS.includes(kind) && validAmount(amount) &&
    validTotal(at) && validTotal(inside), '履歴を管理者に確認してください。');
  return { id: snapshot.id, kind, amount, at, inside };
}
function validateRecord(input) {
  valid(only(input, ['id', 'kind', 'amount', 'parent']));
  valid(isUuid(input.id) && KINDS.includes(input.kind) && validAmount(input.amount));
  valid(input.kind === 'undo' ? isUuid(input.parent) : input.parent === null);
  const id = input.id.toLowerCase();
  const parent = input.parent === null ? null : input.parent.toLowerCase();
  valid(parent !== id);
  return { id, kind: input.kind, amount: input.amount, parent };
}
function nextRevision(event) {
  ready(validTotal(event.revision + 1));
  return event.revision + 1;
}
function adjusted(event, originalKind, amount, undo) {
  const delta = undo ? -amount : amount;
  const entries = event.entries + (originalKind === 'in' ? delta : 0);
  const exits = event.exits + (originalKind === 'out' ? delta : 0);
  const inside = entries - exits;
  ready([entries, exits, inside].every(validTotal), '在場者数と操作人数を確認してください。');
  // Capacity is a warning threshold, not a reason to lose a real crossing.
  return { entries, exits, inside, revision: nextRevision(event) };
}

function makeCounter({ db, now = Date.now }) {
  return async function handle(request) {
    const uid = request.auth?.uid;
    requireThat(typeof uid === 'string' && uid.length > 0, 'unauthenticated', 'ログインしてください。');
    allowed(uid.length <= 128 && !uid.includes('/') && uid !== '.' && uid !== '..');
    valid(only(request.data, ['action', 'eventId', 'input']));
    const { action, eventId, input = {} } = request.data;
    valid(typeof eventId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(eventId) &&
      !/^__.*__$/.test(eventId));
    valid(['state', 'record', 'history', 'control'].includes(action));
    if (action === 'state' || action === 'history') valid(only(input, []));
    const record = action === 'record' ? validateRecord(input) : null;
    if (action === 'control') {
      valid(only(input, ['status', 'name', 'capacity']) && validStatus(input.status));
      if ('capacity' in input) valid(validCapacity(input.capacity));
      if ('name' in input) valid(validName(input.name));
    }

    const eventRef = db.collection('events').doc(eventId);
    const memberRef = eventRef.collection('members').doc(uid);
    const operations = eventRef.collection('operations');
    return db.runTransaction(async tx => {
      // Re-read membership inside every transaction and every contention retry.
      const memberSnap = await tx.get(memberRef);
      const member = memberSnap.data();
      allowed(memberSnap.exists && member?.enabled === true && member.active !== false &&
        ROLES.includes(member.role));
      const { role } = member;
      const writable = role === 'admin' || role === 'operator';
      if (action === 'history' || action === 'control') allowed(role === 'admin');
      if (action === 'record') allowed(writable);
      const eventSnap = await tx.get(eventRef);
      requireThat(eventSnap.exists, 'not-found', '会場が見つかりません。');
      const event = readEvent(eventSnap.data());
      const last = pointer(member.latest);
      function state(current, latest) {
        return { uid, role, event: current, latest: writable && current.status === 'open' ? latest : null };
      }
      if (action === 'state') return state(event, last);
      if (action === 'history') {
        const page = await tx.get(operations.orderBy('revision', 'desc').limit(MAX_HISTORY + 1));
        return { items: page.docs.slice(0, MAX_HISTORY).map(historyItem), truncated: page.docs.length > MAX_HISTORY };
      }
      if (action === 'control') {
        const change = { status: input.status, name: input.name?.trim() ?? event.name,
          capacity: input.capacity ?? event.capacity };
        const before = { status: event.status, name: event.name, capacity: event.capacity };
        if (Object.keys(change).every(k => before[k] === change[k])) return state(event, last);
        const revision = nextRevision(event);
        const at = now();
        tx.create(eventRef.collection('controls').doc(String(revision)), { uid, before, after: change, revision, at });
        tx.update(eventRef, { ...change, revision, updatedAt: at });
        return state({ ...event, ...change, revision }, last);
      }

      const { id, kind, amount, parent } = record;
      const ref = operations.doc(id);
      const prior = await tx.get(ref);
      if (prior.exists) {
        const saved = prior.data();
        requireThat(saved.uid === uid && saved.kind === kind && saved.amount === amount &&
          saved.parent === parent, 'already-exists', 'この記録は照合が必要です。管理者に確認してください。');
        // Return fresh totals, never the historical snapshot. Acknowledgement is
        // still safe after closing, but not after write permission is revoked.
        return { ...state(event, last), opId: id };
      }
      ready(event.status === 'open', '受付は終了しています。');
      const undo = kind === 'undo';
      if (undo) {
        const stale = 'この操作はもう取り消せません。最新の記録を確認してください。';
        ready(last?.id === parent && last.amount === amount, stale);
        const original = (await tx.get(operations.doc(parent))).data();
        ready(original?.uid === uid && original.kind === last.kind &&
          original.amount === amount && !original.undoneBy, stale);
      }
      const counts = adjusted(event, undo ? last.kind : kind, amount, undo);
      const at = now();
      const latest = undo ? null : { id, kind, amount, at };
      // All reads precede all writes. The ledger, counts and user's single undo
      // pointer are committed together. A new operation retires the prior pointer.
      tx.create(ref, { uid, kind, amount, parent, at, ...counts });
      if (undo) tx.update(operations.doc(parent), { undoneBy: id });
      tx.update(eventRef, { ...counts, updatedAt: at });
      tx.update(memberRef, { latest });
      return { ...state({ ...event, ...counts }, latest), opId: id };
    });
  };
}
module.exports = { makeCounter, CounterError };
