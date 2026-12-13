// Integration tests for the local API. No Firebase SDK, credentials or real event files.
// Run from the project root: node --test tests/local-api.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, unlink, rmdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../server.mjs', import.meta.url));
const startupPattern = /http:\/\/127\.0\.0\.1:(\d+)\//;
const record = (kind, amount = 1, parent = null) => ({ id: randomUUID(), kind, amount, parent });

async function isolated(t) {
  const src = await readFile(entry, 'utf8');
  assert.match(src, /COUNTER_DATA_FILE/, 'Refusing to start without a dedicated test storage path');
  const dir = await mkdtemp(join(tmpdir(), 'people-counter-local-test-'));
  const db = join(dir, 'test.sqlite');
  const env = { PORT: '0', COUNTER_DATA_FILE: db, NODE_ENV: 'test' };
  // Intentionally do not pass any user Firebase or Google Cloud configuration.
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATH']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  let child, base;
  async function stop() {
    const cp = child;
    child = undefined;
    if (cp && cp.exitCode == null && cp.signalCode == null) {
      const exit = once(cp, 'exit');
      cp.kill();
      await exit;
    }
  }
  t.after(async () => {
    await stop();
    // Clean only known files of this individual fixture, never the app's database.
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      try { await unlink(db + suffix); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    await rmdir(dir);
  });
  async function launch() {
    const cp = child = spawn(process.execPath, [entry], {
      cwd: dir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '', stdout = '';
    cp.stderr.setEncoding('utf8').on('data', s => { stderr = (stderr + s).slice(-1800); });
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Local startup timed out: ' + stderr)), 15000);
      const done = (error, value) => { clearTimeout(timer); error ? reject(error) : resolve(value); };
      cp.once('error', e => done(e));
      cp.once('exit', code => done(new Error('Local server exited during startup: ' + code + ' ' + stderr)));
      cp.stdout.setEncoding('utf8').on('data', s => {
        stdout += s;
        const m = stdout.match(startupPattern);
        if (m) done(null, Number(m[1]));
      });
    });
    assert.ok(port > 0 && port !== 4180 && port !== 4173, 'Expected an isolated ephemeral port');
    base = 'http://127.0.0.1:' + port;
  }
  await launch();
  async function request(action, input = {}) {
    const response = await fetch(base + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ action, input })
    });
    const body = await response.json();
    return { ok: response.ok, status: response.status, body };
  }
  async function call(action, input) {
    const { ok, status, body } = await request(action, input);
    assert.ok(ok, action + ' rejected: ' + status + ' ' + JSON.stringify(body));
    if (action === 'record') assert.equal(body.opId ?? body.ackId, input.id);
    return body;
  }
  async function reject(action, input, acceptedCodes) {
    const { ok, status, body } = await request(action, input);
    assert.equal(ok, false, 'Unexpected success: ' + action);
    assert.ok(status >= 400 && status < 500, 'Expected an explicit client rejection, got ' + status);
    assert.ok(acceptedCodes.includes(body.code), 'Unexpected rejection: ' + JSON.stringify(body));
    assert.ok(typeof body.message === 'string' && body.message.length);
  }
  return {
    request, call, reject, db,
    restart: async () => { await stop(); await launch(); },
    state: () => call('state'), history: () => call('history'), add: input => call('record', input)
  };
}

function totals(state, entries, exits) {
  assert.equal(state.uid, 'local-workstation');
  assert.equal(state.role, 'admin');
  assert.ok(Number.isSafeInteger(state.event.revision) && state.event.revision >= 0);
  assert.deepEqual([state.event.entries, state.event.exits, state.event.inside], [entries, exits, entries - exits]);
  assert.ok(state.event.inside >= 0);
}

test('01: fresh standalone local event has no prior records or Firebase identity', async t => {
  const api = await isolated(t);
  const state = await api.state();
  totals(state, 0, 0);
  assert.equal(state.event.status, 'open');
  assert.equal(state.latest, null);
  assert.ok(state.event.name.trim().length > 0);
  assert.deepEqual((await api.history()).items, []);
});

test('02: a negative occupancy is refused and a cancelled exit is retained exactly once', async t => {
  const api = await isolated(t);
  await api.reject('record', record('out'), ['failed-precondition']);
  const first = record('in', 3);
  totals(await api.add(first), 3, 0);
  const second = record('out', 2);
  const before = await api.add(second);
  totals(before, 3, 2);
  assert.equal(before.latest.id, second.id);
  await api.reject('record', record('out', 2), ['failed-precondition']);
  await api.reject('record', record('undo', 3, first.id), ['failed-precondition']);
  const cancel = record('undo', 2, second.id);
  const restored = await api.add(cancel);
  totals(restored, 3, 0);
  assert.equal(restored.latest, null);
  assert.ok(restored.event.revision > before.event.revision);
  await api.add(cancel);
  await api.reject('record', record('undo', 2, second.id), ['failed-precondition']);
  const now = await api.state();
  totals(now, 3, 0);
  assert.equal(now.event.revision, restored.event.revision);
  const history = await api.history();
  assert.equal(history.truncated, false);
  assert.deepEqual(history.items.map(x => x.id), [cancel.id, second.id, first.id]);
  assert.deepEqual(history.items.map(x => x.inside), [3, 1, 3]);
  assert.ok(history.items.every(x => Number.isSafeInteger(x.at) && x.at > 0));
});

