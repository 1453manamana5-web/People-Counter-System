// Same database/version as the prototype: old events stay intact. Metadata uses
// reserved IDs in the existing store, so an old open tab cannot block an upgrade.
const DB_NAME = 'pcs-koken-people-counter-prototype-v1';
const STATE = 'meta:people-counter-state';
const LEDGER = 'meta:counter-ledger-version';
const isOperation = row => row.kind === 'passage' || row.kind === 'revision';
const LEASE = 'meta:people-counter-camera';
export const LEASE_MS = 15000;
const validEvent = row => typeof row.session === 'string' && (row.delta === 1 || row.delta === -1);
export function orderedEvents(rows, session) {
  return rows.filter(row => validEvent(row) && row.session === session).sort((a, b) => {
    const sa = Number.isFinite(a.seq), sb = Number.isFinite(b.seq);
    if (sa && sb) return a.seq - b.seq;
    if (sa !== sb) return sa ? 1 : -1;
    return String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id));
  });
}
export function totalOf(events) {
  // Old versions could store an excessive -1 from two tabs. Keep the original
  // evidence, but never let it create a hidden debt against future visitors.
  return events.reduce((sum, event) => Math.max(0, sum + event.delta), 0);
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined)
    .map(key => [key, canonical(value[key])]));
}
function ledgerContent({synced, ...row}) {
  if (row.kind !== 'revision') return JSON.stringify(canonical(row));
  const {at,source,direction,person,invalid,clockWarning,clockUncertainty,configVersion,...revision} = row;
  const snapshot = fields => fields && {...fields,clockWarning:fields.clockWarning ?? '',clockUncertainty:fields.clockUncertainty ?? null};
  return JSON.stringify(canonical({...revision,before:snapshot(revision.before),after:snapshot(revision.after),resolves:revision.resolves ?? []}));
}
export async function openRecordStore({ database=DB_NAME, indexedDB = globalThis.indexedDB,
  uuid = () => globalThis.crypto.randomUUID(), legacySession = null, onClose = () => {} } = {}) {
  if (!indexedDB) throw new Error('このブラウザは端末内保存に対応していません。');
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('events')) request.result.createObjectStore('events', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('以前の画面を閉じて再試行してください。'));
  });
  db.onversionchange = () => { db.close(); onClose(); };
  // Keep validation and writes in the same transaction, even on a cache miss.
  // A different tab can advance the session revision while this tab is idle.
  let cached;
  // The automatic display/upload path reads immutable snapshots. A second
  // tab changes the generation in the same transaction as its writes.
  // Explicit exports and manual sync still read the database directly.
  let ledgerRows, generation, loadedAt;
  const versionOf = rows => rows.find(row => row.id === LEDGER)?.version ?? 0;
  function loadLedger(rows) {
    generation = versionOf(rows);
    ledgerRows = rows.filter(isOperation);
    loadedAt = performance.now();
    return ledgerRows;
  }
  function changedLedger(store, rows, changes) {
    if (!changes.length) return;
    const previous = versionOf(rows);
    store.put({id:LEDGER, version:previous + 1});
    store.transaction.addEventListener('complete', () => {
      if (!ledgerRows || previous !== generation) return;
      // Copy once per batch. Keep primary-key order and don't mutate rows
      // held by an upload which is already in flight.
      const next = ledgerRows.slice();
      for (const row of changes) {
        let low = 0, high = next.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (next[mid].id < row.id) low = mid + 1;
          else high = mid;
        }
        if (next[low]?.id === row.id) next[low] = row;
        else next.splice(low, 0, row);
      }
      generation++;
      ledgerRows = next;
    });
  }
  function ledgerSnapshot() {
    // Older tabs do not maintain the generation. Periodically reconcile
    // against disk even if the generation appears unchanged.
    return transact('readonly', rows => {
      if (ledgerRows && versionOf(rows) === generation && performance.now() - loadedAt < 30000) return ledgerRows;
      return null;
    }, [LEDGER]).then(rows => rows ?? transact('readonly', loadLedger));
  }
  const transact = (mode, operation, keys, needsSession = false) => new Promise((resolve, reject) => {
    const tx = db.transaction('events', mode), store = tx.objectStore('events');
    let result, failure;
    const run = (rows, session) => {
      try { result = operation(rows, store, session); }
      catch (error) { failure = error; tx.abort(); }
    };
    const readAll = () => {
      const request = store.getAll();
      request.onsuccess = () => {
        try { run(request.result, needsSession ? snapshot(request.result) : undefined); }
        catch (error) { failure = error; tx.abort(); }
      };
    };
    if (!keys) readAll();
    else {
      const requests = keys.map(key => store.get(key));
      // IndexedDB delivers the requests in issue order.
      requests.at(-1).onsuccess = () => {
        const rows = requests.map(request => request.result).filter(Boolean);
        if (needsSession) {
          const state = rows.find(row => row.id === STATE);
          if (!cached || cached.revision !== state?.revision || cached.session !== state?.activeSession) {
            readAll();
            return;
          }
        }
        run(rows, cached);
      };
    }
    tx.oncomplete = () => {
      if (needsSession) cached = result.snapshot ?? result;
      resolve(result);
    };
    tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error('記録を保存できませんでした。'));
  });
  const stateFrom = rows => {
    const state = rows.find(row => row.id === STATE);
    if (!state?.activeSession) throw new Error('試験情報を読み込めませんでした。画面を再読み込みしてください。');
    return state;
  };
  const snapshot = (rows, state = stateFrom(rows)) => {
    const events = orderedEvents(rows, state.activeSession);
    return { session: state.activeSession, revision: state.revision, events, total: totalOf(events) };
  };
  let initial;
  try {
    initial = await transact('readwrite', (rows, store) => {
      let state = rows.find(row => row.id === STATE);
      if (!state?.activeSession) {
        const latest = rows.filter(validEvent).sort((a, b) => String(a.at).localeCompare(String(b.at))).at(-1);
        state = { id: STATE, activeSession: legacySession || latest?.session || uuid(), revision: 1 };
        store.put(state);
      }
      loadLedger(rows);
      return snapshot(rows, state);
    });
  } catch (error) { db.close(); throw error; }
  cached = initial;
  const cursorId = (eventId, mode) => "meta:counter-cursor:" + JSON.stringify([eventId, mode]);
  return {
    initial,
    read: () => transact('readonly', (_, __, current) => current, [STATE], true),
    append: ({ delta, type, confidence, direction, expectedSession, owner, now = Date.now(), passage }) => {
      const sequenceId = passage && "meta:counter-sequence:" + JSON.stringify([passage.eventId, passage.mode, passage.device]);
      const keys = [STATE];
      if (type === 'auto') keys.push(LEASE);
      if (sequenceId) keys.push(sequenceId, LEDGER);
      return transact('readwrite', (rows, store, current) => {
        if (![1, -1].includes(delta) || !['auto', 'manual'].includes(type)) throw new Error('記録の内容が不正です。');
        const state = stateFrom(rows);
        if (expectedSession !== state.activeSession) return { status: 'session-changed', snapshot: current };
        if (type === 'auto') {
          const lease = rows.find(row => row.id === LEASE);
          if (!lease || lease.owner !== owner || lease.sessionId !== expectedSession || lease.expiresAt <= now) {
            return { status: 'lease-lost', snapshot: current };
          }
        }
        if (delta < 0 && (direction ? totalOf(current.events.filter(item=>item.direction===direction)) : current.total) === 0) return { status: 'unchanged', snapshot: current };
        const record = { id: uuid(), session: expectedSession, delta, type, ...(Number.isFinite(confidence)?{confidence}:{}), ...(direction ? {direction} : {}), at: new Date(now).toISOString(), seq: state.revision + 1 };
        const next = { ...state, revision: state.revision + 1 };
        store.add(record); store.put(next);
        if (passage) {
          const number = (rows.find(row => row.id === sequenceId)?.number ?? 0) + 1;
          store.put({ id: sequenceId, number });
          const entry = { ...passage, id: "ledger:" + record.id, passageId: record.id, sequence: number, kind: 'passage', synced: false };
          store.add(entry);
          changedLedger(store, rows, [entry]);
        }
        return { status: 'saved', snapshot: {session:expectedSession, revision:next.revision,
          events:current.events.concat(record), total:Math.max(0,current.total + delta)} };
      }, keys, true);
    },
    ledger: () => transact('readonly', rows => rows.filter(isOperation)),
    ledgerSnapshot,
    addLedger: row => transact('readwrite', (rows, store) => {
      store.add(row);
      changedLedger(store, rows, [row]);
    }, [LEDGER]),
    readCursor: (eventId, mode) => transact('readonly', rows => rows[0]?.cursor, [cursorId(eventId, mode)]),
    mergeLedger: async (incoming, checkpoint) => {
      if (!incoming.length) return;
      const keys = incoming.map(row => row.id);
      if (new Set(keys).size !== keys.length) throw new Error('同期ページの記録IDが重複しています。');
      return transact('readwrite', (rows, store) => {
        const existing = new Map(rows.filter(isOperation).map(row => [row.id, row]));
        const changes = [];
        for (const row of incoming) {
          const old = existing.get(row.id);
          if (old) {
            if (ledgerContent(old) !== ledgerContent(row)) throw new Error('同一IDの記録内容が一致しません: ' + row.id);
            if (old.synced) continue;
          }
          const saved = {...(old ?? row), synced:true};
          if (old) store.put(saved);
          else store.add(saved);
          changes.push(saved);
        }
        changedLedger(store, rows, changes);
        // Never advance past a failed merge. An older tab replaying a page
        // can only cause a harmless re-read, never skip uncommitted records.
        if (checkpoint) {
          const {eventId, mode, cursor} = checkpoint;
          if (cursor.id !== incoming.at(-1).id || !Number.isSafeInteger(cursor.seconds) ||
              !Number.isSafeInteger(cursor.nanoseconds) ||
              incoming.some(row => row.eventId !== eventId || row.mode !== mode)) {
            throw new Error('同期位置と記録が一致しません。');
          }
          store.put({id:cursorId(eventId, mode), cursor});
        }
      }, [...keys, LEDGER]);
    },
    newSession: () => transact('readwrite', (rows, store) => {
      const previous = stateFrom(rows), state = { id: STATE, activeSession: uuid(), revision: previous.revision + 1 };
      store.put(state); store.delete(LEASE);
      return snapshot([], state);
    }, [STATE]),
    // Another open tab must not take commands or report an idle camera
    // while the measuring tab owns the lease. Only read the lease row.
    canControlCamera: (owner, now = Date.now()) => new Promise((resolve, reject) => {
      const tx = db.transaction('events', 'readonly');
      const request = tx.objectStore('events').get(LEASE);
      tx.oncomplete = () => {
        const lease = request.result;
        resolve(!lease || lease.owner === owner || lease.expiresAt <= now || lease.expiresAt - now > LEASE_MS * 2);
      };
      tx.onabort = () => reject(tx.error || new Error('カメラの使用状況を確認できません。'));
    }),
    acquireLease: (owner, sessionId, now = Date.now()) => transact('readwrite', (rows, store) => {
      if (stateFrom(rows).activeSession !== sessionId) return false;
      const lease = rows.find(row => row.id === LEASE);
      const active = lease && lease.expiresAt > now && lease.expiresAt - now <= LEASE_MS * 2;
      if (active && lease.owner !== owner) return false;
      store.put({ id: LEASE, owner, sessionId, expiresAt: now + LEASE_MS }); return true;
    }, [STATE, LEASE]),
    renewLease: (owner, sessionId, now = Date.now()) => transact('readwrite', (rows, store) => {
      const lease = rows.find(row => row.id === LEASE);
      if (stateFrom(rows).activeSession !== sessionId || !lease || lease.owner !== owner || lease.expiresAt <= now) return false;
      store.put({ ...lease, expiresAt: now + LEASE_MS }); return true;
    }, [STATE, LEASE]),
    releaseLease: owner => transact('readwrite', (rows, store) => {
      if (rows.find(row => row.id === LEASE)?.owner === owner) store.delete(LEASE);
    }, [LEASE]),
    close() { db.close(); },
  };
}
