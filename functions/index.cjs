'use strict';
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { makeCounter, CounterError } = require('./counter.cjs');

initializeApp();
const handle = makeCounter({ db: getFirestore() });
exports.counterApi = onCall({
  region: 'asia-northeast1',
  enforceAppCheck: process.env.COUNTER_ENFORCE_APP_CHECK === 'true',
}, async request => {
  try {
    return await handle(request);
  } catch (error) {
    if (error instanceof CounterError) throw new HttpsError(error.code, error.message);
    if ([4, 8, 10, 14].includes(error?.code)) {
      throw new HttpsError('unavailable', '処理の確認ができません。同じ記録のまま再確認してください。');
    }
    throw new HttpsError('internal', '処理を確認できません。記録を残して管理者に連絡してください。');
  }
});
