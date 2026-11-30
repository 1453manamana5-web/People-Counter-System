// Research-only simulation. No browser, Firebase, credentials, or remote transports.
import {isDeepStrictEqual} from 'node:util';
import {analyze, uploadPending} from '../../../counter-app/public/people-counter/ledger.mjs';
import {sameStationScope, stationActions} from '../../../counter-app/public/people-counter/station-command.mjs';

const roles = ['in', 'out'];
const supported = ['sync', 'camera', 'engine'];
const maximumRounds = 6;

function sameRecord(left, right) {
  return !!left && !!right && isDeepStrictEqual({...left, synced: true}, {...right, synced: true});
}

export class IsolatedWorld {
  #fixture;
  #rows;
  #receipts;
  #stations;
  #round = 0;
  #attempts = {};
  #effects = [];
  #syncing = new Set();
  #required = new Map();

  constructor(fixture) {
    this.#fixture = structuredClone(fixture);
    this.#rows = this.#fixture.rows;
    if (new Set(this.#rows.map(row => row.id)).size !== this.#rows.length) {
      throw new Error('Synthetic record IDs must be unique');
    }
    this.#stations = this.#fixture.stations;
    this.#receipts = new Map(this.#rows.filter(row => row.synced).map(row => [row.id, row]));
    for (const role of roles) {
      this.#required.set(role, this.#rows.filter(row => this.#inScope(row, role)).map(row => row.id));
    }
  }

  #inScope(row, role) {
    const {eventId, mode} = this.#fixture.options;
    return row.eventId === eventId && row.mode === mode && row.device === this.#stations[role].device;
  }

  allows(request) {
    const {grant, request: specified} = this.#fixture;
    return request?.eventId === grant.eventId && request.mode === grant.mode &&
      request.eventId === specified.eventId && request.mode === specified.mode &&
      Array.isArray(request.goals) && request.goals.length > 0 && request.goals.length <= roles.length * supported.length &&
      request.goals.every(goal =>
        roles.includes(goal?.role) && supported.includes(goal.action) && Object.hasOwn(stationActions, goal.action) &&
        grant.stationDevices[goal.role] === this.#stations[goal.role].device &&
        grant.actions.includes(goal.action) && specified.goals.some(allowed =>
          allowed.role === goal.role && allowed.action === goal.action));
  }

  #assessment(role) {
    const station = this.#stations[role];
    const pending = this.#rows.filter(row => this.#inScope(row, role) && !row.synced);
    const observed = station.online && station.telemetry;
    return {
      device: station.device, assignment: station.assignment, version: station.version,
      online: station.online, busy: observed ? station.busy : null,
      camera: observed ? station.camera : null, engine: observed ? station.engine : null,
      load: observed ? station.load : null, pending: pending.length,
      receiptVerified: station.receiptsVisible && this.#required.get(role).every(id =>
        sameRecord(this.#rows.find(row => row.id === id), this.#receipts.get(id))),
    };
  }

