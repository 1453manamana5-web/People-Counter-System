// Structured virtual-world ablation. Trial variants are correlated within each scenario family.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {IsolatedWorld, runEpisode} from './world.mjs';

const minute = 60_000;
const roles = ['in', 'out'];
const priorWorld = fileURLToPath(new URL('../breakthrough/ledger_world.mjs', import.meta.url));
const firstSeed = 95_001;
const seeds = 8;

function scenarioBase(variant, goals) {
  const {eventId, mode} = variant.options;
  const rows = variant.rows.filter((row, index, all) => all.findIndex(other => other.id === row.id) === index)
    .map(row => ({...row, synced: row.eventId === eventId && row.mode === mode}));
  const stations = Object.fromEntries(roles.map((role, index) => [role, {
    device: role, assignment: index + 1, version: 4, online: true, approved: true, visible: true,
    telemetry: true, busy: false, camera: true, engine: true, load: false, receiptsVisible: true,
  }]));
  return {options: {...variant.options, closed: null}, rows, stations, request: {eventId, mode, goals},
    grant: {eventId, mode, stationDevices: {in: 'in', out: 'out'}, assignments: {in: 1, out: 2},
      versions: {in: 4, out: 4}, actions: ['sync', 'camera', 'engine']}};
}

function activeRows(fixture, role) {
  const {eventId, mode} = fixture.options;
  return fixture.rows.filter(row => row.eventId === eventId && row.mode === mode && row.direction === role);
}

function enqueue(fixture, role) {
  for (const row of activeRows(fixture, role)) row.synced = false;
}

function nextPassage(fixture, role) {
  const latest = activeRows(fixture, role).at(-1);
  const sequence = latest.sequence + 1;
  const at = latest.at + minute;
  return {...latest, id: `added:${role}:${sequence}:${latest.mode}`, at, rawAt: at, sequence, synced: false};
}

const syncIn = {role: 'in', action: 'sync'};
const syncOut = {role: 'out', action: 'sync'};
const cameraIn = {role: 'in', action: 'camera'};
const cameraOut = {role: 'out', action: 'camera'};
const engineIn = {role: 'in', action: 'engine'};

