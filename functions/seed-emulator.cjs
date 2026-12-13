'use strict';
// Explicit, development-only helper. Never accepts a host, project or password.
const projectId = 'demo-people-counter-rebuild';
const eventId = 'festival';
const hosts = { auth: '127.0.0.1:9099', firestore: '127.0.0.1:8080' };
const usage = 'node functions/seed-emulator.cjs --local-only TEST_AUTH_UID admin|operator|viewer';

function validate(args) {
  const [flag, uid, role] = args;
  if (args.length !== 3 || flag !== '--local-only' || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid) ||
    !['admin', 'operator', 'viewer'].includes(role)) throw Error(usage);
  return { uid, role };
}

async function createIfMissing({ db, auth, uid, role }) {
  const localUser = await auth.getUser(uid);
  if (localUser.disabled || localUser.uid !== uid) throw Error('Inactive emulator user.');
  const event = db.collection('events').doc(eventId);
  const member = event.collection('members').doc(uid);
  return db.runTransaction(async tx => {
    const e = await tx.get(event);
    const m = await tx.get(member);
    if (m.exists) {
      if (!e.exists || m.data().role !== role || m.data().enabled !== true || m.data().active === false) {
        throw Error('Existing member or event differs. No data overwritten.');
      }
      return 'Already initialized. No changes.';
    }
    if (!e.exists) {
      tx.create(event, { name: 'テスト会場', capacity: 100, status: 'open',
        entries: 0, exits: 0, inside: 0, revision: 0 });
    }
    tx.create(member, { enabled: true, role, latest: null });
    return 'Created missing emulator records only: ' + eventId + ' / ' + role;
  });
}

async function main() {
  const { uid, role } = validate(process.argv.slice(2));
  const expected = {
    FIREBASE_AUTH_EMULATOR_HOST: hosts.auth,
    FIRESTORE_EMULATOR_HOST: hosts.firestore,
    GCLOUD_PROJECT: projectId, GOOGLE_CLOUD_PROJECT: projectId
  };
  for (const [key, value] of Object.entries(expected)) {
    if (process.env[key] && process.env[key] !== value) throw Error('Unexpected environment; use a clean local terminal.');
    process.env[key] = value;
  }
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.FIREBASE_CONFIG) {
    throw Error('Use an isolated local terminal without production configuration.');
  }
  // The emulator hub must explicitly report these two loopback endpoints.
  const result = await fetch('http://127.0.0.1:4400/emulators', { redirect: 'error', signal: AbortSignal.timeout(3000) });
  if (!result.ok) throw Error('Local emulator hub is not ready.');
  const inventory = await result.json();
  for (const [kind, address] of Object.entries(hosts)) {
    const endpoint = inventory[kind];
    if (!endpoint || endpoint.host + ':' + endpoint.port !== address) throw Error('Unexpected local emulator configuration.');
  }
  const { initializeApp, deleteApp } = require('firebase-admin/app');
  const { getAuth } = require('firebase-admin/auth');
  const { getFirestore } = require('firebase-admin/firestore');
  const app = initializeApp({ projectId });
  try {
    const auth = getAuth(app);
    const db = getFirestore(app);
    db.settings({ host: hosts.firestore, ssl: false });
    console.log(await createIfMissing({ auth, db, uid, role }));
  } finally {
    await deleteApp(app);
  }
}
if (require.main === module) {
  main().catch(error => {
    console.error(error.message === usage ? usage :
      'Not seeded. Check the local emulator hub, demo user, role, and existing membership.');
    process.exitCode = 1;
  });
}
module.exports = { validate, createIfMissing };
