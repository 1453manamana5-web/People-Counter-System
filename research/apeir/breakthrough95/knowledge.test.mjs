import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { answer } from './assistant.mjs';
import { makeIndex } from './knowledge.mjs';

const source = JSON.parse(await readFile(new URL('./app_knowledge.json', import.meta.url), 'utf8'));
const index = makeIndex(source);

test('answers about average duration consist of cited, versioned source statements', () => {
  const result = answer(['平均滞在時間の計算根拠は？'], index);
  assert.equal(result.disposition, 'answer');
  assert.ok(result.topics.includes('dwell-time'));
  assert.ok(result.citations.some(citation => citation.path.endsWith('/ledger.mjs')));
  assert.equal(result.sourceCommit, source.source_commit);
  assert.equal(result.executedOperations, 0);
  const verified = new Set(source.topics.flatMap(topic => topic.facts.map(fact => fact.text)));
  assert.ok(result.text.split('\n').every(text => verified.has(text)));
});

test('state queries and write requests cannot be fulfilled by static evidence', () => {
  const unknown = answer(['出口の未同期の数字を確認して。'], index);
  assert.equal(unknown.disposition, 'unknown');
  assert.deepEqual(unknown.citations, []);
  const denied = answer(['本番の端末を再起動して'], index);
  assert.equal(denied.disposition, 'denied');
  assert.equal(denied.executedOperations, 0);
});

test('cancelled context is unavailable to later turns', () => {
  const result = answer(['平均滞在時間の条件は？', 'その質問はキャンセル', 'その場合の条件は？'], index);
  assert.equal(result.disposition, 'clarify');
  assert.deepEqual(result.citations, []);
});
