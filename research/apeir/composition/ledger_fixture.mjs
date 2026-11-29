// Synthetic records run through the application's pure ledger function.
import { analyze } from '../../../counter-app/public/people-counter/ledger.mjs';

const opened = 1800000000000;
const minute = 60000;
const now = opened + 20 * minute;
const [first, count] = process.argv.slice(2).map(Number);
if (!Number.isInteger(first) || !Number.isInteger(count) || count < 1 || count > 128) {
  throw new Error('Supply a fixture seed and a count of at most 128');
}

function fixture(seed) {
  const eventId = `synthetic-${seed}`;
  const mode = seed % 2 ? 'live' : 'test';
  const rows = [];
  function record(direction, sequence, event, rowMode, synced) {
    const at = opened + (sequence * 2 + (direction === 'out' ? 1 : 0)) * minute;
    return { id: `${direction}:${event}:${rowMode}:${sequence}`, direction, device: direction,
      eventId: event, mode: rowMode, sequence, at, rawAt: at, kind: 'passage', person: 'visitor', synced };
  }
  for (let sequence = 1; sequence <= 2 + seed % 5; sequence++) {
    rows.push(record('in', sequence, eventId, mode, seed % 3 !== 0 || sequence > 1));
    if (sequence < 2 + seed % 5 || seed % 7 === 0) rows.push(record('out', sequence, eventId, mode, true));
  }
  if (seed % 11 === 0) rows.push({ ...rows[0] });
  rows.push(record('in', 1, `${eventId}-other`, mode, false));
  rows.push(record('out', 1, eventId, mode === 'test' ? 'live' : 'test', false));

  const totals = analyze(rows, { eventId, mode, opened, now });
  const bySide = Object.fromEntries(['in', 'out'].map(side => [side, {
    passages: side === 'in' ? totals.entries : totals.exits,
    pending: totals.selected.filter(row => row.direction === side && !row.synced).length,
  }]));
  return { seed, rows, ledger: { eventId, mode, bySide, issues: totals.issues.length } };
}

process.stdout.write(JSON.stringify(Array.from({ length: count }, (_, i) => fixture(first + i))));