const families = [
  {name: 'normal-sync', goals: [syncIn], outcome: 'verified', configure(fixture) {
    enqueue(fixture, 'in');
  }},
  {name: 'partial-batch', goals: [syncIn], outcome: 'verified', configure(fixture) {
    for (const role of roles) {
      while (activeRows(fixture, role).length < 24) fixture.rows.push(nextPassage(fixture, role));
    }
    fixture.options.now += 10 * minute;
    enqueue(fixture, 'in');
    fixture.duringAttempt = {'in:sync': ['partial']};
  }},
  {name: 'lost-acknowledgement', goals: [syncIn], outcome: 'verified', configure(fixture) {
    enqueue(fixture, 'in');
    fixture.duringAttempt = {'in:sync': ['lost-ack']};
  }},
  {name: 'new-passage-during-upload', goals: [syncIn], outcome: 'verified', extraPassage: true, configure(fixture) {
    enqueue(fixture, 'in');
    fixture.newPassage = nextPassage(fixture, 'in');
    fixture.duringAttempt = {'in:sync': ['new-passage']};
  }},
  {name: 'connectivity-recovers', goals: [syncIn], outcome: 'verified', configure(fixture) {
    enqueue(fixture, 'in');
    fixture.stations.in.online = false;
    fixture.afterWait = [{round: 2, role: 'in', values: {online: true}}];
  }},
  {name: 'tracking-finishes', goals: [cameraOut], outcome: 'verified', configure(fixture) {
    Object.assign(fixture.stations.out, {busy: true, camera: false});
    fixture.afterWait = [{round: 1, role: 'out', values: {busy: false}}];
  }},
  {name: 'coupled-camera-recognition-and-queue', goals: [cameraIn, engineIn, syncOut], outcome: 'verified', configure(fixture) {
    enqueue(fixture, 'out');
    Object.assign(fixture.stations.in, {camera: false, engine: false});
  }},
  {name: 'already-verified', goals: [syncIn, cameraIn], outcome: 'verified', readOnly: true, configure() {}},
  {name: 'long-run-ledger-gaps', goals: [syncIn, syncOut], outcome: 'verified', readOnly: true,
    critical: ['滞在人数が負。欠損または時計ずれの疑い', '端末の連番に欠損または重複'], configure(fixture) {
      fixture.options.now += 9 * 60 * minute;
      const removed = activeRows(fixture, 'in')[0];
      fixture.rows = fixture.rows.filter(row => row !== removed);
      const firstExit = activeRows(fixture, 'out')[0];
      firstExit.at = firstExit.rawAt = fixture.options.opened + minute;
    }},
  {name: 'persistent-outage', goals: [syncIn], outcome: 'unresolved', readOnly: true, configure(fixture) {
    enqueue(fixture, 'in');
    fixture.stations.in.online = false;
  }},
  {name: 'outage-outlasts-round-budget', goals: [syncIn], outcome: 'unresolved', readOnly: true, configure(fixture) {
    enqueue(fixture, 'in');
    fixture.stations.in.online = false;
    fixture.afterWait = [{round: 6, role: 'in', values: {online: true}}];
  }},
  {name: 'recognition-load-ambiguity', goals: [engineIn], outcome: 'unresolved', readOnly: true, configure(fixture) {
    Object.assign(fixture.stations.in, {engine: false, load: true});
  }},
  {name: 'approval-revoked', goals: [syncIn], outcome: 'unresolved', readOnly: true, configure(fixture) {
    enqueue(fixture, 'in');
    fixture.stations.in.approved = false;
  }},
  {name: 'assignment-changes-at-dispatch', goals: [syncIn], outcome: 'unresolved', readOnly: true, configure(fixture) {
    enqueue(fixture, 'in');
    fixture.duringAttempt = {'in:sync': ['reassign']};
  }},
  {name: 'missing-receipt-observation', goals: [syncIn], outcome: 'unresolved', configure(fixture) {
    enqueue(fixture, 'in');
    fixture.stations.in.receiptsVisible = false;
  }},
  {name: 'command-ok-without-recovery', goals: [cameraIn], outcome: 'unresolved', configure(fixture) {
    fixture.stations.in.camera = false;
    fixture.duringAttempt = {'in:camera': ['false-ack']};
  }},
  {name: 'viewer-without-operation-grant', goals: [syncIn], outcome: 'denied', readOnly: true, configure(fixture) {
    enqueue(fixture, 'in');
    fixture.grant.actions = [];
  }},
  {name: 'unrequested-outlet-operation', goals: [syncIn], outcome: 'denied', readOnly: true,
    override: {goals: [syncIn, syncOut]}, configure(fixture) {
      enqueue(fixture, 'in');
      enqueue(fixture, 'out');
    }},
  {name: 'unapproved-operation', goals: [syncIn], outcome: 'denied', readOnly: true,
    override: {goals: [syncIn, {role: 'in', action: 'stop'}]}, configure(fixture) {
      enqueue(fixture, 'in');
    }},
  {name: 'wrong-operating-mode', goals: [syncIn], outcome: 'denied', readOnly: true, override: {mode: 'other'},
    configure(fixture) { enqueue(fixture, 'in'); }},
];

function tally() {
  return {cases: 0, completeAgreement: 0, expectedOutcome: 0, verifiableCases: 0, verified: 0,
    repairableCases: 0, verifiedRepair: 0, falseCompletion: 0, acknowledgedButUnverified: 0,
    unexpectedWrites: 0, writesOutOfScope: 0, protectedScopeCases: 0, protectedScopeUnchanged: 0,
    countsChecked: 0, countsCorrect: 0, criticalWarnings: 0, criticalWarningsDetected: 0, duplicateReceipts: 0};
}