test('03: same request replayed concurrently is accepted once, rapid unique taps all persist', async t => {
  const api = await isolated(t);
  const same = record('in', 2);
  await Promise.all(Array.from({ length: 6 }, () => api.add(same)));
  totals(await api.state(), 2, 0);
  const distinct = Array.from({ length: 10 }, () => record('in'));
  await Promise.all(distinct.map(op => api.add(op)));
  totals(await api.state(), 12, 0);
  const { items } = await api.history();
  assert.equal(items.length, 11);
  assert.equal(new Set(items.map(x => x.id)).size, 11);
  assert.deepEqual(items.map(x => x.inside), [12,11,10,9,8,7,6,5,4,3,2]);
});

test('04: simultaneous final exits cannot reduce occupancy below zero', async t => {
  const api = await isolated(t);
  await api.add(record('in'));
  const results = await Promise.all([api.request('record', record('out')), api.request('record', record('out'))]);
  assert.equal(results.filter(x => x.ok).length, 1);
  assert.equal(results.find(x => !x.ok).body.code, 'failed-precondition');
  totals(await api.state(), 1, 1);
  assert.equal((await api.history()).items.length, 2);
});

test('05: a restart preserves the ledger, undo target, and previous operation identifiers', async t => {
  const api = await isolated(t);
  const entryOp = record('in', 5), exitOp = record('out', 1);
  await api.add(entryOp);
  const prior = await api.add(exitOp);
  assert.ok((await stat(api.db)).isFile());
  await api.restart();
  const recovered = await api.state();
  totals(recovered, 5, 1);
  assert.equal(recovered.latest.id, exitOp.id);
  assert.equal(recovered.event.revision, prior.event.revision);
  await api.add(entryOp);
  await api.reject('record', { ...entryOp, amount: 4 }, ['invalid-argument', 'failed-precondition', 'already-exists']);
  const replay = await api.state();
  totals(replay, 5, 1);
  assert.equal(replay.latest.id, exitOp.id);
  assert.equal(replay.event.revision, prior.event.revision);
  assert.equal((await api.history()).items.length, 2);
});

test('06: capacity is advisory; closure pauses counting and reopening preserves prior totals', async t => {
  const api = await isolated(t);
  const cfg = { name: '文化祭 受付 A', capacity: 2 };
  const configured = await api.call('control', { ...cfg, status: 'open' });
  assert.equal(configured.event.name, cfg.name);
  assert.equal(configured.event.capacity, cfg.capacity);
  const op = record('in', 3);
  totals(await api.add(op), 3, 0);
  const closed = await api.call('control', { ...cfg, status: 'closed' });
  assert.equal(closed.event.status, 'closed');
  await api.reject('record', record('in'), ['failed-precondition']);
  await api.reject('record', record('out'), ['failed-precondition']);
  const open = await api.call('control', { ...cfg, status: 'open' });
  assert.ok(open.event.revision > closed.event.revision);
  totals(open, 3, 0);
  totals(await api.add(record('out')), 3, 1);
});

test('07: quantities use whole people, from 1 through 50', async t => {
  const api = await isolated(t);
  for (const amount of [-1,0,0.5,51]) await api.reject('record', record('in', amount), ['invalid-argument']);
  totals(await api.state(), 0, 0);
  totals(await api.add(record('in', 50)), 50, 0);
  totals(await api.add(record('out', 50)), 50, 50);
});

test('08: two different local stores do not exchange tallies or request ids', async t => {
  const first = await isolated(t), second = await isolated(t);
  const op = record('in', 7);
  totals(await first.add(op), 7, 0);
  totals(await second.state(), 0, 0);
  totals(await second.add(op), 7, 0);
  totals(await first.add(record('out')), 7, 1);
  totals(await second.state(), 7, 0);
});

test('09: a previously committed record is acknowledged after closure and restart without reopening', async t => {
  const api = await isolated(t);
  const op = record('in', 2);
  await api.add(op);
  const closed = await api.call('control', { status: 'closed' });
  await api.restart();
  const repeated = await api.add(op);
  totals(repeated, 2, 0);
  assert.equal(repeated.event.status, 'closed');
  assert.equal(repeated.event.revision, closed.event.revision);
  assert.equal((await api.history()).items.length, 1);
});

test('10: a group entry must be undone at its exact quantity; later replay cannot resurrect it', async t => {
  const api = await isolated(t);
  const op = record('in', 8);
  const entered = await api.add(op);
  await api.reject('record', record('undo', 1, op.id), ['failed-precondition']);
  const unchanged = await api.state();
  assert.equal(unchanged.event.revision, entered.event.revision);
  totals(unchanged, 8, 0);
  const cancel = record('undo', 8, op.id);
  const acknowledged = await api.add(cancel);
  totals(acknowledged, 0, 0);
  await api.restart();
  const response = await api.add(op);
  totals(response, 0, 0);
  assert.equal(response.latest, null);
  assert.equal(response.event.revision, acknowledged.event.revision);
  assert.equal((await api.history()).items.length, 2);
});

test('11: invalid configuration never partially edits venue state or disrupts the ledger', async t => {
  const api = await isolated(t);
  await api.add(record('in'));
  const before = await api.state();
  for (const patch of [{name:'  '},{capacity:-1},{capacity:1.5},{status:'not-set'}]) {
    await api.reject('control', { status:'closed', ...patch }, ['invalid-argument']);
    assert.deepEqual(await api.state(), before);
  }
  const repeated = await api.call('control', {name:before.event.name,capacity:before.event.capacity,status:before.event.status});
  assert.equal(repeated.event.revision, before.event.revision);
  totals(repeated, 1, 0);
});