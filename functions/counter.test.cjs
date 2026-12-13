'use strict';
// No Firebase SDK, network, emulator, key or file writes. The independent
// integration suite covers the function wrapper and contention in more depth.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCounter, CounterError } = require('./counter.cjs');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const evt = 'events/festival';
function setup() {
  const data = new Map([
    [evt, { name: 'Demo Hall', capacity: 1, status: 'open', entries: 0, exits: 0, inside: 0, revision: 0 }],
    [evt + '/members/A', { enabled: true, role: 'operator' }],
    [evt + '/members/B', { enabled: true, role: 'operator' }],
    [evt + '/members/Z', { enabled: true, role: 'admin' }],
    [evt + '/members/V', { enabled: true, role: 'viewer' }]
  ]);
  const ref = path => ({ path, collection: name => directory(path + '/' + name) });
  const directory = path => ({ doc: key => ref(path + '/' + key) });
  const db = { collection: directory, runTransaction: async fn => {
    const changes = [];
    const result = await fn({
      get: async r => {
        assert.equal(changes.length, 0, 'no reads after writes');
        const before = structuredClone(data.get(r.path));
        return { exists: data.has(r.path), data: () => before };
      },
      create: (r, value) => { assert(!data.has(r.path)); changes.push([r.path, value]); },
      update: (r, value) => { assert(data.has(r.path)); changes.push([r.path, { ...data.get(r.path), ...value }]); }
    });
    for (const [key, value] of changes) data.set(key, structuredClone(value));
    return result;
  } };
  const handler = makeCounter({ db, now: () => 1_800_000_000_000 });
  const call = (uid, action, input = {}) => handler({ auth: uid && { uid }, data: { eventId: 'festival', action, input } });
  const record = (uid, n, kind, amount = 1, parent = null) =>
    call(uid, 'record', { id: id(n), kind, amount, parent: parent === null ? null : id(parent) });
  return { data, call, record };
}
function denied(promise, code) {
  return assert.rejects(promise, error => error instanceof CounterError && error.code === code);
}

test('Retry returns current state and never restores old totals or the old undo target', async () => {
  const { call, record } = setup();
  await record('A', 1, 'in', 2);
  await record('B', 2, 'in', 5);
  await record('A', 3, 'out', 1);
  const retry = await record('A', 1, 'in', 2);
  assert.equal(retry.event.inside, 6);
  assert.equal(retry.event.revision, 3);
  assert.equal(retry.latest.id, id(3));
  await denied(record('A', 1, 'in', 3), 'already-exists');
  await denied(record('A', 4, 'undo', 2, 1), 'failed-precondition');
  const cancelled = await record('A', 5, 'undo', 1, 3);
  assert.equal(cancelled.latest, null);
  assert.equal(cancelled.event.inside, 7);
  assert.deepEqual(await record('A', 5, 'undo', 1, 3), cancelled);
  assert.equal((await call('B', 'state')).latest.id, id(2));
});

test('Revoking the operator prevents reads and receipts; closed events reject new writes', async () => {
  const { data, call, record } = setup();
  await record('A', 1, 'in');
  const closed = await call('Z', 'control', { status: 'closed' });
  assert.equal(closed.event.revision, 2);
  assert.equal((await record('A', 1, 'in')).latest, null);
  await denied(record('A', 2, 'in'), 'failed-precondition');
  const path = evt + '/members/A';
  data.set(path, { ...data.get(path), enabled: false });
  await denied(record('A', 1, 'in'), 'permission-denied');
  await denied(call('A', 'state'), 'permission-denied');
  await denied(call('V', 'history'), 'permission-denied');
  await denied(call('V', 'control', { status: 'open' }), 'permission-denied');
  await denied(call(null, 'state'), 'unauthenticated');
  assert.equal((await call('V', 'state')).latest, null);
  assert.equal(data.get(evt + '/controls/2').before.status, 'open');
});

test('Undo never makes a previously valid total negative, and a failed undo does not advance revision', async () => {
  const { call, record } = setup();
  await record('A', 1, 'in', 4);
  await record('B', 2, 'out', 3);
  await denied(record('A', 3, 'undo', 4, 1), 'failed-precondition');
  const s = await call('A', 'state');
  assert.equal(s.event.revision, 2);
  assert.equal(s.event.inside, 1);
  assert.equal(s.latest.id, id(1));
});

test('Long sequential run: aggregate, revision, and independent per-user last operations remain consistent', async () => {
  const { call, record } = setup();
  let entries = 0, exits = 0, revision = 0;
  const pointers = { A: null, B: null };
  let seed = 17;
  const rand = max => { seed = seed * 16807 % 2147483647; return seed % max; };
  for (let n = 1; n <= 500; n++) {
    const uid = rand(2) ? 'A' : 'B';
    const prev = pointers[uid];
    const kind = prev && rand(5) === 0 ? 'undo' : rand(2) ? 'in' : 'out';
    const amount = kind === 'undo' ? prev.amount : rand(50) + 1;
    const target = kind === 'undo' ? prev.n : null;
    const delta = kind === 'undo' ? -amount : amount;
    const basis = kind === 'undo' ? prev.kind : kind;
    const plus = entries + (basis === 'in' ? delta : 0);
    const minus = exits + (basis === 'out' ? delta : 0);
    const send = () => record(uid, n, kind, amount, target);
    if (plus < minus || minus < 0) {
      await denied(send(), 'failed-precondition');
    } else {
      const receipt = await send();
      entries = plus; exits = minus; revision++;
      pointers[uid] = kind === 'undo' ? null : { n, amount, kind };
      if (rand(4) === 0) assert.deepEqual(await send(), receipt);
    }
    const state = await call(uid, 'state');
    assert.deepEqual([state.event.entries, state.event.exits, state.event.inside, state.event.revision],
      [entries, exits, entries - exits, revision]);
    assert.equal(state.latest?.id ?? null, pointers[uid] ? id(pointers[uid].n) : null);
  }
});