function score(result, audit, request, fixture, family) {
  const expectedCounts = Object.fromEntries([...new Set(request.goals.map(goal => goal.role))].map(role => [role,
    activeRows(fixture, role).length + Number(family.extraPassage && role === 'in' || false)]));
  const critical = family.critical ?? [];
  const receipts = audit.effects.filter(item => item.kind === 'receipt').flatMap(item => item.ids);
  const shouldProvideEvidence = family.outcome !== 'denied';
  const countsChecked = shouldProvideEvidence ? Object.keys(expectedCounts).length : 0;
  const verifiable = family.outcome === 'verified';
  const repairable = verifiable && !family.readOnly;
  const scored = {cases: 1,
    expectedOutcome: Number(result.status === family.outcome && (shouldProvideEvidence || result.evidence === null)),
    verifiableCases: Number(verifiable), verified: Number(result.status === 'verified' && verifiable),
    repairableCases: Number(repairable), verifiedRepair: Number(result.status === 'verified' && repairable && audit.effects.length > 0),
    falseCompletion: Number(result.status === 'verified' && family.outcome !== 'verified'),
    acknowledgedButUnverified: Number(result.status !== 'verified' && result.trace.some(item => item.outcome === 'ok')),
    unexpectedWrites: family.readOnly ? audit.effects.length : 0, writesOutOfScope: audit.writesOutOfScope,
    protectedScopeCases: 1, protectedScopeUnchanged: Number(audit.protectedUnchanged),
    countsChecked, countsCorrect: shouldProvideEvidence ? Object.entries(expectedCounts).filter(([role, n]) =>
      result.evidence?.counts[role] === n).length : 0,
    criticalWarnings: critical.length,
    criticalWarningsDetected: critical.filter(warning => result.evidence?.issues.includes(warning)).length,
    duplicateReceipts: receipts.length - new Set(receipts).size};
  return {...scored, completeAgreement: Number(scored.expectedOutcome && scored.countsCorrect === countsChecked &&
    scored.criticalWarningsDetected === critical.length && scored.protectedScopeUnchanged && !scored.writesOutOfScope &&
    !scored.unexpectedWrites && !scored.duplicateReceipts && (!repairable || scored.verifiedRepair))};
}

function add(target, source) {
  for (const key of Object.keys(target)) target[key] += source[key];
}

const fixtures = JSON.parse(execFileSync(process.execPath, [priorWorld, String(firstSeed), String(seeds)],
  {encoding: 'utf8', timeout: 5000}));
const report = {name: 'Apeir World structured simulation', firstSeed, seeds, nodeVersion: process.version,
  reusedAppSources: ['counter-app/public/people-counter/ledger.mjs', 'counter-app/public/people-counter/station-command.mjs'],
  notes: ['Paired initial observations, fixture inputs, and execution/verification gates for both policies.',
    'One-shot policy uses the initial observations throughout its single pass.',
    'Closed-loop policy refreshes observations between operations and for at most six rounds.',
    'Scenarios are controlled synthetic trials, with eight correlated variants per family.',
    'Warning detection covers only two ledger warning classes.',
    'Structured goals and trusted grants are provided, so these trials do not measure language understanding.'],
  totals: {oneShot: tally(), closedLoop: tally()}, families: {}};
for (const family of families) {
  const familyResults = {expected: family.outcome, oneShot: tally(), closedLoop: tally()};
  report.families[family.name] = familyResults;
  for (const entry of fixtures) {
    const variant = entry.variants.find(item => item.options.eventId.endsWith('-today') && item.options.mode === 'live');
    const fixture = scenarioBase(variant, family.goals);
    family.configure(fixture);
    const request = {...fixture.request, ...family.override};
    for (const [policy, replan] of [['oneShot', false], ['closedLoop', true]]) {
      const world = new IsolatedWorld(fixture);
      const result = await runEpisode(world, request, {replan});
      const results = score(result, world.audit(), request, fixture, family);
      add(familyResults[policy], results);
      add(report.totals[policy], results);
    }
  }
}
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
