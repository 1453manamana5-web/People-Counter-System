'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validate, createIfMissing } = require('./seed-emulator.cjs');

test('Seeder requires local-only flag, explicit role and a plain test UID', () => {
  assert.throws(() => validate([]));
  assert.throws(() => validate(['--local-only', 'user', 'unknown']));
  assert.throws(() => validate(['--local-only', 'u', 'admin', 'other']));
  assert.deepEqual(validate(['--local-only', 'dummyUID', 'operator']), { uid:'dummyUID', role:'operator' });
});

test('Seeder only creates missing records and never resets a count or overrides a member', async () => {
  const data = new Map();
  const ref = path => ({ path, collection: k => ({ doc: name => ref(path + '/' + k + '/' + name) }) });
  const db = {
    collection: col => ({doc: name => ref(col + '/' + name)}),
    runTransaction: fn => fn({
      get: async r => ({exists:data.has(r.path), data:()=>data.get(r.path)}),
      create: (r, doc) => {assert(!data.has(r.path));data.set(r.path,doc);}
    })
  };
  const auth = { getUser: async uid => ({ uid, disabled:uid==='inactive' }) };
  const run = (uid,role) => createIfMissing({db,auth,uid,role});
  await run('alpha','operator');
  const e = data.get('events/festival');
  assert.equal(e.inside, 0);
  e.inside=8; e.entries=8;
  await run('alpha','operator');
  await run('beta','admin');
  await assert.rejects(run('alpha','admin'));
  await assert.rejects(run('inactive','viewer'));
  assert.equal(data.size, 3);
  assert.equal(data.get('events/festival').inside,8);
  assert.equal(data.get('events/festival/members/alpha').role,'operator');
});
