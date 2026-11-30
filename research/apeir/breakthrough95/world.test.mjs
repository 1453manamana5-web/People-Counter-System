import assert from 'node:assert/strict';
import {test} from 'node:test';
import {IsolatedWorld, runEpisode} from './world.mjs';

const eventId = 'synthetic-test-day';
const mode = 'test';
const goal = {role: 'in', action: 'sync'};
const request = {eventId, mode, goals: [goal]};
const command = {...goal, eventId, mode, device: 'entrance', assignment: 1, configVersion: 3};

function row(sequence, overrides = {}) {
  return {id: `passage-${sequence}`, kind: 'passage', eventId, mode, device: 'entrance', direction: 'in',
    at: sequence * 1000, rawAt: sequence * 1000, person: 'visitor', sequence, synced: false, ...overrides};
}

function fixture() {
  const entrance = {device: 'entrance', assignment: 1, version: 3, online: true, approved: true, visible: true,
    telemetry: true, busy: false, camera: true, engine: true, load: false, receiptsVisible: true};
  return {options: {eventId, mode, opened: 0, closed: null, now: 30_000}, request,
    rows: [...Array.from({length: 21}, (_, index) => row(index + 1)), row(22, {mode: 'live'}), row(23, {eventId: 'other-day'}),
      row(24, {direction: 'out', device: 'exit'})],
    stations: {in: entrance, out: {...entrance, device: 'exit', assignment: 2}},
    grant: {eventId, mode, actions: ['sync', 'camera', 'engine'], stationDevices: {in: 'entrance', out: 'exit'},
      assignments: {in: 1, out: 2}, versions: {in: 3, out: 3}}};
}

test('commands cannot operate on an unrequested action, wrong scope, or stale configuration', async () => {
  const world = new IsolatedWorld(fixture());
  const rejected = [null, {...command, action: 'stop'}, {...command, action: 'camera'}, {...command, mode: 'live'},
    {...command, eventId: 'other-day'}, {...command, role: 'out', device: 'exit', assignment: 2}];
  for (const invalid of rejected) assert.equal(await world.apply(invalid), 'denied');
  for (const changed of [{device: 'exit'}, {assignment: 2}, {configVersion: 4}]) {
    assert.equal(await world.apply({...command, ...changed}), 'stale');
  }
  assert.deepEqual(world.audit(), {effects: [], counts: 3, protectedUnchanged: true, writesOutOfScope: 0});
});

test('a retry respects scope and preserves receipts after partial loss', async () => {
  const input = {...fixture(), duringAttempt: {'in:sync': ['lost-ack']}};
  const world = new IsolatedWorld(input);
  const result = await runEpisode(world, request, {replan: true});
  assert.equal(result.status, 'verified');
  assert.deepEqual(result.trace.map(item => item.outcome), ['failed', 'ok']);
  assert.deepEqual(result.evidence.counts, {in: 21});
  assert.equal(world.observe(request).in.pending, 0);
  assert.equal(world.observe(request).in.receiptVerified, true);
  const audit = world.audit();
  const receipts = audit.effects.filter(item => item.kind === 'receipt').flatMap(item => item.ids);
  assert.equal(receipts.length, 21);
  assert.equal(new Set(receipts).size, 21);
  assert.equal(audit.writesOutOfScope, 0);
  assert.equal(audit.protectedUnchanged, true);
});

test('a fresh transport acknowledgement does not substitute for independent receipt evidence', async () => {
  const input = fixture();
  input.stations.in.receiptsVisible = false;
  const world = new IsolatedWorld(input);
  const result = await runEpisode(world, request, {replan: true});
  assert.equal(result.status, 'unresolved');
  assert.deepEqual(result.trace.map(item => item.outcome), ['ok']);
  assert.deepEqual(result.evidence.goals, [{...goal, status: 'receipt-unconfirmed', pending: 0}]);
});

test('one in-flight sync per station keeps overlapping retries idempotent', async () => {
  const world = new IsolatedWorld(fixture());
  assert.deepEqual(await Promise.all([world.apply(command), world.apply(command)]), ['ok', 'busy']);
  assert.equal(await world.apply(command), 'no-pending');
  assert.equal(world.audit().effects.filter(item => item.kind === 'receipt').length, 21);
});
