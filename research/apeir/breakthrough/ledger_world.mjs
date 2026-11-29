// Apeir research. The real pure ledger function gets only synthetic inputs.
import { analyze } from '../../../counter-app/public/people-counter/ledger.mjs';

const [first, count] = process.argv.slice(2).map(Number);
if (!Number.isSafeInteger(first) || !Number.isInteger(count) || count < 1 || count > 128) throw new Error('Invalid fixture range');

function fixture(seed) {
  const minute = 60000;
  const opened = 1800000000000;
  const event = 'synthetic-' + seed;
  const variants = [];
  for (const [period, mode] of ['today', 'yesterday', 'previous'].flatMap(day => ['test', 'live'].map(mode => [day, mode]))) {
    const day = ['today', 'yesterday', 'previous'].indexOf(period);
    const modeIndex = mode === 'test' ? 1 : 0;
    const batch = seed + day * 3 + modeIndex * 7;
    const eventId = event + '-' + period;
    const closed = batch % 3 === 0 ? null : opened + 33 * minute;
    const now = opened + 34 * minute;
    const rows = [];
    function passage(side, sequence, at, synced, extras = {}) {
      return { kind: 'passage', id: [side, sequence, extras.mode ?? mode, extras.eventId ?? eventId].join(':'),
        eventId, mode, direction: side, device: side, sequence, at, rawAt: at,
        person: 'visitor', synced, ...extras };
    }
    const enters = 3 + batch % 11;
    const exits = enters - (batch % 4 === 0 ? 1 : 0);
    for (let i = 1; i <= enters; i++) {
      const at = opened + i * minute;
      rows.push(passage('in', i, at, batch % 7 !== 0 || i > 1));
      if (i <= exits) rows.push(passage('out', i, at + (3 + batch % 8) * minute, true));
    }
    rows.push(passage('in', 1, opened + minute, false, {eventId: 'other'}));
    rows.push(passage('out', 1, opened + minute, false, {mode: mode === 'test' ? 'live' : 'test'}));
    if (batch % 13 === 0) rows.push({...rows[0]});
    const summary = analyze(rows, {eventId, mode, opened, closed, now, verified: batch%5 !== 0});
    const pending = Object.fromEntries(['in', 'out'].map(side => [side, summary.selected
      .filter(row => row.direction === side && !row.synced).length]));
    const snapshot = {eventId, period, mode, counts: {in: summary.entries, out: summary.exits}, pending,
      occupancy: summary.occupancy, issues: summary.issues.length,
      dwell: summary.sumAverage === null ? null : summary.sumAverage/minute};
    const availability = batch%9;
    variants.push({options: {eventId,mode,opened,closed,now,verified:batch%5 !== 0}, rows,
      primary: availability < 3 ? null : snapshot,
      cached: availability === 0 ? null : availability === 1 ? {...snapshot,eventId:'wrong'} : snapshot});
  }
  return {event, variants};
}

process.stdout.write(JSON.stringify(Array.from({length: count}, (_, index) => fixture(first + index))));