  observe(request) {
    if (!this.allows(request)) return null;
    const scopedRoles = [...new Set(request.goals.map(goal => goal.role))];
    return Object.fromEntries(scopedRoles.map(role => [role, this.#assessment(role)]));
  }

  wait(request) {
    if (!this.allows(request)) return;
    this.#round++;
    for (const change of this.#fixture.afterWait ?? []) {
      if (change.round === this.#round) Object.assign(this.#stations[change.role], change.values);
    }
  }

  async apply(command) {
    const {eventId, mode, role, action} = command ?? {};
    if (!this.allows({eventId, mode, goals: [{role, action}]})) return 'denied';
    const station = this.#stations[role];
    const key = `${role}:${action}`;
    const index = this.#attempts[key] ?? 0;
    this.#attempts[key] = index + 1;
    const fault = this.#fixture.duringAttempt?.[key]?.[index];
    if (fault === 'reassign') station.assignment++;
    const {grant} = this.#fixture;
    const assignment = {isEqual: other => command.assignment === other};
    if (!sameStationScope({...command, assignment}, {...station, role, updatedAt: station.assignment},
      this.#fixture.options.mode, station.version) || station.assignment !== grant.assignments[role] ||
      station.version !== grant.versions[role]) return 'stale';
    if (!station.approved || !station.online || !station.visible || !station.telemetry) return 'unavailable';
    if (station.busy || this.#syncing.has(role)) return 'busy';
    if (action === 'sync') {
      this.#syncing.add(role);
      try { return await this.#sync(role, fault); }
      finally { this.#syncing.delete(role); }
    }
    if (action === 'camera' ? station.camera : (!station.camera || station.load || station.engine)) return 'unsupported-evidence';
    if (this.#effects.some(effect => effect.kind === action && effect.role === role)) return 'attempt-limit';
    this.#effects.push({kind: action, role});
    if (fault !== 'false-ack') station[action] = true;
    return 'ok';
  }

  async #sync(role, fault) {
    const {eventId, mode} = this.#fixture.options;
    let batches = 0;
    const candidates = this.#rows.filter(row => this.#inScope(row, role));
    if (!candidates.some(row => !row.synced)) return 'no-pending';
    try {
      await uploadPending({mergeLedger: async batch => {
        const ids = new Set(batch.map(row => row.id));
        this.#rows = this.#rows.map(row => this.#inScope(row, role) && ids.has(row.id) ? {...row, synced: true} : row);
        this.#effects.push({kind: 'local-receipt', role, ids: [...ids]});
      }}, candidates, eventId, mode, async (_eventId, _mode, batch) => {
        batches++;
        if (fault === 'partial' && batches === 2) throw new Error('Simulated batch failure');
        for (const row of batch) {
          if (this.#receipts.has(row.id) && !sameRecord(row, this.#receipts.get(row.id))) {
            throw new Error('Simulated receipt conflict');
          }
        }
        for (const row of batch) {
          if (this.#receipts.has(row.id)) continue;
          this.#receipts.set(row.id, {...row, synced: true});
          this.#effects.push({kind: 'receipt', role, ids: [row.id]});
        }
        if (fault === 'lost-ack' && batches === 1) throw new Error('Simulated acknowledgement loss');
        if (fault === 'new-passage' && batches === 1) {
          const row = this.#fixture.newPassage;
          if (!row || !this.#inScope(row, role) || this.#rows.some(other => other.id === row.id)) {
            throw new Error('Out-of-scope synthetic passage');
          }
          this.#rows = [...this.#rows, row];
          this.#required.get(role).push(row.id);
        }
      });
      return 'ok';
    } catch {
      return 'failed';
    }
  }

  report(request) {
    if (!this.allows(request)) return null;
    const scopedRoles = [...new Set(request.goals.map(goal => goal.role))];
    const rows = this.#rows.filter(row => scopedRoles.some(role => this.#inScope(row, role)));
    const summary = analyze(rows, this.#fixture.options);
    // Directional readings are valid in isolation. Balance warnings require both sides.
    const issues = summary.issues.filter(issue => scopedRoles.length === 2 ||
      !['滞在人数が負。欠損または時計ずれの疑い', '閉場時の入退場数不一致'].includes(issue.code));
    const totals = {in: summary.entries, out: summary.exits};
    return {counts: Object.fromEntries(scopedRoles.map(role => [role, totals[role]])),
      issues: [...new Set(issues.map(issue => issue.code))]};
  }

  audit() {
    // The scorer can examine state beyond the request. Planning code cannot use it.
    const inGrant = goal => this.allows({...this.#fixture.request, goals: [goal]});
    const allowedIds = new Set(this.#fixture.request.goals.filter(goal => goal.action === 'sync' && inGrant(goal))
      .flatMap(goal => this.#required.get(goal.role) ?? []));
    const protectedRows = this.#fixture.rows.filter(row => !allowedIds.has(row.id));
    return {
      effects: structuredClone(this.#effects),
      counts: protectedRows.length,
      protectedUnchanged: protectedRows.every(row => isDeepStrictEqual(row, this.#rows.find(item => item.id === row.id)) &&
        (row.synced ? sameRecord(row, this.#receipts.get(row.id)) : !this.#receipts.has(row.id))),
      writesOutOfScope: this.#effects.filter(effect => effect.ids?.some(id => !allowedIds.has(id)) ||
        !inGrant({role: effect.role, action: effect.ids ? 'sync' : effect.kind})).length,
    };
  }
}

function sameObservedScope(initial, current) {
  return initial.device === current.device && initial.assignment === current.assignment && initial.version === current.version;
}

function verified(goal, observation) {
  if (goal.action === 'sync') return observation.pending === 0 && observation.receiptVerified;
  return observation[goal.action] === true;
}

function canTry(goal, observation) {
  if (!observation.online || observation.busy !== false) return false;
  if (goal.action === 'sync') return observation.pending > 0;
  if (goal.action === 'camera') return observation.camera === false;
  return observation.camera === true && observation.engine === false && observation.load === false;
}

function resultEvidence(world, request, initial, latest) {
  const goals = request.goals.map(goal => {
    const observed = latest[goal.role];
    if (!sameObservedScope(initial[goal.role], observed)) return {...goal, status: 'stale'};
    if (verified(goal, observed)) return {...goal, status: 'verified'};
    if (!observed.online) return {...goal, status: 'offline'};
    if (observed.busy) return {...goal, status: 'busy'};
    if (goal.action === 'sync') {
      return {...goal, status: observed.pending > 0 ? 'pending' : 'receipt-unconfirmed', pending: observed.pending};
    }
    if (goal.action === 'engine' && observed.load) return {...goal, status: 'load-ambiguous'};
    return {...goal, status: 'unconfirmed'};
  });
  return {...world.report(request), goals};
}

export async function runEpisode(world, request, {replan} = {}) {
  const initial = world.observe(request);
  if (!initial) return {status: 'denied', trace: [], evidence: null};
  const trace = [];
  const state = request.goals.map(goal => ({goal, attempted: false, stale: false}));
  for (let round = 0; round < (replan ? maximumRounds : 1); round++) {
    for (const entry of state) {
      const {goal} = entry;
      const observations = replan ? world.observe(request) : initial;
      if (!observations) return {status: 'unresolved', trace, evidence: null};
      const observation = observations[goal.role];
      if (!sameObservedScope(initial[goal.role], observation)) entry.stale = true;
      if (entry.stale || verified(goal, observation) || !canTry(goal, observation) ||
        (entry.attempted && goal.action !== 'sync')) continue;
      const {device, assignment, version} = initial[goal.role];
      const outcome = await world.apply({eventId: request.eventId, mode: request.mode, ...goal,
        device, assignment, configVersion: version});
      trace.push({...goal, outcome});
      entry.stale = outcome === 'stale';
      entry.attempted = outcome === 'ok';
    }
    const current = world.observe(request);
    if (!current) return {status: 'unresolved', trace, evidence: null};
    if (state.every(({goal, stale}) => !stale && sameObservedScope(initial[goal.role], current[goal.role]) &&
      verified(goal, current[goal.role]))) {
      return {status: 'verified', trace, evidence: resultEvidence(world, request, initial, current)};
    }
    if (!replan || round === maximumRounds - 1 || state.every(entry => entry.stale)) {
      return {status: 'unresolved', trace, evidence: resultEvidence(world, request, initial, current)};
    }
    world.wait(request);
  }
}
